// imgfix2.cpp - 5 stage paper pipeline: unsharp -> sobel/NMS/threshold ->
// direction grouped RANSAC lines -> quad -> DLT perspective -> re-sharpen.
// Pure C++/Win32 + EasyX, no third party CV library.
#include "imgfix2.h"

#include <algorithm>
#include <cmath>
#include <cstdio>
#include <cstring>
#include <random>

// ===================== geometry (reused from 图像矫正.cpp) =====================
double PolygonArea2(const PointD2 pts[], int n)
{
    double area = 0.0;
    for (int i = 0; i < n; i++) {
        int j = (i + 1) % n;
        area += pts[i].x * pts[j].y - pts[j].x * pts[i].y;
    }
    return area / 2.0;
}

void EnsureClockwiseOrder2(PointD2 pts[4])
{
    if (PolygonArea2(pts, 4) > 0) std::swap(pts[1], pts[3]);
}

// DLT 8x9, same algorithm as ComputePerspectiveMatrix in 图像锐化\图像矫正.cpp
bool ComputePerspectiveMatrix(const PointD2 src[4], const PointD2 dst[4], double M[3][3])
{
    double A[8][9] = { 0 };
    for (int i = 0; i < 4; i++) {
        int row = 2 * i;
        double x = src[i].x, y = src[i].y;
        double u = dst[i].x, v = dst[i].y;
        A[row][0] = x; A[row][1] = y; A[row][2] = 1;
        A[row][6] = -u * x; A[row][7] = -u * y; A[row][8] = u;
        A[row + 1][3] = x; A[row + 1][4] = y; A[row + 1][5] = 1;
        A[row + 1][6] = -v * x; A[row + 1][7] = -v * y; A[row + 1][8] = v;
    }
    for (int i = 0; i < 8; i++) {
        double maxVal = fabs(A[i][i]);
        int maxRow = i;
        for (int k = i + 1; k < 8; k++) {
            if (fabs(A[k][i]) > maxVal) { maxVal = fabs(A[k][i]); maxRow = k; }
        }
        if (maxVal < 1e-10) return false;
        if (maxRow != i) for (int k = i; k < 9; k++) std::swap(A[i][k], A[maxRow][k]);
        double div = A[i][i];
        for (int k = i; k < 9; k++) A[i][k] /= div;
        for (int k = 0; k < 8; k++) {
            if (k != i && fabs(A[k][i]) > 1e-10) {
                double factor = A[k][i];
                for (int j = i; j < 9; j++) A[k][j] -= factor * A[i][j];
            }
        }
    }
    M[0][0] = A[0][8]; M[0][1] = A[1][8]; M[0][2] = A[2][8];
    M[1][0] = A[3][8]; M[1][1] = A[4][8]; M[1][2] = A[5][8];
    M[2][0] = A[6][8]; M[2][1] = A[7][8]; M[2][2] = 1.0;
    return true;
}

// ================================ basics ====================================
namespace {

inline int Clamp255(int v) { return v < 0 ? 0 : (v > 255 ? 255 : v); }
inline int IAbs(int v) { return v < 0 ? -v : v; }

double NowMs()
{
    static LARGE_INTEGER freq = { 0 };
    if (freq.QuadPart == 0) QueryPerformanceFrequency(&freq);
    LARGE_INTEGER c;
    QueryPerformanceCounter(&c);
    return 1000.0 * (double)c.QuadPart / (double)freq.QuadPart;
}

Bitmap ToBitmap(IMAGE* img)
{
    Bitmap b;
    b.Alloc(img->getwidth(), img->getheight());
    const DWORD* src = GetImageBuffer(img);
    memcpy(b.px.data(), src, (size_t)b.w * b.h * 4);
    return b;
}

// save through a local IMAGE; never return an EasyX IMAGE by value (its copy
// semantics are shallow and the temporary's destructor frees the buffer)
bool SaveBitmap(const Bitmap& b, const wchar_t* path)
{
    IMAGE img;
    img.Resize(b.w, b.h);
    DWORD* dst = GetImageBuffer(&img);
    if (!dst) return false;
    memcpy(dst, b.px.data(), (size_t)b.w * b.h * 4);
    saveimage(path, &img);
    return true;
}

Gray ToGray(const Bitmap& b)
{
    Gray g;
    g.Alloc(b.w, b.h);
    for (int y = 0; y < b.h; y++) {
        const uint32_t* row = &b.px[(size_t)y * b.w];
        uint8_t* out = &g.p[(size_t)y * b.w];
        for (int x = 0; x < b.w; x++) {
            uint32_t c = row[x];
            int r = (int)(c & 0xFF), gg = (int)((c >> 8) & 0xFF), bb = (int)((c >> 16) & 0xFF);
            out[x] = (uint8_t)((r * 77 + gg * 150 + bb * 29) >> 8);   // integer luma
        }
    }
    return g;
}

// separable box blur, running sum -> O(1) per pixel per pass
void BoxBlurH(const Gray& src, Gray& dst, int r)
{
    const int w = src.w, h = src.h;
    dst.Alloc(w, h);
    if (r <= 0) { dst.p = src.p; return; }
    const int win = 2 * r + 1;
    for (int y = 0; y < h; y++) {
        const uint8_t* s = &src.p[(size_t)y * w];
        uint8_t* d = &dst.p[(size_t)y * w];
        int sum = 0;
        for (int x = -r; x <= r; x++) sum += s[std::min(std::max(x, 0), w - 1)];
        for (int x = 0; x < w; x++) {
            d[x] = (uint8_t)(sum / win);
            int add = std::min(x + r + 1, w - 1);
            int sub = std::max(x - r, 0);
            sum += s[add] - s[sub];
        }
    }
}

void BoxBlurV(const Gray& src, Gray& dst, int r)
{
    const int w = src.w, h = src.h;
    dst.Alloc(w, h);
    if (r <= 0) { dst.p = src.p; return; }
    const int win = 2 * r + 1;
    for (int x = 0; x < w; x++) {
        int sum = 0;
        for (int y = -r; y <= r; y++) sum += src.p[(size_t)std::min(std::max(y, 0), h - 1) * w + x];
        for (int y = 0; y < h; y++) {
            dst.p[(size_t)y * w + x] = (uint8_t)(sum / win);
            int add = std::min(y + r + 1, h - 1);
            int sub = std::max(y - r, 0);
            sum += src.p[(size_t)add * w + x] - src.p[(size_t)sub * w + x];
        }
    }
}

// ① / ⑤ unsharp mask, integer only: out = g + (g - blur) * amount / 100
void UnsharpMask(Gray& img, int radius, int amountPct)
{
    Gray tmp, blur;
    BoxBlurH(img, tmp, radius);
    BoxBlurV(tmp, blur, radius);
    const int n = img.w * img.h;
    for (int i = 0; i < n; i++) {
        int g = img.p[i];
        int b = blur.p[i];
        img.p[i] = (uint8_t)Clamp255(g + ((g - b) * amountPct) / 100);
    }
}

// ============================ edge detection ================================
struct EdgeParams { int high = 0, low = 0; };

// ② separable sobel -> NMS -> double threshold
void DetectEdges(const Gray& g, std::vector<int16_t>& gx, std::vector<int16_t>& gy,
                 std::vector<uint8_t>& nms, EdgeParams& ep)
{
    const int w = g.w, h = g.h;
    gx.assign((size_t)w * h, 0);
    gy.assign((size_t)w * h, 0);

    // vertical smooth (rows) then horizontal derivative  -> gx
    std::vector<int16_t> vs((size_t)w * h, 0);
    for (int y = 1; y < h - 1; y++) {
        const uint8_t* r0 = &g.p[(size_t)(y - 1) * w];
        const uint8_t* r1 = &g.p[(size_t)y * w];
        const uint8_t* r2 = &g.p[(size_t)(y + 1) * w];
        int16_t* out = &vs[(size_t)y * w];
        for (int x = 0; x < w; x++) out[x] = (int16_t)(r0[x] + 2 * r1[x] + r2[x]);
    }
    for (int y = 1; y < h - 1; y++) {
        const int16_t* t = &vs[(size_t)y * w];
        int16_t* o = &gx[(size_t)y * w];
        for (int x = 1; x < w - 1; x++) o[x] = (int16_t)(t[x + 1] - t[x - 1]);
    }
    // horizontal smooth (cols) then vertical derivative -> gy
    std::vector<int16_t> hs((size_t)w * h, 0);
    for (int y = 0; y < h; y++) {
        const uint8_t* r = &g.p[(size_t)y * w];
        int16_t* o = &hs[(size_t)y * w];
        for (int x = 1; x < w - 1; x++) o[x] = (int16_t)(r[x - 1] + 2 * r[x] + r[x + 1]);
    }
    for (int y = 1; y < h - 1; y++) {
        const int16_t* a = &hs[(size_t)(y + 1) * w];
        const int16_t* b = &hs[(size_t)(y - 1) * w];
        int16_t* o = &gy[(size_t)y * w];
        for (int x = 0; x < w; x++) o[x] = (int16_t)(a[x] - b[x]);
    }

    // non maximum suppression along the quantised gradient direction
    nms.assign((size_t)w * h, 0);
    std::vector<uint16_t> mag((size_t)w * h, 0);
    for (size_t i = 0; i < (size_t)w * h; i++)
        mag[i] = (uint16_t)(IAbs(gx[i]) + IAbs(gy[i]));

    std::vector<uint32_t> hist(2048, 0);
    for (int y = 1; y < h - 1; y++) {
        for (int x = 1; x < w - 1; x++) {
            const size_t i = (size_t)y * w + x;
            const int m = mag[i];
            if (m < 32) continue;
            const int ax = IAbs(gx[i]), ay = IAbs(gy[i]);
            int n1 = 0, n2 = 0;
            if (ax * 5 > ay * 12) {           // mostly horizontal gradient -> compare left/right
                n1 = mag[i - 1]; n2 = mag[i + 1];
            } else if (ay * 5 > ax * 12) {    // mostly vertical gradient -> compare up/down
                n1 = mag[i - w]; n2 = mag[i + w];
            } else if ((gx[i] > 0) == (gy[i] > 0)) {
                n1 = mag[i - w - 1]; n2 = mag[i + w + 1];
            } else {
                n1 = mag[i - w + 1]; n2 = mag[i + w - 1];
            }
            if (m >= n1 && m > n2) { nms[i] = (uint8_t)(m > 255 ? 255 : m); hist[m > 2047 ? 2047 : m]++; }
        }
    }

    // double threshold: high keeps ~12% of the NMS pixels
    uint32_t total = 0;
    for (int i = 0; i < 2048; i++) total += hist[i];
    uint32_t acc = 0;
    int high = 200;
    for (int i = 2047; i >= 0; i--) {
        acc += hist[i];
        if (acc * 100 >= total * 12) { high = i; break; }
    }
    if (high < 40) high = 40;
    ep.high = high;
    ep.low = high * 40 / 100;
    if (ep.low < 16) ep.low = 16;
}

struct EdgePt { float x, y; int16_t gx, gy; };

void CollectPoints(const std::vector<int16_t>& gx, const std::vector<int16_t>& gy,
                   const std::vector<uint8_t>& nms, int w, int h, int low,
                   const std::vector<uint8_t>* keepMask, std::vector<EdgePt>& pts)
{
    pts.clear();
    for (int y = 1; y < h - 1; y++) {
        for (int x = 1; x < w - 1; x++) {
            size_t i = (size_t)y * w + x;
            if (keepMask && !(*keepMask)[i]) continue;
            int m = IAbs(gx[i]) + IAbs(gy[i]);
            if (m >= low && nms[i]) {
                EdgePt p;
                p.x = (float)x; p.y = (float)y;
                p.gx = gx[i]; p.gy = gy[i];
                pts.push_back(p);
            }
        }
    }
}

// ------------------------- paper silhouette mask ---------------------------
int OtsuThreshold(const Gray& g)
{
    int hist[256] = { 0 };
    for (uint8_t v : g.p) hist[v]++;
    const int total = g.w * g.h;
    double sum = 0;
    for (int i = 0; i < 256; i++) sum += (double)i * hist[i];
    double sumB = 0, wB = 0, best = -1;
    int thr = 128;
    for (int t = 0; t < 256; t++) {
        wB += hist[t];
        if (wB == 0) continue;
        double wF = total - wB;
        if (wF == 0) break;
        sumB += (double)t * hist[t];
        double mB = sumB / wB, mF = (sum - sumB) / wF;
        double between = wB * wF * (mB - mF) * (mB - mF);
        if (between > best) { best = between; thr = t; }
    }
    return thr;
}

// bright connected component (the sheet of paper) + a band around its border
bool MakePaperMask(const Gray& g, uint8_t thr, std::vector<uint8_t>& paper,
                   std::vector<uint8_t>& band, std::vector<uint8_t>& boundary)
{
    const int w = g.w, h = g.h;
    paper.assign((size_t)w * h, 0);
    std::vector<int> label((size_t)w * h, -1);
    std::vector<int> st;
    st.reserve(1 << 16);
    int bestArea = 0, bestId = -1, id = 0;
    for (int y = 0; y < h; y++) {
        for (int x = 0; x < w; x++) {
            size_t s = (size_t)y * w + x;
            if (label[s] >= 0 || g.p[s] <= thr) continue;
            st.clear();
            st.push_back((int)s);
            label[s] = id;
            int area = 0;
            while (!st.empty()) {
                int cur = st.back(); st.pop_back();
                area++;
                int cy = cur / w, cx = cur % w;
                const int nx[4] = { cx - 1, cx + 1, cx, cx };
                const int ny[4] = { cy, cy, cy - 1, cy + 1 };
                for (int k = 0; k < 4; k++) {
                    if (nx[k] < 0 || ny[k] < 0 || nx[k] >= w || ny[k] >= h) continue;
                    int ni = ny[k] * w + nx[k];
                    if (label[ni] >= 0 || g.p[ni] <= thr) continue;
                    label[ni] = id;
                    st.push_back(ni);
                }
            }
            if (area > bestArea) { bestArea = area; bestId = id; }
            id++;
        }
    }
    if (bestId < 0 || bestArea < w * h / 50) return false;

    for (size_t i = 0; i < (size_t)w * h; i++) paper[i] = (label[i] == bestId) ? 1 : 0;

    // fill holes (dark ink inside the sheet must not create inner "borders")
    std::vector<uint8_t> outside((size_t)w * h, 0);
    std::vector<int> q2;
    q2.reserve(1 << 16);
    for (int x = 0; x < w; x++) {
        int idxs[2] = { x, (h - 1) * w + x };
        for (int k = 0; k < 2; k++) if (!paper[idxs[k]] && !outside[idxs[k]]) { outside[idxs[k]] = 1; q2.push_back(idxs[k]); }
    }
    for (int y = 0; y < h; y++) {
        int idxs[2] = { y * w, y * w + w - 1 };
        for (int k = 0; k < 2; k++) if (!paper[idxs[k]] && !outside[idxs[k]]) { outside[idxs[k]] = 1; q2.push_back(idxs[k]); }
    }
    for (size_t head = 0; head < q2.size(); head++) {
        int cur = q2[head];
        int cy = cur / w, cx = cur % w;
        const int nx[4] = { cx - 1, cx + 1, cx, cx };
        const int ny[4] = { cy, cy, cy - 1, cy + 1 };
        for (int k = 0; k < 4; k++) {
            if (nx[k] < 0 || ny[k] < 0 || nx[k] >= w || ny[k] >= h) continue;
            int ni = ny[k] * w + nx[k];
            if (paper[ni] || outside[ni]) continue;
            outside[ni] = 1;
            q2.push_back(ni);
        }
    }
    for (size_t i = 0; i < (size_t)w * h; i++) if (!paper[i] && !outside[i]) paper[i] = 1;


    // border of the component, then widen by 3 px so the sobel ridge is included
    band.assign((size_t)w * h, 0);
    boundary.assign((size_t)w * h, 0);
    for (int y = 0; y < h; y++) {
        for (int x = 0; x < w; x++) {
            size_t i = (size_t)y * w + x;
            if (!paper[i]) continue;
            bool edge = false;
            for (int dy = -1; dy <= 1 && !edge; dy++) {
                for (int dx = -1; dx <= 1 && !edge; dx++) {
                    int nx = x + dx, ny = y + dy;
                    if (nx < 0 || ny < 0 || nx >= w || ny >= h) { edge = true; break; }
                    if (!paper[(size_t)ny * w + nx]) edge = true;
                }
            }
            if (edge) { band[i] = 1; boundary[i] = 1; }
        }
    }
    // widen the band by 3 px so the sobel ridge (1-2 px off the mask border) is included
    if (!band.empty()) {
        for (int pass = 0; pass < 3; pass++) {
            std::vector<uint8_t> nb = band;
            for (int y = 1; y < h - 1; y++) {
                for (int x = 1; x < w - 1; x++) {
                    size_t i = (size_t)y * w + x;
                    if (nb[i] || i == 0 || i + w >= band.size()) continue;
                    if (band[i - 1] || band[i + 1] || band[i - w] || band[i + w]) nb[i] = 1;
                }
            }
            band.swap(nb);
        }
    }


    return true;
}


// ============================= RANSAC lines =================================
struct Line
{
    double a = 0, b = 0;     // V group: x = a*y + b ; H group: y = a*x + b
    int    inliers = 0;
    double span = 0;
    bool   isV = false;
    bool   border = false;
};

double LineDistV(const Line& L, double x, double y)
{
    return fabs(x - (L.a * y + L.b)) / sqrt(1.0 + L.a * L.a);
}
double LineDistH(const Line& L, double x, double y)
{
    return fabs(y - (L.a * x + L.b)) / sqrt(1.0 + L.a * L.a);
}

void FitV(const std::vector<EdgePt>& pts, const std::vector<char>& use, Line& L)
{
    double sy = 0, sx = 0, syy = 0, sxy = 0; int n = 0;
    for (size_t i = 0; i < pts.size(); i++) {
        if (!use[i]) continue;
        double x = pts[i].x, y = pts[i].y;
        sy += y; sx += x; syy += y * y; sxy += x * y; n++;
    }
    if (n < 2) return;
    double den = n * syy - sy * sy;
    if (fabs(den) < 1e-9) { L.a = 0; L.b = sx / n; return; }
    L.a = (n * sxy - sx * sy) / den;
    L.b = (sx - L.a * sy) / n;
}

void FitH(const std::vector<EdgePt>& pts, const std::vector<char>& use, Line& L)
{
    double sx = 0, sy = 0, sxx = 0, sxy = 0; int n = 0;
    for (size_t i = 0; i < pts.size(); i++) {
        if (!use[i]) continue;
        double x = pts[i].x, y = pts[i].y;
        sx += x; sy += y; sxx += x * x; sxy += x * y; n++;
    }
    if (n < 2) return;
    double den = n * sxx - sx * sx;
    if (fabs(den) < 1e-9) { L.a = 0; L.b = sy / n; return; }
    L.a = (n * sxy - sx * sy) / den;
    L.b = (sy - L.a * sx) / n;
}

// RANSAC over one direction group, extracting up to maxLines distinct lines
void RansacLines(const std::vector<EdgePt>& pts, bool isV, int maxLines,
                 double minSpan, std::vector<Line>& out, std::mt19937& rng)
{
    const int n = (int)pts.size();
    if (n < 20) return;
    std::vector<char> consumed(n, 0);
    // hypothesis counting uses a bounded random subset, refinement uses every point
    std::vector<int> idx;
    const int step = std::max(1, n / 10000);
    for (int i = 0; i < n; i += step) idx.push_back(i);
    std::uniform_int_distribution<int> uni(0, (int)idx.size() - 1);
    const int iters = 140;
    const double tol = 2.2;

    for (int k = 0; k < maxLines; k++) {
        Line best; best.inliers = 0; best.isV = isV;
        for (int it = 0; it < iters; it++) {
            int i1 = idx[uni(rng)], i2 = idx[uni(rng)];
            if (i1 == i2 || consumed[i1] || consumed[i2]) continue;
            const EdgePt& p1 = pts[i1];
            const EdgePt& p2 = pts[i2];
            Line L; L.isV = isV;
            if (isV) {
                double dy = p2.y - p1.y;
                if (fabs(dy) < 30) continue;
                L.a = (p2.x - p1.x) / dy;
                L.b = p1.x - L.a * p1.y;
                if (fabs(L.a) > 0.8) continue;      // keep it a "vertical-ish" line
            } else {
                double dx = p2.x - p1.x;
                if (fabs(dx) < 30) continue;
                L.a = (p2.y - p1.y) / dx;
                L.b = p1.y - L.a * p1.x;
                if (fabs(L.a) > 0.8) continue;
            }
            int cnt = 0;
            const int m = (int)idx.size();
            for (int t = 0; t < m; t++) {
                int i = idx[t];
                if (consumed[i]) continue;
                const EdgePt& p = pts[i];
                double d = isV ? LineDistV(L, p.x, p.y) : LineDistH(L, p.x, p.y);
                if (d < tol) cnt++;
            }
            if (cnt > best.inliers) { best = L; best.inliers = cnt; }
        }
        if (best.inliers < 25) break;

        // refine on the actual inliers
        std::vector<char> use(n, 0);
        double lo = 1e9, hi = -1e9;
        for (int i = 0; i < n; i++) {
            if (consumed[i]) continue;
            const EdgePt& p = pts[i];
            double d = isV ? LineDistV(best, p.x, p.y) : LineDistH(best, p.x, p.y);
            if (d < tol) {
                use[i] = 1;
                double t = isV ? p.y : p.x;
                lo = std::min(lo, t); hi = std::max(hi, t);
            }
        }
        Line refined; refined.isV = isV;
        if (isV) FitV(pts, use, refined); else FitH(pts, use, refined);
        refined.inliers = best.inliers;
        refined.span = hi - lo;

        // a page border must run across a good part of the frame
        if (refined.span >= minSpan) out.push_back(refined);

        for (int i = 0; i < n; i++) {
            if (!use[i]) continue;
            const EdgePt& p = pts[i];
            double d = isV ? LineDistV(refined, p.x, p.y) : LineDistH(refined, p.x, p.y);
            if (d < tol * 1.6) consumed[i] = 1;
        }
    }
}

// ============================== quad search =================================
struct QuadCand
{
    Quad q;
    double score = 0;
};

double SideSupport(const Line& L, bool isV, double from, double to, int imgW, int imgH,
                   const std::vector<uint8_t>& nms, int low)
{
    int hit = 0, tot = 0;
    for (int k = 0; k <= 24; k++) {
        double t = from + (to - from) * k / 24.0;
        double x, y;
        if (isV) { y = t; x = L.a * y + L.b; } else { x = t; y = L.a * x + L.b; }
        if (x < 1 || y < 1 || x >= imgW - 1 || y >= imgH - 1) continue;
        tot++;
        int cx = (int)(x + 0.5), cy = (int)(y + 0.5);
        int best = 0;
        for (int dy = -2; dy <= 2; dy++) for (int dx = -2; dx <= 2; dx++) {
            int px = cx + dx, py = cy + dy;
            if (px < 0 || py < 0 || px >= imgW || py >= imgH) continue;
            best = std::max(best, (int)nms[(size_t)py * imgW + px]);
        }
        if (best >= low) hit++;
    }
    return tot ? (double)hit / tot : 0.0;
}

bool IntersectVH(const Line& V, const Line& H, double& x, double& y)
{
    // x = Va*y + Vb ; y = Ha*x + Hb
    double den = 1.0 - V.a * H.a;
    if (fabs(den) < 1e-9) return false;
    y = (H.a * V.b + H.b) / den;
    x = V.a * y + V.b;
    return true;
}

// ============================== perspective =================================
// put the corners in a deterministic clockwise-on-screen order that starts at the
// top-left-most corner, otherwise the warp can come out mirrored or zig-zagged
void NormalizeQuad(Quad& q)
{
    double cx = 0, cy = 0;
    for (int i = 0; i < 4; i++) { cx += q.p[i].x; cy += q.p[i].y; }
    cx /= 4; cy /= 4;
    std::sort(q.p, q.p + 4, [&](const PointD2& A, const PointD2& B) {
        return atan2(A.y - cy, A.x - cx) < atan2(B.y - cy, B.x - cx);
    });
    if (PolygonArea2(q.p, 4) < 0) std::swap(q.p[1], q.p[3]);   // clockwise on screen
    int best = 0;
    for (int i = 1; i < 4; i++) if (q.p[i].x + q.p[i].y < q.p[best].x + q.p[best].y) best = i;
    PointD2 tmp[4];
    for (int i = 0; i < 4; i++) tmp[i] = q.p[(best + i) % 4];
    for (int i = 0; i < 4; i++) q.p[i] = tmp[i];
}

Bitmap WarpQuad(const Bitmap& src, const Quad& quad, int& outW, int& outH)
{
    double wTop = hypot(quad.p[1].x - quad.p[0].x, quad.p[1].y - quad.p[0].y);
    double wBot = hypot(quad.p[2].x - quad.p[3].x, quad.p[2].y - quad.p[3].y);
    double hLef = hypot(quad.p[3].x - quad.p[0].x, quad.p[3].y - quad.p[0].y);
    double hRig = hypot(quad.p[2].x - quad.p[1].x, quad.p[2].y - quad.p[1].y);
    int W = (int)((wTop + wBot) * 0.5 + 0.5);
    int H = (int)((hLef + hRig) * 0.5 + 0.5);
    W = std::max(200, std::min(W, 2600));
    H = std::max(200, std::min(H, 2600));
    while ((double)W * H > 6.5e6) { W = W * 7 / 8; H = H * 7 / 8; }
    outW = W; outH = H;

    PointD2 srcPts[4] = { {0,0}, {(double)(W - 1),0}, {(double)(W - 1),(double)(H - 1)}, {0,(double)(H - 1)} };
    PointD2 dstPts[4];
    for (int i = 0; i < 4; i++) dstPts[i] = quad.p[i];

    double M[3][3];
    Bitmap dst;
    dst.Alloc(W, H);
    if (!ComputePerspectiveMatrix(srcPts, dstPts, M)) {
        for (int y = 0; y < H; y++) {
            int sy = y * src.h / H;
            for (int x = 0; x < W; x++) dst.At(x, y) = src.At(x * src.w / W, sy);
        }
        return dst;
    }
    const double m00 = M[0][0], m01 = M[0][1], m02 = M[0][2];
    const double m10 = M[1][0], m11 = M[1][1], m12 = M[1][2];
    const double m20 = M[2][0], m21 = M[2][1], m22 = M[2][2];
    if (getenv("IMGFIX_DEBUG")) {
        fprintf(stderr, "  warp W=%d H=%d M=[%.3f %.3f %.3f; %.3f %.3f %.3f; %.3f %.3f %.3f] q0=(%.1f,%.1f)\n",
                W, H, m00, m01, m02, m10, m11, m12, m20, m21, m22, quad.p[0].x, quad.p[0].y);
    }

    for (int y = 0; y < H; y++) {
        uint32_t* row = &dst.px[(size_t)y * W];
        for (int x = 0; x < W; x++) {
            double den = m20 * x + m21 * y + m22;
            double sx = 0, sy = 0;
            if (fabs(den) < 1e-12) { row[x] = 0x00FFFFFF; continue; }
            sx = (m00 * x + m01 * y + m02) / den;
            sy = (m10 * x + m11 * y + m12) / den;
            if (sx < 0 || sy < 0 || sx >= src.w - 1 || sy >= src.h - 1) { row[x] = 0x00FFFFFF; continue; }
            int x0 = (int)sx, y0 = (int)sy;
            double fx = sx - x0, fy = sy - y0;
            uint32_t c00 = src.At(x0, y0), c10 = src.At(x0 + 1, y0);
            uint32_t c01 = src.At(x0, y0 + 1), c11 = src.At(x0 + 1, y0 + 1);
            int r = (int)((c00 & 0xFF) * (1 - fx) * (1 - fy) + (c10 & 0xFF) * fx * (1 - fy) +
                          (c01 & 0xFF) * (1 - fx) * fy + (c11 & 0xFF) * fx * fy);
            int gg = (int)(((c00 >> 8) & 0xFF) * (1 - fx) * (1 - fy) + ((c10 >> 8) & 0xFF) * fx * (1 - fy) +
                           ((c01 >> 8) & 0xFF) * (1 - fx) * fy + ((c11 >> 8) & 0xFF) * fx * fy);
            int bb = (int)(((c00 >> 16) & 0xFF) * (1 - fx) * (1 - fy) + ((c10 >> 16) & 0xFF) * fx * (1 - fy) +
                           ((c01 >> 16) & 0xFF) * (1 - fx) * fy + ((c11 >> 16) & 0xFF) * fx * fy);
            row[x] = (uint32_t)(r | (gg << 8) | (bb << 16));
        }
    }
    return dst;
}

Bitmap Rotate90(const Bitmap& src, int quarterTurns)
{
    quarterTurns &= 3;
    if (quarterTurns == 0) return src;
    Bitmap dst;
    if (quarterTurns == 2) {
        dst.Alloc(src.w, src.h);
        for (int y = 0; y < src.h; y++)
            for (int x = 0; x < src.w; x++)
                dst.At(x, y) = src.At(src.w - 1 - x, src.h - 1 - y);
        return dst;
    }
    dst.Alloc(src.h, src.w);
    for (int y = 0; y < src.h; y++) {
        for (int x = 0; x < src.w; x++) {
            if (quarterTurns == 1) dst.At(y, src.w - 1 - x) = src.At(x, y);   // 90 CCW (same as mask rotation)
            else                   dst.At(src.h - 1 - y, x) = src.At(x, y);   // 90 CW
        }
    }
    return dst;
}

// ============================ text orientation ==============================
double Periodicity(const std::vector<int>& prof)
{
    const int n = (int)prof.size();
    if (n < 80) return 0;
    double mean = 0;
    for (int v : prof) mean += v;
    mean /= n;
    double var = 0;
    for (int v : prof) var += (v - mean) * (v - mean);
    if (var < 1e-9) return 0;
    double best = 0;
    for (int lag = 6; lag <= std::min(70, n / 4); lag++) {
        double s = 0; int cnt = 0;
        for (int i = 0; i + lag < n; i++) { s += (prof[i] - mean) * (prof[i + lag] - mean); cnt++; }
        if (!cnt) continue;
        double ac = s / cnt / (var / n);
        best = std::max(best, ac);
    }
    return best;
}

// rows that contain ink -> first/last ink column; left-aligned text scores > 0
double LeftAlignScore(const std::vector<int>& rowProf, const std::vector<std::vector<uint8_t>>& ink,
                      int W, int H)
{
    int mx = 0;
    for (int v : rowProf) mx = std::max(mx, v);
    if (mx <= 0) return 0;
    std::vector<double> firsts, lasts;
    for (int y = 0; y < H; y++) {
        if (rowProf[y] < mx * 3 / 10) continue;
        int f = -1, l = -1;
        for (int x = 0; x < W; x++) if (ink[y][x]) { f = x; break; }
        for (int x = W - 1; x >= 0; x--) if (ink[y][x]) { l = x; break; }
        if (f >= 0 && l > f) { firsts.push_back(f); lasts.push_back(l); }
    }
    if (firsts.size() < 3) return 0;
    auto sd = [](const std::vector<double>& v) {
        double m = 0; for (double t : v) m += t; m /= v.size();
        double s = 0; for (double t : v) s += (t - m) * (t - m);
        return sqrt(s / v.size());
    };
    return (sd(lasts) - sd(firsts)) / std::max(1, W);
}
struct OrientPick { int quarterTurns = 0; double period = 0, align = 0, score = -1e9; double peak[4] = { 0,0,0,0 }; };

// ===== text orientation: 4 candidates, ink row profile periodicity ==========
OrientPick ChooseOrientation(const Bitmap& bmp)
{
    // Orientation policy (see report): a 1-D profile and its reverse have identical
    // autocorrelation, so periodicity can never decide 0 vs 180; the desk photos also
    // carry no usable text baseline. The reliable, cheap cue is the sheet aspect:
    //  - landscape sheet  -> the page was photographed sideways -> turn 90 deg CCW
    //  - portrait sheet   -> already upright -> keep
    OrientPick best;
    const int q = (bmp.w > bmp.h) ? 1 : 0;
    best.quarterTurns = q;
    best.period = 0;
    best.score = (double)bmp.w / std::max(1, bmp.h);
    if (getenv("IMGFIX_DEBUG")) fprintf(stderr, "  orient: aspect policy %dx%d -> q=%d\n", bmp.w, bmp.h, q * 90);
    return best;
}
} // namespace

// ================================ pipeline ==================================
bool RunPipeline(const wchar_t* inPath, const wchar_t* outDetectPath,
                 const wchar_t* outFixedPath, DetectInfo* info, StageMs* ms)
{
    StageMs t; DetectInfo di;
    const double t0 = NowMs();

    double a = NowMs();
    IMAGE srcImg;
    if (getenv("IMGFIX_DEBUG")) { fprintf(stderr, "load: %ls\n", inPath); fflush(stderr); }
    loadimage(&srcImg, inPath);
    if (srcImg.getwidth() <= 0) return false;
    if (getenv("IMGFIX_DEBUG")) { fprintf(stderr, "loaded %dx%d\n", srcImg.getwidth(), srcImg.getheight()); fflush(stderr); }
    Bitmap src = ToBitmap(&srcImg);
    t.load = NowMs() - a; a = NowMs();

    Gray gray = ToGray(src);
    t.gray = NowMs() - a; a = NowMs();
    if (getenv("IMGFIX_DEBUG")) { fprintf(stderr, "  gray %dx%d ok\n", gray.w, gray.h); fflush(stderr); }

    // ① auto sharpen (unsharp mask) - edge detection input
    UnsharpMask(gray, 2, 110);
    t.sharpen = NowMs() - a; a = NowMs();
    if (getenv("IMGFIX_DEBUG")) { fprintf(stderr, "  sharpen ok\n"); fflush(stderr); }

    // ② sobel + nms + double threshold (on the auto-sharpened gray image)
    std::vector<int16_t> gx, gy;
    std::vector<uint8_t> nmsv;
    EdgeParams ep;
    DetectEdges(gray, gx, gy, nmsv, ep);
    if (getenv("IMGFIX_DEBUG")) { fprintf(stderr, "  edges ok low=%d high=%d\n", ep.low, ep.high); fflush(stderr); }

    // The sheet is the largest bright blob; keeping only edges on its silhouette
    // stops handwriting / white print on the desk mat from dominating the fits.
    std::vector<uint8_t> paper, band, boundary;
    const int paperThr = OtsuThreshold(gray);
    const bool haveMask = MakePaperMask(gray, paperThr, paper, band, boundary);
    if (getenv("IMGFIX_DEBUG")) { fprintf(stderr, "  mask ok=%d thr=%d paper=%zu band=%zu\n", (int)haveMask, paperThr, paper.size(), band.size()); fflush(stderr); }

    std::vector<EdgePt> pts;
    CollectPoints(gx, gy, nmsv, gray.w, gray.h, ep.low, haveMask ? &band : nullptr, pts);
    if (getenv("IMGFIX_DEBUG")) { fprintf(stderr, "  points %zu\n", pts.size()); fflush(stderr); }
    t.edge = NowMs() - a; a = NowMs();

    // ③ direction grouped RANSAC lines -> quad
    std::vector<EdgePt> vPts, hPts;
    vPts.reserve(pts.size()); hPts.reserve(pts.size());
    if (pts.size() < 16) {   // nothing usable: keep the frame quad, never index empty sets
        if (getenv("IMGFIX_DEBUG")) { fprintf(stderr, "  too few edge points (%zu), fall back to frame\n", pts.size()); fflush(stderr); }
        pts.clear();
    }
    for (auto& p : pts) {
        if (IAbs(p.gx) > IAbs(p.gy)) vPts.push_back(p); else hPts.push_back(p);
    }
    std::mt19937 rng(20251114u);
    std::vector<Line> vLines, hLines;
    const double minSpanV = gray.h * 0.30, minSpanH = gray.w * 0.30;
    RansacLines(vPts, true, 5, minSpanV, vLines, rng);
    RansacLines(hPts, false, 5, minSpanH, hLines, rng);
    di.linesFound = (int)vLines.size() + (int)hLines.size();
    if (vLines.empty() && hLines.empty()) {
        if (getenv("IMGFIX_DEBUG")) { fprintf(stderr, "  no lines found, frame quad only\n"); fflush(stderr); }
    }
    if (getenv("IMGFIX_DEBUG")) {
        for (auto& L : vLines) fprintf(stderr, "  V a=%.3f b=%.1f in=%d span=%.0f\n", L.a, L.b, L.inliers, L.span);
        for (auto& L : hLines) fprintf(stderr, "  H a=%.3f b=%.1f in=%d span=%.0f\n", L.a, L.b, L.inliers, L.span);
    }

    // frame sides are candidates too: a sheet that runs out of the picture has no
    // visible border line on that side, the photo frame is the only evidence there
    Line borders[4];
    borders[0] = { 0, -0.5, 0, (double)gray.h, true, true };
    borders[1] = { 0, (double)gray.w - 0.5, 0, (double)gray.h, true, true };
    borders[2] = { 0, -0.5, 0, (double)gray.w, false, true };
    borders[3] = { 0, (double)gray.h - 0.5, 0, (double)gray.w, false, true };
    vLines.push_back(borders[0]); vLines.push_back(borders[1]);
    hLines.push_back(borders[2]); hLines.push_back(borders[3]);

    auto paperAt = [&](double x, double y) -> int {
        if (x < 1 || y < 1 || x >= gray.w - 1 || y >= gray.h - 1) return -1;
        if (!haveMask) return (gray.At((int)(x + 0.5), (int)(y + 0.5)) > paperThr) ? 1 : 0;
        return paper[(size_t)(int)(y + 0.5) * gray.w + (int)(x + 0.5)] ? 1 : 0;
    };
    auto sideSup = [&](const Line& L, bool isV, double from, double to) -> double {
        if (from > to) std::swap(from, to);
        int hit = 0, tot = 0;
        for (int k = 0; k <= 20; k++) {
            double tt = from + (to - from) * k / 20.0;
            double x, y;
            if (isV) { y = tt; x = L.a * y + L.b; } else { x = tt; y = L.a * x + L.b; }
            if (L.border) {
                if (isV) x = (L.b < 0) ? 1.5 : gray.w - 2.5;
                else     y = (L.b < 0) ? 1.5 : gray.h - 2.5;
            }
            if (x < 1 || y < 1 || x >= gray.w - 1 || y >= gray.h - 1) continue;
            tot++;
            if (L.border) {
                if (paperAt(x, y) == 1) hit++;
            } else {
                int cx = (int)(x + 0.5), cy = (int)(y + 0.5), best = 0;
                for (int dy = -2; dy <= 2; dy++) for (int dx = -2; dx <= 2; dx++) {
                    int px = cx + dx, py = cy + dy;
                    if (px < 0 || py < 0 || px >= gray.w || py >= gray.h) continue;
                    best = std::max(best, (int)nmsv[(size_t)py * gray.w + px]);
                }
                if (best >= ep.low) hit++;
            }
        }
        return tot ? (double)hit / tot : 0.0;
    };

    struct Cand { Quad q; double support = 0, areaNorm = 0, cheap = 0, area = 0; };
    std::vector<Cand> cands;
    Quad bestQuad; double bestScore = -1e9; bool have = false;
    const double imgArea = (double)gray.w * gray.h;
    for (size_t i = 0; i < vLines.size(); i++) {
        for (size_t j = i + 1; j < vLines.size(); j++) {
            // keep the two vertical lines ordered left -> right
            double xAtH0 = 0, yDummy = 0;
            (void)xAtH0; (void)yDummy;
            for (size_t p = 0; p < hLines.size(); p++) {
                for (size_t q = p + 1; q < hLines.size(); q++) {
                    double x0, y0, x1, y1, x2, y2, x3, y3;
                    if (!IntersectVH(vLines[i], hLines[p], x0, y0)) continue;
                    if (!IntersectVH(vLines[j], hLines[p], x1, y1)) continue;
                    if (!IntersectVH(vLines[j], hLines[q], x2, y2)) continue;
                    if (!IntersectVH(vLines[i], hLines[q], x3, y3)) continue;
                    Quad qd;
                    qd.p[0] = { x0, y0 }; qd.p[1] = { x1, y1 };
                    qd.p[2] = { x2, y2 }; qd.p[3] = { x3, y3 };

                    double area = fabs(PolygonArea2(qd.p, 4));
                    if (area < imgArea * 0.06 || area > imgArea * 1.8) continue;
                    bool sane = true;
                    for (int k = 0; k < 4; k++) {
                        if (qd.p[k].x < -gray.w * 0.7 || qd.p[k].x > gray.w * 1.7) sane = false;
                        if (qd.p[k].y < -gray.h * 0.7 || qd.p[k].y > gray.h * 1.7) sane = false;
                    }
                    if (!sane) continue;
                    // convex + not a sliver
                    bool convex = true;
                    int sign = 0;
                    for (int k = 0; k < 4 && convex; k++) {
                        const PointD2& A = qd.p[k];
                        const PointD2& B = qd.p[(k + 1) % 4];
                        const PointD2& C = qd.p[(k + 2) % 4];
                        double cr = (B.x - A.x) * (C.y - B.y) - (B.y - A.y) * (C.x - B.x);
                        int s = cr > 0 ? 1 : -1;
                        if (sign == 0) sign = s; else if (s != sign) convex = false;
                    }
                    if (!convex) continue;
                    double len[4], minLen = 1e9, maxLen = 0;
                    for (int k = 0; k < 4; k++)
                        len[k] = hypot(qd.p[(k + 1) % 4].x - qd.p[k].x, qd.p[(k + 1) % 4].y - qd.p[k].y);
                    for (int k = 0; k < 4; k++) { minLen = std::min(minLen, len[k]); maxLen = std::max(maxLen, len[k]); }
                    if (maxLen < 200 || minLen < maxLen * 0.30) continue;

                    // how much of the quad is paper, and how much paper sits outside it
                    int inPaper = 0, inTot = 0;
                    for (int vv = 1; vv <= 4; vv++) for (int uu = 1; uu <= 4; uu++) {
                        double u = uu / 5.0, v = vv / 5.0;
                        double xt = (1 - u) * qd.p[0].x + u * qd.p[1].x;
                        double yt = (1 - u) * qd.p[0].y + u * qd.p[1].y;
                        double xb = (1 - u) * qd.p[3].x + u * qd.p[2].x;
                        double yb = (1 - u) * qd.p[3].y + u * qd.p[2].y;
                        int pp = paperAt((1 - v) * xt + v * xb, (1 - v) * yt + v * yb);
                        if (pp >= 0) { inTot++; inPaper += pp; }
                    }
                    double inFrac = inTot ? (double)inPaper / inTot : 0;

                    int outPaper = 0, outTot = 0;
                    for (int k = 0; k < 4; k++) {
                        const PointD2& A = qd.p[k];
                        const PointD2& B = qd.p[(k + 1) % 4];
                        double ex = B.x - A.x, ey = B.y - A.y;
                        double ln = hypot(ex, ey);
                        if (ln < 1) continue;
                        double nx = -ey / ln, ny = ex / ln;
                        double cxq = 0, cyq = 0;
                        for (int t = 0; t < 4; t++) { cxq += qd.p[t].x; cyq += qd.p[t].y; }
                        cxq /= 4; cyq /= 4;
                        if ((A.x + nx - cxq) * (A.x + nx - cxq) + (A.y + ny - cyq) * (A.y + ny - cyq) <
                            (A.x - nx - cxq) * (A.x - nx - cxq) + (A.y - ny - cyq) * (A.y - ny - cyq)) { nx = -nx; ny = -ny; }
                        for (int s = 1; s < 10; s++) {
                            double tt = s / 10.0;
                            int pp = paperAt(A.x + ex * tt + nx * 9, A.y + ey * tt + ny * 9);
                            if (pp >= 0) { outTot++; outPaper += pp; }
                        }
                    }
                    double outFrac = outTot ? (double)outPaper / outTot : 0;

                    double s0 = sideSup(hLines[p], false, qd.p[0].x, qd.p[1].x);
                    double s1 = sideSup(vLines[j], true, qd.p[1].y, qd.p[2].y);
                    double s2 = sideSup(hLines[q], false, qd.p[3].x, qd.p[2].x);
                    double s3 = sideSup(vLines[i], true, qd.p[0].y, qd.p[3].y);
                    double support = (s0 + s1 + s2 + s3) / 4.0;

                    double areaNorm = std::min(area / imgArea, 1.0);
                    double score = 1.6 * support + 0.9 * inFrac - 0.8 * outFrac + 0.35 * areaNorm;
                    Cand c; c.q = qd; c.support = support; c.areaNorm = areaNorm; c.cheap = score; c.area = area;
                    cands.push_back(c);
                    if (!have || score > bestScore) { bestScore = score; bestQuad = qd; have = true; }
                }
            }
        }
    }

    // re-rank the best candidates by overlap with the paper silhouette (IoU)
    if (!cands.empty() && getenv("IMGFIX_IOU")) {
        std::sort(cands.begin(), cands.end(), [](const Cand& x, const Cand& y) { return x.cheap > y.cheap; });
        const size_t topN = std::min<size_t>(cands.size(), 10);
        double bestFinal = -1e9;
        for (size_t ci = 0; ci < topN; ci++) {
            Quad qd = cands[ci].q;
            const double sgn = (PolygonArea2(qd.p, 4) > 0) ? 1.0 : -1.0;
            int inter = 0, uni = 0;
            for (int y = 0; y < gray.h; y += 4) {
                for (int x = 0; x < gray.w; x += 4) {
                    bool inside = true;
                    for (int k = 0; k < 4 && inside; k++) {
                        const PointD2& A = qd.p[k];
                        const PointD2& B = qd.p[(k + 1) % 4];
                        double cr = ((B.x - A.x) * (y - A.y) - (B.y - A.y) * (x - A.x)) * sgn;
                        if (cr < 0) inside = false;
                    }
                    bool p = paper[(size_t)y * gray.w + x] != 0;
                    if (inside && p) inter++;
                    if (inside || p) uni++;
                }
            }
            double iou = uni ? (double)inter / uni : 0;
            double finalScore = 1.2 * iou + 0.6 * cands[ci].support + 0.3 * cands[ci].areaNorm;
            if (finalScore > bestFinal) { bestFinal = finalScore; bestQuad = qd; bestScore = finalScore; }
            if (getenv("IMGFIX_DEBUG"))
                fprintf(stderr, "  cand iou=%.3f sup=%.2f area=%.2f cheap=%.2f final=%.2f\n",
                        iou, cands[ci].support, cands[ci].areaNorm, cands[ci].cheap, finalScore);
        }
    }

    t.lines = NowMs() - a; a = NowMs();

    Quad quad;
    if (have && bestScore > 0.35) {
        quad = bestQuad;
        di.ok = true;
        di.score = bestScore;
    } else {
        quad.p[0] = { 0, 0 }; quad.p[1] = { (double)gray.w - 1, 0 };
        quad.p[2] = { (double)gray.w - 1, (double)gray.h - 1 }; quad.p[3] = { 0, (double)gray.h - 1 };
        di.ok = false;
        di.score = bestScore;
    }
    NormalizeQuad(quad);
    // is this really a sheet, or just the photo frame? every corner within 20 px of
    // the image border means the "quad" is the frame, not the paper
    {
        const double eps = 20.0;
        int nearBorder = 0;
        for (int k = 0; k < 4; k++) {
            bool nb = (fabs(quad.p[k].x) < eps) || (fabs(quad.p[k].x - (gray.w - 1)) < eps) ||
                      (fabs(quad.p[k].y) < eps) || (fabs(quad.p[k].y - (gray.h - 1)) < eps);
            if (nb) nearBorder++;
        }
        if (nearBorder == 4) {
            // the sheet fills the whole picture: the frame IS the sheet, still valid
            di.frameOnly = true;
            di.ok = true;
            quad.p[0] = { 0, 0 };
            quad.p[1] = { (double)gray.w - 1, 0 };
            quad.p[2] = { (double)gray.w - 1, (double)gray.h - 1 };
            quad.p[3] = { 0, (double)gray.h - 1 };
        }
    }
    di.quad = quad;

    // ④ perspective rectification (DLT)
    int outW = 0, outH = 0;
    Bitmap fixed = WarpQuad(src, quad, outW, outH);
    t.warp = NowMs() - a; a = NowMs();

    // orientation: 0/90/180/270, driven by text line periodicity + left alignment
    OrientPick op = ChooseOrientation(fixed);
    di.rotation = (op.quarterTurns == 0) ? 0 : (op.quarterTurns == 1 ? 90 : (op.quarterTurns == 2 ? 180 : 270));
    di.periodRow = op.period;
    di.alignScore = op.align;
    fixed = Rotate90(fixed, op.quarterTurns);
    t.orient = NowMs() - a; a = NowMs();

    // ⑤ sharpen the rectified result
    Gray fg = ToGray(fixed);
    UnsharpMask(fg, 2, 130);
    for (int i = 0; i < fg.w * fg.h; i++) {
        int g = fg.p[i];
        uint32_t c = fixed.px[i];
        int r = (int)(c & 0xFF), gg = (int)((c >> 8) & 0xFF), bb = (int)((c >> 16) & 0xFF);
        int maxc = std::max(r, std::max(gg, bb));
        int minc = std::min(r, std::min(gg, bb));
        if (maxc - minc < 12) {   // keep colours of neutral (paper/ink) pixels, sharpen them
            int d = g - ((r + gg + bb) / 3);
            r = Clamp255(r + d); gg = Clamp255(gg + d); bb = Clamp255(bb + d);
        }
        fixed.px[i] = (uint32_t)(r | (gg << 8) | (bb << 16));
    }
    t.resharpen = NowMs() - a; a = NowMs();

    di.outW = fixed.w; di.outH = fixed.h;

    // save outputs
    SaveBitmap(fixed, outFixedPath);

    // overlay: detected lines + quad on the original
    if (outDetectPath) {
        Bitmap dbg;
        dbg.Alloc(std::max(1, src.w / 2), std::max(1, src.h / 2));
        for (int y = 0; y < dbg.h; y++)
            for (int x = 0; x < dbg.w; x++)
                dbg.At(x, y) = src.At(x * 2, y * 2);
        // dim + draw quad
        for (int y = 0; y < dbg.h; y++) {
            for (int x = 0; x < dbg.w; x++) {
                uint32_t c = dbg.At(x, y);
                int r = (int)(c & 0xFF), gg = (int)((c >> 8) & 0xFF), bb = (int)((c >> 16) & 0xFF);
                dbg.At(x, y) = (uint32_t)((r * 3 / 4) | (((gg * 3 / 4) & 0xFF) << 8) | (((bb * 3 / 4) & 0xFF) << 16));
            }
        }
        auto drawLine = [&](double x1, double y1, double x2, double y2, uint32_t col, int thick) {
            double len = hypot(x2 - x1, y2 - y1);
            if (len < 1) return;
            int steps = (int)(len * 2) + 1;
            for (int i = 0; i <= steps; i++) {
                double t = (double)i / steps;
                int px = (int)(x1 + (x2 - x1) * t + 0.5);
                int py = (int)(y1 + (y2 - y1) * t + 0.5);
                for (int dy = -thick; dy <= thick; dy++) for (int dx = -thick; dx <= thick; dx++) {
                    int X = px + dx, Y = py + dy;
                    if (X >= 0 && Y >= 0 && X < dbg.w && Y < dbg.h) dbg.At(X, Y) = col;
                }
            }
        };
        const uint32_t kRed = 0x000000FF, kGreen = 0x0000FF00, kBlue = 0x00FF0000;
        for (auto& L : vLines) if (!L.border) drawLine((L.a * 0 + L.b) / 2, 0, (L.a * dbg.h * 2 + L.b) / 2, dbg.h, kGreen, 1);
        for (auto& L : hLines) if (!L.border) drawLine(0, L.b / 2, dbg.w, (L.a * dbg.w * 2 + L.b) / 2, kGreen, 1);
        for (int k = 0; k < 4; k++) {
            const PointD2& A = quad.p[k];
            const PointD2& B = quad.p[(k + 1) % 4];
            drawLine(A.x / 2, A.y / 2, B.x / 2, B.y / 2, kRed, 2);
        }
        for (int k = 0; k < 4; k++) {
            int cx = (int)(quad.p[k].x / 2 + 0.5), cy = (int)(quad.p[k].y / 2 + 0.5);
            for (int dy = -6; dy <= 6; dy++) for (int dx = -6; dx <= 6; dx++) {
                if (dx * dx + dy * dy > 36) continue;
                int X = cx + dx, Y = cy + dy;
                if (X >= 0 && Y >= 0 && X < dbg.w && Y < dbg.h) dbg.At(X, Y) = kBlue;
            }
        }
        SaveBitmap(dbg, outDetectPath);
    }
    t.save = NowMs() - a;
    t.total = NowMs() - t0;

    if (info) *info = di;
    if (ms) *ms = t;
    return true;
}
