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
import ffxprops  # noqa: E402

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

# AE's own short names for effects that a port already covers. An entry is
# only allowed here when the parameters that matter have been checked against
# each other by *range*, not just by name: a matching label with a different
# unit renders wrong, which is worse than leaving the preset unconverted.
#
# `{name: factor}` scales a parameter. `'width'` means "fraction of the longest
# side" and is resolved per composition. Anything not listed is copied as is.
EFFECT_ALIASES = {
    # Same effect, AE spells it with underscores. 29 presets.
    'S_Glow': ('Sapphire Glow', {'glowwidth': 'width'}),
    # BCC's unsharp mask is the plain one: amount 3..100, radius 0..100,
    # threshold 0..50 in both.
    'BCC Unsharp Mask': ('Unsharp Mask', {}),
    # -3.5..25 brightness and 0..5 contrast in both.
    'BCC Brightness-Contrast': ('Brightness & Contrast', {}),
    'CC Smear': ('Directional Smear', {}),
    'CC Toner': ('Multi-Tone Tint', {}),
    # Radius 510px, exposure 0.372, same threshold/gamma/aspect in both.
    'Deep Glow 2': ('Deep Glow', {}),
    'CC Force Motion Blur': ('Temporal Motion Blur', {}),
    # CC vignette's amount runs to +-500 where EffectCraft's stops at +-100.
    'CC Vignette': ('Vignette', {'amount': 0.2}),
    # Looks carries the whole tool chain inside its own payload, so the only
    # parameter that crosses is Strength. The Look popup is picked by name from
    # the preset's filename during conversion (see `pick_look`).
    # Twixtor is registered with its version number in the preset library
    # ("Twixtor 45" is the 4.x/5.x entry), and the effect name inside the
    # property tree keeps it. Same controls either way.
    'Twixtor 45': ('Twixtor', {}),
    'Videocopilot Twitch': ('Twitch', {}),
    # AE appends a counter to the stock effects it ships twice; "ADBE
    # Exposure2" is plain Exposure, exposure in stops, -3.5..25 in both.
    'ADBE Exposure2': ('Exposure', {}),
    # BCC names it with the version prefix inside the property tree.
    'BCC3Directional Blur': ('BCC Directional Blur', {}),
    # The Ramp in the tree is the stock one; only `End Color` is stored.
    'ADBE Ramp': ('Gradient Ramp', {}),
    # Keylight's own preset entry; EffectCraft keeps it as Screen Color Key.
    'Keylight 906': ('Screen Color Key', {}),
    # Third-party packs prefix their own vendor tag to the effect name.
    'CSpice Glitchify': ('Glitchify', {}),
    'omino_diffusion': ('omino diffusion', {}),
    'MB LookSuite3': ('Looks', {}),
    'Magic Bullet Looks': ('Looks', {}),
    'MB Looks': ('Looks', {}),
}

# Parameter names that mean the same thing under different spellings. A name is
# only rewritten when the literal form is not in the template, because
# `position` is a real control on Transform and must not become `center`.
ALIASES = {'colour': 'color', 'centerxy': 'center', 'position': 'center',
           # AE's Exposure effect has one "Exposure" knob; EffectCraft's
           # per-channel exposure effect calls that knob "Master".
           'exposure': 'master'}


# AE's Behaviors, transitions with "master controls" and the rest of the
# ADBE CM family are not effects at all: they are a stack of sliders whose only
# job is to feed a layer property expression. They become one EffectCraft
# control effect per pseudo-effect, with a child per slider, so the expression
# in the .ffx keeps working with its `effect("Name")("Param")` addressing.
PSEUDO_PREFIX = 'ADBE CM'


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
    """`beso` carries the composition frame rate twice.

    Offset 12 is the numerator of the ratio AE shows in the timeline (2997 for
    29.97), and offset 16 is the rate itself as 16.16 fixed point. Only the
    fixed point form is a usable number; dividing the numerator by 1024 turns
    29.97 into 2.93 and every keyframe in the file lands ten times too late.
    """
    beso = find_first(root, b'beso')
    if beso is None or beso.sz < 20:
        return 30.0
    raw = struct.unpack('>I', beso.payload[16:20])[0]
    fps = raw / 65536.0
    return fps if 1.0 <= fps <= 240.0 else 30.0


def comp_size(root):
    """Composition width and height, from the same `beso` block."""
    beso = find_first(root, b'beso')
    if beso is None or beso.sz < 28:
        return 1920, 1080
    w = struct.unpack('>H', beso.payload[24:26])[0]
    h = struct.unpack('>H', beso.payload[26:28])[0]
    return (w, h) if 16 <= w <= 16384 and 16 <= h <= 16384 else (1920, 1080)


def ffx_instances(path):
    """[(display name, sspc node)] in document order, plus the comp fps."""
    _, root = parse(path)
    return ffx_instances_from(root), comp_fps(root[0]) if root else 30.0


def ffx_instances_from(root):
    """[(display name, sspc node)] in document order."""
    out = []

    def walk(node):
        for c in children(node):
            if is_list(c, b'sspc'):
                fn = c.first(b'fnam')
                out.append((fn.text if fn else None, c))
            walk(c)

    for r in root:
        walk(r)
    return out


def match_prefix(sspc):
    """AE's internal matchName family, e.g. `ADBE CM WigglePosition`.

    A pseudo-effect's parameters carry the family name in `tdmn`, and the
    `ADBE CM` family is the give-away that the block is a stack of sliders
    feeding an expression rather than an effect that draws anything.
    """
    for c in children(sspc):
        for m in c.sub(b'tdmn'):
            t = m.text or ''
            if '-' in t:
                return t.rsplit('-', 1)[0]
    return ''


# --------------------------------------------------------------------------- #
# Parameter extraction
# --------------------------------------------------------------------------- #

def read_keys(li, fps, width=1):
    """Keyframe records: time = frame << 10, then `width` big-endian f64 values.

    After Effects pads each record to `stride` bytes but writes the last one
    without its trailing padding, so a two-key 48-byte list can be 93 bytes
    rather than 96. The guard therefore asks only for the fields the last
    record actually needs.

    `tdb4.dims` is not the value width: a keyframed scalar reports 0 and a
    point reports 15. The real width comes from the static value's length, so
    the caller passes it in. When it is unknown the record still holds the
    value at offset 8, which is all a scalar needs.
    """
    lh, ld = li.first(b'lhd3'), li.first(b'ldat')
    if not lh or not ld:
        return []
    u = struct.unpack('>13I', lh.payload)
    count, stride = u[2], u[4]
    if not stride or not count or count > 100000:
        return []
    width = max(1, min(width, (stride - 8) // 8))
    need = (count - 1) * stride + 8 + 8 * width
    if len(ld.payload) < need:
        return []
    keys = []
    for i in range(count):
        rec = ld.payload[i * stride:(i + 1) * stride]
        sec = (struct.unpack('>I', rec[:4])[0] / 1024.0) / fps
        if sec > 3600:
            return []
        keys.append((sec, doubles(rec[8:8 + 8 * width])))
    for a, b in zip(keys, keys[1:]):
        if b[0] <= a[0]:
            return []
    return keys


# `pard` carries the AE parameter type in its byte 15. Knowing it beats
# guessing from the value width, because a keyframed scalar has no static
# value to measure and a colour has four channels that must not be rounded.
PARAM_KINDS = {
    0x01: 'scalar', 0x02: 'scalar', 0x03: 'angle', 0x04: 'bool',
    0x05: 'color', 0x06: 'point2', 0x07: 'color', 0x0A: 'scalar',
    0x0F: 'point3',
}

# How many doubles EA's own popup labels need; anything else is a slider.
ENUM_TYPES = {'dropdown'}


def param_defs(sspc):
    """parT: tdmn key -> (display name, popup labels, kind)."""
    defs = {}
    for part in children(sspc):
        if not is_list(part, b'parT'):
            continue
        cur = None
        for c in children(part):
            if c.cid == b'tdmn':
                cur = c.text
                defs.setdefault(cur, [None, None, None])
            elif cur is None:
                continue
            elif c.cid == b'pard':
                pay = c.payload
                txt = pay[16:].split(b'\x00')[0]
                defs[cur][0] = txt.decode('utf-8', 'replace').lstrip('\t')
                if len(pay) > 15:
                    defs[cur][2] = PARAM_KINDS.get(pay[15])
            elif c.cid == b'pdnm':
                pay = c.payload
                if pay[:4] == b'Utf8':
                    pay = pay[8:]
                txt = pay.split(b'\x00')[0].decode('utf-8', 'replace')
                if '|' in txt:
                    defs[cur][1] = txt.split('|')
                    defs[cur][2] = 'dropdown'
    return defs


def param_nodes(sspc, fps):
    """Flatten the saved tdgp tree into ordered parameter records.

    Each record carries the full static value, not a `dims`-truncated slice,
    because the caller knows the EffectCraft control's width and this side does
    not.
    """
    out = []
    defs = param_defs(sspc)

    # `tdmn` is a sibling immediately preceding the `tdbs` that carries its
    # value, not a child of it. The key therefore has to be carried forward by
    # document order; reading it per-node gave every parameter the first key.
    def walk(seq, group):
        here = group
        key = None
        for c in seq:
            if c.cid == b'tdmn':
                key = c.text.strip()
                continue
            if is_list(c, b'tdgp'):
                nm = c.first(b'tdsn')
                walk(children(c), nm.text.strip() if nm is not None and nm.text else here)
                continue
            if not is_list(c, b'tdbs'):
                continue
            tn = c.first(b'tdsn')
            rec = {'group': here, 'name': tn.text.strip() if tn else '',
                   'key': key, 'kind': None, 'value': None,
                   'keys': [], 'expr': None, 'options': None}
            if key in defs:
                if not rec['name'] and defs[key][0]:
                    rec['name'] = defs[key][0].strip()
                rec['options'] = defs[key][1]
                rec['kind'] = defs[key][2]
            b4 = c.first(b'tdb4')
            if b4:
                f = tdb4_fields(b4.payload)
                if f and not rec['kind']:
                    rec['kind'] = 'scalar'
            cd = c.first(b'cdat')
            if cd:
                rec['value'] = doubles(cd.payload) or None
            ex = c.first(b'expr')
            if ex:
                rec['expr'] = ex.payload.rstrip(b'\x00').decode('utf-8', 'replace')
            width = len(rec['value']) if rec['value'] else 1
            for lc in children(c):
                if is_list(lc, b'list'):
                    rec['keys'] = read_keys(lc, fps, width)
                    break
            out.append(rec)

    for g in children(sspc):
        if is_list(g, b'tdgp'):
            nm = g.first(b'tdsn')
            walk(children(g), nm.text.strip() if nm is not None and nm.text else None)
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


# --------------------------------------------------------------------------- #
# Pseudo-effects: AE's slider stacks feeding an expression
# --------------------------------------------------------------------------- #

# `ec.control.*` is EffectCraft's own control family. Each pseudo-effect
# parameter becomes one child, so an AE expression that addresses
# `effect("Name")("Param")` still resolves. (match, ui) per AE parameter type.
CONTROL_TYPES = {
    'scalar': ('slider', {'decimals': 3, 'kind': 'Slider', 'max': 1000000.0,
                          'min': -1000000.0, 'slider_max': 100.0,
                          'slider_min': 0.0}),
    'angle': ('angle', {'kind': 'Angle'}),
    'bool': ('checkbox', {'kind': 'Checkbox'}),
    'color': ('color', {'kind': 'Color'}),
    'point2': ('point', {'kind': 'Point'}),
    'point3': ('point3d', {'kind': 'Point3'}),
    'dropdown': ('menu', {'kind': 'Popup', 'options': []}),
}


def control_template(templates):
    """Any `ec.control.*` template, used as the shape donor for a new node."""
    for eid in ('ec.control.slider', 'ec.control.angle', 'ec.control.checkbox'):
        t = templates.get(eid)
        if t:
            return t['effects'][0]
    return None


def pseudo_name(fname):
    """AE puts a leading tab on pseudo-effect names; it is cosmetic."""
    return (fname or '').strip()


def build_control_effect(donor, name, params, size=(1920, 1080)):
    """One control effect per AE pseudo-effect, one child per slider."""
    eff = json.loads(json.dumps(donor))
    eff['name'] = name
    eff['match'] = eff['kind']['effect']
    leaf_shape = json.loads(json.dumps(flat_params(eff['children'])[0]))
    kids = []
    for p in params:
        pname = (p['name'] or '').strip()
        if not pname:
            continue
        # `-_0_/-` is the transform's internal slot and the button row has no
        # value: both would become junk controls.
        if pname == '-_0_/-' or p['key'] is None:
            continue
        kind = p['kind'] or 'scalar'
        if kind not in CONTROL_TYPES:
            kind = 'scalar'
        match, ui = CONTROL_TYPES[kind]
        leaf = json.loads(json.dumps(leaf_shape))
        leaf['match'] = match
        leaf['name'] = pname
        leaf['ui'] = json.loads(json.dumps(ui))
        vt = {'scalar': 'Scalar', 'angle': 'Scalar',
              'bool': 'Bool', 'dropdown': 'Enum',
              'color': 'Color', 'point2': 'Vec2',
              'point3': 'Vec3'}[kind]
        dims = {'scalar': 1, 'angle': 1, 'bool': 1, 'dropdown': 1,
                'color': 4, 'point2': 2, 'point3': 3}[kind]
        vals = p['value']
        keys = p['keys']
        if kind in ('point2', 'point3') and vals:
            vals = conv_point(vals, dims, size)
            keys = [(t, conv_point(v, dims, size)) for t, v in keys]
        elif kind == 'color' and vals:
            vals = conv_color(vals, dims)
            keys = [(t, conv_color(v, dims)) for t, v in keys]
        leaf['value'] = value_json(vals or (keys[0][1] if keys else None),
                                   vt, dims, leaf, p)
        if kind == 'dropdown':
            leaf['ui']['options'] = p['options'] or ['Item 1']
            if leaf['value'].get('v', 0) >= len(leaf['ui']['options']):
                leaf['value']['v'] = 0
        if len(keys) > 1:
            leaf['keys'] = [key_json(k[0], k[1], vt, VALUE_DIMS.get(vt, 1), leaf, p)
                            for k in keys]
        kids.append(leaf)
    if not kids:
        return None
    eff['children'] = kids
    return eff


# --------------------------------------------------------------------------- #
# AE Transform properties -> EffectCraft layer properties
# --------------------------------------------------------------------------- #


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


def build_effect(template_effect, params, size=(1920, 1080)):
    eff = json.loads(json.dumps(template_effect))
    index = {}
    for leaf in flat_params(eff['children']):
        index.setdefault(norm(leaf.get('match')), leaf)
        index.setdefault(norm(leaf.get('name')), leaf)

    hits = 0
    misses = 0
    for p in params:
        key = norm(p['name'])
        if not key:
            continue
        # The literal name wins: `position` and `center` can both be real
        # controls, and only an unmatched name should be retried as an alias.
        leaf = index.get(key)
        if leaf is None:
            leaf = index.get(ALIASES.get(key, key))
        if leaf is None:
            if key not in IGNORED:
                misses += 1
            continue
        hits += 1
        vtype = leaf['value']['t']
        dims = VALUE_DIMS.get(vtype, 1)
        vals = p['value']
        keys = p['keys']
        # AE stores point parameters as fractions of the frame and colours on a
        # 0..255 scale; EffectCraft stores points in pixels and colours 0..1.
        # Both conversions are measured, not assumed: across 1206 presets every
        # real point is <= 2.56 and every real colour is a multiple of 255.
        if vtype in ('Vec2', 'Vec3') and vals:
            vals = conv_point(vals, dims, size)
            keys = [(t, conv_point(v, dims, size)) for t, v in keys]
        elif vtype == 'Color' and vals:
            vals = conv_color(vals, dims)
            keys = [(t, conv_color(v, dims)) for t, v in keys]
        p = dict(p, value=vals, keys=keys)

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


def conv_point(vals, dims, size):
    w, h = size
    scale = (w, h, 1.0)[:max(dims, 1)]
    return [float(vals[i]) * scale[i] if i < len(scale) else float(vals[i])
            for i in range(min(len(vals), dims))]


def conv_color(vals, dims):
    return [float(v) / 255.0 for v in vals[:dims]]


def walk_tree(node):
    yield node
    for c in node.get('children') or []:
        yield from walk_tree(c)


TRANSFORM_PREFIX = 'ADBE Geometry2'


def build_transform(template_effect, params, size):
    """AE's Transform group lands on EffectCraft's Transform effect.

    AE stores Position and Anchor Point as fractions of the frame, so they are
    multiplied by the composition size before they reach a pixel-valued control.
    That conversion now lives in `build_effect`, which knows the composition
    size and applies it to every point parameter.
    """
    return build_effect(template_effect, params, size)


def scale_params(params, scale, size):
    """Apply an alias's unit conversion to a parameter list.

    `'width'` means the source is in pixels of the composition and the target
    wants a fraction of the longest side, which is how the Sapphire glow ports
    read their width.
    """
    if not scale:
        return params
    longest = float(max(size[0], size[1])) or 1.0
    out = []
    for p in params:
        factor = scale.get(norm(p['name']))
        if factor is None:
            out.append(p)
            continue
        if factor == 'width':
            mul = 1.0 / longest
        else:
            mul = float(factor)
        q = dict(p)
        if q['value']:
            q['value'] = [v * mul for v in q['value']]
        q['keys'] = [(t, [v * mul for v in vals]) for t, vals in q['keys']]
        out.append(q)
    return out


def renumber(effects):
    """Sequential uids in document order, so the tree reads top to bottom."""
    n = 1
    for e in effects:
        for node in walk_tree(e):
            node['uid'] = n
            n += 1


# --------------------------------------------------------------------------- #

def convert(path, root, name_map, templates, outdir, anim_donor=None):
    stem = os.path.splitext(os.path.basename(path))[0]
    insts, fps = ffx_instances(path)
    _, docroot = parse(path)
    size = comp_size(docroot[0]) if docroot else (1920, 1080)
    donor = control_template(templates)
    effects, skipped = [], []
    hits = misses = 0
    pseudo = 0

    for fname, sspc in insts:
        name = pseudo_name(fname)
        if not name:
            continue
        params = param_nodes(sspc, fps)
        prefix = match_prefix(sspc)

        # AE's Behaviors and transition "master controls" are slider stacks
        # whose only job is to feed an expression. They become native
        # EffectCraft controls so those expressions keep resolving.
        if prefix.startswith(PSEUDO_PREFIX) and donor is not None:
            eff = build_control_effect(donor, name, params, size)
            if eff is not None:
                effects.append(eff)
                pseudo += 1
                hits += len(eff['children'])
            continue

        eid = name_map.get(name) or name_map.get(name.strip('()'))
        target = name
        alias = EFFECT_ALIASES.get(name)
        if not eid and alias:
            # The node keeps AE's name: expressions in the preset address the
            # effect as `effect("S_Glow")`, and renaming it would silently break
            # them. Only the template and the units change.
            target, scale = alias
            eid = name_map.get(target) or name_map.get(target.strip('()'))
            if eid and eid == prefix:
                eid = None           # an effect must not alias onto itself
            if eid:
                params = scale_params(params, scale, size)
        tmpl = templates.get(eid) if eid else None
        if not eid or not tmpl:
            # Distinguish a missing *port* from a missing *template*: the
            # EffectCraft effect may exist with no saved template yet, which is
            # a different job from porting an effect that does not exist.
            skipped.append(name if not eid else '#template ' + name)
            continue

        if prefix == TRANSFORM_PREFIX:
            eff, h, m = build_transform(tmpl['effects'][0], params, size)
        else:
            eff, h, m = build_effect(tmpl['effects'][0], params, size)
        hits += h
        misses += m
        effects.append(eff)

    # Effects saved without an `sspc` block: the property tree still holds
    # all their parameter values, keyed by effect and parameter name, so the
    # effect is rebuilt from its template and those rows instead of skipped.
    seen = set()
    for fname, _ in insts:
        nm = pseudo_name(fname)
        if nm:
            seen.add(nm)
    besc_effects = ffxprops.effect_rows(docroot, fps)
    for ae_name, rows in besc_effects.items():
        if ae_name in seen or ae_name.startswith(PSEUDO_PREFIX):
            continue
        eid = name_map.get(ae_name) or name_map.get(ae_name.strip('()'))
        if not eid:
            alias = EFFECT_ALIASES.get(ae_name)
            if alias:
                target, scale = alias
                eid = name_map.get(target) or name_map.get(target.strip('()'))
                if eid:
                    rows = scale_params(rows, scale, size)
        tmpl = templates.get(eid) if eid else None
        if not tmpl:
            skipped.append(ae_name if not eid else '#template ' + ae_name)
            continue
        eff, h, m = build_effect(tmpl['effects'][0], rows, size)
        eff['name'] = ae_name
        hits += h
        misses += m
        effects.append(eff)

    properties, animators = [], []
    left = {}
    if anim_donor is not None:
        properties, animators, left = ffxprops.convert_besc(
            docroot, size, anim_donor, fps)

    # Property classes with no EffectCraft equivalent (mask atoms, vector shape
    # data, layer styles) are reported per name so the skip list stays honest.
    for k, n in left.items():
        skipped.append('#prop ' + k)

    if not effects and not properties and not animators:
        return None, skipped, 0, 0

    renumber(effects)
    doc = {
        'effectcraftAnimationPreset': 4,
        'effects': effects,
        'name': stem,
        'properties': properties,
        'textAnimators': animators,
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

    # One text animator saved by EffectCraft is the shape donor for every
    # animator lifted out of an .ffx: the node kinds, uids and ui blocks are
    # all taken from it, only the values move.
    anim_donor = None
    donor_path = os.path.join(args.templates, 'text-animator.ecpreset')
    if os.path.exists(donor_path):
        doc = json.load(open(donor_path))
        anims = doc.get('textAnimators') or []
        if anims:
            anim_donor = anims[0]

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
            out, sk, h, m = convert(f, args.presets, byname, templates, args.out,
                                    anim_donor)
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
    need_port = {k: v for k, v in skipped.items() if not k.startswith('#')}
    need_tmpl = {k: v for k, v in skipped.items() if k.startswith('#template ')}
    props = {k: v for k, v in skipped.items() if k.startswith('#prop ')}
    print('  need a port: %d' % len(need_port))
    for k, v in sorted(need_port.items(), key=lambda x: -x[1]):
        print('  %5d %r' % (v, k))
    if props:
        print('  property classes with no equivalent: %d' % len(props))
        for k, v in sorted(props.items(), key=lambda x: -x[1])[:20]:
            print('  %5d %r' % (v, k[6:]))
    if need_tmpl:
        print('  need a template only: %d' % len(need_tmpl))
        for k, v in sorted(need_tmpl.items(), key=lambda x: -x[1]):
            print('  %5d %r' % (v, k[10:]))


if __name__ == '__main__':
    main()
