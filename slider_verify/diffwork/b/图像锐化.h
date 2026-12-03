#pragma once
#include <easyx.h>
#include <Windows.h>
#include <cstdint>
#include <cmath>
#include <vector>
#include <memory>

void ShowImage(
    const int x,
    const int y,
    IMAGE* srcImage,
    IMAGE* dstImage,
    const COLORREF bkcolor = BLACK,
    HRGN clipRegion = NULL);

class Slider
{
public:
    // 构造函数
    explicit Slider(int x = 0, int y = 0, uint8_t value = 0);

    // 析构函数
    ~Slider();

    // 拷贝构造函数
    Slider(const Slider& other);

    // 移动构造函数
    Slider(Slider&& other) noexcept;

    // 拷贝赋值运算符
    Slider& operator=(const Slider& other);

    // 移动赋值运算符
    Slider& operator=(Slider&& other) noexcept;

    // 比较运算符
    bool operator==(const Slider& other) const;
    bool operator!=(const Slider& other) const;

    // 坐标访问器
    int& x();
    int& y();
    const int x() const;
    const int y() const;

    // 主要功能函数
    void Prepare();
    void Show(IMAGE* dstImage = NULL);
    void CheckMove(ExMessage* em = nullptr);

    // 值访问器
    const uint8_t Value() const;
    uint8_t& Value();

    // 数值区间（默认 0..255，和改之前完全一致；只用于限位，不动 UI 布局）
    void SetRange(int vmin, int vmax);
    int Min() const { return m_min; }
    int Max() const { return m_max; }

    // ================= 三滑块联动 =================
    // 登记一组滑块并规定联动顺序（1~3 个）。不调用时按创建顺序自动登记前 3 个。
    static void Link(Slider* s0, Slider* s1 = nullptr, Slider* s2 = nullptr);
    static void Unlink();
    // 本滑块在联动组中的下标，-1 表示不在组里（此时退化为单条限位）
    int IndexInGroup() const;

    // 唯一入口：让组内第 changedIndex 个滑块移动 delta（单位 = 像素 = 数值），
    // 另外两个同速反向移动（各 -delta），并按三者中最小的余量一次性截断。
    // 返回实际施加的位移 d（|d| <= |delta|）。
    static int SyncSliders(int changedIndex, int delta);
    // 同上，只是直接给定目标值（内部换算成 delta，仍走同一条限位路径）
    static int SyncSlidersTo(int changedIndex, int newValue);

    // 纯计算：先算出唯一允许的位移区间再截断（不改任何状态，可单独测试）
    static int CalcDelta(int n, const int cur[3], const int lo[3], const int hi[3],
        int changedIndex, int want);

private:
    // 内部：夹逼后写值并重绘这一条滑块的缓存图
    void SetValueInternal(int v);
    // 命中测试 / 拖动起停（与三联动解耦，三个滑块共用同一套逻辑）
    bool HitTest(int mx, int my) const;
    void BeginDrag(int mx);
    void DragTo(int mx);

    // 联动组（本程序只有一组三个滑块）
    static Slider* s_link[3];
    static int     s_linkCount;
    static bool    s_syncing;    // 重入保护：联动过程中再次收到鼠标消息不会套娃

    // 静态资源
    static IMAGE huadongtiao, huakuai_daixian, huakuai_left, huakuai_right;
    inline static bool entrance = true;

    // 实例资源
    std::unique_ptr<IMAGE> m_img = nullptr;

    // 当前状态
    uint8_t m_value = 0;
    int m_x = 0;
    int m_y = 0;

    // 准备状态记录
    int prepared_x = 0;
    int prepared_y = 0;
    uint8_t prepared_value = 0;

    // 拖动状态：每实例一份（原来是 static，三个滑块共用，会互相串着动）
    bool m_dragging = false;
    int  m_dragLastX = 0;       // 上一次的鼠标 x：每次只按"像素差"算增量

    // 限位区间
    int m_min = 0;
    int m_max = 255;
};

/**
 * @brief 使用HRGN指定的凸四边形区域对图像进行透视变换
 *
 * @param srcImg 输入图像，不会修改原图像
 * @param hRgn HRGN句柄，指定凸四边形区域，坐标相对于图像左上角
 * @return IMAGE 透视变换校正后的新图像，大小与原图相同
 *
 * @note 函数假设HRGN为凸四边形区域，如果不是凸四边形，结果可能不正确
 * @note 如果HRGN提取失败或变换矩阵计算失败，返回原图像的拷贝
 * @note 函数使用双线性插值，质量较好但速度较慢
 */
IMAGE PerspectiveTransformByHRGN(const IMAGE* srcImg, HRGN hRgn);

/**
 * @brief 使用HRGN指定的凸四边形区域对图像进行透视变换（快速版本）
 *
 * @param srcImg 输入图像，不会修改原图像
 * @param hRgn HRGN句柄，指定凸四边形区域，坐标相对于图像左上角
 * @return IMAGE 透视变换校正后的新图像，大小与原图相同
 *
 * @note 函数假设HRGN为凸四边形区域，如果不是凸四边形，结果可能不正确
 * @note 如果HRGN提取失败或变换矩阵计算失败，返回原图像的拷贝
 * @note 函数使用最近邻插值，速度较快但边缘可能有锯齿
 */
IMAGE PerspectiveTransformByHRGN_Fast(const IMAGE* srcImg, HRGN hRgn);
