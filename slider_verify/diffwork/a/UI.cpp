#include"图像锐化.h"

// 静态成员初始化
IMAGE Slider::huadongtiao;
IMAGE Slider::huakuai_daixian;
IMAGE Slider::huakuai_left;
IMAGE Slider::huakuai_right;

// 构造函数
Slider::Slider(int x, int y, uint8_t value)
    : m_x(x), m_y(y), m_value(value)
{
    // 首次创建时加载静态资源
    if (entrance) {
        loadimage(&huadongtiao, L"滑动条");
        loadimage(&huakuai_daixian, L"滑块_带线");
        loadimage(&huakuai_left, L"滑块_左");
        loadimage(&huakuai_right, L"滑块_右");
        entrance = false;
    }
}

// 析构函数
Slider::~Slider() = default;

// 拷贝构造函数
Slider::Slider(const Slider& other)
    : m_x(other.m_x), m_y(other.m_y), m_value(other.m_value)
{
    // 如果有图像，需要重新准备
    if (other.m_img) {
        Prepare();
    }
}

// 移动构造函数
Slider::Slider(Slider&& other) noexcept
    : m_x(other.m_x)
    , m_y(other.m_y)
    , m_value(other.m_value)
    , m_img(std::move(other.m_img))
    , prepared_x(other.prepared_x)
    , prepared_y(other.prepared_y)
    , prepared_value(other.prepared_value)
{
    // 源对象重置
    other.m_x = 0;
    other.m_y = 0;
    other.m_value = 0;
    other.prepared_x = 0;
    other.prepared_y = 0;
    other.prepared_value = 0;
}

// 拷贝赋值运算符
Slider& Slider::operator=(const Slider& other)
{
    if (this != &other) {
        m_x = other.m_x;
        m_y = other.m_y;
        m_value = other.m_value;
        m_img = nullptr;  // 清除旧图像
        prepared_x = 0;
        prepared_y = 0;
        prepared_value = 0;

        // 如果有图像，需要重新准备
        if (other.m_img) {
            Prepare();
        }
    }
    return *this;
}

// 移动赋值运算符
Slider& Slider::operator=(Slider&& other) noexcept
{
    if (this != &other) {
        m_x = other.m_x;
        m_y = other.m_y;
        m_value = other.m_value;
        m_img = std::move(other.m_img);
        prepared_x = other.prepared_x;
        prepared_y = other.prepared_y;
        prepared_value = other.prepared_value;

        // 源对象重置
        other.m_x = 0;
        other.m_y = 0;
        other.m_value = 0;
        other.prepared_x = 0;
        other.prepared_y = 0;
        other.prepared_value = 0;
    }
    return *this;
}

// 比较运算符
bool Slider::operator==(const Slider& other) const
{
    return m_x == other.m_x && m_y == other.m_y && m_value == other.m_value;
}

bool Slider::operator!=(const Slider& other) const
{
    return !(*this == other);
}

// Prepare函数实现
void Slider::Prepare()
{
    // 防止SB重复调用Prepare造成资源浪费
    if ((m_img != nullptr) && (prepared_x == m_x) && (prepared_y == m_y) && (prepared_value == m_value)) {
        return;
    }

    // 设置准备状态记录
    prepared_x = m_x;
    prepared_y = m_y;
    prepared_value = m_value;

    // 计算所需图像尺寸
    constexpr const int sliderWidth = 256;      // 滑动条宽度
    constexpr const int sliderHeight = 20;      // 滑动条高度
    constexpr const int handleWidth = 15;       // 滑块宽度
    constexpr const int handleHeight = 18;      // 滑块高度
    constexpr const int overflow = 7;           // 滑块超出部分

    // 总宽度需要容纳滑动条+两侧溢出
    constexpr const int totalWidth = sliderWidth + overflow * 2;
    // 高度取两者最大值
    constexpr const int totalHeight = max(sliderHeight, handleHeight);

    // 创建或重新设置图像
    if (!m_img) {
        m_img = std::make_unique<IMAGE>();
    }
    else if ((m_img->getwidth() != totalWidth) || (m_img->getheight() != totalHeight))
    {
        m_img->Resize(totalWidth, totalHeight);
    }

    // 设置白色背景
    SetWorkingImage(m_img.get());
    setbkcolor(WHITE);
    cleardevice();

    // 计算滑动条在图像中的位置（居中）
    int bgX = overflow;  // 左边留出overflow像素
    int bgY = (totalHeight - sliderHeight) / 2;

    // 绘制滑动条背景
    putimage(bgX, bgY, &huadongtiao, SRCCOPY);

    // 计算滑块位置（滑块中心对齐value位置）
    int handleX = bgX + m_value - overflow;
    int handleY = (totalHeight - handleHeight) / 2;

    // 根据value选择滑块图像
    if (m_value < overflow) {
        putimage(handleX, handleY, &huakuai_left, SRCCOPY);
    }
    else if (m_value > 255 - overflow) {
        putimage(handleX, handleY, &huakuai_right, SRCCOPY);
    }
    else {
        putimage(handleX, handleY, &huakuai_daixian, SRCCOPY);
    }

    // 恢复工作图像
    SetWorkingImage(nullptr);
}

// Show函数实现
void Slider::Show(IMAGE* dstImage)
{
    // 检查是否需要重新准备（防止SB不调用Prepare直接Show）
    if (!m_img || prepared_x != m_x || prepared_y != m_y || prepared_value != m_value) {
        Prepare();
    }

    // 使用外部提供的ShowImage函数显示
    ShowImage(m_x, m_y, m_img.get(), dstImage, WHITE);
}

// CheckMove函数实现
void Slider::CheckMove(ExMessage* em)
{
    static bool isDragging = false;

    // 如果未提供消息，检查鼠标输入
    if (em == nullptr) {
        if (MouseHit()) {
            ExMessage mouseMsg;
            peekmessage(&mouseMsg, EX_MOUSE);
            CheckMove(&mouseMsg);
        }
        return;
    }

    // 处理鼠标消息
    switch (em->message) {
    case WM_LBUTTONDOWN: {
        // 计算滑块区域
        const int overflow = 7;
        int sliderLeft = m_x + overflow;
        int sliderRight = sliderLeft + 256;
        int sliderTop = m_y;
        int sliderBottom = m_y + max(20, 18);

        // 检查是否点击在滑块或滑动条区域
        if (em->x >= m_x && em->x <= m_x + 270 &&
            em->y >= sliderTop && em->y <= sliderBottom) {

            // 如果点击在滑动条上，直接跳转到对应位置
            if (em->x >= sliderLeft && em->x <= sliderRight) {
                int relativeX = em->x - sliderLeft;
                m_value = static_cast<uint8_t>(min(max(relativeX, 0), 255));
                Prepare();  // 更新图像
            }
            isDragging = true;
        }
        break;
    }

    case WM_MOUSEMOVE:
        if (isDragging) {
            int sliderLeft = m_x + 7;
            int sliderRight = sliderLeft + 256;

            // 计算相对于滑动条的位置
            int relativeX = em->x - sliderLeft;
            relativeX = min(max(relativeX, 0), 255);

            // 如果值有变化，更新并重新准备
            if (m_value != static_cast<uint8_t>(relativeX)) {
                m_value = static_cast<uint8_t>(relativeX);
                Prepare();
            }
        }
        break;

    case WM_LBUTTONUP:
        isDragging = false;
        break;
    }
}

// 内联函数实现
inline int& Slider::x() { return m_x; }
inline int& Slider::y() { return m_y; }
inline const int Slider::x() const { return m_x; }
inline const int Slider::y() const { return m_y; }
inline const uint8_t Slider::Value() const { return m_value; }
inline uint8_t& Slider::Value() { return m_value; }

void ShowImage(
    const int x,
    const int y,
    IMAGE* srcImage,
    IMAGE* dstImage,
    const COLORREF bkcolor,
    HRGN clipRegion)
{
    DWORD bgrbkcolor = BGR(bkcolor);
    DWORD* src = GetImageBuffer(srcImage);
    DWORD* dst = GetImageBuffer(dstImage);
    int srcwidth, srcheight, dstwidth, dstheight;

    if (srcImage != nullptr) {
        srcwidth = srcImage->getwidth();
        srcheight = srcImage->getheight();
    }
    else {
        SetWorkingImage();
        srcwidth = ::getwidth();
        srcheight = ::getheight();
    }

    if (dstImage != nullptr) {
        dstwidth = dstImage->getwidth();
        dstheight = dstImage->getheight();
    }
    else {
        SetWorkingImage();
        dstwidth = ::getwidth();
        dstheight = ::getheight();
    }

    RECT regionBounds = { 0, 0, dstwidth, dstheight };
    bool hasRegion = (clipRegion != NULL);

    if (hasRegion) {
        GetRgnBox(clipRegion, &regionBounds);

        if (regionBounds.right <= 0 || regionBounds.bottom <= 0 ||
            regionBounds.left >= dstwidth || regionBounds.top >= dstheight) {
            return;
        }
    }

    int srcStartX = max(0, -x);
    int srcStartY = max(0, -y);
    int srcEndX = min(srcwidth, dstwidth - x);
    int srcEndY = min(srcheight, dstheight - y);

    if (hasRegion) {
        srcStartX = max(srcStartX, regionBounds.left - x);
        srcStartY = max(srcStartY, regionBounds.top - y);
        srcEndX = min(srcEndX, regionBounds.right - x);
        srcEndY = min(srcEndY, regionBounds.bottom - y);
    }

    for (int srcy = srcStartY; srcy < srcEndY; srcy++) {
        int dsty = srcy + y;

        for (int srcx = srcStartX; srcx < srcEndX; srcx++) {
            int dstx = srcx + x;

            if (hasRegion && !PtInRegion(clipRegion, dstx, dsty)) {
                continue;
            }

            DWORD* srcpoint = src + srcy * srcwidth + srcx;

            if (*srcpoint != bgrbkcolor) {
                DWORD* dstpoint = dst + dsty * dstwidth + dstx;
                *dstpoint = *srcpoint;
            }
        }
    }
}