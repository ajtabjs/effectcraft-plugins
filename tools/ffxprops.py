"""Property-level half of the .ffx -> .ecpreset converter.

An .ffx is not only a list of applied effects. Its `besc` block also carries a
property tree: a run of `tdsp` path records ("ADBE Transform Group / ADBE
Scale") each followed by the value that belongs to it. About a third of the
stock library is *only* that — text animator stacks, zoom keyframe ramps,
ghost-effect opacity fades — so an effect-only converter drops them.

Two shapes appear inside `besc`, both handled below:

  * value blocks in document order, paired FIFO with the non-sentinel `tdsp`
    paths. Measured across all 1196 files: 6 mismatches, every one a truncated
    file that does not parse at all.
  * `tdgp` groups whose children carry their own `tdmn` key before each value;
    they nest (a text animator is four groups deep) and the key chain is what
    names the leaf.

The mapping tables are the whole point. The same numeric blob is pixels in one
property and a 0..1 fraction in another, and only the AE property identity says
which — so every unit below was read off real preset values, not guessed:

  * layer Transform position/anchor are fractions of the frame (0.5, 0.31)
  * layer Transform scale and opacity are fractions, 1.0 = 100% (0.5, 1.37)
  * text animator position/anchor are already pixels (130, -360)
  * text animator scale is percent (1000 = 1000%)
  * selection start/end/offset are percent (8, 50, 100)
  * colours are 0..255 (255, 0, 77)
  * popups are 1-based
"""

import json
import struct

TICKS = 254016000000

# --------------------------------------------------------------------------- #
# AE property -> (EffectCraft path, reader)
#
# Readers: 'scalar' pass through, 'pct' 0..1 -> 0..100, 'frame' fraction of the
# frame -> pixels, 'px' pixels as-is, 'deg' degrees, 'color' 0..255 -> 0..1,
# 'bool' >0.5, 'enum' 1-based -> 0-based, 'vec2'/'vec3' packed components.
# --------------------------------------------------------------------------- #

LAYER = {
    'ADBE Anchor Point': ('transform/anchor', 'frame', 3),
    'ADBE Position': ('transform/position', 'frame', 3),
    'ADBE Scale': ('transform/scale', 'pct', 3),
    'ADBE Orientation': ('transform/orientation', 'scalar', 3),
    'ADBE Rotate Z': ('transform/rotation', 'deg', 1),
    'ADBE Rotate X': ('transform/rotationX', 'deg', 1),
    'ADBE Rotate Y': ('transform/rotationY', 'deg', 1),
    'ADBE Opacity': ('transform/opacity', 'pct', 1),
}

# `ADBE Text Document` is the layer's Source Text, not a text option group. Its
# value is a whole text-document structure and the .ffx stores only a handle
# plus, sometimes, an expression; the document itself comes from this default,
# which is what EffectCraft itself writes for a fresh text layer.
SOURCE_TEXT = ('text/sourceText', 'source', 1)

TEXT_DOCUMENT = {
    'all_caps': False, 'apply_fill': True, 'apply_stroke': False,
    'baseline': 'Normal', 'baseline_shift': 0.0, 'box_pos': [0.0, 0.0],
    'box_size': None, 'composer': 'EveryLine', 'direction': 'Ltr',
    'faux_bold': False, 'faux_italic': False, 'fill': [1.0, 1.0, 1.0, 1.0],
    'font': 'Inter', 'h_scale': 100.0, 'hanging_punctuation': False,
    'indent_first': 0.0, 'indent_left': 0.0, 'indent_right': 0.0,
    'justify': 'Center', 'kerning': 'Metrics', 'leading': None,
    'ligatures': True, 'line_join': 'Miter', 'size': 72.0,
    'small_caps': False, 'space_after': 0.0, 'space_before': 0.0,
    'stroke': [0.0, 0.0, 0.0, 1.0], 'stroke_over_fill': True,
    'stroke_width': 0.0, 'style': 'Regular', 'tate_chu_yoko': False,
    'text': 'Text', 'tracking': 0.0, 'tsume': 0.0, 'v_scale': 100.0,
    'vertical': False, 'vertical_roman_upright': False,
}

TEXT_OPTS = {
    'ADBE Text Anchor Point Align': ('text/moreOptions/groupingAlignment', 'vec2', 2),
    'ADBE Text Anchor Point Option': ('text/moreOptions/anchorGrouping', 'enum', 1),
    'ADBE Text Reverse Path': ('text/pathOptions/reversePath', 'bool', 1),
    'ADBE Text Perpendicular To Path': ('text/pathOptions/perpendicular', 'bool', 1),
    'ADBE Text Force Align Path': ('text/pathOptions/forceAlignment', 'bool', 1),
    'ADBE Text First Margin': ('text/pathOptions/firstMargin', 'scalar', 1),
    'ADBE Text Last Margin': ('text/pathOptions/lastMargin', 'scalar', 1),
}

# Text animator: selector side, then animator property side, matching the order
# EffectCraft exposes in its own animator UI.
RANGE_SEL = {
    'ADBE Text Percent Start': ('start', 'scalar', 1),
    'ADBE Text Percent End': ('end', 'scalar', 1),
    'ADBE Text Percent Offset': ('offset', 'scalar', 1),
    'ADBE Text Range Units': ('advanced/units', 'enum', 1),
    'ADBE Text Range Type2': ('advanced/basedOn', 'enum', 1),
    'ADBE Text Selector Mode': ('advanced/mode', 'enum', 1),
    'ADBE Text Selector Max Amount': ('advanced/amount', 'scalar', 1),
    'ADBE Text Range Shape': ('advanced/shape', 'enum', 1),
    'ADBE Text Selector Smoothness': ('advanced/smoothness', 'scalar', 1),
    'ADBE Text Levels Max Ease': ('advanced/easeHigh', 'scalar', 1),
    'ADBE Text Levels Min Ease': ('advanced/easeLow', 'scalar', 1),
    'ADBE Text Randomize Order': ('advanced/randomize', 'bool', 1),
    'ADBE Text Random Seed': ('advanced/randomSeed', 'scalar', 1),
}

INDEX_SEL = {
    'ADBE Text Index Start': ('start', 'scalar', 1),
    'ADBE Text Index End': ('end', 'scalar', 1),
    'ADBE Text Index Offset': ('offset', 'scalar', 1),
}

WIGGLY_SEL = {
    'ADBE Text Selector Mode': ('mode', 'enum', 1),
    'ADBE Text Wiggly Max Amount': ('maxAmount', 'scalar', 1),
    'ADBE Text Wiggly Min Amount': ('minAmount', 'scalar', 1),
    'ADBE Text Range Type2': ('basedOn', 'enum', 1),
    'ADBE Text Temporal Freq': ('wigglesPerSecond', 'scalar', 1),
    'ADBE Text Character Correlation': ('correlation', 'scalar', 1),
    'ADBE Text Temporal Phase': ('temporalPhase', 'deg', 1),
    'ADBE Text Spatial Phase': ('spatialPhase', 'deg', 1),
    'ADBE Text Wiggly Lock Dim': ('lockDimensions', 'bool', 1),
    'ADBE Text Wiggly Random Seed': ('randomSeed', 'scalar', 1),
}

ANIM_PROPS = {
    'ADBE Text Anchor Point 3D': ('anchor', 'px', 3),
    'ADBE Text Anchor Point': ('anchor', 'px', 2),
    'ADBE Text Position 3D': ('position', 'px', 3),
    'ADBE Text Position': ('position', 'px', 2),
    'ADBE Text Scale 3D': ('scale', 'scalar', 3),
    'ADBE Text Scale': ('scale', 'scalar', 2),
    'ADBE Text Skew': ('skew', 'scalar', 1),
    'ADBE Text Skew Axis': ('skewAxis', 'deg', 1),
    'ADBE Text Rotation': ('rotation', 'deg', 1),
    'ADBE Text Opacity': ('opacity', 'scalar', 1),
    'ADBE Text Fill Opacity': ('fillOpacity', 'scalar', 1),
    'ADBE Text Stroke Opacity': ('strokeOpacity', 'scalar', 1),
    'ADBE Text Fill Color': ('fillColor', 'color', 4),
    'ADBE Text Stroke Color': ('strokeColor', 'color', 4),
    'ADBE Text Fill Hue': ('fillHue', 'deg', 1),
    'ADBE Text Stroke Hue': ('strokeHue', 'deg', 1),
    'ADBE Text Fill Saturation': ('fillSaturation', 'scalar', 1),
    'ADBE Text Stroke Saturation': ('strokeSaturation', 'scalar', 1),
    'ADBE Text Fill Brightness': ('fillBrightness', 'scalar', 1),
    'ADBE Text Stroke Brightness': ('strokeBrightness', 'scalar', 1),
    'ADBE Text Stroke Width': ('strokeWidth', 'scalar', 1),
    'ADBE Text Line Anchor': ('lineAnchor', 'scalar', 1),
    'ADBE Text Track Type': ('trackingType', 'enum', 1),
    'ADBE Text Tracking Amount': ('tracking', 'scalar', 1),
    'ADBE Text Character Range': ('characterRange', 'enum', 1),
    'ADBE Text Character Replace': ('characterValue', 'scalar', 1),
    'ADBE Text Character Alignment': ('characterAlignment', 'enum', 1),
    'ADBE Text Character Offset': ('characterOffset', 'scalar', 1),
    'ADBE Text Line Spacing': ('lineSpacing', 'vec2', 2),
    'ADBE Text Blur': ('blur', 'vec2', 2),
}

# AE appends " 3D" to properties whose value width is 3; the animator keeps the
# tree path but the vector width decides the EffectCraft value type.
SCALAR_T = 'Scalar'
WIDTH_T = {1: 'Scalar', 2: 'Vec2', 3: 'Vec3', 4: 'Color'}


# --------------------------------------------------------------------------- #
# RIFX traversal
# --------------------------------------------------------------------------- #

def kids(node):
    if node.children is None:
        node.sub(b'__none__')
    return node.children


def is_list(node, form):
    return node.cid == b'LIST' and node.d[node.body:node.body + 4] == form


def find_list(node, form):
    for c in kids(node):
        if is_list(c, form):
            return c
        got = find_list(c, form)
        if got is not None:
            return got
    return None


def besc_block(root):
    for r in root:
        got = find_list(r, b'besc')
        if got is not None:
            return got
    return None


def tds_path(node):
    """The `tdmn` segments of a `tdsp` path record."""
    segs = []
    for x in kids(node):
        if is_list(x, b'tdsi'):
            m = x.first(b'tdmn')
            if m is not None and m.text:
                segs.append(m.text)
    return segs


def tds_slots(node):
    """`(name, tdix)` per segment — tdix is the animator/selector slot index."""
    out = []
    for x in kids(node):
        if is_list(x, b'tdsi'):
            m = x.first(b'tdmn')
            ix = x.first(b'tdix')
            v = None
            if ix is not None and len(ix.payload) == 4:
                v = struct.unpack('>i', ix.payload)[0]
            out.append((m.text if m is not None and m.text else None, v))
    return out


def tdsn_text(node):
    if node is None:
        return ''
    t = node.first(b'tdsn')
    return (t.text or '').strip() if t is not None else ''


def read_keys(li, fps, width=1):
    """Keyframe records: time = frame << 10, then `width` big-endian f64s.

    The last record is written without trailing padding, so the length check
    asks only for the fields that record needs.
    """
    lh, ld = li.first(b'lhd3'), li.first(b'ldat')
    if lh is None or ld is None:
        return []
    u = struct.unpack('>13I', lh.payload)
    count, stride = u[2], u[4]
    if not stride or not count or count > 100000:
        return []
    width = max(1, min(width, (stride - 8) // 8))
    if len(ld.payload) < (count - 1) * stride + 8 + 8 * width:
        return []
    keys = []
    for i in range(count):
        rec = ld.payload[i * stride:(i + 1) * stride]
        sec = (struct.unpack('>I', rec[:4])[0] / 1024.0) / fps
        if sec > 86400:
            return []
        n = min(width, (len(rec) - 8) // 8)
        vals = list(struct.unpack('>%dd' % n, rec[8:8 + 8 * n])) if n else []
        keys.append((sec, vals))
    return keys


def read_leaf(node, fps, width=3):
    """(static values, keyframes, expression) for one `tdbs` record."""
    cd = node.first(b'cdat')
    vals = None
    if cd is not None:
        n = len(cd.payload) // 8
        vals = list(struct.unpack('>%dd' % n, cd.payload[:n * 8])) if n else None
    expr = None
    ex = node.first(b'expr')
    if ex is not None:
        expr = ex.payload.rstrip(b'\x00').decode('utf-8', 'replace') or None
    keys = []
    for lc in kids(node):
        if is_list(lc, b'list'):
            keys = read_keys(lc, fps, len(vals) if vals else width)
            break
    return vals, keys, expr


def flat_group(node, chain=()):
    """[(keychain, tdbs)] inside a `tdgp`, `tdmn` keys in document order."""
    out = []
    key = None
    for c in kids(node):
        if c.cid == b'tdmn':
            key = (c.text or '').strip()
            continue
        if is_list(c, b'tdbs'):
            if key:
                out.append((tuple(chain) + (key,), c))
                key = None
            continue
        if is_list(c, b'tdgp'):
            out += flat_group(c, chain + ((key,) if key else ()))
            key = None
    return out


def besc_rows(besc):
    """[{'path', 'slots', 'node'}] — every leaf, with its full AE path.

    Paths are paired FIFO with the blocks that follow them. The sentinel path
    closes the tree and carries no value, so it is dropped before pairing.
    `slots` runs parallel to `path` and holds each segment's `tdix`, which is
    how two animators with the same name are told apart.
    """
    queue, rows = [], []
    block = 0
    for c in kids(besc):
        if is_list(c, b'tdsp'):
            segs = tds_path(c)
            if segs and segs[-1] != 'ADBE End of path sentinel':
                queue.append((tuple(segs), tuple(v for _, v in tds_slots(c))))
            continue
        if not queue or not (is_list(c, b'tdbs') or is_list(c, b'tdgp')
                             or is_list(c, b'btds')):
            continue
        base, slots = queue.pop(0)
        block += 1
        if is_list(c, b'btds'):
            # Layer-property wrapper: the real value record sits inside it.
            inner = next((x for x in kids(c) if is_list(x, b'tdbs')), None)
            if inner is not None:
                rows.append({'path': base, 'slots': slots, 'block': block,
                             'grouped': False, 'node': inner})
            continue
        if is_list(c, b'tdbs'):
            rows.append({'path': base, 'slots': slots, 'block': block,
                         'grouped': False, 'node': c})
        else:
            for chain, leaf in flat_group(c):
                rows.append({'path': base + tuple(chain), 'block': block, 'grouped': True,
                             'slots': slots + (None,) * len(chain), 'node': leaf})
    return rows


# --------------------------------------------------------------------------- #
# Value conversion
# --------------------------------------------------------------------------- #

def convert(vals, mode, width, size):
    if vals is None:
        return None
    if mode == 'bool':
        return bool(vals[0] > 0.5)
    if mode == 'enum':
        return max(0, int(round(vals[0])) - 1)
    if mode == 'pct':
        return float(vals[0]) * 100.0
    if mode == 'frame':
        w, h = size
        scale = (w, h, 1.0)
        out = [float(vals[i]) * scale[i] if i < len(scale) else float(vals[i])
               for i in range(min(width, len(vals)))]
        return out + [0.0] * (width - len(out))
    if mode == 'color':
        v = [float(x) / 255.0 for x in vals[:4]]
        return v + [1.0] * (4 - len(v))
    if mode in ('px', 'vec2'):
        out = [float(v) for v in vals[:width]]
        return out + [0.0] * (width - len(out))
    if width > 1:
        out = [float(v) for v in vals[:width]]
        return out + [0.0] * (width - len(out))
    return float(vals[0])


def value_json(v, mode, width, leaf=None):
    if mode == 'bool' or (leaf or {}).get('value', {}).get('t') == 'Bool':
        return {'t': 'Bool', 'v': bool(v)}
    t = WIDTH_T.get(width, 'Scalar')
    return {'t': t, 'v': v if width > 1 else float(v)}


def key_json(sec, vals, mode, width, size, hold=False):
    v = convert(vals, mode, width, size)
    return {
        'auto_bezier': False, 'continuous': False,
        'in_ease': [], 'in_interp': 'Hold' if hold else 'Linear',
        'out_ease': [], 'out_interp': 'Hold' if hold else 'Linear',
        'roving': False, 'spatial_auto': True, 'spatial_continuous': False,
        'spatial_in': [0.0, 0.0, 0.0], 'spatial_out': [0.0, 0.0, 0.0],
        'time': int(round(sec * TICKS)),
        'value': value_json(v, mode, width),
    }


def property_entry(path, mode, width, vals, keys, expr, size):
    """One `properties[]` element in the shape EffectCraft writes."""
    t = WIDTH_T.get(width, 'Scalar')
    if mode == 'bool':
        t = 'Bool'
    elif mode == 'enum':
        t = 'Enum'
    out = {'path': path, 'expression': expr, 'keys': [], 'value': None}
    if keys:
        hold = t in ('Bool', 'Enum')
        out['keys'] = [key_json(sec, v, mode, width, size, hold) for sec, v in keys]
        out['value'] = {'t': t, 'v': convert(keys[0][1], mode, width, size)}
    else:
        v = convert(vals, mode, width, size)
        if v is None:
            v = False if t == 'Bool' else (0 if t == 'Enum' else 0.0)
        out['value'] = {'t': t, 'v': v}
    if t in ('Bool',):
        out['value']['v'] = bool(out['value']['v'])
        for k in out['keys']:
            k['value']['v'] = bool(k['value']['v'])
    return out


def effect_rows(root, fps=30.0):
    """{AE effect name: [pseudo param record]} from the `besc` effect parade.

    A preset whose effects were never saved as `sspc` still records every
    parameter value in the property tree, keyed by effect and parameter name.
    Those rows are the whole effect definition — the `sspc` copy only adds the
    parameter *declarations*, which the EffectCraft template already carries.
    Only depth-3 paths are parameters: anything deeper is vector or mask data
    hanging off a control, not the control itself.
    """
    besc = besc_block(root)
    if besc is None:
        return {}
    out = {}
    for row in besc_rows(besc):
        path = row['path']
        if len(path) != 3 or path[0] != 'ADBE Effect Parade':
            continue
        vals, keys, expr = read_leaf(row['node'], fps, 3)
        name = tdsn_text(row['node'])
        out.setdefault(path[1], []).append({
            'group': path[1], 'name': name, 'key': path[2], 'kind': None,
            'value': vals, 'keys': keys, 'expr': expr, 'options': None,
        })
    return out


# --------------------------------------------------------------------------- #
# Assembling the preset body
# --------------------------------------------------------------------------- #

def _get(group, rel, match_key='match', kids_key='children'):
    cur = group
    for part in rel.split('/'):
        nxt = None
        for c in cur.get(kids_key) or []:
            if c.get(match_key) == part:
                nxt = c
                break
        if nxt is None:
            return None
        cur = nxt
    return cur


def _put(leaf, vals, mode, width, keys, size, expr=None):
    t = leaf['value']['t']
    if t == 'Color':
        dim = 4
    elif t.startswith('Vec'):
        dim = len(leaf['value'].get('v') or [])
    else:
        dim = 1
    hold = t in ('Bool', 'Enum')
    if keys:
        leaf['keys'] = [key_json(sec, v, mode, max(width, dim), size, hold) for sec, v in keys]
        leaf['value'] = {'t': t, 'v': convert(keys[0][1], mode, max(width, dim), size)}
    else:
        v = convert(vals, mode, max(width, dim), size)
        if v is not None:
            leaf['value'] = {'t': t, 'v': v}
    if expr:
        leaf['expr'] = {'enabled': True, 'text': expr}
        leaf['keys'] = []
    return leaf


def build_animator(donor, name, rows, size, fps):
    """One EffectCraft text animator from the rows that share its slot index."""
    a = json.loads(json.dumps(donor))
    a['name'] = name
    sels, props = a['children'][0], a['children'][1]
    rng = next((c for c in sels['children'] if c['match'] == 'rangeSelector'), None)
    wig = next((c for c in sels['children'] if c['match'] == 'wigglySelector'), None)
    exp = next((c for c in sels['children'] if c['match'] == 'expressionSelector'), None)
    used, kept = set(), set()

    for row in rows:
        leaf = row['path'][-1]
        vals, keys, expr = read_leaf(row['node'], fps, 3)
        if leaf in RANGE_SEL:
            rel, mode, width = RANGE_SEL[leaf]
            tgt = _get(rng, rel)
            if tgt is not None:
                _put(tgt, vals, mode, width, keys, size, expr)
                used.add('rangeSelector')
        elif leaf in INDEX_SEL:
            rel, mode, width = INDEX_SEL[leaf]
            tgt = _get(rng, rel)
            if tgt is not None:
                _put(tgt, vals, mode, width, keys, size, expr)
                used.add('rangeSelector')
        elif leaf in WIGGLY_SEL and wig is not None:
            rel, mode, width = WIGGLY_SEL[leaf]
            tgt = _get(wig, rel)
            if tgt is not None:
                _put(tgt, vals, mode, width, keys, size, expr)
                used.add('wigglySelector')
        elif leaf in ANIM_PROPS:
            rel, mode, width = ANIM_PROPS[leaf]
            tgt = _get(props, rel)
            if tgt is not None:
                _put(tgt, vals, mode, width, keys, size, expr)
                kept.add(rel)

    if not used:
        used.add('rangeSelector')
    sels['children'] = [c for c in sels['children'] if c['match'] in used]
    # AE saves every animator property, most at their neutral value. Keeping
    # only the ones that moved keeps the preset readable and is lossless: a
    # property left at its default changes nothing.
    fresh = donor['children'][1]['children']
    default = {c['match']: c for c in fresh}
    props['children'] = [c for c in props['children']
                         if c['match'] in kept and _changed(c, default.get(c['match']))]
    return a


def _changed(leaf, base):
    if base is None:
        return True
    if leaf.get('keys') or (leaf.get('expr') or {}).get('enabled'):
        return True
    return leaf.get('value') != base.get('value')


# A row belongs to a text animator when its path crosses one of these nodes.
# It is not enough to look for `ADBE Text Animators`: some presets hang the
# whole animator subtree under `ADBE Text Path Options` instead, and the paths
# are then the only evidence that these are animator properties at all.
ANIM_NODES = ('ADBE Text Animators', 'ADBE Text Animator',
              'ADBE Text Selectors', 'ADBE Text Animator Properties')


def _is_animator_row(path):
    return any(seg in ANIM_NODES for seg in path)


def source_text_entry(expr):
    """A Source Text property carrying an expression.

    EffectCraft stores Source Text as a whole text-document value, and its
    expression as an `{enabled, text}` pair rather than a bare string.
    """
    doc = json.loads(json.dumps(TEXT_DOCUMENT))
    return {'path': SOURCE_TEXT[0],
            'expression': {'enabled': True, 'text': expr},
            'keys': [], 'value': {'t': 'Text', 'v': doc}}


def convert_besc(root, size, donor, fps):
    """(properties, text_animators) from the `besc` property tree.

    `donor` is one EffectCraft text animator, cloned per animator found. Rows
    that are neither a layer property nor a text property (mask atoms, vector
    shape data, layer styles) are counted and returned so the caller can say
    what was left behind instead of dropping it silently.
    """
    besc = besc_block(root)
    if besc is None:
        return [], [], {}
    rows = besc_rows(besc)

    properties = []
    anim_groups, order = {}, []
    left = {}

    for i, row in enumerate(rows):
        path, slots = row['path'], row['slots']
        top = path[0]

        if donor is not None and _is_animator_row(path):
            # Two layouts carry animator values, and they need different keys:
            #
            #   * `tdgp` — one value group per animator, so the block index
            #     separates them even when their names and paths are identical
            #   * flat — every leaf arrives as its own `tdbs` and the only
            #     thing that groups them is the animator prefix in the path
            #
            # `tdix` cannot do this job: it is -1 in nearly every file.
            if row['grouped']:
                tag = ('g', row['block'])
            else:
                tag = ('p', path[:-1])
            if tag not in anim_groups:
                anim_groups[tag] = []
                order.append(tag)
            anim_groups[tag].append(row)
            continue

        if top == 'ADBE Transform Group':
            spec = LAYER.get(path[-1])
            if spec is None:
                left[path[-1]] = left.get(path[-1], 0) + 1
                continue
            rel, mode, width = spec
            vals, keys, expr = read_leaf(row['node'], fps, width)
            properties.append(property_entry(rel, mode, width, vals, keys, expr, size))
            continue

        if top == 'ADBE Text Properties' and path[-1] == 'ADBE Text Document':
            # The stored handle is a placeholder; what matters is whether the
            # layer carries a Source Text expression, which the .ffx keeps
            # verbatim. Without one this is a default document and changes
            # nothing, so it is only emitted when there is something to say.
            vals, keys, expr = read_leaf(row['node'], fps, 1)
            if expr:
                properties.append(source_text_entry(expr))
            continue

        if top == 'ADBE Text Properties' and 'ADBE Text Animators' not in path:
            leaf = path[-1]
            spec = TEXT_OPTS.get(leaf)
            if spec is None:
                left[leaf] = left.get(leaf, 0) + 1
                continue
            rel, mode, width = spec
            vals, keys, expr = read_leaf(row['node'], fps, width)
            properties.append(property_entry(rel, mode, width, vals, keys, expr, size))
            continue

        if top == 'ADBE Audio Group':
            continue
        left[path[-1]] = left.get(path[-1], 0) + 1

    animators = []
    for n, tag in enumerate(order, 1):
        animators.append(build_animator(donor, 'Animator %d' % n,
                                        anim_groups[tag], size, fps))
    return properties, animators, left
