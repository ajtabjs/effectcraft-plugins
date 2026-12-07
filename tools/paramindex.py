"""Resolve FP("param_id") placeholders in an effect source to real float offsets.

Parameter floats are laid out in declaration order and a colour takes four of
them, a point two. Counting that by hand is where ports get silently wrong
values, so the source keeps the parameter *name* and this rewrites the offset.

    python3 tools/paramindex.py src/sapphire-filmdamage.ts
    python3 tools/paramindex.py --check src/*.ts

`--check` reports placeholders that no longer match the manifest without
writing anything.
"""

import argparse
import json
import re
import sys

DIMS = {'slider': 1, 'angle': 1, 'checkbox': 1, 'popup': 1,
        'point': 2, 'point3': 3, 'color': 4}
NO_SLOT = {'text', 'hidden'}

MANIFEST_RE = re.compile(r'const MANIFEST = `(.*?)`;', re.S)
CALL_RE = re.compile(r'fp\(params,\s*(\d+)\)')
PLACE_RE = re.compile(r'FP\("([A-Za-z0-9_]+)"\)')


def offsets(manifest):
    doc = json.loads(manifest)
    out = {}
    n = 0
    for p in doc['params']:
        dims = DIMS.get(p['type'])
        if dims is None:
            if p['type'] in NO_SLOT:
                continue
            raise SystemExit('unknown parameter type %r on %r'
                             % (p['type'], p['id']))
        out[p['id']] = n
        n += dims
    return out, n


def process(path, check):
    src = open(path).read()
    m = MANIFEST_RE.search(src)
    if not m:
        return 0, 0
    offs, total = offsets(m.group(1))
    bad = []
    seen = set()

    def repl(mm):
        pid = mm.group(1)
        if pid not in offs:
            bad.append(pid)
            return mm.group(0)
        seen.add(pid)
        return str(offs[pid])

    # Skip block and line comments: the file's own docstring explains the
    # placeholder syntax and must not be rewritten.
    parts = re.split(r'(/\*.*?\*/|//[^\n]*)', src, flags=re.S)
    for i in range(0, len(parts), 2):
        parts[i] = PLACE_RE.sub(repl, parts[i])
    new = ''.join(parts)
    unresolved = sorted(set(PLACE_RE.findall(new)))
    if bad:
        print('%s: unknown parameter(s) %s' % (path, ', '.join(sorted(set(bad)))))
    if unresolved:
        print('%s: unresolved placeholder(s) %s' % (path, ', '.join(unresolved)))
    changed = new != src
    if changed and not check:
        open(path, 'w').write(new)
    return (1 if changed else 0), total


def main():
    ap = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    ap.add_argument('files', nargs='+')
    ap.add_argument('--check', action='store_true')
    args = ap.parse_args()
    rewritten = 0
    for path in args.files:
        n, total = process(path, args.check)
        rewritten += n
        if n and args.check:
            print('%s needs rewriting (%d slot floats)' % (path, total))
    print('%d file(s) %s' % (rewritten, 'stale' if args.check else 'rewritten'))


if __name__ == '__main__':
    sys.exit(main())
