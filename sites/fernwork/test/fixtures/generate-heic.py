#!/usr/bin/env python3
"""Rebuilds the HEIC fixtures in test/fixtures/heic/ from a synthetic picture. Needs ImageMagick and heif-enc (x265).

The files are committed, so tests need neither tool. iphone-gainmap.heic copies the structure of a current iPhone
photo: a rotated 512 px tile grid in Display P3, an aux image that references two images, and an ISO gain map (tmap)
item. heic2any 0.0.4 rejected such files with "ERR_LIBHEIF format not supported" because of the second auxl target.
"""
import struct
import subprocess
import tempfile
from pathlib import Path

OUT = Path(__file__).parent / 'heic'
WIDTH, HEIGHT = 800, 1200  # Displayed size. Top left is red, top right green, the bottom half a grey ramp.
P3_RED = (200, 60, 60)
P3_GREEN = (70, 180, 90)


def run(*args):
    subprocess.run(args, check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


def s15f16(value):
    return struct.pack('>i', round(value * 65536))


def display_p3_icc():
    """Smallest useful matrix/TRC ICC profile with the Display P3 primaries (D50-adapted) and the sRGB curve."""
    def xyz(x, y, z):
        return b'XYZ \0\0\0\0' + s15f16(x) + s15f16(y) + s15f16(z)
    desc = 'Display P3 test'.encode('utf-16-be')
    tags = [
        (b'desc', b'mluc\0\0\0\0' + struct.pack('>II', 1, 12) + b'enUS' + struct.pack('>II', len(desc), 28) + desc),
        (b'wtpt', xyz(0.9642, 1.0, 0.8249)),
        (b'rXYZ', xyz(0.5151, 0.2412, -0.0011)),
        (b'gXYZ', xyz(0.2920, 0.6922, 0.0419)),
        (b'bXYZ', xyz(0.1571, 0.0666, 0.7841)),
        (b'rTRC', b'para\0\0\0\0' + struct.pack('>HH', 3, 0) + b''.join(
            s15f16(v) for v in (2.4, 1 / 1.055, 0.055 / 1.055, 1 / 12.92, 0.04045))),
    ]
    tags += [(b'gTRC', tags[-1][1]), (b'bTRC', tags[-1][1])]
    table, data, offset = b'', b'', 128 + 4 + 12 * len(tags)
    for tag, payload in tags:
        payload += bytes(-len(payload) % 4)
        table += tag + struct.pack('>II', offset + len(data), len(payload))
        data += payload
    body = struct.pack('>I', len(tags)) + table + data
    header = bytearray(128)
    header[4:8] = b'test'
    header[8:12] = bytes([4, 0x30, 0, 0])
    header[12:24] = b'mntrRGB XYZ '
    header[36:40] = b'acsp'
    header[68:80] = s15f16(0.9642) + s15f16(1.0) + s15f16(0.8249)
    header[0:4] = struct.pack('>I', 128 + len(body))
    return bytes(header) + body


def picture(path, *extra):
    half_w, half_h = WIDTH // 2, HEIGHT // 2
    ramp = f'gradient:#202020-#e0e0e0'
    run('magick', '-size', f'{WIDTH}x{HEIGHT}', 'xc:#808080',
        '-fill', 'rgb(%d,%d,%d)' % P3_RED, '-draw', f'rectangle 0,0 {half_w - 1},{half_h - 1}',
        '-fill', 'rgb(%d,%d,%d)' % P3_GREEN, '-draw', f'rectangle {half_w},0 {WIDTH - 1},{half_h - 1}',
        '(', '-size', f'{WIDTH}x{HEIGHT - half_h}', ramp, '-rotate', '90', '-resize', f'{WIDTH}x{HEIGHT - half_h}!', ')',
        '-geometry', f'+0+{half_h}', '-composite', *extra, str(path))


def boxes(data, start=0, end=None):
    end = len(data) if end is None else end
    while start < end:
        size, kind = struct.unpack('>I4s', data[start:start + 8])
        yield kind, data[start + 8:start + size]
        start += size


def box(kind, payload):
    return struct.pack('>I4s', 8 + len(payload), kind) + payload


def add_gain_map(source):
    """Adds a tmap item and points the aux image at both the primary image and that item, as iOS does."""
    top = dict(boxes(source))
    assert list(dict(boxes(source))) == [b'ftyp', b'meta', b'mdat']
    meta = dict(boxes(top[b'meta'], 4))
    primary = struct.unpack('>H', meta[b'pitm'][4:6])[0]

    iinf = meta[b'iinf']
    assert iinf[0] == 0
    count = struct.unpack('>H', iinf[4:6])[0]
    tmap_id = 1 + max(struct.unpack('>H', infe[4:6])[0] for _, infe in boxes(iinf, 6))
    infe = box(b'infe', b'\x02\0\0\0' + struct.pack('>HH', tmap_id, 0) + b'tmap\0')
    meta[b'iinf'] = iinf[:4] + struct.pack('>H', count + 1) + iinf[6:] + infe

    iref = meta[b'iref']
    assert iref[0] == 0
    rebuilt, aux_item = iref[:4], None
    for kind, ref in boxes(iref, 4):
        if kind == b'auxl':
            aux_item, targets = struct.unpack('>HH', ref[:4])
            assert targets == 1
            ref = struct.pack('>HH', aux_item, 2) + ref[4:] + struct.pack('>H', tmap_id)
        rebuilt += box(kind, ref)
    assert aux_item, 'the source needs an aux image'
    meta[b'iref'] = rebuilt + box(b'dimg', struct.pack('>HHHH', tmap_id, 2, primary, aux_item))

    iprp = dict(boxes(meta[b'iprp']))
    ipma = iprp[b'ipma']
    assert ipma[:4] == bytes(4)
    entries = struct.unpack('>I', ipma[4:8])[0]
    ispe = next(i for i, (kind, _) in enumerate(boxes(iprp[b'ipco']), 1) if kind == b'ispe')
    iprp[b'ipma'] = ipma[:4] + struct.pack('>I', entries + 1) + ipma[8:] + struct.pack('>HBB', tmap_id, 1, ispe)
    meta[b'iprp'] = b''.join(box(kind, payload) for kind, payload in iprp.items())

    iloc = meta[b'iloc']
    version = iloc[0]
    assert version in (0, 1) and iloc[4] == 0x44, 'expected 32-bit offsets and lengths'
    base_size = iloc[5] >> 4
    assert base_size in (0, 4)
    item_count = struct.unpack('>H', iloc[6:8])[0]
    ftyp = top[b'ftyp'] + b'tmap'
    payload = bytes(62)

    def rebuild_iloc(delta):
        out, at = bytearray(iloc[:6] + struct.pack('>H', item_count + 1)), 8
        for _ in range(item_count):
            item_id = iloc[at:at + 2]
            method = struct.unpack('>H', iloc[at + 2:at + 4])[0] if version == 1 else 0
            head = at + (4 if version == 1 else 2) + 2
            base = struct.unpack('>I', iloc[head:head + base_size])[0] if base_size else 0
            extents = struct.unpack('>H', iloc[head + base_size:head + base_size + 2])[0]
            out += iloc[at:head]
            if base_size:
                out += struct.pack('>I', base + delta if method == 0 and base else base)
            out += iloc[head + base_size:head + base_size + 2]
            cursor = head + base_size + 2
            for _ in range(extents):
                offset, length = struct.unpack('>II', iloc[cursor:cursor + 8])
                out += struct.pack('>II', offset + delta if method == 0 and not base else offset, length)
                cursor += 8
            at = cursor
        return out

    def meta_bytes(delta):
        children = dict(meta)
        loc = rebuild_iloc(delta)
        tail_offset = len(source) + delta
        loc += struct.pack('>H', tmap_id) + (b'\0\0' if version == 1 else b'') + struct.pack('>H', 0)
        loc += bytes(base_size) + struct.pack('>HII', 1, tail_offset, len(payload))
        children[b'iloc'] = bytes(loc)
        return box(b'meta', top[b'meta'][:4] + b''.join(box(kind, value) for kind, value in children.items()))

    delta = len(box(b'ftyp', ftyp)) + len(meta_bytes(0)) + len(box(b'mdat', top[b'mdat'])) - len(source)
    assert top[b'mdat'] is not None
    return box(b'ftyp', ftyp) + meta_bytes(delta) + box(b'mdat', top[b'mdat'] + payload)


def main():
    OUT.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory() as tmp:
        tmp = Path(tmp)
        icc = tmp / 'p3.icc'
        icc.write_bytes(display_p3_icc())

        rgba = tmp / 'p3-alpha.png'
        picture(rgba, '-rotate', '-90', '-depth', '8', '-define', 'png:color-type=6', '-profile', str(icc))
        grid = tmp / 'grid.heic'
        run('heif-enc', '-q', '60', '--cut-tiles', '512', '--rotate-cw', '90', '-o', str(grid), str(rgba))
        (OUT / 'iphone-gainmap.heic').write_bytes(add_gain_map(grid.read_bytes()))

        plain = tmp / 'plain.png'
        picture(plain, '-strip', '-depth', '8', '-alpha', 'off', '-define', 'png:color-type=2')
        run('heif-enc', '-q', '50', '-o', str(OUT / 'plain.heic'), str(plain))
        run('heif-enc', '-q', '60', '-p', 'chroma=444', '-o', str(OUT / 'chroma444.heif'), str(plain))

        deep = tmp / 'deep.png'
        picture(deep, '-strip', '-alpha', 'off', '-depth', '16', '-define', 'png:color-type=2', '-define', 'png:bit-depth=16')
        run('heif-enc', '-q', '50', '-b', '10', '-o', str(OUT / '10bit.heic'), str(deep))

        alpha = tmp / 'alpha.png'
        picture(alpha, '-strip', '-depth', '8', '-alpha', 'off',
                '(', '-size', f'{WIDTH}x{HEIGHT}', 'xc:white', '-fill', 'black',
                '-draw', f'rectangle 0,0 {WIDTH // 2 - 1},{HEIGHT // 2 - 1}', ')',
                '-alpha', 'off', '-compose', 'CopyAlpha', '-composite', '-define', 'png:color-type=6')
        run('heif-enc', '-q', '60', '-o', str(OUT / 'alpha.heic'), str(alpha))


if __name__ == '__main__':
    main()
