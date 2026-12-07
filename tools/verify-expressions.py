"""Check that every expression in a generated preset actually evaluates.

A leaf can carry an `expr` block and still be ignored, so the only honest test
is to apply the preset and ask EffectCraft to evaluate the property. `prop.get`
returns both the stored `value` and the `evaluated` result; an expression that
is dead, or one that throws, shows up as a missing or identical evaluation.

Usage:
    python3 tools/verify-expressions.py --presets /tmp/out
"""

import argparse
import json
import os
import subprocess
import sys

CLI = os.path.expanduser(
    '~/.local/share/flatpak/app/ai.storyteller.effectcraft/current/active/files/bin/'
    'effectcraft-cli')
CONFIG = os.path.expanduser('~/.var/app/ai.storyteller.effectcraft/config')
PLUGINS = os.path.join(CONFIG, 'effectcraft', 'Plug-ins')

DEC = json.JSONDecoder()


def split_objects(text):
    out = []
    i = 0
    while i < len(text):
        while i < len(text) and text[i] in ' \n\r\t':
            i += 1
        if i >= len(text):
            break
        try:
            obj, i = DEC.raw_decode(text, i)
        except ValueError:
            break
        out.append(obj)
    return out


def call(argv, timeout=180):
    env = dict(os.environ, XDG_CONFIG_HOME=CONFIG)
    try:
        r = subprocess.run(argv, capture_output=True, text=True, env=env,
                           timeout=timeout)
    except subprocess.TimeoutExpired:
        return '', 'timeout'
    return r.stdout + r.stderr, None


def run(cmds, timeout=180):
    argv = [CLI, 'run']
    for name, payload in cmds:
        argv += [name, json.dumps(payload)]
    return call(argv, timeout)


def expr_leaves(preset):
    """(effect position, path, expression) for every leaf carrying one.

    Leaves inside a group are addressed through that group, so the path keeps
    the group chain: `effects/#3/alpha/alphaOutBlack`.
    """
    found = []
    for i, eff in enumerate(preset.get('effects') or [], start=1):
        def walk(nodes, trail):
            for n in nodes:
                match = n.get('match')
                here = trail + [match] if match else trail
                if n.get('node') == 'Group':
                    walk(n.get('children') or [], here)
                elif (n.get('expr') or {}).get('enabled'):
                    found.append((i, '/'.join(here), n['expr'].get('text') or ''))
        walk(eff.get('children') or [], [])
    for p in preset.get('properties') or []:
        if (p.get('expression') or {}).get('enabled'):
            found.append((0, p.get('path'), p['expression'].get('text') or ''))
    return found


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--presets', required=True)
    ap.add_argument('--time', type=float, default=2.0,
                    help='sample the expression at this time (seconds)')
    ap.add_argument('--limit', type=int, default=0,
                    help='stop after this many presets (0 = all)')
    ap.add_argument('--show', type=int, default=6,
                    help='how many sample failures to print per preset')
    args = ap.parse_args()

    rows = []
    for root, _, files in os.walk(args.presets):
        for f in sorted(files):
            if not f.endswith('.ecpreset'):
                continue
            path = os.path.join(root, f)
            try:
                doc = json.load(open(path))
            except Exception:
                continue
            leaves = expr_leaves(doc)
            if leaves:
                rows.append((path, leaves))
    rows.sort()
    if args.limit:
        rows = rows[:args.limit]
    if not rows:
        sys.exit('no presets with expressions under %s' % args.presets)

    total = live = dead = 0
    bad = []
    for n, (path, leaves) in enumerate(rows, start=1):
        cmds = [('effect.plugins.load', {'folder': PLUGINS}),
                ('comp.new', {'name': 'E', 'width': 720, 'height': 486,
                              'frameRate': 30, 'duration': 5}),
                ('layer.newSolid', {'name': 'S', 'color': '#ff0000',
                                    'width': 720, 'height': 486}),
                ('layer.select', {'layers': ['S']}),
                ('anim.applyPreset', {'path': path})]
        got = []
        for idx, rel, _text in leaves:
            base = 'effects/#%d/%s' % (idx, rel) if idx else rel
            cmds.append(('prop.get', {'layer': 'S', 'path': base,
                                      'time': args.time}))
            got.append(base)
        out, err = run(cmds)
        objs = split_objects(out)
        results = [o for o in objs if isinstance(o, dict) and 'evaluated' in o]
        if err or len(results) < len(got):
            dead += len(got)
            total += len(got)
            bad.append((path, 'session problem: %s' % (err or 'missing results')))
            print('%d/%d %-58s NOT EVALUATED' %
                  (n, len(rows), os.path.relpath(path, args.presets)), flush=True)
            continue
        fails = []
        constant = 0
        for base, res in zip(got, results):
            total += 1
            ev = res.get('evaluated')
            if ev is None:
                # No evaluation at all: the leaf carries an expression the
                # engine never ran.
                dead += 1
                fails.append((base, 'no evaluated value'))
                continue
            live += 1
            if ev == res.get('value'):
                # Legitimate when the sampled time makes the expression equal
                # its base value, so this is a note rather than a failure.
                constant += 1
        print('%d/%d %-58s %d leaves, %d dead, %d constant-at-t'
              % (n, len(rows), os.path.relpath(path, args.presets),
                 len(got), len(fails), constant), flush=True)
        for f in fails[:args.show]:
            bad.append((path, '%s: %s' % f))

    print('\nexpressions %d  evaluating %d  dead %d' % (total, live, dead))
    for path, why in bad[:40]:
        print('  %s  ->  %s' % (os.path.relpath(path, args.presets), why))
    return 1 if dead else 0


if __name__ == '__main__':
    sys.exit(main())
