"""rectify.py —— 拍歪的纸：找四角 → 透视矫正成矩形 → 轻微锐化

用法: python rectify.py <in.jpg> <out.png> [sharpen]
"""
import sys
import cv2
import numpy as np


def imread_u(p):
    d = np.fromfile(p, dtype=np.uint8)
    return cv2.imdecode(d, cv2.IMREAD_COLOR) if d.size else None


def imwrite_u(p, img):
    ok, buf = cv2.imencode(".png", img, [cv2.IMWRITE_PNG_COMPRESSION, 3])
    if ok:
        buf.tofile(p)
    return ok


def order(pts):
    pts = np.array(pts, dtype=np.float32).reshape(4, 2)
    s = pts.sum(axis=1)
    d = np.diff(pts, axis=1).ravel()
    return np.array([pts[np.argmin(s)], pts[np.argmin(d)], pts[np.argmax(s)], pts[np.argmax(d)]], np.float32)


def main():
    src, dst = sys.argv[1], sys.argv[2]
    sharp = float(sys.argv[3]) if len(sys.argv) > 3 else 0.8
    img = imread_u(src)
    if img is None:
        print("读不到", src)
        return 1
    h, w = img.shape[:2]
    scale = 0.35
    small = cv2.resize(img, None, fx=scale, fy=scale, interpolation=cv2.INTER_AREA)
    g = cv2.cvtColor(small, cv2.COLOR_BGR2GRAY)
    g = cv2.GaussianBlur(g, (5, 5), 0)
    _, th = cv2.threshold(g, 0, 255, cv2.THRESH_BINARY + cv2.THRESH_OTSU)
    th = cv2.morphologyEx(th, cv2.MORPH_CLOSE, cv2.getStructuringElement(cv2.MORPH_RECT, (9, 9)), iterations=3)
    cnts, _ = cv2.findContours(th, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    if not cnts:
        print("找不到纸张轮廓，原样锐化输出")
        out = cv2.addWeighted(img, 1 + sharp, cv2.GaussianBlur(img, (0, 0), 1.2), -sharp, 0)
        imwrite_u(dst, out)
        return 0
    c = max(cnts, key=cv2.contourArea)
    peri = cv2.arcLength(c, True)
    quad = None
    for eps in (0.02, 0.03, 0.05, 0.08):
        ap = cv2.approxPolyDP(c, eps * peri, True)
        if len(ap) == 4:
            quad = ap.reshape(4, 2) / scale
            break
    if quad is None:
        rect = cv2.minAreaRect(c)
        box = cv2.boxPoints(rect) / scale
        quad = box
        print("四点近似失败，改用最小外接矩形")
    q = order(quad)
    (tl, tr, br, bl) = q
    W = int(max(np.linalg.norm(tr - tl), np.linalg.norm(br - bl)))
    H = int(max(np.linalg.norm(bl - tl), np.linalg.norm(br - tr)))
    M = cv2.getPerspectiveTransform(q, np.float32([[0, 0], [W, 0], [W, H], [0, H]]))
    out = cv2.warpPerspective(img, M, (W, H), flags=cv2.INTER_CUBIC)
    out = cv2.addWeighted(out, 1 + sharp, cv2.GaussianBlur(out, (0, 0), 1.2), -sharp, 0)
    imwrite_u(dst, out)
    print(f"{src} 四角={q.tolist()} -> {W}x{H}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
