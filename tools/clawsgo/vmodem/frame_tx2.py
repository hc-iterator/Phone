#!/usr/bin/env python3
"""frame_tx2 —— 整屏像素当字节（每像素 3 字节），带块级 CRC。

帧布局（小端）：
  0   magic  'CFRM'
  4   u32 seq
  8   u32 totalLen
  12  u32 blockSize   （每块数据字节数，固定 1024）
  16  u32 blockCount
  20  保留 8 字节
  28  之后：blockCount 个 (data[blockSize] + crc32[4])
接收端按块校验，坏块可要求重发。
"""
import sys, os, struct, zlib, tkinter as tk
from PIL import Image, ImageTk

W, H = 1280, 800
CAP = W * H * 3
HDR = 28
BLOCK = 1024
ENTRY = BLOCK + 4


def build(data, seq=1):
    total = len(data)
    nblocks = (total + BLOCK - 1) // BLOCK or 1
    buf = bytearray(CAP)
    struct.pack_into('<4sIIII', buf, 0, b'CFRM', seq, total, BLOCK, nblocks)
    off = HDR
    for i in range(nblocks):
        chunk = data[i * BLOCK:(i + 1) * BLOCK]
        chunk = chunk + b'\x00' * (BLOCK - len(chunk))
        if off + ENTRY > CAP:
            break
        buf[off:off + BLOCK] = chunk
        struct.pack_into('<I', buf, off + BLOCK, zlib.crc32(chunk) & 0xFFFFFFFF)
        off += ENTRY
    return bytes(buf), nblocks, off


if __name__ == '__main__':
    src = sys.argv[1] if len(sys.argv) > 1 else '/tmp/payload.bin'
    data = open(src, 'rb').read(CAP - HDR)
    frame, nblocks, used = build(data)
    Image.frombytes('RGB', (W, H), frame).save('/tmp/frame2.png')
    print('  payload %d 字节  块数 %d  占用 %d 字节/帧' % (len(data), nblocks, used))
    root = tk.Tk()
    root.overrideredirect(True)
    root.geometry('%dx%d+0+0' % (W, H))
    root.configure(bg='black')
    lbl = tk.Label(root, bd=0, bg='black')
    lbl.place(x=0, y=0)
    ph = ImageTk.PhotoImage(Image.open('/tmp/frame2.png'))
    lbl.configure(image=ph)
    lbl.image = ph
    root.mainloop()
