#!/usr/bin/env python3
"""frame_tx3 —— 整屏像素当字节 + 块 CRC + 双份冗余。

布局：
  0..27        头（magic/seq/total/blockSize/blockCount）
  28..CAP/2    副本 A：每块 data[BLOCK] + crc32
  CAP/2..CAP   副本 B：同样的块，位置错开半屏，降低同区域同时损坏的概率

接收端逐块先验 A，坏了再验 B。
"""
import sys, struct, zlib, tkinter as tk
from PIL import Image, ImageTk

W, H = 1280, 800
CAP = W * H * 3
HDR = 28
BLOCK = 1024
ENTRY = BLOCK + 4
HALF = (CAP // 2 // ENTRY) * ENTRY   # 对齐到块边界


def build(data, seq=1):
    total = len(data)
    nblocks = (total + BLOCK - 1) // BLOCK or 1
    buf = bytearray(CAP)
    struct.pack_into('<4sIIII', buf, 0, b'CFRM', seq, total, BLOCK, nblocks)
    for i in range(nblocks):
        chunk = data[i * BLOCK:(i + 1) * BLOCK]
        chunk = chunk + b'\x00' * (BLOCK - len(chunk))
        crc = struct.pack('<I', zlib.crc32(chunk) & 0xFFFFFFFF)
        for base in (HDR, HALF):
            off = base + i * ENTRY
            if off + ENTRY > CAP:
                break
            buf[off:off + BLOCK] = chunk
            buf[off + BLOCK:off + ENTRY] = crc
    return bytes(buf), nblocks


if __name__ == '__main__':
    src = sys.argv[1] if len(sys.argv) > 1 else '/tmp/payload.bin'
    maxdata = min(HALF, CAP - HALF) - HDR
    data = open(src, 'rb').read(maxdata)
    frame, nblocks = build(data)
    Image.frombytes('RGB', (W, H), frame).save('/tmp/frame3.png')
    print('  payload %d 字节  块数 %d  双份容量上限 %d' % (len(data), nblocks, maxdata))
    root = tk.Tk()
    root.overrideredirect(True)
    root.geometry('%dx%d+0+0' % (W, H))
    root.configure(bg='black')
    lbl = tk.Label(root, bd=0, bg='black')
    lbl.place(x=0, y=0)
    ph = ImageTk.PhotoImage(Image.open('/tmp/frame3.png'))
    lbl.configure(image=ph)
    lbl.image = ph
    root.mainloop()
