#!/usr/bin/env python3
"""frame_tx6 —— 整屏 1280×800 全部当数据，块 CRC + 按 seq 轮转。

块 i 在帧 seq 中放在槽位 (i + seq) % nblocks。
接收端知道 seq 即可还原；反复播放不同 seq，坏位只影响不同块，跨帧累积即可收齐。
"""
import sys, struct, zlib, tkinter as tk
from PIL import Image, ImageTk

W, H = 1280, 800
CAP = W * H * 3
HDR = 28
BLOCK = 1024
ENTRY = BLOCK + 4
NSLOT = (CAP - HDR) // ENTRY


def build(data, seq=0):
    total = len(data)
    nblocks = (total + BLOCK - 1) // BLOCK or 1
    buf = bytearray(CAP)
    struct.pack_into('<4sIIII', buf, 0, b'CFRM', seq, total, BLOCK, nblocks)
    for i in range(nblocks):
        slot = (i + seq) % nblocks
        off = HDR + slot * ENTRY
        if off + ENTRY > CAP:
            continue
        chunk = data[i * BLOCK:(i + 1) * BLOCK]
        chunk += b'\x00' * (BLOCK - len(chunk))
        buf[off:off + BLOCK] = chunk
        struct.pack_into('<II', buf, off + BLOCK, zlib.crc32(chunk) & 0xFFFFFFFF, i)
    return bytes(buf), nblocks


if __name__ == '__main__':
    src = sys.argv[1] if len(sys.argv) > 1 else '/tmp/payload.bin'
    data = open(src, 'rb').read(min(NSLOT * BLOCK, 4 << 20))
    root = tk.Tk()
    root.overrideredirect(True)
    root.geometry('%dx%d+0+0' % (W, H))
    root.configure(bg='black')
    lbl = tk.Label(root, bd=0, bg='black')
    lbl.place(x=0, y=0)
    seq = [0]
    print('  payload %d 字节  槽位 %d' % (len(data), NSLOT))

    def tick():
        frame, nb = build(data, seq[0])
        img = Image.frombytes('RGB', (W, H), frame)
        ph = ImageTk.PhotoImage(img)
        lbl.configure(image=ph)
        lbl.image = ph
        seq[0] = (seq[0] + 1) % max(1, nb)
        root.after(700, tick)

    tick()
    root.mainloop()
