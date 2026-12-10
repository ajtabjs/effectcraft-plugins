"""Turn the decoded Magic Bullet Looks payloads into the tables the plug-in uses.

Each `.ffx` that references `Looks` carries an `MBL2` blob: a flat chain of
chunks (`tag`, big-endian u32 length, body). The chunks that matter here are
`tool` — a four-character tool id followed by a flag word and a count, then that
many `f64` parameters — and `strn`, the chain's own strength.

This writes `src/looks-data.ts`:

  TOOL_NAMES  one entry per implemented tool, in the order below; the number a
              tool is stored as is its index here, so `TOOL_<NAME>` constants and
              the data can never drift apart.
  LOOK_NAMES  the label of each look.
  LOOK_OFF    where each look starts in LOOK_DATA.
  LOOK_DATA   all the chains, flat f32: a tool count, then per tool its index, a
              parameter count and that many parameters.

Numbers rather than text because the plug-in reads them on every render and
parsing tens of kilobytes of decimal text per frame is silly.

It also writes `tools/looks.json` — `look name -> "toolid:p,p;…"` — for the
`.ffx` converter, which has to recognise which look a preset carries.

Chains are de-duplicated by their tool text, so the table holds one entry per
distinct look, not one per preset. Trailing zero parameters are dropped: a
Colorista tool carries 228 slots and uses eleven of them.

    python3 tools/mklooks.py                     # from /tmp/opencode/looks/blobs.pkl
    python3 tools/mklooks.py --blobs F.pkl --out src/looks-data.ts
"""

import argparse
import collections
import json
import os
import pickle
import re
import struct

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
DEFAULT_BLOBS = '/tmp/opencode/looks/blobs.pkl'

# Every tool the port implements, in the order the data stores them. The
# plug-in declares a constant per entry from this same list.
TOOLS = [
    'expo', 'cont', 'logc', 'shad', 'shol', 'ashl', 'lift', 'blby', 'nbby',
    '2stp', '3stp', '3wcc', 'husa', 'satu', 'rhsl', 'csta', 'lgg2', 'lggn',
    '4way', 'mjo2', 'chab', 'pop2', 'popt', 'Clar', 'diff', 'odif', 'strk',
    'anam', 'haze', 'cmix', 'duto', 'fltr', 'grad', 'grex', 'lnsd', 'lenv',
    'vign', 'spex', 'ssfl', 'edgs', 'film', 'filn', 'filp', 'fgrn', 'reno',
    'tele', 'huey', 'crv2', 'curv', 'cmap', 'wmcl', 'shfl', 'flex',
]

# Patches dropped on purpose. `lutr` / `lutc` are LUT payloads (a name table and
# a 33^3 cube); the chain still renders without them, just without the creative
# LUT the look was built around.
DROPPED = {'lutr', 'lutc'}


def walk(d):
    """Yield (tag, body) for the chunk chain that follows the MBL2 header."""
    off = 8
    while off + 8 <= len(d):
        tag = d[off:off + 4]
        if not all(32 <= c < 127 for c in tag):
            break
        size = struct.unpack('>I', d[off + 4:off + 8])[0]
        if off + 8 + size > len(d):
            break
        yield tag, d[off + 8:off + 8 + size]
        off += 8 + size


def tools(d):
    """The chain's tool chunks as (id, [params])."""
    out = []
    for tag, body in walk(d):
        if tag != b'tool' or len(body) < 12:
            continue
        tid = body[:4].decode('latin1')
        n = struct.unpack('>I', body[8:12])[0]
        if n > 400 or 12 + 8 * n > len(body):
            continue
        vals = struct.unpack('>%dd' % n, body[12:12 + 8 * n])
        out.append((tid, [float(v) for v in vals]))
    return out


def trim(vals):
    """Drop the trailing parameters a tool never uses.

    Colorista declares 228 slots and a typical look fills the first forty; the
    rest never differ from the default, so carrying them would multiply the
    table size for nothing — a parameter keeps its index, so trimming only ever
    shortens the tail.
    """
    end = len(vals)
    while end > 0 and vals[end - 1] == 0.0:
        end -= 1
    return vals[:end]


def chain_text(items):
    parts = []
    for tid, vals in items:
        ps = ','.join('%.6g' % v for v in trim(vals))
        parts.append('%s:%s' % (tid, ps) if ps else tid)
    return ';'.join(parts)


def look_name(path, index, total):
    rel = path.split('/Presets/')[-1]
    stem = re.sub(r'\.ffx$', '', os.path.basename(rel))
    stem = re.sub(r'\s+', ' ', stem).strip()
    folder = os.path.dirname(rel)
    if folder:
        stem = '%s - %s' % (os.path.basename(folder), stem)
    if total > 1:
        stem = '%s %d' % (stem, index + 1)
    # The label goes into a JSON manifest and a popup list, so the characters
    # that would need escaping there are simply dropped.
    stem = ''.join(ch for ch in stem if ch not in '"\\|' and 32 <= ord(ch) < 127)
    return stem[:60].strip()


def json_str(s):
    out = ['"']
    for ch in s:
        if ch in '"\\':
            out.append('\\' + ch)
        elif ch < ' ' or ord(ch) > 126:
            out.append('\\u%04x' % ord(ch))
        else:
            out.append(ch)
    out.append('"')
    return ''.join(out)


def num(v):
    if v == int(v) and abs(v) < 1e9:
        return str(int(v))
    return '%.6g' % v


def main():
    ap = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    ap.add_argument('--blobs', default=DEFAULT_BLOBS)
    ap.add_argument('--out', default=os.path.join(ROOT, 'src', 'looks-data.ts'))
    ap.add_argument('--json', default=os.path.join(ROOT, 'tools', 'looks.json'))
    ap.add_argument('--engine', default=os.path.join(ROOT, 'tools', 'engine-extra.json'),
                    help='manifest for the template generator')
    ap.add_argument('--paths', default=os.path.join(ROOT, 'tools', 'looks-paths.json'),
                    help='preset path -> look label, for the .ffx converter')
    args = ap.parse_args()

    index = {t: i + 1 for i, t in enumerate(TOOLS)}

    blobs = pickle.load(open(args.blobs, 'rb'))
    byfile = collections.OrderedDict()
    for path, _prefix, body in blobs:
        byfile.setdefault(path, []).append(body)

    seen = {}
    rows = []
    path_labels = collections.OrderedDict()
    dropped = collections.Counter()
    for path, bodies in byfile.items():
        for i, body in enumerate(bodies):
            every = tools(body)
            items = [(t, trim(v)) for t, v in every if t in index]
            for t, _ in every:
                if t not in index and t not in DROPPED:
                    dropped[t] += 1
            if not items:
                continue
            text = chain_text(items)
            if text in seen:
                continue
            name = look_name(path, i, len(bodies))
            seen[text] = name
            rows.append((name, items, path, i))

    # Two looks can share a label and differ in chain, so labels are made unique.
    seen_name = collections.Counter()
    final = []
    by_text = {}
    for name, items, path, i in rows:
        seen_name[name] += 1
        if seen_name[name] > 1:
            name = '%s %d' % (name, seen_name[name])
        final.append((name, items))
        by_text[chain_text(items)] = name
    final.sort(key=lambda r: r[0].lower())

    for path, bodies in byfile.items():
        labels = []
        for body in bodies:
            every = tools(body)
            items = [(t, trim(v)) for t, v in every if t in index]
            label = by_text.get(chain_text(items)) if items else None
            if label and label not in labels:
                labels.append(label)
        if labels:
            path_labels[path] = labels

    names, offs, data = [], [], []
    for name, items in final:
        names.append(name)
        offs.append(len(data))
        data.append(float(len(items)))
        for tid, vals in items:
            data.append(float(index[tid]))
            data.append(float(len(vals)))
            data.extend(vals)

    body = []
    for i in range(0, len(data), 20):
        body.append('  ' + ','.join(num(v) for v in data[i:i + 20]) + ',')

    consts = '\n'.join('export const T_%s: i32 = %d;' % (t, index[t])
                       for t in TOOLS)
    tool_names = ',\n'.join('  ' + json_str(t) for t in TOOLS)

    src = (
        '// Generated by tools/mklooks.py from the decoded Magic Bullet Looks\n'
        '// payloads. Do not edit: re-run the generator instead.\n'
        '//\n'
        '// LOOK_DATA is flat: a tool count, then per tool its index into\n'
        '// TOOL_NAMES, a parameter count and that many parameters. OFF[i] is\n'
        '// where look i starts, NAMES[i] is its label.\n\n'
        + consts + '\n\n'
        'export const TOOL_NAMES: string[] = [\n' + tool_names + '\n];\n\n'
        'export const LOOK_NAMES: string[] = [\n'
        + ',\n'.join('  ' + json_str(n) for n in names) +
        '\n];\n\n'
        'export const LOOK_OFF: i32[] = [\n'
        + ','.join(str(o) for o in offs) +
        '\n];\n\n'
        'export const LOOK_DATA: f32[] = [\n'
        + '\n'.join(body) +
        '\n];\n'
    )
    open(args.out, 'w').write(src)

    as_json = collections.OrderedDict()
    for name, items in final:
        as_json[name] = chain_text(items)
    json.dump(as_json, open(args.json, 'w'), indent=0)

    # `ffx2ec.py` sees the preset as a file, not as a decoded chain, so it needs
    # the same path -> look mapping the labels above were built from.
    json.dump(path_labels, open(args.paths, 'w'), indent=0)

    print('%d looks -> %s (%d bytes, %d numbers)'
          % (len(final), args.out, len(src), len(data)))
    print('looks.json -> %s' % args.json)

    # The plug-in builds its popup list at run time from the same table, so the
    # manifest cannot be read back out of the TypeScript. It is written here
    # instead, in the form `mktemplate.py` accepts for effects with no source
    # manifest of their own.
    manifest = [{
        'api': 1,
        'id': 'org.effectcraft.reimpl.looks',
        'name': 'Looks',
        'category': 'Color',
        'version': '1.0.0',
        'author': 'EffectCraft reimplementation',
        'description': 'Magic Bullet Looks: the look chains the After Effects '
                       'preset collection carries, rebuilt as a tool chain.',
        'params': [
            {'id': 'look', 'name': 'Look', 'type': 'popup', 'default': 0,
             'options': names},
            {'id': 'strength', 'name': 'Strength', 'type': 'slider',
             'default': 100, 'min': 0, 'max': 100, 'decimals': 1},
        ],
    }]
    with open(args.engine, 'w') as fh:
        json.dump(manifest, fh, indent=1)
    print('manifest -> %s' % args.engine)
    if dropped:
        print('dropped tools: ' + ', '.join(
            '%s x%d' % (t, n) for t, n in dropped.most_common(12)))


if __name__ == '__main__':
    main()
