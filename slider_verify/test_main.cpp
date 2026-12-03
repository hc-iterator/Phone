// Offline behavioural tests for the three-slider linkage in UI.cpp.
// Drives the real Slider::CheckMove path (WM_LBUTTONDOWN / WM_MOUSEMOVE /
// WM_LBUTTONUP) against the real code, with a no-op EasyX stub.
#include "TestSlider.h"
#include <cstdio>
#include <cstdlib>
#include <random>
#include <cmath>

static int g_pass = 0, g_fail = 0;

static void Expect(bool ok, const char* name)
{
    if (ok) { ++g_pass; return; }
    ++g_fail;
    std::printf("FAIL  %s\n", name);
}

Slider s0(100, 100, 100);
Slider s1(100, 200, 100);
Slider s2(100, 300, 100);
static Slider* G[3] = { &s0, &s1, &s2 };

static int  V(int i) { return static_cast<int>(G[i]->Value()); }
static void SetVals(int a, int b, int c)
{
    G[0]->Value() = static_cast<uint8_t>(a);
    G[1]->Value() = static_cast<uint8_t>(b);
    G[2]->Value() = static_cast<uint8_t>(c);
}
static int  TrackLeft(int i) { return G[i]->x() + 7; }

static void Dispatch(UINT msg, int x, int y)
{
    ExMessage e;
    e.message = msg;
    e.x = x;
    e.y = y;
    for (int i = 0; i < 3; ++i) G[i]->CheckMove(&e);   // 每个滑块都收到消息，和真实窗口一致
}
static void Press(int i, int mx) { Dispatch(WM_LBUTTONDOWN, mx, G[i]->y() + 5); }
static void MoveTo(int mx)      { Dispatch(WM_MOUSEMOVE, mx, 0); }
static void Release()           { Dispatch(WM_LBUTTONUP, 0, 0); }

// ---------------------------------------------------------------- 用例
static void TestSameSpeedOpposite()
{
    SetVals(100, 100, 100);
    const int base = TrackLeft(0) + 100;
    Press(0, base);
    for (int k = 1; k <= 4; ++k) MoveTo(base + 5 * k);          // 每次 +5 像素
    Expect(V(0) == 120 && V(1) == 80 && V(2) == 80, "A +20 -> 120/80/80");
    for (int k = 1; k <= 4; ++k) MoveTo(base + 20 - 5 * k);     // 原路拖回
    Expect(V(0) == 100 && V(1) == 100 && V(2) == 100, "A back -20 -> 100/100/100");
    Release();

    SetVals(100, 100, 100);
    const int b1 = TrackLeft(1) + 100;
    Press(1, b1);
    MoveTo(b1 + 30);
    Expect(V(1) == 130 && V(0) == 70 && V(2) == 70, "B +30 -> 70/130/70");
    Release();
}

static void TestClampByMinMargin()
{
    SetVals(100, 10, 200);
    const int base = TrackLeft(0) + 100;
    Press(0, base);
    MoveTo(base + 50);                                  // B 只剩 10，只能走 +10
    Expect(V(0) == 110 && V(1) == 0 && V(2) == 190, "clamped by B min -> 110/0/190");
    MoveTo(base + 60);                                  // B 已到底，一格都不许再动
    Expect(V(0) == 110 && V(1) == 0 && V(2) == 190, "B at 0 -> no movement");
    MoveTo(base + 50);                                  // 回拖 -10，立即生效（无死区）
    Expect(V(0) == 100 && V(1) == 10 && V(2) == 200, "reverse -10 -> 100/10/200");
    MoveTo(base + 40);
    Expect(V(0) == 90 && V(1) == 20 && V(2) == 210, "reverse -10 again -> 90/20/210");
    Release();

    SetVals(250, 50, 50);                               // A 自己在顶
    const int b0 = TrackLeft(0) + 250;
    Press(0, b0);
    MoveTo(b0 + 20);
    Expect(V(0) == 255 && V(1) == 45 && V(2) == 45, "clamped by A max -> 255/45/45");
    MoveTo(b0 + 30);
    Expect(V(0) == 255 && V(1) == 45 && V(2) == 45, "A at 255 -> no movement");
    MoveTo(b0 + 20);
    Expect(V(0) == 245 && V(1) == 55 && V(2) == 55, "reverse -10 -> 245/55/55");
    Release();
}

static void TestTrackJump()
{
    SetVals(100, 100, 100);
    Press(0, TrackLeft(0) + 200);                       // 点轨道跳转
    Expect(V(0) == 200 && V(1) == 0 && V(2) == 0, "jump to 200 -> 200/0/0");
    Release();

    SetVals(100, 100, 100);
    Press(0, TrackLeft(0) + 102);                       // 落在滑块本体上，不该跳
    Expect(V(0) == 100, "click on handle does not jump");
    MoveTo(TrackLeft(0) + 107);
    Expect(V(0) == 105 && V(1) == 95 && V(2) == 95, "then drag +5 -> 105/95/95");
    Release();
}

static int RefDelta(const int cur[3], const int lo[3], const int hi[3], int c, int want)
{
    int best = 0, bestCost = 1 << 30;
    for (int d = -255; d <= 255; ++d) {
        bool ok = true;
        for (int j = 0; j < 3 && ok; ++j) {
            const int v = (j == c) ? cur[j] + d : cur[j] - d;
            ok = (v >= lo[j] && v <= hi[j]);
        }
        if (!ok) continue;
        const int cost = std::abs(d - want);
        if (cost < bestCost) { bestCost = cost; best = d; }
    }
    return best;
}

static void TestCalcDeltaAgainstBruteForce()
{
    std::mt19937 rng(12345u);
    bool ok = true;
    for (int it = 0; it < 200000 && ok; ++it) {
        int lo[3], hi[3], cur[3];
        for (int j = 0; j < 3; ++j) {
            lo[j] = static_cast<int>(rng() % 201);              // 0..200
            hi[j] = lo[j] + static_cast<int>(rng() % (256 - lo[j]));
            cur[j] = lo[j] + static_cast<int>(rng() % (hi[j] - lo[j] + 1));
        }
        const int c = static_cast<int>(rng() % 3);
        const int want = static_cast<int>(rng() % 401) - 200;   // -200..200
        const int got = Slider::CalcDelta(3, cur, lo, hi, c, want);
        const int ref = RefDelta(cur, lo, hi, c, want);
        if (got != ref) {
            ok = false;
            std::printf("FAIL  CalcDelta mismatch c=%d want=%d got=%d ref=%d\n", c, want, got, ref);
        }
    }
    Expect(ok, "CalcDelta == brute force (200k random cases)");
}

static void TestRandomDragInvariants()
{
    std::mt19937 rng(999u);
    bool ok = true;
    for (int round = 0; round < 300 && ok; ++round) {
        int lo[3], hi[3];
        for (int j = 0; j < 3; ++j) {
            lo[j] = static_cast<int>(rng() % 120);
            hi[j] = lo[j] + 30 + static_cast<int>(rng() % (256 - lo[j] - 30));
            G[j]->SetRange(lo[j], hi[j]);
            G[j]->Value() = static_cast<uint8_t>(lo[j] + static_cast<int>(rng() % (hi[j] - lo[j] + 1)));
        }
        const int driver = static_cast<int>(rng() % 3);
        Press(driver, TrackLeft(driver) + V(driver));
        int mx = TrackLeft(driver) + V(driver);
        for (int step = 0; step < 200 && ok; ++step) {
            const int before[3] = { V(0), V(1), V(2) };
            const int dx = static_cast<int>(rng() % 81) - 40;
            mx += dx;
            MoveTo(mx);
            const int after[3] = { V(0), V(1), V(2) };
            const int d0 = after[0] - before[0];
            const int d1 = after[1] - before[1];
            const int d2 = after[2] - before[2];
            const int d = after[driver] - before[driver];
            bool asym = false;
            for (int j = 0; j < 3; ++j) {
                if (j == driver) continue;
                if (after[j] - before[j] != -d) asym = true;
            }
            if (asym) { ok = false; std::printf("FAIL  not same-speed/opposite: round=%d step=%d driver=%d dx=%d before=%d/%d/%d after=%d/%d/%d lo=%d/%d/%d hi=%d/%d/%d\n", round, step, driver, dx, before[0], before[1], before[2], after[0], after[1], after[2], lo[0], lo[1], lo[2], hi[0], hi[1], hi[2]); break; }
            for (int j = 0; j < 3; ++j) {
                if (after[j] < lo[j] || after[j] > hi[j]) { ok = false; std::printf("FAIL  out of range\n"); break; }
            }
            if (std::abs(d) < std::abs(dx)) {
                // 被限位截断：至少有一个滑块正好停在边界上
                bool atEdge = false;
                for (int j = 0; j < 3; ++j) atEdge = atEdge || (after[j] == lo[j] || after[j] == hi[j]);
                if (!atEdge) { ok = false; std::printf("FAIL  clamped without hitting a limit\n"); break; }
            }
        }
        Release();
    }
    Expect(ok, "random drag: same-speed, in-range, min-margin clamp (60k steps)");
}

int main()
{
    Slider::Link(&s0, &s1, &s2);
    std::printf("group=%d %d %d\n", s0.IndexInGroup(), s1.IndexInGroup(), s2.IndexInGroup());

    TestSameSpeedOpposite();
    TestClampByMinMargin();
    TestTrackJump();
    TestCalcDeltaAgainstBruteForce();
    TestRandomDragInvariants();

    std::printf("\n%d passed, %d failed\n", g_pass, g_fail);
    return g_fail == 0 ? 0 : 1;
}
