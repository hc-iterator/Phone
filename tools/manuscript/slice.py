r"""slice.py —— 把整页手稿切成"可读的条"

为什么需要它：read_image（以及任何视觉模型）看整页时会把图缩到 ~1000px 宽，
手写字就变成黑线团。必须**先切条 + 放大**再看，否则转写全是猜的。

用法：
  python slice.py <输入图> <输出目录> [条数=4] [放大=2.0] [旋转=0]

旋转：照片横着拍的用 90 或 270 把正文转正（90=顺时针）。
输出：<输出目录>\strip1.png ... stripN.png（每条略有重叠，避免切断行）
"""
import os
import sys

import cv2
import numpy as np


def imread_cn(path):
    return cv2.imdecode(np.fromfile(path, dtype=np.uint8), cv2.IMREAD_COLOR)


def imwrite_cn(path, img):
    ok, buf = cv2.imencode(".png", img)
    if not ok:
        raise RuntimeError("encode failed: %s" % path)
    buf.tofile(path)


def main():
    if len(sys.argv) < 3:
        print(__doc__)
        return 2
    src, dst = sys.argv[1], sys.argv[2]
    n = int(sys.argv[3]) if len(sys.argv) > 3 else 4
    scale = float(sys.argv[4]) if len(sys.argv) > 4 else 2.0
    rot = int(sys.argv[5]) if len(sys.argv) > 5 else 0

    img = imread_cn(src)
    if img is None:
        print("SOURCE-UNREADABLE %s" % src)
        return 3

    if rot not in (0, 90, 180, 270):
        print("BAD-ROTATE %d (只接受 0/90/180/270)" % rot)
        return 4
    if rot:
        # cv2 的 ROTATE_90_CLOCKWISE 是顺时针
        img = cv2.rotate(img, {
            90: cv2.ROTATE_90_CLOCKWISE,
            180: cv2.ROTATE_180,
            270: cv2.ROTATE_90_COUNTERCLOCKWISE,
        }[rot])

    h, w = img.shape[:2]
    os.makedirs(dst, exist_ok=True)
    pad = max(20, h // (n * 6))          # 条与条之间留一点重叠
    made = []
    for i in range(n):
        y0 = max(0, h * i // n - pad)
        y1 = min(h, h * (i + 1) // n + pad)
        band = img[y0:y1, :]
        if scale != 1.0:
            band = cv2.resize(band, None, fx=scale, fy=scale, interpolation=cv2.INTER_CUBIC)
        out = os.path.join(dst, "strip%d.png" % (i + 1))
        imwrite_cn(out, band)
        made.append((out, band.shape[1], band.shape[0], os.path.getsize(out)))

    print("ROTATE=%d SIZE=%dx%d STRIPS=%d" % (rot, w, h, len(made)))
    for out, bw, bh, bs in made:
        print("  %s  %dx%d  %d B" % (os.path.basename(out), bw, bh, bs))
    print("SLICE-OK")
    return 0


if __name__ == "__main__":
    sys.exit(main())
