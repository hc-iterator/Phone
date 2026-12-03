// Minimal EasyX stub used only to unit-test the Slider logic offline.
// It reproduces the declarations UI.cpp depends on; drawing is a no-op.
#pragma once
#include <windows.h>
#include <vector>

#ifndef WHITE
#define WHITE 0xFFFFFF
#endif
#ifndef BLACK
#define BLACK 0
#endif
#ifndef BGR
#define BGR(color) ( (((color) & 0xFF) << 16) | ((color) & 0xFF00FF00) | (((color) & 0xFF0000) >> 16) )
#endif

class IMAGE
{
public:
    IMAGE() = default;
    explicit IMAGE(int w, int h) { Resize(w, h); }
    virtual ~IMAGE() = default;

    int getwidth() const { return w_; }
    int getheight() const { return h_; }
    virtual void Resize(int width, int height)
    {
        w_ = width;
        h_ = height;
        buf_.assign(static_cast<size_t>(width > 0 ? width : 0) *
                    static_cast<size_t>(height > 0 ? height : 0), 0u);
    }
    DWORD* Buffer() { return buf_.empty() ? nullptr : buf_.data(); }

private:
    int w_ = 0;
    int h_ = 0;
    std::vector<DWORD> buf_;
};

inline void loadimage(IMAGE*, LPCTSTR, int = 0, int = 0, bool = false) {}
inline void putimage(int, int, const IMAGE*, DWORD = SRCCOPY) {}
inline void setbkcolor(COLORREF) {}
inline void cleardevice() {}
inline void SetWorkingImage(IMAGE* = nullptr) {}
inline DWORD* GetImageBuffer(IMAGE* pImg = nullptr) { return pImg ? pImg->Buffer() : nullptr; }
inline int getwidth() { return 0; }
inline int getheight() { return 0; }

#define EX_MOUSE 1
struct ExMessage
{
    UINT message = 0;
    int x = 0;
    int y = 0;
    bool lbutton = false;
};
inline bool peekmessage(ExMessage*, BYTE = static_cast<BYTE>(-1), bool = true) { return false; }
