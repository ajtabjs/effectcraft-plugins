"""Build tools/port-queue.json from a converter run, a saved report, or Looks.

`ffx2ec.py` ends a run with the effects it could not map, ranked by how many
presets reference them. That list is the porting backlog; this turns it into
rows so a run can be picked up, marked and resumed instead of re-deciding
priorities each time.

    python3 tools/queue.py --presets "/path/to/AE Presets"
    python3 tools/queue.py --report /tmp/opencode/ffx2ec.log
    python3 tools/queue.py --looks

`--looks` diffs the TOOLS list in `mklooks.py` against the dispatch tables in
`src/looks-grade.ts` and `src/looks-spatial.ts`. Tools listed in `DROPPED` are
left out: those are deliberately unimplemented.

`--merge` keeps the `status` of rows that are already in the output file, so
regenerating the ranking does not discard progress.
"""

import argparse
import ast
import json
import os
import re
import subprocess
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
DEFAULT_OUT = os.path.join(HERE, 'port-queue.json')

NEED_RE = re.compile(r'^\s*need a port:\s*(\d+)', re.M)
ROW_RE = re.compile(r'^\s+(\d+)\s+(".*"|\'.*\')\s*$')
TOOLS_RE = re.compile(r'^TOOLS\s*=\s*\[(.*?)\]', re.S | re.M)
DROPPED_RE = re.compile(r'^DROPPED\s*=\s*\{(.*?)\}', re.S | re.M)
CODE_RE = re.compile(r'code == T_(\w+)')


def slug(name):
    return re.sub(r'[^a-z0-9]+', '-', name.lower()).strip('-')


def backlog(text):
    """Rows from the converter's "need a port" block, in report order."""
    m = NEED_RE.search(text)
    if not m:
        return []
    rows = []
    for line in text[m.end():].splitlines():
        hit = ROW_RE.match(line)
        if not hit:
            if rows:
                break
            continue
        rows.append((int(hit.group(1)), ast.literal_eval(hit.group(2))))
    return rows


def run_converter(presets, effects):
    out = tempfile.mkdtemp(prefix='ffx2ec-')
    cmd = [sys.executable, os.path.join(HERE, 'ffx2ec.py'),
           '--presets', presets, '--out', out, '--effects', effects]
    proc = subprocess.run(cmd, capture_output=True, text=True)
    sys.stderr.write(proc.stderr)
    return proc.stdout


def looks_tasks():
    """Tools that have no handler and are not dropped on purpose."""
    src = open(os.path.join(HERE, 'mklooks.py')).read()
    tools = ast.literal_eval('[' + TOOLS_RE.search(src).group(1) + ']')
    dropped = set(ast.literal_eval('{' + DROPPED_RE.search(src).group(1) + '}'))
    handled = set()
    for name in ('looks-grade.ts', 'looks-spatial.ts'):
        handled |= set(CODE_RE.findall(open(os.path.join(ROOT, 'src', name)).read()))
    return [t for t in tools if t not in handled and t not in dropped]


def main():
    ap = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    ap.add_argument('--presets', help='After Effects Presets folder; runs the converter')
    ap.add_argument('--report', help='saved converter output to read instead')
    ap.add_argument('--looks', action='store_true', help='also list unhandled Looks tools')
    ap.add_argument('--effects', default=os.path.join(HERE, 'effects.json'))
    ap.add_argument('--out', default=DEFAULT_OUT)
    ap.add_argument('--merge', action='store_true',
                    help='keep the status of rows already in --out')
    args = ap.parse_args()

    if not (args.presets or args.report or args.looks):
        sys.exit('pass --presets, --report or --looks')

    text = ''
    if args.report:
        text = open(args.report).read()
    elif args.presets:
        text = run_converter(args.presets, args.effects)

    by_name = {}
    if os.path.exists(args.effects):
        effs = json.load(open(args.effects))
        by_name = {e['name']: e['id'] for e in effs} if isinstance(effs, list) else effs

    old = {}
    if args.merge and os.path.exists(args.out):
        for row in json.load(open(args.out)).get('tasks', []):
            old[row.get('name') or row.get('tool')] = row

    tasks = []
    for count, name in backlog(text):
        eid = by_name.get(name) or 'org.effectcraft.reimpl.' + slug(name)
        row = {'name': name, 'presets': count, 'id': eid, 'status': 'todo'}
        prev = old.get(name)
        if prev:
            row['status'] = prev.get('status', 'todo')
        tasks.append(row)
    tasks.sort(key=lambda r: (-r['presets'], r['name'].lower()))

    if args.looks:
        for tool in looks_tasks():
            row = {'tool': tool, 'kind': 'looks', 'status': 'todo'}
            prev = old.get(tool)
            if prev:
                row['status'] = prev.get('status', 'todo')
            tasks.append(row)

    doc = {'generated_by': 'tools/queue.py', 'tasks': tasks}
    with open(args.out, 'w') as fh:
        json.dump(doc, fh, indent=1)
        fh.write('\n')

    effects = sum(1 for t in tasks if t.get('kind') != 'looks')
    looks = len(tasks) - effects
    print('%d effect row(s), %d Looks row(s) -> %s'
          % (effects, looks, os.path.relpath(args.out, ROOT)))


if __name__ == '__main__':
    main()
