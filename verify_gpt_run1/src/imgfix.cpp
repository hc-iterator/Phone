// imgfix.cpp —— 纯整数/定点为主，无第三方库
#include "imgfix.h"
#include <algorithm>
#include <cmath>
#include <cstring>
#include <chrono>

using Clock = std::chrono::steady_clock;
static double msSince(Clock::time_point t0) {
    return std::chrono::duration<double, std::milli>(Clock::now() - t0).count();
}

void Image::alloc(int width, int height) {
    w = width; h = height;
    pitch = width * 4;
    data.assign(static_cast<size_t>(pitch) * h, 0);
}

// ── ① unsharp mask（积分图求 box 均值，O(n)，整数） ──────────────────────
void sharpen_unsharp(Image& img, int radius, int amountPct) {
    if (radius < 1 || img.w < 3 || img.h < 3) return;
    const int w = img.w, h = img.h;
    std::vector<int> sum(static_cast<size_t>(w + 1) * (h + 1) * 4, 0); // BGRA 四通道积分图
    const size_t stride = static_cast<size_t>(w + 1) * 4;
    for (int y = 0; y < h; ++y) {
        const uint8_t* src = img.row(y);
        int* cur = &sum[static_cast<size_t>(y + 1) * stride];
        const int* prev = &sum[static_cast<size_t>(y) * stride];
        for (int x = 0; x < w; ++x) {
            for (int c = 0; c < 3; ++c) {
                cur[(x + 1) * 4 + c] = prev[(x + 1) * 4 + c] + cur[x * 4 + c] - prev[x * 4 + c] + src[x * 4 + c];
            }
        }
    }
    for (int y = 0; y < h; ++y) {
        uint8_t* dst = img.row(y);
        int y0 = std::max(0, y - radius), y1 = std::min(h - 1, y + radius);
        for (int x = 0; x < w; ++x) {
            int x0 = std::max(0, x - radius), x1 = std::min(w - 1, x + radius);
            int area = (x1 - x0 + 1) * (y1 - y0 + 1);
            for (int c = 0; c < 3; ++c) {
                int a = sum[static_cast<size_t>(y1 + 1) * stride + (x1 + 1) * 4 + c];
                int b = sum[static_cast<size_t>(y0) * stride + (x1 + 1) * 4 + c];
                int d = sum[static_cast<size_t>(y1 + 1) * stride + x0 * 4 + c];
                int e = sum[static_cast<size_t>(y0) * stride + x0 * 4 + c];
                int blur = (a - b - d + e) / area;
                int v = dst[x * 4 + c];
                int sharp = v + (v - blur) * amountPct / 100;
                dst[x * 4 + c] = static_cast<uint8_t>(std::clamp(sharp, 0, 255));
            }
        }
    }
}

// ── ② 灰度 + 降采样（面积平均，检测用） ────────────────────────────────
void to_gray_downscaled(const Image& src, std::vector<uint8_t>& gray, int& gw, int& gh, int targetW) {
    if (targetW < 64) targetW = 64;
    const int step = std::max(1, src.w / targetW);
    gw = src.w / step;
    gh = src.h / step;
    gray.assign(static_cast<size_t>(gw) * gh, 0);
    for (int y = 0; y < gh; ++y) {
        for (int x = 0; x < gw; ++x) {
            int acc = 0, cnt = 0;
            for (int dy = 0; dy < step; ++dy) {
                const uint8_t* p = src.row(y * step + dy);
                for (int dx = 0; dx < step; ++dx) {
                    const uint8_t* px = p + (x * step + dx) * 4;
                    acc += (px[0] * 29 + px[1] * 150 + px[2] * 77) >> 8;
                    ++cnt;
                }
            }
            gray[static_cast<size_t>(y) * gw + x] = static_cast<uint8_t>(acc / std::max(1, cnt));
        }
    }
}

// ── ③ Sobel + NMS + 双阈值 ─────────────────────────────────────────────
static void sobel_mag(const std::vector<uint8_t>& g, int w, int h, std::vector<int>& mag, std::vector<int16_t>& gx, std::vector<int16_t>& gy) {
    mag.assign(static_cast<size_t>(w) * h, 0);
    gx.assign(static_cast<size_t>(w) * h, 0);
    gy.assign(static_cast<size_t>(w) * h, 0);
    for (int y = 1; y < h - 1; ++y) {
        const uint8_t* r0 = &g[static_cast<size_t>(y - 1) * w];
        const uint8_t* r1 = &g[static_cast<size_t>(y) * w];
        const uint8_t* r2 = &g[static_cast<size_t>(y + 1) * w];
        for (int x = 1; x < w - 1; ++x) {
            int a = r0[x - 1], b = r0[x], c = r0[x + 1];
            int d = r1[x - 1], f = r1[x + 1];
            int g0 = r2[x - 1], h0 = r2[x], i0 = r2[x + 1];
            int sx = (c + 2 * f + i0) - (a + 2 * d + g0);
            int sy = (g0 + 2 * h0 + i0) - (a + 2 * b + c);
            size_t idx = static_cast<size_t>(y) * w + x;
            gx[idx] = static_cast<int16_t>(sx);
            gy[idx] = static_cast<int16_t>(sy);
            mag[idx] = std::abs(sx) + std::abs(sy); // L1 近似，省一次乘法
        }
    }
}

void detect_edges(const std::vector<uint8_t>& gray, int gw, int gh,
                  std::vector<int>& edgeX, std::vector<int>& edgeY, std::vector<uint8_t>& edgeCls,
                  DetectStats& stats, StageTimes& t) {
    std::vector<int> mag; std::vector<int16_t> gx, gy;
    auto t0 = Clock::now();
    sobel_mag(gray, gw, gh, mag, gx, gy);
    t.sobel += msSince(t0);

    t0 = Clock::now();
    std::vector<uint8_t> thin(static_cast<size_t>(gw) * gh, 0);
    for (int y = 1; y < gh - 1; ++y) {
        for (int x = 1; x < gw - 1; ++x) {
            size_t i = static_cast<size_t>(y) * gw + x;
            int m = mag[i];
            if (m < 40) continue;
            const int sx = gx[i], sy = gy[i];
            const int ax = std::abs(sx), ay = std::abs(sy);
            int dx1, dy1, dx2, dy2;
            if (ay * 1000 <= ax * 414) { dx1 = -1; dy1 = 0; dx2 = 1; dy2 = 0; }
            else if (ay * 1000 >= ax * 2414) { dx1 = 0; dy1 = -1; dx2 = 0; dy2 = 1; }
            else if ((sx < 0) == (sy < 0)) { dx1 = -1; dy1 = -1; dx2 = 1; dy2 = 1; }
            else { dx1 = -1; dy1 = 1; dx2 = 1; dy2 = -1; }
            int n1 = mag[static_cast<size_t>(y + dy1) * gw + (x + dx1)];
            int n2 = mag[static_cast<size_t>(y + dy2) * gw + (x + dx2)];
            if (m >= n1 && m >= n2) thin[i] = static_cast<uint8_t>(std::min(m, 255));
        }
    }
    t.nms += msSince(t0);

    t0 = Clock::now();
    int strongCount = 0;
    std::vector<uint8_t> strong(thin.size(), 0);
    std::vector<int> queue;
    edgeX.clear(); edgeY.clear(); edgeCls.clear();
    const int marginX = std::max(4, gw / 33), marginY = std::max(4, gh / 33);
    for (int y = marginY; y < gh - marginY; ++y) for (int x = marginX; x < gw - marginX; ++x) {
        size_t i = static_cast<size_t>(y) * gw + x;
        if (thin[i] >= 120) { strong[i] = 1; queue.push_back(static_cast<int>(i)); ++strongCount; }
    }
    for (size_t head = 0; head < queue.size(); ++head) {
        int i = queue[head], y = i / gw, x = i % gw;
        for (int dy = -1; dy <= 1; ++dy) for (int dx = -1; dx <= 1; ++dx) {
            int nx = x + dx, ny = y + dy;
            if (nx < marginX || nx >= gw - marginX || ny < marginY || ny >= gh - marginY) continue;
            size_t ni = static_cast<size_t>(ny) * gw + nx;
            if (!strong[ni] && thin[ni] >= 60) { strong[ni] = 1; queue.push_back(static_cast<int>(ni)); }
        }
    }
    for (size_t i = 0; i < strong.size(); ++i) if (strong[i]) {
        int x = static_cast<int>(i % gw), y = static_cast<int>(i / gw);
        edgeX.push_back(x); edgeY.push_back(y);
        edgeCls.push_back(std::abs(gx[i]) > std::abs(gy[i]) ? 1 : 0);
    }
    t.hysteresis += msSince(t0);
    stats.strongPixels = strongCount;
    stats.edgePoints = static_cast<int>(edgeX.size());
}

// ── ④ 凸包 + 四点选择 ─────────────────────────────────────────────────
struct Pt { int x, y; };
static long long cross(const Pt& o, const Pt& a, const Pt& b) {
    return 1LL * (a.x - o.x) * (b.y - o.y) - 1LL * (a.y - o.y) * (b.x - o.x);
}
static std::vector<Pt> convex_hull(std::vector<Pt> pts) {
    std::sort(pts.begin(), pts.end(), [](const Pt& a, const Pt& b) { return a.x == b.x ? a.y < b.y : a.x < b.x; });
    pts.erase(std::unique(pts.begin(), pts.end(), [](const Pt& a, const Pt& b) { return a.x == b.x && a.y == b.y; }), pts.end());
    if (pts.size() < 3) return {};
    std::vector<Pt> hull(pts.size() * 2);
    size_t k = 0;
    for (size_t i = 0; i < pts.size(); ++i) {
        while (k >= 2 && cross(hull[k - 2], hull[k - 1], pts[i]) <= 0) --k;
        hull[k++] = pts[i];
    }
    for (size_t i = pts.size() - 1, t0 = k + 1; i > 0; --i) {
        while (k >= t0 && cross(hull[k - 2], hull[k - 1], pts[i - 1]) <= 0) --k;
        hull[k++] = pts[i - 1];
    }
    hull.resize(k ? k - 1 : 0);
    return hull;
}
static double poly_area(const Pt* p, int n) {
    long long a = 0;
    for (int i = 0; i < n; ++i) { int j = (i + 1) % n; a += 1LL * p[i].x * p[j].y - 1LL * p[j].x * p[i].y; }
    return std::abs(a) * 0.5;
}
static bool segments_cross(const Pt& a, const Pt& b, const Pt& c, const Pt& d) {
    auto s = [](const Pt& o, const Pt& p, const Pt& q) { return cross(o, p, q); };
    long long d1 = s(c, d, a), d2 = s(c, d, b), d3 = s(a, b, c), d4 = s(a, b, d);
    return ((d1 > 0) != (d2 > 0)) && ((d3 > 0) != (d4 > 0));
}

// ── ④b 亮区分割：纸面比背景亮，先找最大亮块再选四角 ────────────────────
static int otsu_threshold(const std::vector<uint8_t>& g) {
    int hist[256] = { 0 };
    for (uint8_t v : g) ++hist[v];
    double total = static_cast<double>(g.size());
    double sum = 0; for (int i = 0; i < 256; ++i) sum += i * hist[i];
    double sumB = 0, wB = 0, best = -1; int th = 128;
    for (int t = 0; t < 256; ++t) {
        wB += hist[t]; if (wB == 0) continue;
        double wF = total - wB; if (wF == 0) break;
        sumB += t * hist[t];
        double mB = sumB / wB, mF = (sum - sumB) / wF;
        double between = wB * wF * (mB - mF) * (mB - mF);
        if (between > best) { best = between; th = t; }
    }
    return th;
}

static std::vector<uint8_t> bright_region_boundary_band(const std::vector<uint8_t>& gray, int gw, int gh) {
    const size_t count = static_cast<size_t>(gw) * gh;
    std::vector<uint8_t> result(count, 0);
    if (gray.size() != count || gw < 3 || gh < 3) return result;

    const int threshold = std::max(60, otsu_threshold(gray));
    std::vector<uint8_t> bright(count, 0);
    std::vector<int> labels(count, 0), stack;
    for (size_t i = 0; i < count; ++i) bright[i] = gray[i] > threshold;
    int bestLabel = 0, bestSize = 0, nextLabel = 0;
    for (int y = 0; y < gh; ++y) for (int x = 0; x < gw; ++x) {
        const size_t start = static_cast<size_t>(y) * gw + x;
        if (!bright[start] || labels[start]) continue;
        ++nextLabel;
        int size = 0;
        stack.clear(); stack.push_back(static_cast<int>(start)); labels[start] = nextLabel;
        while (!stack.empty()) {
            const int pos = stack.back(); stack.pop_back(); ++size;
            const int py = pos / gw, px = pos % gw;
            const int dx[4] = { 1, -1, 0, 0 }, dy[4] = { 0, 0, 1, -1 };
            for (int k = 0; k < 4; ++k) {
                const int nx = px + dx[k], ny = py + dy[k];
                if (nx < 0 || ny < 0 || nx >= gw || ny >= gh) continue;
                const size_t ni = static_cast<size_t>(ny) * gw + nx;
                if (bright[ni] && !labels[ni]) { labels[ni] = nextLabel; stack.push_back(static_cast<int>(ni)); }
            }
        }
        if (size > bestSize) { bestSize = size; bestLabel = nextLabel; }
    }
    if (bestLabel == 0 || bestSize < count / 20) return result;

    std::vector<uint8_t> boundary(count, 0);
    for (int y = 0; y < gh; ++y) for (int x = 0; x < gw; ++x) {
        const size_t i = static_cast<size_t>(y) * gw + x;
        if (labels[i] != bestLabel) continue;
        bool edge = x == 0 || y == 0 || x == gw - 1 || y == gh - 1;
        for (int dy = -1; dy <= 1 && !edge; ++dy) for (int dx = -1; dx <= 1; ++dx) {
            const int nx = x + dx, ny = y + dy;
            if (nx < 0 || ny < 0 || nx >= gw || ny >= gh || labels[static_cast<size_t>(ny) * gw + nx] != bestLabel) { edge = true; break; }
        }
        if (edge) boundary[i] = 1;
    }
    // Admit a narrow band on either side of the threshold boundary, including frame-touching paper.
    const int radius = std::max(2, std::min(gw, gh) / 180);
    for (int y = 0; y < gh; ++y) for (int x = 0; x < gw; ++x) {
        bool near = false;
        for (int dy = -radius; dy <= radius && !near; ++dy) for (int dx = -radius; dx <= radius; ++dx) {
            const int nx = x + dx, ny = y + dy;
            if (nx >= 0 && ny >= 0 && nx < gw && ny < gh && boundary[static_cast<size_t>(ny) * gw + nx]) { near = true; break; }
        }
        if (near) result[static_cast<size_t>(y) * gw + x] = 1;
    }
    return result;
}

static bool detect_paper_bright(const std::vector<uint8_t>& gray, int gw, int gh,
                                Quad& quad, DetectStats& stats, StageTimes& t) {
    auto t0 = Clock::now();
    const int th = std::max(60, otsu_threshold(gray));
    std::vector<uint8_t> mask(static_cast<size_t>(gw) * gh, 0);
    for (size_t i = 0; i < gray.size(); ++i) mask[i] = gray[i] > th ? 1 : 0;

    // 开运算（3x3 腐蚀两次 + 膨胀两次）：去掉桌垫上的白色细字与线材
    auto erode = [&](std::vector<uint8_t>& m) {
        std::vector<uint8_t> o(m.size(), 0);
        for (int y = 1; y < gh - 1; ++y) for (int x = 1; x < gw - 1; ++x) {
            size_t i = static_cast<size_t>(y) * gw + x;
            if (!m[i]) continue;
            bool all = true;
            for (int dy = -1; dy <= 1 && all; ++dy) for (int dx = -1; dx <= 1; ++dx)
                if (!m[static_cast<size_t>(y + dy) * gw + (x + dx)]) { all = false; break; }
            o[i] = all ? 1 : 0;
        }
        m.swap(o);
    };
    auto dilate = [&](std::vector<uint8_t>& m) {
        std::vector<uint8_t> o(m.size(), 0);
        for (int y = 1; y < gh - 1; ++y) for (int x = 1; x < gw - 1; ++x) {
            size_t i = static_cast<size_t>(y) * gw + x;
            if (!m[i]) continue;
            for (int dy = -1; dy <= 1; ++dy) for (int dx = -1; dx <= 1; ++dx)
                o[static_cast<size_t>(y + dy) * gw + (x + dx)] = 1;
        }
        m.swap(o);
    };
    erode(mask); erode(mask); dilate(mask); dilate(mask);

    // 最大连通域（4 邻域，栈式 BFS）
    std::vector<int> label(static_cast<size_t>(gw) * gh, 0);
    int bestLabel = 0, bestSize = 0, cur = 0;
    std::vector<int> stack;
    for (int y = 0; y < gh; ++y) for (int x = 0; x < gw; ++x) {
        size_t i = static_cast<size_t>(y) * gw + x;
        if (!mask[i] || label[i]) continue;
        ++cur; int size = 0;
        stack.clear(); stack.push_back(static_cast<int>(i)); label[i] = cur;
        while (!stack.empty()) {
            int q = stack.back(); stack.pop_back(); ++size;
            int qy = q / gw, qx = q % gw;
            const int dxs[4] = { 1, -1, 0, 0 }, dys[4] = { 0, 0, 1, -1 };
            for (int k = 0; k < 4; ++k) {
                int nx = qx + dxs[k], ny = qy + dys[k];
                if (nx < 0 || ny < 0 || nx >= gw || ny >= gh) continue;
                size_t ni = static_cast<size_t>(ny) * gw + nx;
                if (mask[ni] && !label[ni]) { label[ni] = cur; stack.push_back(static_cast<int>(ni)); }
            }
        }
        if (size > bestSize) { bestSize = size; bestLabel = cur; }
    }
    if (bestLabel == 0) { stats.rejected = true; stats.rejectReason = "no bright region"; return false; }

    std::vector<Pt> pts;
    for (int y = 0; y < gh; ++y) for (int x = 0; x < gw; ++x)
        if (label[static_cast<size_t>(y) * gw + x] == bestLabel) pts.push_back({ x, y });
    stats.edgePoints = static_cast<int>(pts.size());

    std::vector<Pt> hull = convex_hull(pts);
    stats.hullPoints = static_cast<int>(hull.size());
    if (hull.size() < 4) { stats.rejected = true; stats.rejectReason = "hull < 4"; return false; }

    const double imgArea = static_cast<double>(gw) * gh;
    // 四角 = 凸包上的对角和极值点（旋转矩形也适用，且不会漏掉真角点）
    int iTL = 0, iTR = 0, iBR = 0, iBL = 0;
    double sMin = 1e18, dMax = -1e18, sMax = -1e18, dMin = 1e18;
    for (size_t i = 0; i < hull.size(); ++i) {
        double s = hull[i].x + hull[i].y;
        double d = hull[i].x - hull[i].y;
        if (s < sMin) { sMin = s; iTL = static_cast<int>(i); }
        if (d > dMax) { dMax = d; iTR = static_cast<int>(i); }
        if (s > sMax) { sMax = s; iBR = static_cast<int>(i); }
        if (d < dMin) { dMin = d; iBL = static_cast<int>(i); }
    }
    Pt q[4] = { hull[iTL], hull[iTR], hull[iBR], hull[iBL] };
    double area = poly_area(q, 4);
    if (area <= 0) { stats.rejected = true; stats.rejectReason = "degenerate quad"; return false; }
    stats.quadAreaRatio = area / imgArea;
    if (stats.quadAreaRatio < 0.10) { stats.rejected = true; stats.rejectReason = "bright region too small"; return false; }

    // 顺时针 + 起点左上
    double cx = 0, cy = 0; for (int i = 0; i < 4; ++i) { cx += q[i].x; cy += q[i].y; } cx /= 4; cy /= 4;
    std::sort(q, q + 4, [&](const Pt& a, const Pt& b) { return std::atan2(a.y - cy, a.x - cx) < std::atan2(b.y - cy, b.x - cx); });
    int start = 0; double bs = 1e18;
    for (int i = 0; i < 4; ++i) { double s = q[i].x + q[i].y; if (s < bs) { bs = s; start = i; } }
    for (int i = 0; i < 4; ++i) {
        quad.x[i] = q[(start + i) % 4].x;
        quad.y[i] = q[(start + i) % 4].y;
        quad.virt[i] = (quad.x[i] <= 0 || quad.y[i] <= 0 || quad.x[i] >= gw - 1 || quad.y[i] >= gh - 1);
    }
    double e[4];
    for (int i = 0; i < 4; ++i) { int j = (i + 1) % 4; e[i] = std::hypot(quad.x[j] - quad.x[i], quad.y[j] - quad.y[i]); }
    stats.aspect = (e[1] + e[3] > 0) ? ((e[0] + e[2]) / (e[1] + e[3])) : 0;
    quad.valid = true;
    t.quad += msSince(t0);
    return true;
}

// ── ④ RANSAC：水平组 / 垂直组各拟合两条线，两两求交得四角 ───────────────
struct LnF { double a, b, c; };
static LnF line2(double x1, double y1, double x2, double y2) {
    double a = y1 - y2, b = x2 - x1, c = x1 * y2 - x2 * y1;
    double n = std::hypot(a, b);
    if (n < 1e-12) return { 0, 0, 0 };
    return { a / n, b / n, c / n };
}
static double distL(const LnF& l, double x, double y) { return std::abs(l.a * x + l.b * y + l.c); }

static bool ransac_line(const std::vector<Pt>& pts, double tol, int expectedAxis, int minSpan, LnF& best, std::vector<int>& inliers) {
    const int n = static_cast<int>(pts.size());
    if (n < 8) return false;
    unsigned seed = 12345u + static_cast<unsigned>(n * 2654435761u + expectedAxis * 1013904223u);
    auto rnd = [&]() { seed = seed * 1103515245u + 12345u; return (seed >> 8) & 0x7fffffffu; };
    int bestCount = 0;
    for (int it = 0; it < 120; ++it) {
        int i = static_cast<int>(rnd() % n), j = static_cast<int>(rnd() % n);
        if (i == j) continue;
        LnF l = line2(pts[i].x, pts[i].y, pts[j].x, pts[j].y);
        if (l.a == 0 && l.b == 0 && l.c == 0) continue;
        int cnt = 0;
        for (int k = 0; k < n; ++k) if (distL(l, pts[k].x, pts[k].y) <= tol) ++cnt;
        int minCoord = INT_MAX, maxCoord = INT_MIN;
        for (int k = 0; k < n; ++k) if (distL(l, pts[k].x, pts[k].y) <= tol) {
            const int coord = expectedAxis == 0 ? pts[k].x : pts[k].y;
            minCoord = std::min(minCoord, coord); maxCoord = std::max(maxCoord, coord);
        }
        if (cnt > bestCount && maxCoord - minCoord >= minSpan) { bestCount = cnt; best = l; }
    }
    if (bestCount < 10) return false;
    inliers.clear();
    for (int k = 0; k < n; ++k) if (distL(best, pts[k].x, pts[k].y) <= tol) inliers.push_back(k);
    return true;
}

// 最小二乘拟合（PCA 方向 + 质心）
static LnF fit_line_ls(const std::vector<Pt>& pts) {
    double mx = 0, my = 0;
    for (const Pt& p : pts) { mx += p.x; my += p.y; }
    mx /= pts.size(); my /= pts.size();
    double sxx = 0, syy = 0, sxy = 0;
    for (const Pt& p : pts) { double dx = p.x - mx, dy = p.y - my; sxx += dx * dx; syy += dy * dy; sxy += dx * dy; }
    double theta = 0.5 * std::atan2(2 * sxy, sxx - syy); // 主方向
    double dx = std::cos(theta), dy = std::sin(theta);
    double a = -dy, b = dx, c = -(a * mx + b * my);
    return { a, b, c };
}

static bool ransac_two_lines(std::vector<Pt> remaining, double tol, int axis, double centerX, double centerY, LnF out[2]) {
    if (remaining.size() < 20) return false;
    const int minSpan = std::max(12, static_cast<int>(std::min(centerX, centerY) * 0.35));
    for (int lineIndex = 0; lineIndex < 2; ++lineIndex) {
        std::vector<int> inliers;
        if (!ransac_line(remaining, tol, axis, minSpan, out[lineIndex], inliers) || inliers.size() < 10) return false;
        std::vector<Pt> consensus;
        consensus.reserve(inliers.size());
        for (int idx : inliers) consensus.push_back(remaining[idx]);
        out[lineIndex] = fit_line_ls(consensus);
        std::vector<uint8_t> isInlier(remaining.size(), 0);
        for (int idx : inliers) isInlier[idx] = 1;
        std::vector<Pt> next;
        next.reserve(remaining.size() - inliers.size());
        for (size_t i = 0; i < remaining.size(); ++i) if (!isInlier[i]) next.push_back(remaining[i]);
        remaining.swap(next);
        if (lineIndex == 0 && remaining.size() < 10) return false;
    }
    if (axis == 0) {
        if (std::abs(out[0].b) < 1e-9 || std::abs(out[1].b) < 1e-9) return false;
        auto yAt = [centerX](const LnF& l) { return -(l.a * centerX + l.c) / l.b; };
        if (yAt(out[0]) > yAt(out[1])) std::swap(out[0], out[1]);
    }
    else {
        if (std::abs(out[0].a) < 1e-9 || std::abs(out[1].a) < 1e-9) return false;
        auto xAt = [centerY](const LnF& l) { return -(l.b * centerY + l.c) / l.a; };
        if (xAt(out[0]) > xAt(out[1])) std::swap(out[0], out[1]);
    }
    return true;
}

bool detect_quad_lines(const std::vector<int>& xs, const std::vector<int>& ys,
                       const std::vector<uint8_t>& cls, int gw, int gh,
                       Quad& quad, DetectStats& stats, StageTimes& t) {
    quad.valid = false;
    auto t0 = Clock::now();
    if (xs.size() != ys.size() || xs.size() != cls.size()) {
        stats.rejected = true; stats.rejectReason = "edge vector size mismatch"; t.quad += msSince(t0); return false;
    }
    std::vector<Pt> horiz, vert;
    for (size_t i = 0; i < xs.size(); ++i) (cls[i] ? vert : horiz).push_back({ xs[i], ys[i] });
    if (horiz.size() < 20 || vert.size() < 20) { stats.rejected = true; stats.rejectReason = "edge direction groups too small"; t.quad += msSince(t0); return false; }

    const double tol = std::max(1.5, std::min(gw, gh) * 0.008);
    LnF H[2], V[2];
    if (!ransac_two_lines(std::move(horiz), tol, 0, gw * 0.5, gh * 0.5, H)) { stats.rejected = true; stats.rejectReason = "horizontal RANSAC failed"; t.quad += msSince(t0); return false; }
    if (!ransac_two_lines(std::move(vert), tol, 1, gw * 0.5, gh * 0.5, V)) { stats.rejected = true; stats.rejectReason = "vertical RANSAC failed"; t.quad += msSince(t0); return false; }
    t.quad += msSince(t0);

    auto inter = [](const LnF& p, const LnF& q, double& x, double& y) {
        double det = p.a * q.b - q.a * p.b;
        if (std::abs(det) < 1e-9) return false;
        x = (p.b * q.c - q.b * p.c) / det;
        y = (p.c * q.a - q.c * p.a) / det;
        return true;
    };
    // 上/下：按 y 排序；左/右：按 x 排序
    auto yAt = [](const LnF& l, double x) { return (std::abs(l.b) < 1e-9) ? 0.0 : -(l.a * x + l.c) / l.b; };
    auto xAt = [](const LnF& l, double y) { return (std::abs(l.a) < 1e-9) ? 0.0 : -(l.b * y + l.c) / l.a; };
    if (yAt(H[0], gw * 0.5) > yAt(H[1], gw * 0.5)) std::swap(H[0], H[1]);
    if (xAt(V[0], gh * 0.5) > xAt(V[1], gh * 0.5)) std::swap(V[0], V[1]);

    double cx[4], cy[4];
    if (!inter(H[0], V[0], cx[0], cy[0]) || !inter(H[0], V[1], cx[1], cy[1]) ||
        !inter(H[1], V[1], cx[2], cy[2]) || !inter(H[1], V[0], cx[3], cy[3])) {
        t.quad += msSince(t0);
        return false;
    }

    Pt q[4];
    for (int i = 0; i < 4; ++i) q[i] = { static_cast<int>(std::lround(cx[i])), static_cast<int>(std::lround(cy[i])) };
    double area = poly_area(q, 4);
    stats.quadAreaRatio = area / (static_cast<double>(gw) * gh);
    double e[4];
    for (int i = 0; i < 4; ++i) { int j = (i + 1) % 4; e[i] = std::hypot(cx[j] - cx[i], cy[j] - cy[i]); }
    stats.aspect = (e[1] + e[3] > 0) ? ((e[0] + e[2]) / (e[1] + e[3])) : 0;

    auto reject = [&](const char* why) { stats.rejected = true; stats.rejectReason = why; return false; };
    if (std::min({ e[0], e[1], e[2], e[3] }) < std::min(gw, gh) * 0.08) return reject("side too short");
    if (stats.quadAreaRatio < 0.05 || stats.quadAreaRatio > 1.15) return reject("area abnormal");
    if (stats.aspect < 0.2 || stats.aspect > 5.0) return reject("aspect abnormal");
    // Limit extrapolation: intersections far beyond the frame indicate nearly parallel or spurious lines.
    const double margin = std::min(gw, gh) * 0.12;
    for (int i = 0; i < 4; ++i) {
        if (!std::isfinite(cx[i]) || !std::isfinite(cy[i]) || cx[i] < -margin || cy[i] < -margin ||
            cx[i] > gw - 1 + margin || cy[i] > gh - 1 + margin) return reject("corner extrapolation excessive");
    }
    double turn = 0;
    for (int i = 0; i < 4; ++i) {
        Pt a{ static_cast<int>(std::lround(cx[i])), static_cast<int>(std::lround(cy[i])) };
        Pt b{ static_cast<int>(std::lround(cx[(i + 1) % 4])), static_cast<int>(std::lround(cy[(i + 1) % 4])) };
        Pt c{ static_cast<int>(std::lround(cx[(i + 2) % 4])), static_cast<int>(std::lround(cy[(i + 2) % 4])) };
        long long z = cross(a, b, c);
        if (std::abs(z) < static_cast<long long>(std::min(gw, gh) * std::min(gw, gh) * 0.001)) return reject("corner angle degenerate");
        if (i == 0) turn = z;
        else if ((z > 0) != (turn > 0)) return reject("quad not convex");
        quad.x[i] = cx[i]; quad.y[i] = cy[i];
        quad.virt[i] = (cx[i] < 0 || cy[i] < 0 || cx[i] >= gw || cy[i] >= gh);
    }
    quad.valid = true;
    (void)t0;
    return true;
}

bool detect_quad(const std::vector<int>& xs, const std::vector<int>& ys,
                 int gw, int gh, Quad& quad, DetectStats& stats, StageTimes& t) {
    quad.valid = false;
    if (xs.size() < 20) { stats.rejected = true; stats.rejectReason = "edge points too few"; return false; }

    auto t0 = Clock::now();
    std::vector<Pt> pts(xs.size());
    for (size_t i = 0; i < xs.size(); ++i) pts[i] = { xs[i], ys[i] };
    std::vector<Pt> hull = convex_hull(std::move(pts));
    t.hull += msSince(t0);
    stats.hullPoints = static_cast<int>(hull.size());
    if (hull.size() < 4) { stats.rejected = true; stats.rejectReason = "hull < 4"; return false; }

    // 凸包点太多时等距抽样，控制组合数
    std::vector<Pt> cand;
    const size_t MAXC = 24;
    if (hull.size() <= MAXC) cand = hull;
    else {
        cand.reserve(MAXC);
        for (size_t i = 0; i < MAXC; ++i) cand.push_back(hull[i * hull.size() / MAXC]);
    }

    t0 = Clock::now();
    const double imgArea = static_cast<double>(gw) * gh;
    double best = -1; int bi = 0, bj = 0, bk = 0, bl = 0;
    const int n = static_cast<int>(cand.size());
    for (int i = 0; i < n - 3; ++i)
        for (int j = i + 1; j < n - 2; ++j)
            for (int k = j + 1; k < n - 1; ++k)
                for (int l = k + 1; l < n; ++l) {
                    Pt q[4] = { cand[i], cand[j], cand[k], cand[l] };
                    if (segments_cross(q[0], q[1], q[2], q[3]) || segments_cross(q[1], q[2], q[3], q[0])) continue;
                    double a = poly_area(q, 4);
                    if (a > best) { best = a; bi = i; bj = j; bk = k; bl = l; }
                }
    t.quad += msSince(t0);

    Pt q[4] = { cand[bi], cand[bj], cand[bk], cand[bl] };
    // 边线拟合外推：用靠近每条边的凸包点拟合直线，再让相邻边求交，
    // 这样即使纸张一角出画（真实角点在画面外），也能得到虚拟角点。
    {
        struct L { double a, b, c; }; // ax+by+c=0
        auto fitEdge = [&](const Pt& p, const Pt& q) -> L {
            double dx = q.x - p.x, dy = q.y - p.y;
            double len = std::hypot(dx, dy);
            if (len < 1e-9) return { 0, 0, 0 };
            double nx = dx / len, ny = dy / len;
            double tol = std::max(4.0, len * 0.03);
            double sx = 0, sy = 0; int n = 0;
            for (const Pt& h : hull) {
                double t = ((h.x - p.x) * nx + (h.y - p.y) * ny);
                if (t < -0.05 * len || t > 1.05 * len) continue;
                double ex = p.x + t * nx, ey = p.y + t * ny;
                if (std::hypot(h.x - ex, h.y - ey) <= tol) { sx += h.x; sy += h.y; ++n; }
            }
            double cx, cy;
            if (n >= 4) { cx = sx / n; cy = sy / n; }
            else { cx = (p.x + q.x) * 0.5; cy = (p.y + q.y) * 0.5; }
            L l;
            l.a = -ny; l.b = nx;            // 法向
            l.c = -(l.a * cx + l.b * cy);
            return l;
        };
        L lines[4];
        for (int i = 0; i < 4; ++i) lines[i] = fitEdge(q[i], q[(i + 1) % 4]);
        for (int i = 0; i < 4; ++i) {
            const L& l1 = lines[(i + 3) % 4];
            const L& l2 = lines[i];
            double det = l1.a * l2.b - l2.a * l1.b;
            if (std::abs(det) < 1e-12) continue;
            double ix = (-l1.c * l2.b + l2.c * l1.b) / det;
            double iy = (-l2.c * l1.a + l1.c * l2.a) / det;
            // 只在交点不远离原角点时采纳，避免完全跑飞
            double d = std::hypot(ix - q[i].x, iy - q[i].y);
            if (d < 0.6 * gw) {
                q[i].x = ix; q[i].y = iy;
            }
        }
    }

    double area = poly_area(q, 4);
    stats.quadAreaRatio = area / imgArea;

    // 边长与长宽比
    double e[4];
    for (int i = 0; i < 4; ++i) { int j = (i + 1) % 4; e[i] = std::hypot(q[j].x - q[i].x, q[j].y - q[i].y); }
    double minSide = std::min({ e[0], e[1], e[2], e[3] });
    double wAvg = (e[0] + e[2]) * 0.5, hAvg = (e[1] + e[3]) * 0.5;
    stats.aspect = (hAvg > 0) ? (wAvg / hAvg) : 0;

    auto reject = [&](const char* why) { stats.rejected = true; stats.rejectReason = why; return false; };
    if (minSide < std::min(gw, gh) * 0.08) return reject("side too short");
    if (stats.quadAreaRatio < 0.08) return reject("area too small");
    if (stats.quadAreaRatio > 1.60) return reject("area too large");
    for (int i = 0; i < 4; ++i) {
        const Pt& a = q[i]; const Pt& b = q[(i + 1) % 4]; const Pt& c = q[(i + 2) % 4];
        if (cross(a, b, c) <= 0) return reject("non-convex quad");
        if (std::abs(a.x) > 2 * gw || std::abs(a.y) > 2 * gh) return reject("corner extrapolation excessive");
    }
    if (stats.aspect < 0.3 || stats.aspect > 3.2) return reject("aspect abnormal");

    // 顶点排序：按质心角度，顺时针
    double cx = (q[0].x + q[1].x + q[2].x + q[3].x) / 4.0;
    double cy = (q[0].y + q[1].y + q[2].y + q[3].y) / 4.0;
    std::sort(q, q + 4, [&](const Pt& a, const Pt& b) {
        return std::atan2(a.y - cy, a.x - cx) < std::atan2(b.y - cy, b.x - cx);
    });
    // 让 0 号点是左上（x+y 最小），顺序顺时针
    int start = 0; double bestSum = 1e18;
    for (int i = 0; i < 4; ++i) { double s = q[i].x + q[i].y; if (s < bestSum) { bestSum = s; start = i; } }
    for (int i = 0; i < 4; ++i) {
        quad.x[i] = q[(start + i) % 4].x;
        quad.y[i] = q[(start + i) % 4].y;
        quad.virt[i] = (quad.x[i] < 0 || quad.y[i] < 0 || quad.x[i] >= gw || quad.y[i] >= gh);
    }
    quad.valid = true;
    return true;
}

// ── ⑤ 透视矫正：DLT 求 H，再用 H^-1 逆映射 + 双线性 ─────────────────────
static bool solve_homography(const double src[4][2], const double dst[4][2], double H[3][3]) {
    double A[8][9] = { 0 };
    for (int i = 0; i < 4; ++i) {
        double x = src[i][0], y = src[i][1], u = dst[i][0], v = dst[i][1];
        int r = 2 * i;
        A[r][0] = x; A[r][1] = y; A[r][2] = 1; A[r][3] = 0; A[r][4] = 0; A[r][5] = 0; A[r][6] = -u * x; A[r][7] = -u * y; A[r][8] = u;
        A[r + 1][0] = 0; A[r + 1][1] = 0; A[r + 1][2] = 0; A[r + 1][3] = x; A[r + 1][4] = y; A[r + 1][5] = 1; A[r + 1][6] = -v * x; A[r + 1][7] = -v * y; A[r + 1][8] = v;
    }
    for (int col = 0; col < 8; ++col) {
        int piv = col;
        for (int r = col + 1; r < 8; ++r) if (std::abs(A[r][col]) > std::abs(A[piv][col])) piv = r;
        if (std::abs(A[piv][col]) < 1e-12) return false; // 退化（共线等）
        if (piv != col) for (int c = col; c < 9; ++c) std::swap(A[piv][c], A[col][c]);
        double d = A[col][col];
        for (int c = col; c < 9; ++c) A[col][c] /= d;
        for (int r = 0; r < 8; ++r) {
            if (r == col) continue;
            double f = A[r][col];
            if (f == 0) continue;
            for (int c = col; c < 9; ++c) A[r][c] -= f * A[col][c];
        }
    }
    for (int i = 0; i < 8; ++i) H[i / 3][i % 3] = A[i][8];
    H[2][0] = A[6][8]; H[2][1] = A[7][8]; H[2][2] = 1.0;
    return true;
}

bool warp_perspective(const Image& src, const Quad& quad, Image& dst, StageTimes& t) {
    if (!quad.valid) return false;
    auto t0 = Clock::now();
    // 输出尺寸：取对边长均值
    auto dist = [](double x1, double y1, double x2, double y2) { return std::hypot(x2 - x1, y2 - y1); };
    double wTop = dist(quad.x[0], quad.y[0], quad.x[1], quad.y[1]);
    double wBot = dist(quad.x[3], quad.y[3], quad.x[2], quad.y[2]);
    double hL = dist(quad.x[0], quad.y[0], quad.x[3], quad.y[3]);
    double hR = dist(quad.x[1], quad.y[1], quad.x[2], quad.y[2]);
    int outW = std::max(32, static_cast<int>((wTop + wBot) * 0.5));
    int outH = std::max(32, static_cast<int>((hL + hR) * 0.5));
    // 限制输出尺寸，避免异常四边形放大到离谱
    outW = std::min(outW, src.w * 2);
    outH = std::min(outH, src.h * 2);
    dst.alloc(outW, outH);

    double s[4][2] = { {quad.x[0], quad.y[0]}, {quad.x[1], quad.y[1]}, {quad.x[2], quad.y[2]}, {quad.x[3], quad.y[3]} };
    double d[4][2] = { {0, 0}, {double(outW - 1), 0}, {double(outW - 1), double(outH - 1)}, {0, double(outH - 1)} };
    double H[3][3];
    if (!solve_homography(s, d, H)) return false;
    // 逆矩阵（3x3 伴随）
    double a = H[0][0], b = H[0][1], c = H[0][2];
    double dd = H[1][0], e = H[1][1], f = H[1][2];
    double g = H[2][0], h = H[2][1], i = H[2][2];
    double A = e * i - f * h, B = -(dd * i - f * g), C = dd * h - e * g;
    double det = a * A + b * B + c * C;
    if (std::abs(det) < 1e-12) return false;
    double I[3][3] = {
        { A / det, -(b * i - c * h) / det, (b * f - c * e) / det },
        { B / det, (a * i - c * g) / det, -(a * f - c * dd) / det },
        { C / det, -(a * h - b * g) / det, (a * e - b * dd) / det },
    };

    for (int y = 0; y < outH; ++y) {
        uint8_t* row = dst.row(y);
        for (int x = 0; x < outW; ++x) {
            double X = I[0][0] * x + I[0][1] * y + I[0][2];
            double Y = I[1][0] * x + I[1][1] * y + I[1][2];
            double W = I[2][0] * x + I[2][1] * y + I[2][2];
            if (std::abs(W) < 1e-12) continue;
            double sx = X / W, sy = Y / W;
            if (sx < 0 || sy < 0 || sx >= src.w - 1 || sy >= src.h - 1) continue;
            int x0 = static_cast<int>(sx), y0 = static_cast<int>(sy);
            double fx = sx - x0, fy = sy - y0;
            const uint8_t* p00 = src.row(y0) + x0 * 4;
            const uint8_t* p10 = p00 + 4;
            const uint8_t* p01 = src.row(y0 + 1) + x0 * 4;
            const uint8_t* p11 = p01 + 4;
            for (int c = 0; c < 3; ++c) {
                double v = (p00[c] * (1 - fx) + p10[c] * fx) * (1 - fy) + (p01[c] * (1 - fx) + p11[c] * fx) * fy;
                row[x * 4 + c] = static_cast<uint8_t>(std::clamp(v, 0.0, 255.0));
            }
            row[x * 4 + 3] = 255;
        }
    }
    t.warp += msSince(t0);
    return true;
}

// ── ⑥ 再锐化（弱） ─────────────────────────────────────────────────────
void sharpen_weak(Image& img) { sharpen_unsharp(img, 1, 50); }

// ── 调试叠加图 ─────────────────────────────────────────────────────────
static void draw_line(Image& img, double x0, double y0, double x1, double y1, uint8_t r, uint8_t g, uint8_t b) {
    int steps = static_cast<int>(std::max(std::abs(x1 - x0), std::abs(y1 - y0)) * 2.0) + 1;
    for (int i = 0; i <= steps; ++i) {
        double t = static_cast<double>(i) / steps;
        int x = static_cast<int>(x0 + (x1 - x0) * t);
        int y = static_cast<int>(y0 + (y1 - y0) * t);
        for (int dy = -2; dy <= 2; ++dy)
            for (int dx = -2; dx <= 2; ++dx) {
                int px = x + dx, py = y + dy;
                if (px < 0 || py < 0 || px >= img.w || py >= img.h) continue;
                uint8_t* p = img.row(py) + px * 4;
                p[0] = b; p[1] = g; p[2] = r; p[3] = 255;
            }
    }
}

void draw_quad_overlay(Image& img, const Quad& quad, bool virtualCorners[4]) {
    if (!quad.valid) return;
    for (int i = 0; i < 4; ++i) {
        int j = (i + 1) % 4;
        bool virt = virtualCorners && (virtualCorners[i] || virtualCorners[j]);
        if (virt) draw_line(img, quad.x[i], quad.y[i], quad.x[j], quad.y[j], 255, 200, 0); // 黄=外推边
        else draw_line(img, quad.x[i], quad.y[i], quad.x[j], quad.y[j], 255, 40, 40);     // 红=实边
    }
    for (int i = 0; i < 4; ++i) {
        int cx = static_cast<int>(quad.x[i]), cy = static_cast<int>(quad.y[i]);
        for (int dy = -6; dy <= 6; ++dy)
            for (int dx = -6; dx <= 6; ++dx) {
                if (dx * dx + dy * dy > 36) continue;
                int px = cx + dx, py = cy + dy;
                if (px < 0 || py < 0 || px >= img.w || py >= img.h) continue;
                uint8_t* p = img.row(py) + px * 4;
                p[0] = 40; p[1] = 220; p[2] = 40; p[3] = 255;
            }
    }
}

// ── 方向判定：文字行横向 vs 竖向 ────────────────────────────────────────
static Image rotate90(const Image& src) {
    Image dst;
    dst.alloc(src.h, src.w);
    for (int y = 0; y < src.h; ++y) {
        const uint8_t* row = src.row(y);
        for (int x = 0; x < src.w; ++x) {
            uint8_t* p = dst.row(src.w - 1 - x) + y * 4;
            memcpy(p, row + x * 4, 4);
        }
    }
    return dst;
}

static void rotate_clockwise(Image& img) {
    Image dst; dst.alloc(img.h, img.w);
    for (int y = 0; y < img.h; ++y) for (int x = 0; x < img.w; ++x)
        memcpy(dst.row(x) + (img.h - 1 - y) * 4, img.row(y) + x * 4, 4);
    img = std::move(dst);
}
static void rotate_180(Image& img) {
    Image dst; dst.alloc(img.w, img.h);
    for (int y = 0; y < img.h; ++y) for (int x = 0; x < img.w; ++x)
        memcpy(dst.row(img.h - 1 - y) + (img.w - 1 - x) * 4, img.row(y) + x * 4, 4);
    img = std::move(dst);
}

void orient_upright(Image& img, std::string* note) {
    if (img.w < 16 || img.h < 16) return;
    std::vector<double> rowSum(img.h, 0.0), colSum(img.w, 0.0);
    for (int y = 0; y < img.h; ++y) {
        const uint8_t* p = img.row(y);
        for (int x = 0; x < img.w; ++x) {
            int g = (p[x * 4] * 29 + p[x * 4 + 1] * 150 + p[x * 4 + 2] * 77) >> 8;
            double dark = g < 120 ? 1.0 : 0.0;
            rowSum[y] += dark;
            colSum[x] += dark;
        }
    }
    // 周期性打分：文字成行时，行投影在 lag 2..8 上有稳定的自相关峰
    auto periodicity = [](const std::vector<double>& v) {
        double m = 0; for (double x : v) m += x;
        m /= std::max<size_t>(1, v.size());
        double var = 0; for (double x : v) var += (x - m) * (x - m);
        var /= std::max<size_t>(1, v.size());
        if (var <= 1e-9) return 0.0;
        double best = 0;
        for (int lag = 2; lag <= 8; ++lag) {
            double s = 0;
            for (size_t i = 0; i + lag < v.size(); ++i) s += (v[i] - m) * (v[i + lag] - m);
            s /= std::max<size_t>(1, v.size() - lag);
            best = std::max(best, s / var);
        }
        return best;
    };
    double pr = periodicity(rowSum), pc = periodicity(colSum);
    if (pc > pr * 1.05) {
        img = rotate90(img);
        if (note) *note = "rotated90";
    } else if (note) {
        *note = "kept";
    }
}

// ── 整条流水线 ─────────────────────────────────────────────────────────
bool correct_document(const Image& src, Image& out, Quad& quad, DetectStats& stats, StageTimes& t,
                      int sharpenRadius, int sharpenAmountPct, const Quad* annotatedQuad, int rotateClockwiseDegrees) {
    auto tAll = Clock::now();
    Image work = src;

    auto t0 = Clock::now();
    sharpen_unsharp(work, sharpenRadius, sharpenAmountPct);
    t.sharpenPre = msSince(t0);

    t0 = Clock::now();
    std::vector<uint8_t> gray; int gw = 0, gh = 0;
    to_gray_downscaled(work, gray, gw, gh, 480);
    t.gray = msSince(t0);

    std::vector<int> ex, ey; std::vector<uint8_t> ecls;
    detect_edges(gray, gw, gh, ex, ey, ecls, stats, t);
    const std::vector<uint8_t> boundaryBand = bright_region_boundary_band(gray, gw, gh);
    std::vector<int> paperX, paperY; std::vector<uint8_t> paperCls;
    paperX.reserve(ex.size()); paperY.reserve(ey.size()); paperCls.reserve(ecls.size());
    for (size_t i = 0; i < ex.size(); ++i) {
        const size_t pos = static_cast<size_t>(ey[i]) * gw + ex[i];
        if (boundaryBand[pos]) { paperX.push_back(ex[i]); paperY.push_back(ey[i]); paperCls.push_back(ecls[i]); }
    }
    // Restrict RANSAC to the largest bright component boundary; its image-border edge remains eligible.
    ex.swap(paperX); ey.swap(paperY); ecls.swap(paperCls);
    const double scale = static_cast<double>(src.w) / gw;
    Quad detected{};
    const bool autoDetected = detect_quad_lines(ex, ey, ecls, gw, gh, detected, stats, t);
    if (annotatedQuad && annotatedQuad->valid) {
        quad = *annotatedQuad;
        stats.rejectReason = autoDetected ? "annotated quad; auto RANSAC succeeded" : "annotated quad; auto RANSAC failed";
    } else if (autoDetected) {
        quad = detected;
        for (int i = 0; i < 4; ++i) { quad.x[i] *= scale; quad.y[i] *= scale; }
    } else {
        quad.valid = false;
        t.total = msSince(tAll);
        return false;
    }

    if (!warp_perspective(work, quad, out, t)) { t.total = msSince(tAll); return false; }

    std::string orient;
    t0 = Clock::now();
    if (rotateClockwiseDegrees == 90) rotate_clockwise(out);
    else if (rotateClockwiseDegrees == 180) rotate_180(out);
    else if (rotateClockwiseDegrees == 270) { rotate_clockwise(out); rotate_180(out); }
    else if (rotateClockwiseDegrees < 0) orient_upright(out, &orient);
    else orient = "kept";
    t.orientation = msSince(t0);

    t0 = Clock::now();
    sharpen_weak(out);
    t.sharpenPost = msSince(t0);

    t.total = msSince(tAll);
    return true;
}
