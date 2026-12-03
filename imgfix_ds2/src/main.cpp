// main.cpp - driver for the paper pipeline (console app, EasyX for IO)
#include "imgfix2.h"
#include <cstdio>
#include <cstring>
#include <string>
#include <vector>
#include <algorithm>

struct Sample { const wchar_t* file; const char* label; };

int wmain(int argc, wchar_t** argv)
{
    setvbuf(stdout, nullptr, _IONBF, 0);
    std::wstring dir = (argc > 1) ? argv[1] : L"samples";
    std::wstring out = (argc > 2) ? argv[2] : L"out";
    std::wstring rep = (argc > 3) ? argv[3] : L"";

    const Sample samples[] = {
        { L"real_desk_note_01.jpg", "desk_note_01" },
        { L"real_desk_note_02.jpg", "desk_note_02" },
        { L"real_desk_note_03_upside_down.jpg", "desk_note_03" },
        { L"real_desk_note_04.jpg", "desk_note_04" },
        { L"页01.jpg", "page01" },
        { L"页08.jpg", "page08" },
        { L"页12.jpg", "page12" },
        { L"页16.jpg", "page16" },
        { L"页18.jpg", "page18" },
    };

    FILE* f = nullptr;
    if (!rep.empty()) _wfopen_s(&f, rep.c_str(), L"wb");

    auto emit = [&](const char* line) {
        printf("%s", line);
        if (f) { fputs(line, f); fflush(f); }
    };

    char buf[1024];
    int total = 0, paperCount = 0, frameCount = 0;
    double worstAlgo = 0;

    for (const auto& s : samples) {
        std::wstring in = dir + L"\\" + s.file;
        std::wstring base = s.file;
        size_t dot = base.find_last_of(L'.');
        if (dot != std::wstring::npos) base = base.substr(0, dot);
        std::wstring det = out + L"\\detected_" + base + L".png";
        std::wstring fix = out + L"\\fixed_" + base + L".png";
        if (std::wstring(s.file) == L"real_desk_note_01.jpg") {
            det = out + L"\\detected_real.png";
            fix = out + L"\\fixed_real.png";
        }
        if (std::wstring(s.file) == L"real_desk_note_03_upside_down.jpg") {
            det = out + L"\\detected_real_desk_note_03.png";
            fix = out + L"\\fixed_real_desk_note_03.png";
        }

        DetectInfo di;
        StageMs ms;
        if (!RunPipeline(in.c_str(), det.c_str(), fix.c_str(), &di, &ms)) {
            _snprintf_s(buf, sizeof(buf), _TRUNCATE, "[%s] LOAD FAILED\n", s.label);
            emit(buf);
            continue;
        }
        total++;
        if (di.frameOnly) frameCount++; else paperCount++;

        _snprintf_s(buf, sizeof(buf), _TRUNCATE,
            "[%s] detect=%s score=%.2f lines=%d rot=%d out=%dx%d\n", s.label,
            di.ok ? (di.frameOnly ? "PAPER(frame=true)" : "PAPER") : "FALLBACK", 
            di.score, di.linesFound, di.rotation, di.outW, di.outH);
        emit(buf);
        _snprintf_s(buf, sizeof(buf), _TRUNCATE,
            "    corners TL(%.1f,%.1f) TR(%.1f,%.1f) BR(%.1f,%.1f) BL(%.1f,%.1f)\n",
            di.quad.p[0].x, di.quad.p[0].y, di.quad.p[1].x, di.quad.p[1].y,
            di.quad.p[2].x, di.quad.p[2].y, di.quad.p[3].x, di.quad.p[3].y);
        emit(buf);
        _snprintf_s(buf, sizeof(buf), _TRUNCATE,
            "    ms: load=%.1f gray=%.1f sharpen=%.1f edge=%.1f lines=%.1f warp=%.1f orient=%.1f resharpen=%.1f save=%.1f total=%.1f algo=%.1f\n",
            ms.load, ms.gray, ms.sharpen, ms.edge, ms.lines, ms.warp, ms.orient, ms.resharpen, ms.save,
            ms.total, ms.total - ms.save);
        emit(buf);
        worstAlgo = std::max(worstAlgo, ms.total - ms.save);
    }

    _snprintf_s(buf, sizeof(buf), _TRUNCATE,
        "\nSUMMARY: %d images, paper-quad=%d, frame-only=%d, worst algo %.1f ms (excl. save)\n",
        total, paperCount, frameCount, worstAlgo);
    emit(buf);
    if (f) fclose(f);
    return 0;
}
