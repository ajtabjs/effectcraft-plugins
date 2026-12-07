"""Read After Effects .ffx animation presets.

`.ffx` is a big-endian RIFX container. Every applied effect is one `sspc` LIST:

    sspc
      fnam            display name of the effect ("S_Glow")
      parT*           parameter declarations: tdmn key, pard display name,
                      pdnm popup labels joined with '|'
      tdgp            the saved tree of parameter groups and values
        tdmn          key tying this group to a parT entry
        tdsn          display name
        tdbs          one parameter
          tdb4        header: 16 big-endian u16, [2] is the field count
          cdat        static value(s), big-endian f64
          list        keyframes (lhd3 header + ldat records)
          expr        expression source

Keyframe records are `time = frame << 10`; the composition frame rate lives in
the `beso` block as the same frame<<10 encoding, and duration/keys are divided
by it to reach seconds.
"""

import struct


def chunks(d, off, end):
    while off + 8 <= end:
        cid = d[off:off + 4]
        sz = struct.unpack('>I', d[off + 4:off + 8])[0]
        if sz < 0 or off + 8 + sz > end + 8:
            return
        yield cid, off + 8, sz
        off = off + 8 + sz + (sz & 1)


def kids(d, off, end):
    """Children of a LIST/RIFX body (skips the 4-byte form type)."""
    return list(chunks(d, off + 4, end))


def name_of(payload):
    if payload[:4] == b'Utf8' and len(payload) >= 8:
        n = struct.unpack('>I', payload[4:8])[0]
        if 8 + n <= len(payload):
            return payload[8:8 + n].decode('utf-8', 'replace')
    return payload.split(b'\x00')[0].decode('utf-8', 'replace').lstrip('\t')


class Node:
    __slots__ = ('cid', 'body', 'sz', 'd', 'list_type', 'children')

    def __init__(self, d, cid, body, sz):
        self.d = d
        self.cid = cid
        self.body = body
        self.sz = sz
        self.list_type = None
        self.children = None

    @property
    def payload(self):
        return self.d[self.body:self.body + self.sz]

    @property
    def text(self):
        return name_of(self.payload)

    def sub(self, cid):
        if self.children is None:
            if self.cid in (b'LIST', b'RIFX', b'RIFF'):
                self.list_type = self.d[self.body:self.body + 4]
                self.children = [Node(self.d, c, b, s)
                                 for c, b, s in kids(self.d, self.body, self.body + self.sz)]
            else:
                self.children = []
        return [c for c in self.children if c.cid == cid]

    def first(self, cid):
        r = self.sub(cid)
        return r[0] if r else None


def tree(d, off, end):
    return [Node(d, c, b, s) for c, b, s in chunks(d, off, end)]


def parse(path):
    d = open(path, 'rb').read()
    root = tree(d, 0, len(d))
    # Some presets carry a body length far smaller than the file: AE appends
    # XMP metadata past the end of the RIFX it declared. A declared size
    # shorter than the container makes `chunks` bail on the first child, so the
    # whole tree comes back as one `head` node. Trust the file over the header.
    for r in root:
        if r.cid in (b'RIFX', b'RIFF') and r.body + r.sz < len(d):
            r.sz = len(d) - r.body
    return d, root


def doubles(payload):
    n = len(payload) // 8
    return list(struct.unpack('>%dd' % n, payload[:n * 8]))


def tdb4_fields(payload):
    if len(payload) < 32:
        return None
    u = struct.unpack('>16H', payload[:32])
    return {
        'flags': u[0], 'effect': u[1], 'dims': u[2], 'hidden': u[3],
        'unum': u[4], 'unum2': u[5], 'unk6': u[6], 'frameRate': u[7],
        'tail_hi': u[8:16],
    }
