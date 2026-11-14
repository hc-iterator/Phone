#!/usr/bin/env python3
"""vmodem_gui3 —— 显示 vmodem64（128 档 + 奇偶 + 汉明）的画面，内容变化自动刷新。"""
import os, sys, tkinter as tk
sys.path.insert(0, '/home/user')
from PIL import Image, ImageTk
import vmodem64 as V

SRC = '/tmp/vmodem_in.bin'
DEMO = b'ClawsTerm 128-level link ready'

root = tk.Tk()
root.overrideredirect(True)
root.geometry('1280x800+0+0')
root.configure(bg='black')
lbl = tk.Label(root, bd=0, bg='black')
lbl.place(x=0, y=0)
last = [None]


def payload():
    try:
        with open(SRC, 'rb') as f:
            d = f.read()
        return (d or DEMO)[:V.CAP_BYTES]
    except OSError:
        return DEMO


def tick():
    data = payload()
    if data != last[0]:
        png = '/tmp/vmodem64_frame.png'
        V.render(data, png)
        img = ImageTk.PhotoImage(Image.open(png))
        lbl.configure(image=img)
        lbl.image = img
        last[0] = data
        root.title('vmodem64 %d B' % len(data))
    root.after(200, tick)


print('  单元 %d  每帧 %d 字节' % (len(V.DATA_CELLS), V.CAP_BYTES))
tick()
root.mainloop()
