// imgfix.h —— 纸质文档图像矫正流水线（纯 C++，无第三方库）
// 阶段：自动锐化 → 边缘(Sobel+NMS+双阈值) → 四边形检测 → 透视矫正 → 再锐化
#pragma once
#include <cstdint>
#include <vector>
#include <string>

struct Quad {
    double x[4];
    double y[4];
    bool virt[4] = { false, false, false, false }; // 该角点是否由边线外推得到的虚拟点
    bool valid = false;
};

struct StageTimes {
    double sharpenPre = 0;
    double gray = 0;
    double sobel = 0;
    double nms = 0;
    double hysteresis = 0;
    double hull = 0;
    double quad = 0;
    double warp = 0;
    double orientation = 0;
    double decode = 0;
    double sharpenPost = 0;
    double total = 0;
};

struct DetectStats {
    int edgePoints = 0;
    int hullPoints = 0;
    int strongPixels = 0;
    double quadAreaRatio = 0;
    double aspect = 0;
    bool rejected = false;
    const char* rejectReason = "";
};

// 8 位灰度/彩色位图（BGRA，行对齐为 pitch）
struct Image {
    int w = 0;
    int h = 0;
    int pitch = 0;
    std::vector<uint8_t> data;

    void alloc(int width, int height);
    uint8_t* row(int y) { return data.data() + static_cast<size_t>(y) * pitch; }
    const uint8_t* row(int y) const { return data.data() + static_cast<size_t>(y) * pitch; }
};

// ① unsharp mask（整数定点，核可配），amount 以 1/100 为单位
void sharpen_unsharp(Image& img, int radius, int amountPct);

// ② 降采样为灰度（检测用）
void to_gray_downscaled(const Image& src, std::vector<uint8_t>& gray, int& gw, int& gh, int targetW);

// ③ Sobel + 非极大值抑制 + 双阈值（返回边缘点及其方向类：0=水平线，1=垂直线）
void detect_edges(const std::vector<uint8_t>& gray, int gw, int gh,
                  std::vector<int>& edgeX, std::vector<int>& edgeY, std::vector<uint8_t>& edgeCls,
                  DetectStats& stats, StageTimes& t);

// ④ RANSAC 拟合四条边 → 两两求交得角点（出框的边自然外推出虚拟角点）
bool detect_quad_lines(const std::vector<int>& xs, const std::vector<int>& ys,
                       const std::vector<uint8_t>& cls, int gw, int gh,
                       Quad& quad, DetectStats& stats, StageTimes& t);

// ⑤ 透视矫正（DLT + 双线性），输出尺寸按检测边长取整
bool warp_perspective(const Image& src, const Quad& quad, Image& dst, StageTimes& t);

// ⑥ 再锐化
void sharpen_weak(Image& img);

// 把检测到的四边形画到图上（调试/验收用）
void draw_quad_overlay(Image& img, const Quad& quad, bool virtualCorners[4]);

// 方向判定：文字行是横向时保持，竖向时旋转 90°
void orient_upright(Image& img, std::string* note);

// 整条流水线
bool correct_document(const Image& src, Image& out, Quad& quad, DetectStats& stats, StageTimes& t,
                      int sharpenRadius = 2, int sharpenAmountPct = 120,
                      const Quad* annotatedQuad = nullptr, int rotateClockwiseDegrees = -1);
