#!/usr/bin/env python3
"""vmodem_gui —— 在 X 上开一个窗口，把数据画成黑白格子。

用法（容器内）:
    DISPLAY=:99 python3 vmodem_gui.py            # 显示 /tmp/vmodem_in.bin 的内容
    echo -n "text" > /tmp/vmodem_in.bin         # 换内容，窗口自动刷新

布局：左上角 2 格同步头（白,黑），随后按行优先排数据位；1=白 0=黑。
"""
import os, time, tkinter as tk

CELL = 20
COLS = 60
ROWS = 34
MARGIN = 20
SRC = '/tmp/vmodem_in.bin'
DEMO = b'ClawsTerm visual modem: hello from the cloud host! 0123456789'


def bits_from(data):
    out = []
    for byte in data:
        for i in range(7, -1, -1):
            out.append((byte >> i) & 1)
    return out


def read_payload():
    try:
        with open(SRC, 'rb') as f:
            data = f.read()
        return data or DEMO
    except OSError:
        return DEMO


class App:
    def __init__(self, root):
        self.root = root
        w = MARGIN * 2 + COLS * CELL
        h = MARGIN * 2 + ROWS * CELL
        root.geometry('%dx%d+0+0' % (w, h))
        root.configure(bg='black')
        self.canvas = tk.Canvas(root, width=w, height=h, bg='black', highlightthickness=0)
        self.canvas.pack()
        self.rects = []
        for idx in range(COLS * ROWS):
            r, c = divmod(idx, COLS)
            x = MARGIN + c * CELL
            y = MARGIN + r * CELL
            self.rects.append(self.canvas.create_rectangle(
                x + 2, y + 2, x + CELL - 3, y + CELL - 3, fill='black', outline=''))
        self.last = None
        self.tick()

    def draw(self, data):
        bits = [1, 0] + bits_from(data)
        cap = COLS * ROWS
        bits = bits[:cap] + [0] * max(0, cap - len(bits))
        for idx, bit in enumerate(bits):
            self.canvas.itemconfigure(self.rects[idx], fill='white' if bit else 'black')

    def tick(self):
        data = read_payload()
        if data != self.last:
            self.draw(data)
            self.last = data
            self.root.title('vmodem %d bytes' % len(data))
        self.root.after(300, self.tick)


if __name__ == '__main__':
    root = tk.Tk()
    root.title('vmodem')
    root.overrideredirect(True)
    App(root)
    root.mainloop()
