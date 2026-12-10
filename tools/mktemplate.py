"""Build EffectCraft .ecpreset templates from the plug-in manifests.

A template is only the *shape* of an effect: the leaf list, each leaf's ui block
and a default value. EffectCraft's own saved templates and the manifests in
`src/*.ts` describe the same thing, so the manifest can stand in for a template
saved by hand. This matters because the .ffx converter refuses an effect with no
template, and saving 57 of them by hand through the GUI is slow and easy to get
wrong.

Only the manifest is trusted here. The `ui` block of a leaf is derived from the
parameter's declared type, range and decimals; that is exactly what EffectCraft
shows, because the manifest is what it builds the control from in the first
place.

    python3 tools/mktemplate.py engine.json out_folder src/*.ts
    python3 tools/mktemplate.py --all out_folder

With no file list it reads every `src/*.ts` that declares a MANIFEST.
"""

import argparse
import glob
import json
import os
import re
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
SRC = os.path.join(os.path.dirname(HERE), 'src')

# Manifest type -> (value type, dims, ui kind)
KINDS = {
    'slider': ('Scalar', 1, 'Slider'),
    'angle': ('Scalar', 1, 'Angle'),
    'checkbox': ('Bool', 1, 'Checkbox'),
    'popup': ('Enum', 1, 'Popup'),
    'point': ('Vec2', 2, 'Point'),
    'point3': ('Vec3', 3, 'Point3'),
    'color': ('Color', 4, 'Color'),
    # Not usable from a WebAssembly module, but a manifest may still list them.
    'text': ('String', 1, 'Text'),
    'hidden': ('String', 1, 'Hidden'),
    'layer': ('Layer', 1, 'Layer'),
}


def manifests(paths):
    """[manifest dict] for every MANIFEST template literal in the given files."""
    out = []
    for p in paths:
        src = open(p, encoding='utf-8').read()
        for m in re.finditer(r'const MANIFEST = `(.*?)`;', src, re.S):
            try:
                out.append((p, json.loads(m.group(1))))
            except ValueError as e:
                print('%s: manifest is not valid JSON (%s)' % (p, e), file=sys.stderr)
    return out


def ui_for(p):
    t = p.get('type')
    kind = KINDS.get(t)
    if kind is None:
        kind = KINDS['slider']
    if t == 'slider':
        lo = float(p.get('min', 0.0))
        hi = float(p.get('max', 1.0))
        ui = {
            'kind': 'Slider',
            'min': lo,
            'max': hi,
            'decimals': int(p.get('decimals', 2)),
            'slider_min': float(p.get('sliderMin', lo)),
            'slider_max': float(p.get('sliderMax', hi)),
        }
        if p.get('integer'):
            ui['decimals'] = 0
        return ui
    if t == 'angle':
        return {'kind': 'Angle'}
    if t == 'checkbox':
        return {'kind': 'Checkbox'}
    if t == 'popup':
        return {'kind': 'Popup', 'options': list(p.get('options') or [])}
    if t == 'color':
        return {'kind': 'Color'}
    if t == 'point':
        return {'kind': 'Point'}
    if t == 'point3':
        return {'kind': 'Point3'}
    return {'kind': kind[2]}


def value_for(p):
    t = p.get('type')
    vtype, dims, _ = KINDS.get(t, KINDS['slider'])
    d = p.get('default')
    if t == 'popup':
        v = int(d or 0)
    elif t == 'checkbox':
        v = bool(d)
    elif t == 'color':
        v = [float(x) for x in (d or [1.0, 1.0, 1.0, 1.0])][:4]
        while len(v) < 4:
            v.append(1.0)
    elif t == 'point':
        v = [float(x) for x in (d or [0.5, 0.5])][:2]
        while len(v) < 2:
            v.append(0.5)
    elif t == 'point3':
        v = [float(x) for x in (d or [0.5, 0.5, 0.0])][:3]
        while len(v) < 3:
            v.append(0.0)
    elif t in ('text', 'hidden'):
        v = str(d or '')
    elif t == 'layer':
        v = int(d if d is not None else -1)
    else:
        v = float(d or 0.0)
    return {'t': vtype, 'v': v}


# A leaf's flags describe how EffectCraft should treat the property. Static and
# spatial matter for the UI; a popup and a checkbox are hold-only, which is what
# EffectCraft itself writes.
def leaf_for(p, uid):
    t = p.get('type')
    vtype, dims, _ = KINDS.get(t, KINDS['slider'])
    return {
        'hold_only': t in ('popup', 'checkbox', 'hidden', 'text', 'layer'),
        'match': p.get('id'),
        'name': p.get('name') or p.get('id'),
        'node': 'Prop',
        'shown_dims': 0,
        'spatial': False,
        'static_only': bool(p.get('static')),
        'three_d_only': False,
        'two_d_only': False,
        'ui': ui_for(p),
        'uid': uid,
        'value': value_for(p),
    }


def template_for(man, name=None):
    uid = 900
    leaves = []
    for p in man.get('params') or []:
        leaves.append(leaf_for(p, uid))
        uid += 1
    eff = {
        'children': leaves,
        'enabled': True,
        'kind': {'effect': man['id'], 'kind': 'Effect'},
        'match': man['id'],
        'name': man.get('name') or man['id'],
        'uid': 1,
    }
    return {
        'effectcraftAnimationPreset': 4,
        'effects': [eff],
        'name': name or re.sub(r'[^A-Za-z0-9]+', '_', man.get('name') or man['id']).strip('_'),
        'properties': [],
        'textAnimators': [],
    }


def main():
    ap = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    ap.add_argument('files', nargs='*',
                    help='plug-in sources, or a JSON engine manifest ({name, params})')
    ap.add_argument('--out', required=True, help='folder to write .ecpreset files into')
    ap.add_argument('--all', action='store_true',
                    help='every src/*.ts, plus tools/engine-extra.json if present')
    args = ap.parse_args()

    paths = args.files
    if args.all or not paths:
        paths = sorted(glob.glob(os.path.join(SRC, '*.ts')))

    found = []
    for p, man in manifests(paths):
        found.append((p, man))
    extra = os.path.join(HERE, 'engine-extra.json')
    if (args.all or not args.files) and os.path.exists(extra):
        for man in json.load(open(extra)):
            found.append((extra, man))

    os.makedirs(args.out, exist_ok=True)
    seen = set()
    used = set()
    written = 0
    for src, man in found:
        if not man.get('id') or not man.get('params'):
            continue
        if man['id'] in seen:
            print('%s: duplicate id %s' % (os.path.basename(src), man['id']))
            continue
        seen.add(man['id'])
        doc = template_for(man)
        # Two effects may share a display name ("BCC Directional Blur" and
        # "BCC+Directional Blur" both slugify the same way), and the converter
        # keys templates by effect id, not filename — so a clash only needs a
        # disambiguating suffix, not a rename.
        stem = doc['name']
        out = os.path.join(args.out, stem + '.ecpreset')
        if out in used:
            stem = stem + '_' + man['id'].rsplit('.', 1)[-1].replace('-', '_')
            out = os.path.join(args.out, stem + '.ecpreset')
        used.add(out)
        json.dump(doc, open(out, 'w'), indent=1)
        written += 1
        print('%-42s %-4d params  %s' % (man['id'], len(man['params']), os.path.basename(out)))
    print('written %d templates' % written)


if __name__ == '__main__':
    main()
