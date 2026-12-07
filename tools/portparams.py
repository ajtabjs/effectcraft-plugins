"""Show the parameters of an effect that actually need implementing.

AE's Sapphire/BCC plug-ins carry mocha hooks, preset buttons and other chrome
that maps to nothing in EffectCraft. Every port so far skipped them and they are
listed in `IGNORED` in ffx2ec.py, so the same filter is applied here: what is
left is the render-relevant surface.

    python3 tools/portparams.py S_MathOps S_Rays
    python3 tools/portparams.py --all > /tmp/portparams.txt
"""

import argparse
import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from ffx2ec import IGNORED, norm  # noqa: E402

DB = '/tmp/opencode/portparams.json'


def show(name, params):
    print('== %s  (%d params)' % (name, len(params)))
    for pname, info in params.items():
        if norm(pname) in IGNORED:
            continue
        opts = info.get('options')
        val = info.get('val')
        extra = ''
        if opts:
            extra = ' opts=%s' % (opts,)
        elif val is not None:
            v = [round(x, 4) for x in val]
            while v and v[-1] == 0.0:
                v.pop()
            extra = ' default=%s' % (v,)
        print('  %-28s %-9s%s' % (pname, info['kind'], extra))
    print()


def main():
    ap = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    ap.add_argument('names', nargs='*')
    ap.add_argument('--all', action='store_true')
    ap.add_argument('--sorted', action='store_true',
                    help='list every effect by instance count instead')
    args = ap.parse_args()

    db = json.load(open(DB))
    if args.all:
        for k in db:
            show(k, db[k])
        return
    if args.sorted:
        for k, v in sorted(db.items(), key=lambda x: -len(x[1])):
            print('%-32s %d' % (k, len(v)))
        return
    for n in args.names:
        if n not in db:
            print('no data for %s' % n, file=sys.stderr)
            continue
        show(n, db[n])


if __name__ == '__main__':
    main()
