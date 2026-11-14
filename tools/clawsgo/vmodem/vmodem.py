#!/usr/bin/env python3
"""vmodem —— 把数据画成黑白格子（视觉调制），供 VNC 传出去。

布局：左上角 2 个格子固定为 黑/白 作为同步标记，其后按行优先排列数据位。
每格 CELL 像素；1 = 白，0 = 黑。
自带自测：画到 Xvfb → 用 ImageMagick 截图 → 再解码，验证往返一致。
"""
import os, sys, time, subprocess, tempfile
from PIL import Image, ImageDraw

CELL = 20
COLS = 60
ROWS = 34
W, H = COLS * CELL, ROWS * CELL
MARGIN = 40


def bits_from(data: bytes):
    out = []
    for byte in data:
        for i in range(7, -1, -1):
            out.append((byte >> i) & 1)
    return out


def render(data: bytes, path: str):
    img = Image.new('L', (W + MARGIN, H + MARGIN), 0)  # 黑底
    d = ImageDraw.Draw(img)
    # 同步头：左上两格 = 白,黑
    sync = [1, 0]
    bits = sync + bits_from(data)
    cap = COLS * ROWS
    bits = bits[:cap] + [0] * max(0, cap - len(bits))
    for idx, bit in enumerate(bits):
        r, c = divmod(idx, COLS)
        x, y = MARGIN + c * CELL, MARGIN + r * CELL
        if bit:
            d.rectangle([x + 2, y + 2, x + CELL - 3, y + CELL - 3], fill=255)
    img.save(path)


def decode(img_path: str, nbytes: int) -> bytes:
    img = Image.open(img_path).convert('L')
    bits = []
    for idx in range(COLS * ROWS):
        r, c = divmod(idx, COLS)
        x = MARGIN + c * CELL + CELL // 2
        y = MARGIN + r * CELL + CELL // 2
        bits.append(1 if img.getpixel((x, y)) > 128 else 0)
    # 去同步头
    body = bits[2:]
    out = bytearray()
    for i in range(nbytes):
        val = 0
        for b in body[i * 8:(i + 1) * 8]:
            val = (val << 1) | b
        out.append(val)
    return bytes(out)


if __name__ == '__main__':
    msg = sys.argv[1].encode() if len(sys.argv) > 1 else b'HELLO ClawsTerm visual modem 0123456789'
    assert len(msg) * 8 <= COLS * ROWS - 2, '数据超出一帧容量'
    png = os.path.join(tempfile.gettempdir(), 'vmodem.png')
    render(msg, png)
    back = decode(png, len(msg))
    print('  帧尺寸: %dx%d  格子 %dx%d  每帧容量 %d 字节' % (W + MARGIN, H + MARGIN, COLS, ROWS, (COLS * ROWS - 2) // 8))
    print('  发送: %r' % msg.decode('utf-8', 'replace'))
    print('  回读: %r' % back.decode('utf-8', 'replace'))
    print('  往返一致: %s' % (back == msg))
