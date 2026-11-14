#!/usr/bin/env python3
"""vmodem_test —— 黑白格 + 汉明码(12,8)，并测吞吐。

汉明(12,8)：每字节 -> 12 bit（8 数据 + 4 校验），可纠正 1 bit 错误。
布局：每格 1 bit，左上两格同步头（白、黑）。
"""
import os, subprocess, tempfile, time, sys
from PIL import Image, ImageDraw

CELL, COLS, ROWS, MARGIN = 20, 60, 34, 20
W, H = MARGIN * 2 + COLS * CELL, MARGIN * 2 + ROWS * CELL
CAP_BITS = COLS * ROWS - 2
PAYLOAD_BYTES = CAP_BITS // 12  # 每帧可放多少原始字节


def hamming_encode_byte(b):
    """8 数据位 -> 12 位（位置 1..12，1/2/4/8 为校验位）。"""
    data = [(b >> i) & 1 for i in range(7, -1, -1)]  # 高位在前
    out = [0] * 13  # 1-indexed
    di = 0
    for pos in range(1, 13):
        if pos in (1, 2, 4, 8):
            continue
        out[pos] = data[di]
        di += 1
    for p in (1, 2, 4, 8):
        v = 0
        for pos in range(1, 13):
            if pos & p:
                v ^= out[pos]
        out[p] = v
    return out[1:]


def hamming_decode_bits(bits12):
    """12 位 -> (字节, 是否纠正过)。"""
    b = [0] + list(bits12)
    syn = 0
    for p in (1, 2, 4, 8):
        v = 0
        for pos in range(1, 13):
            if pos & p:
                v ^= b[pos]
        if v:
            syn |= p
    corrected = syn != 0
    if corrected and 1 <= syn <= 12:
        b[syn] ^= 1
    val = 0
    for pos in range(1, 13):
        if pos not in (1, 2, 4, 8):
            val = (val << 1) | b[pos]
    return val, corrected


def encode(data):
    bits = []
    for byte in data:
        bits.extend(hamming_encode_byte(byte))
    return bits


def decode(bits):
    out = bytearray()
    fixed = 0
    for i in range(0, len(bits) - 11, 12):
        val, c = hamming_decode_bits(bits[i:i + 12])
        out.append(val)
        fixed += 1 if c else 0
    return bytes(out), fixed


def render(bits, path):
    img = Image.new('L', (W, H), 0)
    d = ImageDraw.Draw(img)
    seq = [1, 0] + bits
    seq = seq[:COLS * ROWS] + [0] * max(0, COLS * ROWS - len(seq))
    for idx, bit in enumerate(seq):
        r, c = divmod(idx, COLS)
        x, y = MARGIN + c * CELL, MARGIN + r * CELL
        if bit:
            d.rectangle([x + 2, y + 2, x + CELL - 3, y + CELL - 3], fill=255)
    img.save(path)


def read_back(path, nbits):
    img = Image.open(path).convert('L')
    out = []
    for idx in range(COLS * ROWS):
        r, c = divmod(idx, COLS)
        out.append(1 if img.getpixel((MARGIN + c * CELL + CELL // 2,
                                      MARGIN + r * CELL + CELL // 2)) > 128 else 0)
    return out[2:2 + nbits]


if __name__ == '__main__':
    msg = (sys.argv[1].encode() if len(sys.argv) > 1 else b'vmodem hamming test')
    msg = msg[:PAYLOAD_BYTES]
    png = os.path.join(tempfile.gettempdir(), 'vmodem_test.png')
    bits = encode(msg)
    print('  每帧容量: %d 字节（汉明12/8 后 %d bit）' % (PAYLOAD_BYTES, PAYLOAD_BYTES * 12))
    print('  画布: %dx%d  格子 %dx%d' % (W, H, COLS, ROWS))

    ROUNDS = 10
    t0 = time.time()
    for i in range(ROUNDS):
        render(bits, png)
        subprocess.run(['import', '-window', 'root', png], check=True,
                       env=dict(os.environ, DISPLAY=':99'), stderr=subprocess.DEVNULL)
        got = read_back(png, len(bits))
        data, fixed = decode(got)
    dt = time.time() - t0
    ok = data == msg
    print('  %d 轮耗时 %.2fs (%.1f 帧/秒)' % (ROUNDS, dt, ROUNDS / dt))
    print('  实测回读: %r' % data.decode('utf-8', 'replace'))
    print('  纠错位: %d   往返一致: %s' % (fixed, ok))
    print('  有效吞吐: %.1f KB/s（payload，含截图与解码开销）' % (len(msg) * ROUNDS / dt / 1024))


