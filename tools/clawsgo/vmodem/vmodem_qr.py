#!/usr/bin/env python3
"""vmodem_qr —— 带二维码式对准角标的黑白格调制器。

布局（单位 = 模块 MOD px）：
    ┌──────────────────────────┐
    │ ■■■      数据区      ■■■ │   ← 左上/右上 finder（7×7 模块）
    │ ■ ■                  ■ ■ │
    │ ■■■                  ■■■ │
    │      数据区（行优先）      │
    │ ■■■                      │   ← 左下 finder
    │ ■ ■                      │
    │ ■■■                      │
    └──────────────────────────┘

finder 为标准 7×7：外框黑、内圈白(1)、中心黑(3×3)。
解码时先用非黑像素的外接框定位整体，再按模块数换算比例，从而容忍偏移/缩放。
"""
import os, sys, tempfile
from PIL import Image, ImageDraw

MOD = 12           # 每模块像素
QS = 2             # 静区（模块）
COLS = 60          # 数据列（含 finder 占位）
ROWS = 34


def finder_cells():
    """返回需要画成黑的 (r,c) 模块坐标：三个 finder 的外框与中心。"""
    cells = set()

    def add_finder(r0, c0):
        for r in range(7):
            for c in range(7):
                border = r in (0, 6) or c in (0, 6)
                center = 2 <= r <= 4 and 2 <= c <= 4
                if border or center:
                    cells.add((r0 + r, c0 + c))

    add_finder(0, 0)                    # 左上
    add_finder(0, COLS - 7)             # 右上
    add_finder(ROWS - 7, 0)             # 左下
    return cells


FINDER = finder_cells()
FINDER_BOXES = [(0, 0), (0, COLS - 7), (ROWS - 7, 0)]


def reserved():
    """被 finder 及静区占掉的模块，数据跳过它们。"""
    out = set()
    for r0, c0 in FINDER_BOXES:
        for r in range(max(0, r0 - 1), min(ROWS, r0 + 8)):
            for c in range(max(0, c0 - 1), min(COLS, c0 + 8)):
                out.add((r, c))
    return out


RESERVED = reserved()
DATA_CELLS = [(r, c) for r in range(ROWS) for c in range(COLS) if (r, c) not in RESERVED]
CAP_BITS = len(DATA_CELLS)
CAP_BYTES = CAP_BITS // 8


def bits_from(data):
    out = []
    for byte in data:
        for i in range(7, -1, -1):
            out.append((byte >> i) & 1)
    return out


def render(data, path):
    W = (COLS + 2 * QS) * MOD
    H = (ROWS + 2 * QS) * MOD
    img = Image.new('L', (W, H), 0)
    d = ImageDraw.Draw(img)

    def cell(r, c, white):
        x = (c + QS) * MOD
        y = (r + QS) * MOD
        d.rectangle([x + 1, y + 1, x + MOD - 2, y + MOD - 2], fill=255 if white else 0)

    for (r, c) in FINDER:
        cell(r, c, True)

    bits = bits_from(data)[:CAP_BITS]
    for idx, (r, c) in enumerate(DATA_CELLS[:len(bits)]):
        cell(r, c, bool(bits[idx]))
    img.save(path)
    return W, H


def locate(img):
    """用非黑像素外接框定位网格，返回 (x0, y0, 模块边长)。"""
    px = img.load()
    W, H = img.size
    minx, miny, maxx, maxy = W, H, -1, -1
    for y in range(H):
        for x in range(W):
            if px[x, y] > 128:
                if x < minx: minx = x
                if x > maxx: maxx = x
                if y < miny: miny = y
                if y > maxy: maxy = y
    if maxx < 0:
        return None
    mod = (maxx - minx + 1) / COLS
    return minx, miny, mod


def decode(path, nbytes):
    img = Image.open(path).convert('L')
    loc = locate(img)
    if not loc:
        return b'', -1
    x0, y0, mod = loc
    px = img.load()
    bits = []
    for (r, c) in DATA_CELLS[:nbytes * 8]:
        x = int(x0 + (c + 0.5) * mod)
        y = int(y0 + (r + 0.5) * mod)
        bits.append(1 if px[min(x, img.size[0] - 1), min(y, img.size[1] - 1)] > 128 else 0)
    out = bytearray()
    for i in range(nbytes):
        v = 0
        for b in bits[i * 8:(i + 1) * 8]:
            v = (v << 1) | b
        out.append(v)
    return bytes(out), mod


if __name__ == '__main__':
    msg = (sys.argv[1].encode() if len(sys.argv) > 1 else b'align markers work')
    png = os.path.join(tempfile.gettempdir(), 'vmodem_qr.png')
    W, H = render(msg, png)
    back, mod = decode(png, len(msg))
    print('  画布 %dx%d  模块 %.1fpx  数据格 %d（%d 字节）' % (W, H, mod, CAP_BITS, CAP_BYTES))
    print('  发送 %r' % msg.decode('utf-8', 'replace'))
    print('  回读 %r' % back.decode('utf-8', 'replace'))
    print('  一致: %s' % (back == msg))
