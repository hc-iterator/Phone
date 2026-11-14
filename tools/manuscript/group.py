r"""group.py —— 把一批拍照按"同一张纸"分组

为什么需要：一次拍 30+ 张，里面既有整页，也有各种局部近拍；
"一张照片 = 一页"是错的。转录必须**按纸合并**，否则会把同一页写好几遍、
或者把局部当成独立的一页。

做法：SIFT 特征 + 比率检验 + RANSAC 单应，统计两图之间的**内点数**；
内点数 >= 阈值就认为这两张拍到的是同一张纸（有重叠区域）。
再用并查集把传递关系合并成组。

用法：
  python group.py <图片目录> [--threshold 25] [--width 900]

输出：每行一组，组内按文件名排序；最后一行为机器可读的 JSON。
"""
import glob
import json
import os
import sys

import cv2
import numpy as np


def load_gray(path, width):
    img = cv2.imdecode(np.fromfile(path, dtype=np.uint8), cv2.IMREAD_GRAYSCALE)
    if img is None:
        return None
    h, w = img.shape[:2]
    if w > width:
        sc = width / float(w)
        img = cv2.resize(img, None, fx=sc, fy=sc, interpolation=cv2.INTER_AREA)
    return img


def inliers(des_a, des_b, kp_a, kp_b, ratio=0.75):
    if des_a is None or des_b is None or len(des_a) < 10 or len(des_b) < 10:
        return 0
    bf = cv2.BFMatcher()
    try:
        matches = bf.knnMatch(des_a, des_b, k=2)
    except cv2.error:
        return 0
    good = [m for m, n in (p for p in matches if len(p) == 2) if m.distance < ratio * n.distance]
    if len(good) < 12:
        return 0
    src = np.float32([kp_a[m.queryIdx].pt for m in good]).reshape(-1, 1, 2)
    dst = np.float32([kp_b[m.trainIdx].pt for m in good]).reshape(-1, 1, 2)
    H, mask = cv2.findHomography(src, dst, cv2.RANSAC, 4.0)
    if H is None or mask is None:
        return 0
    return int(mask.sum())


class DSU:
    def __init__(self, n):
        self.p = list(range(n))

    def find(self, x):
        while self.p[x] != x:
            self.p[x] = self.p[self.p[x]]
            x = self.p[x]
        return x

    def union(self, a, b):
        ra, rb = self.find(a), self.find(b)
        if ra != rb:
            self.p[rb] = ra


def main():
    if len(sys.argv) < 2:
        print(__doc__)
        return 2
    src = sys.argv[1]
    thresh = int(sys.argv[3]) if len(sys.argv) > 3 else 25
    width = int(sys.argv[5]) if len(sys.argv) > 5 else 900

    files = sorted(glob.glob(os.path.join(src, "*.jpg")) + glob.glob(os.path.join(src, "*.png")))
    if not files:
        print("NO-IMAGES")
        return 3

    sift = cv2.SIFT_create(nfeatures=4000)
    feats = []
    for f in files:
        g = load_gray(f, width)
        if g is None:
            feats.append((None, None))
            continue
        kp, des = sift.detectAndCompute(g, None)
        feats.append((kp, des))

    n = len(files)
    dsu = DSU(n)
    edges = []
    for i in range(n):
        for j in range(i + 1, n):
            c = inliers(feats[i][1], feats[j][1], feats[i][0], feats[j][0])
            if c >= thresh:
                dsu.union(i, j)
                edges.append((os.path.basename(files[i]), os.path.basename(files[j]), c))

    groups = {}
    for i in range(n):
        groups.setdefault(dsu.find(i), []).append(os.path.basename(files[i]))

    ordered = sorted(groups.values(), key=lambda g: g[0])
    print("GROUPS=%d IMAGES=%d THRESHOLD=%d" % (len(ordered), n, thresh))
    for k, g in enumerate(ordered, 1):
        print("  纸%d (%d 张): %s" % (k, len(g), ", ".join(g)))
    print("EDGES:")
    for a, b, c in edges:
        print("  %s -- %s  inliers=%d" % (a, b, c))
    print("JSON " + json.dumps({"threshold": thresh, "groups": ordered,
                                "edges": [{"a": a, "b": b, "inliers": c} for a, b, c in edges]},
                               ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main())
