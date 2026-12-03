#include "TestSlider.h"

// 静态成员初始化
IMAGE Slider::huadongtiao;
IMAGE Slider::huakuai_daixian;
IMAGE Slider::huakuai_left;
IMAGE Slider::huakuai_right;

// 联动组静态成员初始化
Slider* Slider::s_link[3] = { nullptr, nullptr, nullptr };
int     Slider::s_linkCount = 0;
bool    Slider::s_syncing = false;

namespace
{
    // 尺寸常量：与原 Prepare()/CheckMove() 里的魔法数字完全一致，只用于命中测试，不改 UI 布局
    constexpr int kOverflow     = 7;    // 滑块超出滑动条的部分
    constexpr int kTrackWidth   = 256;  // 滑动条宽度：256 像素恰好对应 0..255，1 像素 = 1 个单位
    constexpr int kTrackHeight  = 20;   // 滑动条高度
    constexpr int kHandleWidth  = 15;   // 滑块宽度
    constexpr int kHandleHeight = 18;   // 滑块高度
    constexpr int kTotalWidth   = kTrackWidth + kOverflow * 2;  // 缓存图总宽 270

    inline int ClampI(int v, int lo, int hi) { return (v < lo) ? lo : ((v > hi) ? hi : v); }
    inline int MinI(int a, int b) { return (a < b) ? a : b; }
    inline int MaxI(int a, int b) { return (a > b) ? a : b; }
}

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

    // 自动登记进联动组（最多 3 个）：任何创建了三个滑块的地方默认就是联动的；
    // 需要指定顺序（或只想联两个）时再调用 Slider::Link() 覆盖。
    if (s_linkCount < 3 && IndexInGroup() < 0) {
        s_link[s_linkCount++] = this;
    }
}

// 析构函数
Slider::~Slider()
{
    // 从联动组里摘掉自己，避免组里留下悬垂指针
    for (int i = 0; i < s_linkCount; i++) {
        if (s_link[i] == this) {
            for (int j = i; j + 1 < s_linkCount; j++) {
                s_link[j] = s_link[j + 1];
            }
            s_link[--s_linkCount] = nullptr;
            break;
        }
    }
}

// 拷贝构造函数
Slider::Slider(const Slider& other)
    : m_x(other.m_x), m_y(other.m_y), m_value(other.m_value)
    , m_min(other.m_min), m_max(other.m_max)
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
    , m_min(other.m_min)
    , m_max(other.m_max)
{
    // 源对象重置
    other.m_x = 0;
    other.m_y = 0;
    other.m_value = 0;
    other.prepared_x = 0;
    other.prepared_y = 0;
    other.prepared_value = 0;
    other.m_dragging = false;
}

// 拷贝赋值运算符
Slider& Slider::operator=(const Slider& other)
{
    if (this != &other) {
        m_x = other.m_x;
        m_y = other.m_y;
        m_value = other.m_value;
        m_min = other.m_min;
        m_max = other.m_max;
        m_img = nullptr;  // 清除旧图像
        prepared_x = 0;
        prepared_y = 0;
        prepared_value = 0;
        m_dragging = false;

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
        m_min = other.m_min;
        m_max = other.m_max;
        m_img = std::move(other.m_img);
        prepared_x = other.prepared_x;
        prepared_y = other.prepared_y;
        prepared_value = other.prepared_value;
        m_dragging = false;

        // 源对象重置
        other.m_x = 0;
        other.m_y = 0;
        other.m_value = 0;
        other.prepared_x = 0;
        other.prepared_y = 0;
        other.prepared_value = 0;
        other.m_dragging = false;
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

// ======================== 三滑块联动 ========================
//
// 规则（用户原话）：
//   拖动其中一个进度条时，另外两个同时朝反方向移动，且移动速度一样；同时要有限位。
//   设三个值 A、B、C：A 增加 Δ => B、C 各减少 Δ；A 减少 Δ => B、C 各增加 Δ；
//   三者都不得越出各自的 [min, max]，Δ 只能取"三者余量最小"的那个值。
//
// 做法：所有拖动（含点击轨道跳转）都只调 SyncSliders/SyncSlidersTo 这一个入口，
//       入口内部先算出唯一允许的 Δ 区间再一次性统一赋值，与顺序无关。

// 纯计算：返回本次真正允许施加的位移（|结果| <= |want|），不修改任何状态
int Slider::CalcDelta(int n, const int cur[3], const int lo[3], const int hi[3],
    int changedIndex, int want)
{
    if (n <= 0 || changedIndex < 0 || changedIndex >= n) {
        return 0;
    }

    // 被拖动的那一个：cur[c] + d 必须落在 [lo_c, hi_c]
    int loD = lo[changedIndex] - cur[changedIndex];
    int hiD = hi[changedIndex] - cur[changedIndex];

    // 另外两个朝反方向走：cur[j] - d 必须落在 [lo_j, hi_j]
    //   => lo_j <= cur[j] - d <= hi_j  =>  cur[j] - hi_j <= d <= cur[j] - lo_j
    for (int j = 0; j < n; j++) {
        if (j == changedIndex) {
            continue;
        }
        loD = MaxI(loD, cur[j] - hi[j]);
        hiD = MinI(hiD, cur[j] - lo[j]);
    }

    if (hiD < loD) {
        return 0;  // 已经一点余量都没有
    }
    // 一次截断：三者里余量最小的那个决定还能走多远，不存在"先改B再改C"的偏差
    return ClampI(want, loD, hiD);
}

// 统一入口：组内第 changedIndex 个滑块移动 delta，其余同速反向，按最小余量截断
int Slider::SyncSliders(int changedIndex, int delta)
{
    if (s_syncing) {
        return 0;  // 防重入：重绘/消息里再调进来不会套娃
    }
    const int n = s_linkCount;
    if (n <= 0 || changedIndex < 0 || changedIndex >= n) {
        return 0;
    }

    // 先取快照：后面所有新值都基于同一份快照计算，顺序不影响结果
    int cur[3] = { 0, 0, 0 };
    int lo[3] = { 0, 0, 0 };
    int hi[3] = { 0, 0, 0 };
    for (int i = 0; i < n; i++) {
        if (s_link[i] == nullptr) {
            return 0;
        }
        cur[i] = static_cast<int>(s_link[i]->m_value);
        lo[i] = s_link[i]->m_min;
        hi[i] = s_link[i]->m_max;
    }

    const int d = CalcDelta(n, cur, lo, hi, changedIndex, delta);
    if (d == 0) {
        return 0;
    }

    s_syncing = true;
    s_link[changedIndex]->SetValueInternal(cur[changedIndex] + d);
    for (int i = 0; i < n; i++) {
        if (i == changedIndex) {
            continue;
        }
        s_link[i]->SetValueInternal(cur[i] - d);  // 反向、同样的量
    }
    s_syncing = false;
    return d;
}

// 给定目标值：换算成 delta 后仍走同一条限位路径
int Slider::SyncSlidersTo(int changedIndex, int newValue)
{
    if (changedIndex < 0 || changedIndex >= s_linkCount || s_link[changedIndex] == nullptr) {
        return 0;
    }
    Slider* s = s_link[changedIndex];
    const int target = ClampI(newValue, s->m_min, s->m_max);
    return SyncSliders(changedIndex, target - static_cast<int>(s->m_value));
}

// 写值 + 重绘：沿用原有 Prepare()，不改绘制方式
void Slider::SetValueInternal(int v)
{
    v = ClampI(v, m_min, m_max);
    if (v == static_cast<int>(m_value)) {
        return;  // 值没变就不重绘
    }
    m_value = static_cast<uint8_t>(v);
    Prepare();
}

void Slider::SetRange(int vmin, int vmax)
{
    if (vmin > vmax) {
        const int t = vmin;
        vmin = vmax;
        vmax = t;
    }
    m_min = ClampI(vmin, 0, 255);
    m_max = ClampI(vmax, 0, 255);
    const int v = ClampI(static_cast<int>(m_value), m_min, m_max);
    if (v != static_cast<int>(m_value)) {
        SetValueInternal(v);
    }
}

void Slider::Link(Slider* s0, Slider* s1, Slider* s2)
{
    if (s0 == nullptr) {
        Unlink();
        return;
    }
    Slider* list[3] = { s0, s1, s2 };
    int n = 0;
    for (int i = 0; i < 3; i++) {
        if (list[i] != nullptr) {
            s_link[n++] = list[i];
        }
    }
    for (int i = n; i < 3; i++) {
        s_link[i] = nullptr;
    }
    s_linkCount = n;
    for (int i = 0; i < n; i++) {
        s_link[i]->m_dragging = false;
    }
}

void Slider::Unlink()
{
    for (int i = 0; i < 3; i++) {
        s_link[i] = nullptr;
    }
    s_linkCount = 0;
}

int Slider::IndexInGroup() const
{
    for (int i = 0; i < s_linkCount; i++) {
        if (s_link[i] == this) {
            return i;
        }
    }
    return -1;
}

// 命中测试：与改前的判定框完全一致（m_x..m_x+270，m_y..m_y+20），不改 UI 布局
bool Slider::HitTest(int mx, int my) const
{
    const int sliderTop = m_y;
    const int sliderBottom = m_y + MaxI(kTrackHeight, kHandleHeight);
    return mx >= m_x && mx <= m_x + kTotalWidth && my >= sliderTop && my <= sliderBottom;
}

// 按下：记录累加基准；点在轨道（滑块宽度以外）上时先跳转，跳转也走统一联动
void Slider::BeginDrag(int mx)
{
    const int trackLeft = m_x + kOverflow;

    if (mx >= trackLeft && mx <= trackLeft + kTrackWidth) {
        const int rel = ClampI(mx - trackLeft, m_min, m_max);
        const int now = static_cast<int>(m_value);
        const int diff = (rel > now) ? (rel - now) : (now - rel);
        // 落在滑块自身宽度内不跳转，避免"一按下就抖一下"
        if (diff > kHandleWidth / 2) {
            const int idx = IndexInGroup();
            if (idx >= 0) {
                SyncSlidersTo(idx, rel);   // 跳转也要让另外两个反向跟上
            }
            else {
                SetValueInternal(rel);
            }
        }
    }

    // 之后每条 WM_MOUSEMOVE 都只取"相对上一条消息的像素差"，不重算绝对位置，
    // 所以不会被上一帧的结果反过来影响（不会在 MouseMove 里自激/重入）。
    m_dragging = true;
    m_dragLastX = mx;
}

// 拖动：像素差 Δ 直接当作数值增量 Δ（滑动条 256 像素对应 0..255，1 像素 = 1 格）
void Slider::DragTo(int mx)
{
    if (!m_dragging) {
        return;  // 只有被按下的那一条滑块才会动，另外两个由联动函数改
    }

    const int dx = mx - m_dragLastX;
    m_dragLastX = mx;   // 先吃掉这次位移：即使被限位挡住也不记"欠账"，
                        // 回拖时立刻反向，不会出现一段怎么拖都不动的死区
    if (dx == 0) {
        return;
    }

    const int idx = IndexInGroup();
    if (idx < 0) {
        SetValueInternal(static_cast<int>(m_value) + dx);  // 没进组：退化为单条限位
        return;
    }
    // 统一入口：目标值 = 当前值 + Δ，再由 CalcDelta 三者中余量最小的那个截断
    SyncSlidersTo(idx, static_cast<int>(m_value) + dx);
}

// CheckMove函数实现
void Slider::CheckMove(ExMessage* em)
{
    // 不传消息时自己轮询一次（原实现调用不存在的 MouseHit()，编译不过，改用 peekmessage）
    if (em == nullptr) {
        ExMessage mouseMsg;
        if (peekmessage(&mouseMsg, EX_MOUSE)) {
            CheckMove(&mouseMsg);
        }
        return;
    }

    // 处理鼠标消息
    switch (em->message) {
    case WM_LBUTTONDOWN: {
        if (HitTest(em->x, em->y)) {
            BeginDrag(em->x);  // 三个滑块共用同一套拖动逻辑
        }
        break;
    }

    case WM_MOUSEMOVE:
        DragTo(em->x);  // 内部有 m_dragging 判断，不会在没按下时乱动
        break;

    case WM_LBUTTONUP:
        m_dragging = false;  // 每实例一份，不会像原来的 static 那样串到别的滑块
        break;
    }
}

// 内联函数实现
int& Slider::x() { return m_x; }
int& Slider::y() { return m_y; }
const int Slider::x() const { return m_x; }
const int Slider::y() const { return m_y; }
const uint8_t Slider::Value() const { return m_value; }
uint8_t& Slider::Value() { return m_value; }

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
