"""Apply every generated .ecpreset in EffectCraft and report what failed.

The converter can write a file that looks right and still be rejected at load
time, so a preset only counts as converted once EffectCraft has actually
applied it. Each preset gets its own layer in a shared composition, which keeps
the number of CLI sessions small without letting one failure hide the next.

Usage:
    python3 tools/verify-presets.py --presets /tmp/out --batch 25
"""

import argparse
import json
import os
import re
import subprocess
import sys

CLI = os.path.expanduser(
    '~/.local/share/flatpak/app/ai.storyteller.effectcraft/current/active/files/bin/'
    'effectcraft-cli')
CONFIG = os.path.expanduser('~/.var/app/ai.storyteller.effectcraft/config')
PLUGINS = os.path.join(CONFIG, 'effectcraft', 'Plug-ins')


def call(argv, timeout=900):
    env = dict(os.environ, XDG_CONFIG_HOME=CONFIG)
    try:
        r = subprocess.run(argv, capture_output=True, text=True, env=env,
                           timeout=timeout)
    except subprocess.TimeoutExpired:
        return '', 'timeout'
    return r.stdout + r.stderr, None


def run(cmds, timeout=900):
    argv = [CLI, 'run']
    for name, payload in cmds:
        argv += [name, json.dumps(payload)]
    return call(argv, timeout)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--presets', required=True)
    ap.add_argument('--batch', type=int, default=25,
                    help='presets applied per CLI session')
    args = ap.parse_args()

    rows = []
    for root, _, files in os.walk(args.presets):
        for f in sorted(files):
            if f.endswith('.ecpreset'):
                rows.append(os.path.join(root, f))
    rows.sort()
    if not rows:
        sys.exit('no presets under %s' % args.presets)

    failures = []
    applied_total = 0
    done = 0
    for start in range(0, len(rows), args.batch):
        chunk = rows[start:start + args.batch]
        cmds = [('effect.plugins.load', {'folder': PLUGINS}),
                ('comp.new', {'name': 'V', 'width': 320, 'height': 180,
                              'frameRate': 30, 'duration': 5})]
        for i, path in enumerate(chunk):
            name = 'L%d' % i
            cmds.append(('layer.newSolid', {'name': name, 'color': '#808080',
                                            'width': 320, 'height': 180}))
            cmds.append(('layer.select', {'layers': [name]}))
            cmds.append(('anim.applyPreset', {'path': path}))
        out, err = run(cmds)
        if err:
            for p in chunk:
                failures.append((p, 'session ' + err))
            continue
        # Effects are applied in order, so the applied counts line up with the
        # chunk. A zero or a missing entry means that preset did nothing.
        counts = [int(x) for x in re.findall(r'"applied":\s*(\d+)', out)]
        if len(counts) < len(chunk):
            for p in chunk[len(counts):]:
                failures.append((p, 'no result returned'))
        for path, n in zip(chunk, counts):
            if n <= 0:
                failures.append((path, 'applied 0'))
            else:
                applied_total += n
        done += len(chunk)
        print('%d/%d ok=%d failed=%d effects=%d'
              % (done, len(rows), done - len(failures), len(failures),
                 applied_total), flush=True)

    print('\npresets %d  applied-effects %d  failures %d'
          % (len(rows), applied_total, len(failures)))
    for path, why in failures[:40]:
        print('  FAIL %s  (%s)' % (os.path.relpath(path, args.presets), why))
    return 1 if failures else 0


if __name__ == '__main__':
    sys.exit(main())
