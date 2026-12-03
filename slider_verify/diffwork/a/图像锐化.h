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
    inline int& x();
    inline int& y();
    inline const int x() const;
    inline const int y() const;

    // 主要功能函数
    void Prepare();
    void Show(IMAGE* dstImage = NULL);
    void CheckMove(ExMessage* em = nullptr);

    // 值访问器
    inline const uint8_t Value() const;
    inline uint8_t& Value();

private:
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
