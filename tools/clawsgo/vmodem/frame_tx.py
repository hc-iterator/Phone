#!/usr/bin/env python3
"""frame_tx —— 把文件字节直接铺成整屏像素（每像素 3 字节 R,G,B）。

无灰度、无档位：像素就是数据。校验交给上层（CRC/汉明）。
"""
import sys, os, tkinter as tk
from PIL import Image, ImageTk

W, H = 1280, 800
CAP = W * H * 3


def load(path):
    with open(path, 'rb') as f:
        data = f.read(CAP)
    return data + b'\x00' * (CAP - len(data))


def to_image(data):
    img = Image.frombytes('RGB', (W, H), data)
    return img


if __name__ == '__main__':
    src = sys.argv[1] if len(sys.argv) > 1 else '/tmp/payload.bin'
    data = load(src)
    img = to_image(data)
    img.save('/tmp/frame.png')
    root = tk.Tk()
    root.overrideredirect(True)
    root.geometry('%dx%d+0+0' % (W, H))
    root.configure(bg='black')
    lbl = tk.Label(root, bd=0, bg='black')
    lbl.place(x=0, y=0)
    ph = ImageTk.PhotoImage(img)
    lbl.configure(image=ph)
    lbl.image = ph
    print('  显示 %d 字节（容量 %d）' % (os.path.getsize(src), CAP))
    root.mainloop()
