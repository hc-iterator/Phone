#!/usr/bin/env python3
"""vmodem_gui2 —— 把 vmodem_qr 的画面显示在 X 上，内容变化自动重画。"""
import os, sys, tkinter as tk
sys.path.insert(0, '/home/user')
from PIL import Image, ImageTk
import vmodem_qr as V

V.MOD = 4
V.COLS, V.ROWS = 300, 190
V.FINDER = V.finder_cells()
V.FINDER_BOXES = [(0, 0), (0, V.COLS - 7), (V.ROWS - 7, 0)]
V.RESERVED = V.reserved()
V.DATA_CELLS = [(r, c) for r in range(V.ROWS) for c in range(V.COLS) if (r, c) not in V.RESERVED]
V.CAP_BITS = len(V.DATA_CELLS)
V.CAP_BYTES = V.CAP_BITS // 8

SRC = '/tmp/vmodem_in.bin'
DEMO = b'ClawsTerm visual link ready'


def payload():
    try:
        with open(SRC, 'rb') as f:
            d = f.read()
        return d or DEMO
    except OSError:
        return DEMO


root = tk.Tk()
root.title('vmodem')
root.overrideredirect(True)
root.configure(bg='black')
label = tk.Label(root, bd=0, bg='black')
label.place(x=0, y=0)
last = None


def tick():
    global last
    data = payload()[:V.CAP_BYTES]
    if data != last:
        png = '/tmp/vmodem_frame.png'
        V.render(data, png)
        img = ImageTk.PhotoImage(Image.open(png))
        label.configure(image=img)
        label.image = img
        root.geometry('1280x800+0+0')
        root.title('vmodem %d B' % len(data))
        last = data
    root.after(200, tick)


tick()
print('  画布 %dx%d  每帧 %d 字节' % ((V.COLS + 2 * V.QS) * V.MOD, (V.ROWS + 2 * V.QS) * V.MOD, V.CAP_BYTES))
root.mainloop()

