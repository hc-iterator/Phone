// imgfix2.h - paper detection + perspective correction pipeline (pure C++/EasyX)
#pragma once
#ifndef NOMINMAX
#define NOMINMAX
#endif
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#include <easyx.h>
#include <windows.h>
#include <cstdint>
#include <vector>
#include <string>

struct Bitmap
{
    int w = 0, h = 0;
    std::vector<uint32_t> px;   // 0x00BBGGRR (EasyX buffer layout)

    void Alloc(int width, int height) { w = width; h = height; px.assign((size_t)w * h, 0u); }
    uint32_t& At(int x, int y) { return px[(size_t)y * w + x]; }
    uint32_t  At(int x, int y) const { return px[(size_t)y * w + x]; }
};

struct Gray
{
    int w = 0, h = 0;
    std::vector<uint8_t> p;
    void Alloc(int width, int height) { w = width; h = height; p.assign((size_t)w * h, 0); }
    uint8_t& At(int x, int y) { return p[(size_t)y * w + x]; }
    uint8_t  At(int x, int y) const { return p[(size_t)y * w + x]; }
};

struct PointD2
{
    double x = 0, y = 0;
    PointD2() = default;
    PointD2(double _x, double _y) : x(_x), y(_y) {}
};

struct Quad
{
    PointD2 p[4];               // TL, TR, BR, BL (nominal)
};

struct StageMs
{
    double load = 0, gray = 0, sharpen = 0, edge = 0, lines = 0;
    double warp = 0, orient = 0, resharpen = 0, save = 0, total = 0;
};

struct DetectInfo
{
    Quad quad;                  // 4 corners in source coordinates
    bool ok = false;
    bool frameOnly = false;     // true: detected quad == photo frame, not the sheet
    int  linesFound = 0;
    double score = 0;
    int  rotation = 0;          // 0/90/180/270 applied to the rectified image
    int  outW = 0, outH = 0;
    double periodRow = 0, periodCol = 0;
    double alignScore = 0;
};

// pipeline entry: returns true when a quad was found and the image was rectified
bool RunPipeline(const wchar_t* inPath, const wchar_t* outDetectPath,
                 const wchar_t* outFixedPath, DetectInfo* info, StageMs* ms);

// ---- reusable geometry (ComputePerspectiveMatrix is the DLT 8x9 version
//      copied from 图像锐化\图像矫正.cpp, same as the assignment suggests) ----
double PolygonArea2(const PointD2 pts[], int n);
void   EnsureClockwiseOrder2(PointD2 pts[4]);
bool   ComputePerspectiveMatrix(const PointD2 src[4], const PointD2 dst[4], double M[3][3]);
