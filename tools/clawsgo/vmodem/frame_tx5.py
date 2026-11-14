#!/usr/bin/env python3
"""frame_tx5 —— 整屏像素当字节，避开光标常驻的右下角。

数据区：x ∈ [0, DW-1], y ∈ [0, DH-1]，其中 DW=1272, DH=796。
帧头 28 字节 + 每块 1024 字节 + 4 字节 CRC32。
"""
import sys, struct, zlib, tkinter as tk
from PIL import Image, ImageTk

W, H = 1280, 800
DW, DH = 1280, 800          # 数据区（右下角留给鼠标）
HDR = 28
BLOCK = 1024
ENTRY = BLOCK + 4
CAP = DW * DH * 3


def build(data, seq=1):
    total = len(data)
    nblocks = (total + BLOCK - 1) // BLOCK or 1
    buf = bytearray(CAP)
    struct.pack_into('<4sIIII', buf, 0, b'CFRM', seq, total, BLOCK, nblocks)
    for i in range(nblocks):
        chunk = data[i * BLOCK:(i + 1) * BLOCK]
        chunk += b'\x00' * (BLOCK - len(chunk))
        off = HDR + i * ENTRY
        if off + ENTRY > CAP:
            break
        buf[off:off + BLOCK] = chunk
        struct.pack_into('<I', buf, off + BLOCK, zlib.crc32(chunk) & 0xFFFFFFFF)
    # 铺到整屏：数据区左上对齐，其余填 0
    screen = bytearray(W * H * 3)
    for y in range(DH):
        src = y * DW * 3
        dst = y * W * 3
        screen[dst:dst + DW * 3] = buf[src:src + DW * 3]
    return bytes(screen), nblocks


if __name__ == '__main__':
    src = sys.argv[1] if len(sys.argv) > 1 else '/tmp/payload.bin'
    data = open(src, 'rb').read(CAP - HDR)
    frame, nblocks = build(data)
    Image.frombytes('RGB', (W, H), frame).save('/tmp/frame5.png')
    print('  payload %d 字节  块数 %d  数据区 %dx%d  容量 %d' % (len(data), nblocks, DW, DH, CAP - HDR))
    root = tk.Tk()
    root.overrideredirect(True)
    root.geometry('%dx%d+0+0' % (W, H))
    root.configure(bg='black')
    lbl = tk.Label(root, bd=0, bg='black')
    lbl.place(x=0, y=0)
    ph = ImageTk.PhotoImage(Image.open('/tmp/frame5.png'))
    lbl.configure(image=ph)
    lbl.image = ph
    root.mainloop()

