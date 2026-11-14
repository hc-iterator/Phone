#!/usr/bin/env python3
"""vmodem64 —— 32/64 档灰度 + 单格奇偶 + 帧级汉明(12,8)。

单元：6 bit = 5 数据位 + 1 奇偶位（偶校验），映射到 64 档灰度。
帧：数据先过汉明(12,8)，再按 5 位一组切分。
布局：4px 模块，300×190 格，三角落对位标（同 vmodem_qr）。
"""
import sys
from PIL import Image, ImageDraw

MOD = 4
COLS, ROWS = 300, 190
QS = 2
LEVELS = 256
NAMES = ['(0,0)', '(0,COLS-7)', '(ROWS-7,0)']


def finder_cells():
    cells = set()

    def box(r0, c0):
        for r in range(7):
            for c in range(7):
                if r in (0, 6) or c in (0, 6) or (2 <= r <= 4 and 2 <= c <= 4):
                    cells.add((r0 + r, c0 + c))
    box(0, 0)
    box(0, COLS - 7)
    box(ROWS - 7, 0)
    return cells


def reserved():
    out = set()
    for r0, c0 in ((0, 0), (0, COLS - 7), (ROWS - 7, 0)):
        for r in range(max(0, r0 - 1), min(ROWS, r0 + 8)):
            for c in range(max(0, c0 - 1), min(COLS, c0 + 8)):
                out.add((r, c))
    return out


FINDER = finder_cells()
RESERVED = reserved()
DATA_CELLS = [(r, c) for r in range(ROWS) for c in range(COLS) if (r, c) not in RESERVED]
CAP_BITS = len(DATA_CELLS) * 7
CAP_BYTES = CAP_BITS // 12  # 每字节 12 bit（汉明）


def hamming_encode(bits8):
    """8 位 -> 12 位（1/2/4/8 为校验位）。"""
    out = [0] * 13
    di = 0
    for pos in range(1, 13):
        if pos in (1, 2, 4, 8):
            continue
        out[pos] = bits8[di]
        di += 1
    for p in (1, 2, 4, 8):
        v = 0
        for pos in range(1, 13):
            if pos & p:
                v ^= out[pos]
        out[p] = v
    return out[1:]


def hamming_decode(bits12):
    b = [0] + list(bits12)
    syn = 0
    for p in (1, 2, 4, 8):
        v = 0
        for pos in range(1, 13):
            if pos & p:
                v ^= b[pos]
        if v:
            syn |= p
    fixed = syn != 0
    if fixed and 1 <= syn <= 12:
        b[syn] ^= 1
    out = []
    for pos in range(1, 13):
        if pos not in (1, 2, 4, 8):
            out.append(b[pos])
    return out, fixed


def to_symbols(data):
    """字节 -> 汉明位流 -> 每 5 位一个单元（含奇偶）。"""
    bits = []
    for byte in data:
        b8 = [(byte >> i) & 1 for i in range(7, -1, -1)]
        bits.extend(hamming_encode(b8))
    syms = []
    for i in range(0, len(bits) - 6, 7):
        g = bits[i:i + 7]
        p = 0
        for x in g:
            p ^= x
        syms.append((g, p))
    return syms


def render(data, path):
    W = (COLS + 2 * QS) * MOD
    H = (ROWS + 2 * QS) * MOD
    img = Image.new('L', (W, H), 0)
    d = ImageDraw.Draw(img)

    def cell(r, c, val):
        x = (c + QS) * MOD
        y = (r + QS) * MOD
        d.rectangle([x + 1, y + 1, x + MOD - 2, y + MOD - 2], fill=val)

    for (r, c) in FINDER:
        cell(r, c, 255)

    syms = to_symbols(data)[:len(DATA_CELLS)]
    for i, (r, c) in enumerate(DATA_CELLS[:len(syms)]):
        g, p = syms[i]
        idx = 0
        for bit in g:
            idx = (idx << 1) | bit
        idx = (idx << 1) | p          # 6 bit
        cell(r, c, round(idx * 255 / (LEVELS - 1)) if LEVELS > 1 else 0)
    img.save(path)
    return W, H


def decode(path, nbytes):
    img = Image.open(path).convert('L')
    px = img.load()
    W, H = img.size
    # 原点：整行/整列覆盖率
    oy = ox = -1
    for y in range(H):
        cnt = sum(1 for x in range(2, W, 4) if px[x, y] > 20)
        if cnt > W / 4 * 0.2:
            oy = y
            break
    for x in range(W):
        cnt = sum(1 for y in range(2, H, 4) if px[x, y] > 20)
        if cnt > H / 4 * 0.2:
            ox = x
            break
    if ox < 0: ox = QS * MOD
    if oy < 0: oy = QS * MOD

    levels = [round(i * 255 / (LEVELS - 1)) for i in range(LEVELS)]
    syms = []
    bad = 0
    for (r, c) in DATA_CELLS:
        x0 = ox + c * MOD
        y0 = oy + r * MOD
        best = 0
        for dy in range(MOD):
            for dx in range(MOD):
                xx, yy = x0 + dx, y0 + dy
                if 0 <= xx < W and 0 <= yy < H:
                    v = px[xx, yy]
                    if v > best:
                        best = v
        idx = min(range(LEVELS), key=lambda i: abs(levels[i] - best))
        g = [(idx >> (7 - k)) & 1 for k in range(7)]
        p = idx & 1
        chk = 0
        for b in g:
            chk ^= b
        if chk != p:
            bad += 1
            # 奇偶错：按最近 5 位取值仍继续（由汉明纠）
        syms.append(g)
    bits = []
    for g in syms:
        bits.extend(g)
    out = bytearray()
    fixed = 0
    for i in range(0, len(bits) - 11, 12):
        if len(out) >= nbytes:
            break
        b8, f = hamming_decode(bits[i:i + 12])
        fixed += 1 if f else 0
        v = 0
        for bit in b8:
            v = (v << 1) | bit
        out.append(v)
    return bytes(out), bad, fixed


if __name__ == '__main__':
    msg = (sys.argv[1].encode() if len(sys.argv) > 1 else b'vmodem64 parity+hamming')
    png = '/tmp/v64.png'
    W, H = render(msg, png)
    back, bad, fixed = decode(png, len(msg))
    print('  画布 %dx%d  单元 %d  每帧 %d 字节（汉明后）' % (W, H, len(DATA_CELLS), CAP_BYTES))
    print('  发送 %r' % msg.decode('utf-8', 'replace'))
    print('  回读 %r  奇偶错 %d  汉明纠正 %d  一致 %s' % (back.decode('utf-8', 'replace'), bad, fixed, back == msg))





