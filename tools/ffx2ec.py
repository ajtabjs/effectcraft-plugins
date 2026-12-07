"""Convert After Effects .ffx animation presets into EffectCraft .ecpreset files.

    python3 tools/ffx2ec.py --presets "<AE Presets folder>" --templates templates --out presets

How it works: each applied effect in an .ffx is one `sspc` block (see `ffxlib`).
The effect is identified by its `fnam` display name, which is matched against
EffectCraft's effect list to find the `ec.*` id. The widget layout — uids,
sliders, popup options, group nesting — is taken from a template preset that
EffectCraft itself saved (one per effect, in `templates/`), so no UI is invented
here. Only values, keyframes and expressions are lifted out of the .ffx.

Two conversions matter and both are lossy in the obvious direction:

  * Popups are 1-based in After Effects and 0-based in EffectCraft. They are
    matched by label, so a reordered or resized popup still lands correctly, and
    fall back to ``n - 1`` when the .ffx carries no label list.

  * Time is never stored in seconds. Keyframe times and the frame rate in `beso`
    are both frame << 10, so a key at 24.5 s in a 30 fps comp is 752640, not
    24.5. EffectCraft stores ticks (254016000000 per second).

Effects with no port in this repo are reported as unmapped rather than dropped
silently; a preset that contains only unmapped effects is not written.
"""

import argparse
import json
import os
import re
import struct
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from ffxlib import parse, tdb4_fields  # noqa: E402

TICKS = 254016000000  # EffectCraft keyframe ticks per second

# AE-only chrome: buttons, mocha hooks, preset loaders. EffectCraft has no
# equivalent control, so these are expected misses rather than lost settings.
IGNORED = {
    'loadpreset', 'savepreset', 'help', 'mocha', 'editmocha', 'maskfromlayer',
    'maskfrompath', 'blurmocha', 'mochaopacity', 'invertmocha', 'resizemocha',
    'resizerelx', 'resizerely', 'shiftmochax', 'shiftmochay', 'bypassmocha',
    'showmochaonly', 'combinemasks', 'maskuse', 'about', 'register',
    'buynow', 'activate', 'license', 'presets', 'options', 'reset',
}

# EC value kinds whose payload cannot be lifted from an .ffx numeric blob.
# The template keeps whatever EffectCraft itself saved for these.
OPAQUE = {'Layer', 'String'}

VALUE_DIMS = {'Scalar': 1, 'Bool': 1, 'Enum': 1, 'Vec2': 2, 'Vec3': 3, 'Color': 4}

# Parameter names that mean the same thing under different spellings.
ALIASES = {'colour': 'color', 'centerxy': 'center', 'position': 'center'}


# --------------------------------------------------------------------------- #
# RIFX helpers
# --------------------------------------------------------------------------- #

def children(node):
    if node.children is None:
        node.sub(b'__none__')
    return node.children


def is_list(node, form):
    return node.cid == b'LIST' and node.d[node.body:node.body + 4] == form


def doubles(payload):
    n = len(payload) // 8
    return list(struct.unpack('>%dd' % n, payload[:n * 8]))


def find_first(node, cid):
    if node.cid == cid:
        return node
    for c in children(node):
        hit = find_first(c, cid)
        if hit is not None:
            return hit
    return None


def comp_fps(root):
    """`beso` carries the composition frame rate as frame << 10."""
    beso = find_first(root, b'beso')
    if beso is None or beso.sz < 20:
        return 30.0
    raw = struct.unpack('>I', beso.payload[12:16])[0]
    fps = raw / 1024.0
    return fps if 1.0 <= fps <= 240.0 else 30.0


def ffx_instances(path):
    """[(display name, sspc node)] in document order, plus the comp fps."""
    _, root = parse(path)
    out = []

    def walk(node):
        for c in children(node):
            if is_list(c, b'sspc'):
                fn = c.first(b'fnam')
                out.append((fn.text if fn else None, c))
            walk(c)

    for r in root:
        walk(r)
    return out, comp_fps(root[0]) if root else 30.0


# --------------------------------------------------------------------------- #
# Parameter extraction
# --------------------------------------------------------------------------- #

def read_keys(li, fps):
    """Keyframe records: time = frame << 10, then `dims` big-endian f64 values."""
    lh, ld = li.first(b'lhd3'), li.first(b'ldat')
    if not lh or not ld:
        return []
    u = struct.unpack('>13I', lh.payload)
    count, stride, ndim = u[2], u[4], u[3]
    if not stride or not count or not 1 <= ndim <= 8 or stride < 8 + 8 * ndim:
        return []
    if len(ld.payload) < count * stride:
        return []
    keys = []
    for i in range(count):
        rec = ld.payload[i * stride:(i + 1) * stride]
        sec = (struct.unpack('>I', rec[:4])[0] / 1024.0) / fps
        if sec > 3600:
            return []
        keys.append((sec, doubles(rec[8:8 + 8 * ndim])))
    for a, b in zip(keys, keys[1:]):
        if b[0] <= a[0]:
            return []
    return keys


def param_defs(sspc):
    """parT: tdmn key -> (display name, popup labels)."""
    defs = {}
    for part in children(sspc):
        if not is_list(part, b'parT'):
            continue
        cur = None
        for c in children(part):
            if c.cid == b'tdmn':
                cur = c.text
                defs.setdefault(cur, [None, None])
            elif cur is None:
                continue
            elif c.cid == b'pard':
                # pard: 16 byte header, then the display name
                txt = c.payload[16:].split(b'\x00')[0]
                defs[cur][0] = txt.decode('utf-8', 'replace').lstrip('\t')
            elif c.cid == b'pdnm':
                txt = c.payload.split(b'\x00')[0].decode('utf-8', 'replace')
                if '|' in txt:
                    defs[cur][1] = txt.split('|')
    return defs


def param_nodes(sspc, fps):
    """Flatten the saved tdgp tree into ordered parameter records."""
    out = []
    defs = param_defs(sspc)

    def walk(node, group):
        nm = node.first(b'tdsn')
        here = group
        if is_list(node, b'tdgp') and nm is not None and nm.text:
            here = nm.text.strip()
        key = None
        for c in children(node):
            if c.cid == b'tdmn':
                key = c.text
                continue
            if is_list(c, b'tdbs'):
                tn = c.first(b'tdsn')
                rec = {'group': here, 'name': tn.text.strip() if tn else '',
                       'dims': 1, 'value': None, 'keys': [], 'expr': None,
                       'options': None}
                if key in defs:
                    if not rec['name'] and defs[key][0]:
                        rec['name'] = defs[key][0].strip()
                    rec['options'] = defs[key][1]
                b4 = c.first(b'tdb4')
                if b4:
                    f = tdb4_fields(b4.payload)
                    rec['dims'] = f['dims'] if f else 1
                cd = c.first(b'cdat')
                if cd:
                    d = doubles(cd.payload)
                    rec['value'] = d[:max(rec['dims'], 1)] or ([d[0]] if d else None)
                ex = c.first(b'expr')
                if ex:
                    rec['expr'] = ex.payload.rstrip(b'\x00').decode('utf-8', 'replace')
                for lc in children(c):
                    if is_list(lc, b'list'):
                        rec['keys'] = read_keys(lc, fps)
                        break
                out.append(rec)
            elif is_list(c, b'tdgp'):
                walk(c, here)
            else:
                walk(c, here)

    for g in children(sspc):
        if is_list(g, b'tdgp'):
            walk(g, None)
    return out


# --------------------------------------------------------------------------- #
# EffectCraft side
# --------------------------------------------------------------------------- #

def norm(s):
    return re.sub(r'[^a-z0-9]', '', (s or '').strip().lstrip('\t').lower())


def flat_params(nodes, out=None):
    out = [] if out is None else out
    for c in nodes:
        if c.get('node') == 'Group':
            flat_params(c.get('children', []), out)
        else:
            out.append(c)
    return out


def enum_value(val, leaf, param):
    """AE popups are 1-based; EffectCraft enums are 0-based indices."""
    n = int(round(val))
    ec_opts = (leaf.get('ui') or {}).get('options') or []
    ffx_opts = param.get('options') if param else None
    if ec_opts and ffx_opts and 1 <= n <= len(ffx_opts):
        label = norm(ffx_opts[n - 1])
        for i, o in enumerate(ec_opts):
            if norm(o) == label:
                return i
    return max(0, min(n - 1, len(ec_opts) - 1 if ec_opts else n - 1))


def value_json(vals, vtype, dims, leaf=None, param=None):
    if vtype == 'Bool':
        return {'t': 'Bool', 'v': bool(vals and vals[0] > 0.5)}
    if vtype == 'Enum':
        return {'t': 'Enum',
                'v': enum_value(vals[0], leaf or {}, param) if vals else 0}
    if vtype == 'Scalar':
        return {'t': 'Scalar', 'v': float(vals[0]) if vals else 0.0}
    v = [float(x) for x in (vals or [])[:dims]]
    v += [0.0] * (dims - len(v))
    return {'t': vtype, 'v': v}


def key_json(sec, vals, vtype, dims, leaf=None, param=None):
    k = {
        'auto_bezier': False, 'continuous': False,
        'in_ease': [], 'in_interp': 'Linear',
        'out_ease': [], 'out_interp': 'Linear',
        'roving': False, 'spatial_auto': True, 'spatial_continuous': False,
        'spatial_in': [0.0, 0.0, 0.0], 'spatial_out': [0.0, 0.0, 0.0],
        'time': int(round(sec * TICKS)),
        'value': value_json(vals, vtype, dims, leaf, param),
    }
    if vtype in ('Bool', 'Enum'):
        k['in_interp'] = k['out_interp'] = 'Hold'
    return k


def build_effect(template_effect, params):
    eff = json.loads(json.dumps(template_effect))
    index = {}
    for leaf in flat_params(eff['children']):
        index[norm(leaf.get('match'))] = leaf
        index.setdefault(norm(leaf.get('name')), leaf)

    hits = 0
    misses = 0
    for p in params:
        key = norm(p['name'])
        if not key:
            continue
        key = ALIASES.get(key, key)
        leaf = index.get(key)
        if leaf is None:
            if key not in IGNORED:
                misses += 1
            continue
        hits += 1
        vtype = leaf['value']['t']
        dims = VALUE_DIMS.get(vtype, 1)

        if p['expr']:
            leaf['expr'] = {'enabled': True, 'text': p['expr']}
            leaf['keys'] = []
        elif vtype in OPAQUE:
            continue                      # Layer / String: keep the template value
        elif len(p['keys']) > 1:
            leaf['keys'] = [key_json(k[0], k[1], vtype, dims, leaf, p)
                            for k in p['keys']]
            leaf['value'] = value_json(p['keys'][0][1], vtype, dims, leaf, p)
        elif p['value']:
            leaf['value'] = value_json(p['value'], vtype, dims, leaf, p)
    return eff, hits, misses


def walk_tree(node):
    yield node
    for c in node.get('children') or []:
        yield from walk_tree(c)


def renumber(effects):
    """Sequential uids in document order, so the tree reads top to bottom."""
    n = 1
    for e in effects:
        for node in walk_tree(e):
            node['uid'] = n
            n += 1


# --------------------------------------------------------------------------- #

def convert(path, root, name_map, templates, outdir):
    stem = os.path.splitext(os.path.basename(path))[0]
    insts, fps = ffx_instances(path)
    effects, skipped = [], []
    hits = misses = 0

    for fname, sspc in insts:
        name = (fname or '').strip()
        if not name:
            continue
        eid, tmpl = name_map.get(name), None
        if eid:
            tmpl = templates.get(eid)
        if not eid or not tmpl:
            skipped.append(name)
            continue
        params = param_nodes(sspc, fps)
        eff, h, m = build_effect(tmpl['effects'][0], params)
        hits += h
        misses += m
        effects.append(eff)

    if not effects:
        return None, skipped, 0, 0

    renumber(effects)
    doc = {
        'effectcraftAnimationPreset': 4,
        'effects': effects,
        'name': stem,
        'properties': [],
        'textAnimators': [],
    }
    rel = os.path.splitext(os.path.relpath(path, root))[0]
    out = os.path.join(outdir, rel + '.ecpreset')
    os.makedirs(os.path.dirname(out), exist_ok=True)
    json.dump(doc, open(out, 'w'), indent=1)
    return out, skipped, hits, misses


def main():
    here = os.path.dirname(os.path.abspath(__file__))
    ap = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    ap.add_argument('--presets', required=True,
                    help='After Effects Presets folder, searched recursively for .ffx')
    ap.add_argument('--templates', default=os.path.join(here, 'templates'),
                    help='folder of .ecpreset templates, one per EffectCraft effect, '
                         'saved by EffectCraft itself (default: tools/templates)')
    ap.add_argument('--effects', default=os.path.join(here, 'effects.json'),
                    help='JSON of display name -> ec.* effect id (default: tools/effects.json)')
    ap.add_argument('--out', required=True, help='output folder for .ecpreset files')
    args = ap.parse_args()

    effs = json.load(open(args.effects))
    if isinstance(effs, list):
        byname = {e['name']: e['id'] for e in effs}
    else:
        byname = effs
    # Templates are keyed by effect id, not file name: the file stem has
    # underscores where the display name has spaces.
    templates = {}
    for fn in os.listdir(args.templates):
        if not fn.endswith('.ecpreset'):
            continue
        doc = json.load(open(os.path.join(args.templates, fn)))
        templ = (doc.get('effects') or [{}])[0].get('kind') or {}
        eid = templ.get('effect')
        if eid:
            templates[eid] = doc

    rows = []
    for root, _, files in os.walk(args.presets):
        for f in sorted(files):
            if f.lower().endswith('.ffx'):
                rows.append(os.path.join(root, f))
    rows.sort()

    written = files = 0
    hits = misses = 0
    skipped = {}
    for f in rows:
        files += 1
        try:
            out, sk, h, m = convert(f, args.presets, byname, templates, args.out)
        except Exception as e:  # noqa: BLE001
            print('ERR', f, type(e).__name__, e)
            continue
        for s in sk:
            skipped[s] = skipped.get(s, 0) + 1
        if out:
            written += 1
            hits += h
            misses += m

    print('files %d written %d params applied %d unmatched %d'
          % (files, written, hits, misses))
    print('unmapped effect names: %d' % len(skipped))
    for k, v in sorted(skipped.items(), key=lambda x: -x[1])[:15]:
        print('  %5d %r' % (v, k))


if __name__ == '__main__':
    main()
