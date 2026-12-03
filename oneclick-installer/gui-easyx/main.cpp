// main.cpp —— PicoPhone 超级安装器（EasyX 原生界面）
// 依赖：本机 EasyX（easyx.h/graphics.h + EasyXw.lib）+ MSVC
// 能力：勾选载荷 → 并行安装（每人一条进度条）→ 安装中可继续勾选加入队列
// 说明：EasyX 只提供绘图，控件（复选框/按钮/进度条）全部自绘；安装动作仍走系统工具
//      （msiexec / 官方静默 exe / tar.exe 解 zip / CopyFileEx 带进度）。
#define NOMINMAX
#define WIN32_LEAN_AND_MEAN
#define UNICODE
#define _UNICODE
#include <graphics.h>
#include <windows.h>
#include <bcrypt.h>
#include <shellapi.h>
#include <shlobj.h>
#include <mutex>
#include <memory>
#include <vector>
#include <string>
#include <fstream>
#include <sstream>
#include <thread>
#include <atomic>
#include <semaphore>
#include <algorithm>

#pragma comment(lib, "bcrypt.lib")
#pragma comment(lib, "shell32.lib")
#pragma comment(lib, "gdi32.lib")
#pragma comment(lib, "user32.lib")

enum Phase { P_IDLE = 0, P_VERIFY, P_INSTALL, P_DONE, P_FAIL };

struct Row {
    std::wstring id, title, file, sha, type, target, pathEntry, verifyFile, verifyExe, args, env, source;
    long long bytes = 0;
    bool checked = false;
    std::atomic<bool> busy{false};
    std::atomic<int> phase{P_IDLE};
    std::atomic<int> permille{0};      // 0..1000
    // 进度不可测时（msiexec / 官方静默 exe）用滑动块表示"在动"，不假装百分比
    std::atomic<bool> marquee{false};
    std::wstring msg;
    std::mutex msgMutex;
    void SetMsg(const std::wstring& m) { std::lock_guard<std::mutex> g(msgMutex); msg = m; }
    std::wstring GetMsg() const { std::lock_guard<std::mutex> g(const_cast<std::mutex&>(msgMutex)); return msg; }
};

static std::wstring g_root;
static DWORD g_spawnErr = 0;   // 最近一次 CreateProcess/句柄失败的错误码（诊断用）
static std::wstring g_dbgTmp, g_dbgLog, g_dbgBat;
static bool g_dbgBatExists = false;
static int g_dbgTotal = -1;
static DWORD g_batErr = 0;
static std::vector<std::unique_ptr<Row>> g_rows;
static std::mutex g_logMutex;
static std::vector<std::wstring> g_log;
static std::atomic<int> g_running{0};
static int g_concurrency = 3;
static std::counting_semaphore<8>* g_sem = nullptr;
static std::atomic<bool> g_installMode{false};
static std::atomic<bool> g_demo{false};   // 演示模式：假装，不动系统
static std::atomic<bool> g_batchDone{false};   // 一批任务跑完了，等主循环弹通知

// ---------------- 基础工具 ----------------
static std::wstring ExeDir() {
    wchar_t buf[MAX_PATH]; GetModuleFileNameW(nullptr, buf, MAX_PATH);
    std::wstring p(buf); size_t i = p.find_last_of(L"\\/"); return i == std::wstring::npos ? p : p.substr(0, i);
}
static std::wstring ToW(const std::string& s) {
    if (s.empty()) return L"";
    int n = MultiByteToWideChar(CP_UTF8, 0, s.c_str(), (int)s.size(), nullptr, 0);
    std::wstring w(n, 0); MultiByteToWideChar(CP_UTF8, 0, s.c_str(), (int)s.size(), &w[0], n); return w;
}
static void Log(const std::wstring& m) {
    std::lock_guard<std::mutex> g(g_logMutex);
    SYSTEMTIME st; GetLocalTime(&st);
    wchar_t ts[32]; swprintf_s(ts, L"%02d:%02d:%02d", st.wHour, st.wMinute, st.wSecond);
    g_log.push_back(std::wstring(ts) + L"  " + m);
    if (g_log.size() > 200) g_log.erase(g_log.begin());
}
static std::wstring Human(long long b) {
    wchar_t buf[64];
    if (b >= (1LL << 30)) swprintf_s(buf, L"%.2f GB", b / 1073741824.0);
    else if (b >= (1LL << 20)) swprintf_s(buf, L"%.1f MB", b / 1048576.0);
    else swprintf_s(buf, L"%.1f KB", b / 1024.0);
    return buf;
}
static std::wstring Expand(const std::wstring& s) {
    if (s.empty()) return s;
    std::wstring r = s;
    auto rep = [&](const std::wstring& k, const std::wstring& v) {
        size_t p = 0; while ((p = r.find(k, p)) != std::wstring::npos) { r.replace(p, k.size(), v); p += v.size(); }
    };
    wchar_t pf[MAX_PATH]; SHGetFolderPathW(nullptr, CSIDL_PROGRAM_FILES, nullptr, 0, pf);
    wchar_t up[MAX_PATH]; SHGetFolderPathW(nullptr, CSIDL_PROFILE, nullptr, 0, up);
    rep(L"%ProgramFiles%", pf);
    rep(L"%USERPROFILE%", up);
    wchar_t dsh[MAX_PATH] = L""; DWORD n = GetEnvironmentVariableW(L"DSH_HOME", dsh, MAX_PATH);
    if (n == 0) { swprintf_s(dsh, L"%s\\.dsh", up); }
    rep(L"%DSH_HOME%", dsh);
    wchar_t out[MAX_PATH * 2]; ExpandEnvironmentStringsW(r.c_str(), out, MAX_PATH * 2);
    return out;
}
static bool IsAdmin() {
    BOOL ok = FALSE; PSID sid = nullptr; SID_IDENTIFIER_AUTHORITY nt = SECURITY_NT_AUTHORITY;
    if (AllocateAndInitializeSid(&nt, 2, SECURITY_BUILTIN_DOMAIN_RID, DOMAIN_ALIAS_RID_ADMINS, 0, 0, 0, 0, 0, 0, &sid)) {
        CheckTokenMembership(nullptr, sid, &ok); FreeSid(sid);
    }
    return ok != FALSE;
}

// ---------------- SHA-256（CNG）----------------
static std::string Sha256File(const std::wstring& path, std::atomic<int>* permille) {
    HANDLE h = CreateFileW(path.c_str(), GENERIC_READ, FILE_SHARE_READ, nullptr, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, nullptr);
    if (h == INVALID_HANDLE_VALUE) return "";
    LARGE_INTEGER size{}; GetFileSizeEx(h, &size);
    BCRYPT_ALG_HANDLE alg = nullptr; BCRYPT_HASH_HANDLE hash = nullptr;
    DWORD objLen = 0, cb = 0, hashLen = 0;
    BCryptOpenAlgorithmProvider(&alg, BCRYPT_SHA256_ALGORITHM, nullptr, 0);
    BCryptGetProperty(alg, BCRYPT_OBJECT_LENGTH, (PUCHAR)&objLen, sizeof(objLen), &cb, 0);
    BCryptGetProperty(alg, BCRYPT_HASH_LENGTH, (PUCHAR)&hashLen, sizeof(hashLen), &cb, 0);
    std::vector<UCHAR> obj(objLen), digest(hashLen);
    BCryptCreateHash(alg, &hash, obj.data(), objLen, nullptr, 0, 0);
    std::vector<UCHAR> buf(1 << 20);
    long long done = 0; DWORD read = 0;
    while (ReadFile(h, buf.data(), (DWORD)buf.size(), &read, nullptr) && read > 0) {
        BCryptHashData(hash, buf.data(), read, 0);
        done += read;
        if (permille && size.QuadPart > 0) *permille = (int)((done * 1000) / size.QuadPart);
    }
    BCryptFinishHash(hash, digest.data(), hashLen, 0);
    BCryptDestroyHash(hash); BCryptCloseAlgorithmProvider(alg, 0); CloseHandle(h);
    std::string hex; char t[4];
    for (UCHAR c : digest) { sprintf_s(t, "%02x", c); hex += t; }
    return hex;
}

// ---------------- 安装动作 ----------------
static bool RunWait(const std::wstring& cmdline, DWORD timeoutMs = 0) {
    STARTUPINFOW si{ sizeof(si) }; PROCESS_INFORMATION pi{};
    std::wstring cl = cmdline;
    if (!CreateProcessW(nullptr, &cl[0], nullptr, nullptr, FALSE, CREATE_NO_WINDOW, nullptr, nullptr, &si, &pi)) return false;
    DWORD wr = WaitForSingleObject(pi.hProcess, timeoutMs ? timeoutMs : INFINITE);
    DWORD code = (DWORD)-1; GetExitCodeProcess(pi.hProcess, &code);
    CloseHandle(pi.hThread); CloseHandle(pi.hProcess);
    return wr == WAIT_OBJECT_0 && (code == 0 || code == 3010);
}

// 起子进程，把它的 stdout/stderr 直接写进文件（不走管道，所以不会被缓冲阻塞），返回进程句柄
// 写一个临时 bat（ANSI/CP_ACP，中文系统下路径才对），由 cmd 自己完成重定向。
// 这样 CreateProcess 不需要继承任何句柄，绕开 ERROR_ACCESS_DENIED。
static std::wstring WriteTempBat(const std::wstring& name, const std::wstring& inner) {
    std::wstring dir = g_root + L"\\out";
    CreateDirectoryW(dir.c_str(), nullptr);
    std::wstring p = dir + L"\\" + name;
    std::string a;
    int n = WideCharToMultiByte(CP_ACP, 0, inner.c_str(), (int)inner.size(), nullptr, 0, nullptr, nullptr);
    if (n > 0) { a.resize(n); WideCharToMultiByte(CP_ACP, 0, inner.c_str(), (int)inner.size(), &a[0], n, nullptr, nullptr); }
    HANDLE h = CreateFileW(p.c_str(), GENERIC_WRITE, 0, nullptr, CREATE_ALWAYS, FILE_ATTRIBUTE_NORMAL, nullptr);
    if (h != INVALID_HANDLE_VALUE) { DWORD w = 0; WriteFile(h, a.data(), (DWORD)a.size(), &w, nullptr); CloseHandle(h); }
    else g_batErr = GetLastError();
    return p;
}

static HANDLE SpawnBat(const std::wstring& batPath) {
    g_spawnErr = 0;
    std::wstring cl = L"cmd.exe /c \"" + batPath + L"\"";
    STARTUPINFOW si{ sizeof(si) };
    PROCESS_INFORMATION pi{};
    BOOL ok = CreateProcessW(nullptr, &cl[0], nullptr, nullptr, FALSE, CREATE_NO_WINDOW, nullptr, nullptr, &si, &pi);
    if (!ok) { g_spawnErr = GetLastError(); return nullptr; }
    CloseHandle(pi.hThread);
    return pi.hProcess;
}

// 数文件里有多少个 '\n'（子进程正在写也能读：共享模式已放开）
static int CountLines(const std::wstring& path) {
    HANDLE h = CreateFileW(path.c_str(), GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
                           nullptr, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, nullptr);
    if (h == INVALID_HANDLE_VALUE) return 0;
    int n = 0; char buf[64 * 1024]; DWORD rd = 0;
    while (ReadFile(h, buf, sizeof(buf), &rd, nullptr) && rd > 0)
        for (DWORD i = 0; i < rd; i++) if (buf[i] == '\n') n++;
    CloseHandle(h);
    return n;
}

// 真进度解压：先用 tar -tf 数出条目数当分母，再用 tar -xvf 逐条推进
static void ExtractZip(const std::wstring& zip, const std::wstring& target, Row* row, int basePm, int spanPm) {
    CreateDirectoryW(target.c_str(), nullptr);
    wchar_t tmp[MAX_PATH] = L""; GetTempPathW(MAX_PATH, tmp);
    std::wstring log = g_root + L"\\out\\unzip-" + row->id + L".log";
    g_dbgTmp = std::wstring(tmp); g_dbgLog = log;

    row->phase = P_INSTALL;
    row->SetMsg(L"清点条目…");
    int total = 0;
    {
        std::wstring b1 = WriteTempBat(L"pico-tf-" + row->id + L".bat",
            L"@echo off\r\ntar.exe -tf \"" + zip + L"\" > \"" + log + L"\" 2>&1\r\n");
        g_dbgBat = b1;
        g_dbgBatExists = (GetFileAttributesW(b1.c_str()) != INVALID_FILE_ATTRIBUTES);
        HANDLE hp = SpawnBat(b1);
        if (hp) { WaitForSingleObject(hp, 180000); CloseHandle(hp); total = CountLines(log); }
        g_dbgTotal = total;
    }
    if (total <= 0) {
        // 数不出分母就老实退回"不可测"，绝不假装百分比
        row->marquee = true;
        row->SetMsg(L"解压中…（条目数不可测）");
        std::wstring b2 = WriteTempBat(L"pico-xf-" + row->id + L".bat",
            L"@echo off\r\ntar.exe -xf \"" + zip + L"\" -C \"" + target + L"\" > \"" + log + L"\" 2>&1\r\n");
        HANDLE hp = SpawnBat(b2);
        if (hp) { WaitForSingleObject(hp, INFINITE); CloseHandle(hp); }
        row->marquee = false;
        row->permille = basePm + spanPm;
        return;
    }

    row->SetMsg(L"解压 0/" + std::to_wstring(total));
    std::wstring b3 = WriteTempBat(L"pico-xvf-" + row->id + L".bat",
        L"@echo off\r\ntar.exe -xvf \"" + zip + L"\" -C \"" + target + L"\" > \"" + log + L"\" 2>&1\r\n");
    HANDLE hp = SpawnBat(b3);
    if (!hp) { row->SetMsg(L"解压失败（cmd 起不来）"); row->permille = basePm; return; }
    int last = -1;
    for (;;) {
        DWORD w = WaitForSingleObject(hp, 150);
        int done = std::min(CountLines(log), total);
        if (done != last) {
            last = done;
            row->permille = basePm + spanPm * done / total;
            row->SetMsg(L"解压 " + std::to_wstring(done) + L"/" + std::to_wstring(total));
        }
        if (w == WAIT_OBJECT_0) {
            CloseHandle(hp);
            int fin = std::min(CountLines(log) + 1, total);   // 最后一行可能没换行
            row->permille = basePm + spanPm * fin / total;
            row->SetMsg(L"解压完成 " + std::to_wstring(total) + L" 项");
            break;
        }
    }
}

static void CopyOne(const std::wstring& src, const std::wstring& targetDir, Row* row, int basePm, int spanPm) {
    CreateDirectoryW(targetDir.c_str(), nullptr);
    size_t i = src.find_last_of(L"\\/");
    std::wstring dst = targetDir + L"\\" + (i == std::wstring::npos ? src : src.substr(i + 1));
    struct Ctx { std::atomic<int>* pm; int base; int span; } ctx{ &row->permille, basePm, spanPm };
    auto cb = [](LARGE_INTEGER total, LARGE_INTEGER transferred, LARGE_INTEGER, LARGE_INTEGER, DWORD, DWORD, HANDLE, HANDLE, LPVOID p) -> DWORD {
        Ctx* c = (Ctx*)p;
        if (total.QuadPart > 0) *c->pm = c->base + (int)(c->span * transferred.QuadPart / total.QuadPart);
        return PROGRESS_CONTINUE;
    };
    CopyFileExW(src.c_str(), dst.c_str(), (LPPROGRESS_ROUTINE)cb, &ctx, nullptr, 0);
}

static const wchar_t* ENV_KEY = L"SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment";

static void AddMachinePath(const std::wstring& dir) {
    HKEY k;
    if (RegOpenKeyExW(HKEY_LOCAL_MACHINE, ENV_KEY, 0, KEY_READ | KEY_WRITE, &k) != ERROR_SUCCESS) return;
    wchar_t buf[32767] = L""; DWORD sz = sizeof(buf), type = 0;
    if (RegQueryValueExW(k, L"Path", nullptr, &type, (LPBYTE)buf, &sz) != ERROR_SUCCESS) { RegCloseKey(k); return; }
    std::wstring cur(buf);
    if (cur.find(dir) == std::wstring::npos) {
        std::wstring nv = cur;
        if (!nv.empty() && nv.back() != L';') nv += L';';
        nv += dir;
        RegSetValueExW(k, L"Path", 0, REG_EXPAND_SZ, (const BYTE*)nv.c_str(), (DWORD)((nv.size() + 1) * sizeof(wchar_t)));
        Log(L"PATH += " + dir);
    }
    RegCloseKey(k);
}

static void SetMachineEnv(const std::wstring& name, const std::wstring& val) {
    HKEY k;
    if (RegOpenKeyExW(HKEY_LOCAL_MACHINE, ENV_KEY, 0, KEY_READ | KEY_WRITE, &k) != ERROR_SUCCESS) return;
    RegSetValueExW(k, name.c_str(), 0, REG_SZ, (const BYTE*)val.c_str(), (DWORD)((val.size() + 1) * sizeof(wchar_t)));
    RegCloseKey(k);
    Log(name + L" = " + val);
}

static bool FileExistsW(const std::wstring& p) { DWORD a = GetFileAttributesW(Expand(p).c_str()); return a != INVALID_FILE_ATTRIBUTES; }
// 装完之后按 id 做一次"真的能用吗"的验证
static bool VerifyAfterInstall(const Row& r) {
    if (!r.verifyFile.empty()) return FileExistsW(r.verifyFile);
    std::wstring pf = Expand(L"%ProgramFiles%");
    if (r.id == L"node")   return FileExistsW(pf + L"\\nodejs\\node.exe");
    if (r.id == L"cmake")  return FileExistsW(pf + L"\\CMake\\bin\\cmake.exe");
    if (r.id == L"python") return FileExistsW(pf + L"\\Python312\\python.exe") || FileExistsW(pf + L"\\Python313\\python.exe") || FileExistsW(Expand(L"%LOCALAPPDATA%\\Programs\\Python\\Python312\\python.exe"));
    if (r.id == L"dsh")    return FileExistsW(Expand(L"%APPDATA%\\npm\\node_modules\\@deepseek-ai\\dsh\\package.json")) || FileExistsW(pf + L"\\dsh\\node_modules\\@deepseek-ai\\dsh\\package.json");
    return true;
}
static void Worker(Row* row) {
    if (g_demo.load()) {
        row->busy = true;
        row->phase = P_VERIFY; row->SetMsg(L"校验中…（演示）");
        for (int i = 0; i <= 400; i += 8) { row->permille = i; Sleep(6); if (!row->busy.load()) { g_running--; return; } }
        row->phase = P_INSTALL; row->SetMsg(L"安装中…（演示）");
        for (int i = 400; i <= 1000; i += 6) { row->permille = i; Sleep(10); }
        row->phase = P_DONE; row->SetMsg(L"完成（演示）");
        Log(row->id + L" 演示完成（未改动系统）");
        row->busy = false; g_running--; return;
    }
    row->busy = true; row->phase = P_VERIFY; row->permille = 0;
    row->SetMsg(L"校验中…");
    std::wstring path = g_root + L"\\" + row->file;
    std::string got = Sha256File(path, &row->permille);
    row->permille = 400;
    // 比较哈希（转小写）
    std::string wantA; for (wchar_t ch : row->sha) wantA += (char)ch;   // sha 是纯十六进制，按字节收窄安全
    std::transform(wantA.begin(), wantA.end(), wantA.begin(), ::tolower);
    if (got != wantA) {
        row->phase = P_FAIL; row->SetMsg(L"校验失败");
        Log(row->id + L" 哈希不符，已阻止安装");
        row->busy = false; g_running--; return;
    }
    if (!g_installMode) { row->permille = 1000; row->phase = P_DONE; row->SetMsg(L"校验通过"); row->busy = false; g_running--; return; }

    row->phase = P_INSTALL; row->SetMsg(L"安装中…");
    bool ok = true;
    if (row->type == L"zip-to") ExtractZip(path, Expand(row->target), row, 400, 600);
    else if (row->type == L"copy-file") CopyOne(path, Expand(row->target), row, 400, 600);
    else if (row->type == L"msi") { row->SetMsg(L"msiexec 安装中…（进度不可测）"); row->marquee = true; ok = RunWait(L"msiexec.exe /i \"" + path + L"\" /qn /norestart " + row->args); row->marquee = false; }
    else if (row->type == L"exe") { row->SetMsg(L"静默安装中…（进度不可测）"); row->marquee = true; ok = RunWait(L"\"" + path + L"\" /quiet " + row->args); row->marquee = false; }
    else ok = false;

    if (!ok) { row->phase = P_FAIL; row->SetMsg(L"安装失败"); Log(row->id + L" 安装失败"); }
    else {
        // 真安装的三件收尾：写机器 PATH、写机器环境变量、装后验证
        if (!row->pathEntry.empty()) AddMachinePath(Expand(row->pathEntry));
        if (!row->env.empty()) {
            size_t p0 = 0;
            while (p0 < row->env.size()) {
                size_t p1 = row->env.find(L'|', p0); if (p1 == std::wstring::npos) p1 = row->env.size();
                std::wstring kv = row->env.substr(p0, p1 - p0);
                size_t eq = kv.find(L'=');
                if (eq != std::wstring::npos) SetMachineEnv(kv.substr(0, eq), Expand(kv.substr(eq + 1)));
                p0 = p1 + 1;
            }
        }
        if (!VerifyAfterInstall(*row)) {
            row->phase = P_FAIL; row->SetMsg(L"装完验证失败"); Log(row->id + L" 装完验证失败（文件不存在）");
        } else {
            row->permille = 1000; row->phase = P_DONE; row->SetMsg(L"完成"); Log(row->id + L" 安装完成并验证通过");
        }
    }
    row->busy = false; g_running--;
}

// ---------------- 清单（TSV，由 build 脚本从 manifest.lock.json 生成）----------------
static bool LoadManifest() {
    std::wstring p = g_root + L"\\payloads\\gui-manifest.tsv";
    std::ifstream f(p);
    if (!f) return false;
    std::string line;
    while (std::getline(f, line)) {
        if (line.empty() || line[0] == '#') continue;
        std::vector<std::string> c; std::string cur;
        for (char ch : line) { if (ch == '\t') { c.push_back(cur); cur.clear(); } else cur += ch; }
        c.push_back(cur);
        while (c.size() < 13) c.push_back("");
        std::unique_ptr<Row> rp(new Row());
        Row& r = *rp;
        r.id = ToW(c[0]); r.title = ToW(c[1]); r.file = ToW(c[2]); r.sha = ToW(c[3]);
        r.bytes = _strtoi64(c[4].c_str(), nullptr, 10);
        r.type = ToW(c[5]); r.target = ToW(c[6]); r.pathEntry = ToW(c[7]);
        r.verifyFile = ToW(c[8]); r.verifyExe = ToW(c[9]); r.args = ToW(c[10]); r.env = ToW(c[11]); r.source = ToW(c[12]);
        g_rows.push_back(std::move(rp));
    }
    return !g_rows.empty();
}

// ---- 机器级 PATH / 环境变量（真安装必须做，否则装完用不了）----
// 系统上是否已经装了这一项（启动时同步状态用）

// 多来源判定：目标路径 / 本机源位置 / npm shim(.cmd) / VS 自带 MSVC
static bool IsRowInstalled(const Row& r) {
    if (!r.verifyFile.empty() && FileExistsW(r.verifyFile)) return true;
    // 1) 本机源位置（local: 前缀）
    if (r.source.rfind(L"local:", 0) == 0) {
        std::wstring p = r.source.substr(6);
        if (!p.empty() && FileExistsW(p)) return true;
    }
    // 2) DSH：npm 全局 shim 是 .cmd，不是 .exe
    if (r.id == L"dsh" || r.id == L"dsh-profile") {
        if (FileExistsW(L"%APPDATA%\\npm\\dsh.cmd")) return true;
        if (FileExistsW(L"%APPDATA%\\npm\\node_modules\\@deepseek-ai\\dsh\\package.json")) return true;
    }
    // 3) MSVC / Windows SDK：本机可能来自 Visual Studio 安装
    if (r.verifyExe == L"cl") {
        if (FileExistsW(L"%ProgramFiles%\\PicoPhone\\msvc\\tools\\bin\\Hostx64\\x64\\cl.exe")) return true;
        WIN32_FIND_DATAW fd;
        std::wstring pat = Expand(L"%ProgramFiles%") + L"\\Microsoft Visual Studio\\2022\\*\\VC\\Tools\\MSVC\\*\\bin\\Hostx64\\x64\\cl.exe";
        HANDLE h = FindFirstFileW(pat.c_str(), &fd);
        if (h != INVALID_HANDLE_VALUE) { FindClose(h); return true; }
        return false;
    }
    // 4) 其余按 PATH 搜 exe / cmd
    if (!r.verifyExe.empty()) {
        wchar_t buf[MAX_PATH];
        if (SearchPathW(nullptr, r.verifyExe.c_str(), L".exe", MAX_PATH, buf, nullptr) > 0) return true;
        if (SearchPathW(nullptr, r.verifyExe.c_str(), L".cmd", MAX_PATH, buf, nullptr) > 0) return true;
    }
    return false;
}

// ---------------- 界面常量 ----------------
static const int W = 1120, H = 960;
static const int ROW_H = 50, ROW_TOP = 152, ROW_X = 28, ROW_W = W - 56;
static COLORREF C_BG = RGB(24, 26, 31), C_PANEL = RGB(32, 35, 42), C_TXT = RGB(235, 238, 242);
static COLORREF C_DIM = RGB(150, 156, 166), C_ACC = RGB(0, 196, 180), C_OK = RGB(76, 195, 138), C_ERR = RGB(232, 92, 92);

struct Btn { int x, y, w, h; std::wstring text; COLORREF bg, fg; };
static std::vector<Btn> g_btns;

static void DrawButton(const Btn& b, bool hover) {
    setfillcolor(hover ? RGB(GetRValue(b.bg) + 16 > 255 ? 255 : GetRValue(b.bg) + 16,
                         GetGValue(b.bg) + 16 > 255 ? 255 : GetGValue(b.bg) + 16,
                         GetBValue(b.bg) + 16 > 255 ? 255 : GetBValue(b.bg) + 16) : b.bg);
    setlinecolor(RGB(60, 64, 72));
    fillroundrect(b.x, b.y, b.x + b.w, b.y + b.h, 8, 8);
    settextcolor(b.fg);
    settextstyle(18, 0, L"Microsoft YaHei UI");
    int tw = textwidth(b.text.c_str()), th = textheight(b.text.c_str());
    outtextxy(b.x + (b.w - tw) / 2, b.y + (b.h - th) / 2, b.text.c_str());
}

static void DrawRow(const Row& r, int y, int index) {
    setfillcolor(C_PANEL); setlinecolor(RGB(52, 56, 64));
    fillroundrect(ROW_X, y, ROW_X + ROW_W, y + ROW_H - 6, 8, 8);
    // 复选框
    int cx = ROW_X + 18, cy = y + 16;
    setlinecolor(r.busy ? RGB(70, 74, 82) : C_ACC); setfillcolor(r.checked ? C_ACC : C_PANEL);
    fillroundrect(cx, cy, cx + 18, cy + 18, 5, 5);
    if (r.checked) { setlinecolor(RGB(16, 18, 22)); line(cx + 4, cy + 8, cx + 7, cy + 11); line(cx + 7, cy + 11, cx + 12, cy + 5); }
    // 标题
    settextcolor(C_TXT); settextstyle(19, 0, L"Microsoft YaHei UI");
    outtextxy(cx + 34, y + 5, r.title.c_str());
    // 次要信息
    settextcolor(C_DIM); settextstyle(14, 0, L"Microsoft YaHei UI");
    std::wstring sub = Human(r.bytes) + L"   " + r.type + L"   " + r.id;
    outtextxy(cx + 34, y + 28, sub.c_str());
    // 进度条
    int px = ROW_X + ROW_W - 380, py = y + 18, pw = 240, ph = 14;
    setfillcolor(RGB(46, 50, 58)); setlinecolor(RGB(46, 50, 58));
    fillroundrect(px, py, px + pw, py + ph, 6, 6);
    int pm = r.permille.load();
    if (r.marquee.load() && r.phase == P_INSTALL) {
        // 进度不可测：来回滑动的亮块，只说明"还在动"，不编造百分比
        int win = pw / 4;
        int span = pw + win;
        // GetTickCount（32 位）在这个头文件组合里一定可见；动画只做取模，够用
        int pos = (int)((GetTickCount() / 6u) % (DWORD)span) - win;
        int x0 = px + std::max(0, pos), x1 = px + std::min(pw, pos + win);
        if (x1 > x0) { setfillcolor(C_ACC); fillroundrect(x0, py, x1, py + ph, 6, 6); }
    } else if (pm > 0) {
        COLORREF col = (r.phase == P_FAIL) ? C_ERR : (r.phase == P_DONE ? C_OK : C_ACC);
        setfillcolor(col); fillroundrect(px, py, px + std::max(6, pw * pm / 1000), py + ph, 6, 6);
    }
    // 状态
    std::wstring msg = r.GetMsg();
    if (msg.empty()) msg = r.checked ? L"已选" : L"待安装";
    settextcolor(r.phase == P_FAIL ? C_ERR : (r.phase == P_DONE ? C_OK : C_DIM));
    settextstyle(15, 0, L"Microsoft YaHei UI");
    outtextxy(px + pw + 18, y + 15, msg.c_str());
}

static void DrawAll(int hoverBtn) {
    setbkcolor(C_BG); cleardevice();
    // 标题
    settextcolor(C_TXT); settextstyle(33, 0, L"Microsoft YaHei UI");
    outtextxy(30, 16, L"PicoPhone 超级安装器");
    settextcolor(C_DIM); settextstyle(15, 0, L"Microsoft YaHei UI");
    std::wstring sub = L"离线单文件 · " + std::to_wstring(g_rows.size()) + L" 个载荷 · 并发 " + std::to_wstring(g_concurrency) + L" · 运行中 " + std::to_wstring(g_running.load());
    outtextxy(32, 58, sub.c_str());
    // 按钮
    for (int i = 0; i < (int)g_btns.size(); i++) DrawButton(g_btns[i], i == hoverBtn);
    // 行
    int y = ROW_TOP;
    for (int i = 0; i < (int)g_rows.size(); i++) { DrawRow(*g_rows[i], y, i); y += ROW_H; }
    // 日志
    int ly = H - 118;
    setfillcolor(RGB(18, 20, 24)); setlinecolor(RGB(18, 20, 24));
    fillroundrect(ROW_X, ly, ROW_X + ROW_W, H - 14, 8, 8);
    settextcolor(RGB(170, 176, 186)); settextstyle(14, 0, L"Consolas");
    int shown = 4; int start = (int)g_log.size() > shown ? (int)g_log.size() - shown : 0;
    for (int i = start; i < (int)g_log.size(); i++) outtextxy(ROW_X + 12, ly + 8 + (i - start) * 19, g_log[i].c_str());
}

static void Trace(const std::wstring& s) {
    std::wstring d = ExeDir();
    CreateDirectoryW(d.c_str(), nullptr);
    std::wstring p = d + L"\\easyx-trace.txt";
    HANDLE h = CreateFileW(p.c_str(), FILE_APPEND_DATA, FILE_SHARE_READ, nullptr, OPEN_ALWAYS, FILE_ATTRIBUTE_NORMAL, nullptr);
    if (h != INVALID_HANDLE_VALUE) { DWORD w = 0; WriteFile(h, s.data(), (DWORD)(s.size() * sizeof(wchar_t)), &w, nullptr); CloseHandle(h); }
}
static void BootMarker(const std::wstring& s) {
    std::wstring d = ExeDir();
    CreateDirectoryW(d.c_str(), nullptr);
    std::wstring p = d + L"\\easyx-boot.txt";
    HANDLE h = CreateFileW(p.c_str(), GENERIC_WRITE, FILE_SHARE_READ, nullptr, CREATE_ALWAYS, FILE_ATTRIBUTE_NORMAL, nullptr);
    if (h != INVALID_HANDLE_VALUE) { DWORD w = 0; WriteFile(h, s.data(), (DWORD)(s.size() * sizeof(wchar_t)), &w, nullptr); CloseHandle(h); }
}
static int SelfTest() {
    g_root = ExeDir();
    // 产物在 out\ 里 ⇒ 根目录取上一级；也支持 --root <dir>
    if (g_root.size() > 4 && _wcsicmp(g_root.c_str() + g_root.size() - 4, L"\\out") == 0) g_root = g_root.substr(0, g_root.size() - 4);
    Trace(L"[1] after args\r\n");
    if (!LoadManifest()) {
        std::wstring bad = g_root + L"\\out\\easyx-selftest.txt";
        CreateDirectoryW((g_root + L"\\out").c_str(), nullptr);
        HANDLE hb = CreateFileW(bad.c_str(), GENERIC_WRITE, 0, nullptr, CREATE_ALWAYS, FILE_ATTRIBUTE_NORMAL, nullptr);
        const wchar_t* msg = L"LoadManifest failed: payloads\\\\gui-manifest.tsv";
        if (hb != INVALID_HANDLE_VALUE) { DWORD w = 0; WriteFile(hb, msg, (DWORD)(wcslen(msg) * sizeof(wchar_t)), &w, nullptr); CloseHandle(hb); }
        return 2;
    }
    std::wstring out = g_root + L"\\out\\easyx-selftest.txt";
    CreateDirectoryW((g_root + L"\\out").c_str(), nullptr);
    std::wstring txt = L"payloads=" + std::to_wstring(g_rows.size()) + L"\r\n";
    int bad = 0;
    for (auto& p : g_rows) {
        Row& r = *p;
        std::wstring path = g_root + L"\\" + r.file;
        std::string got = Sha256File(path, nullptr);
        std::string want; for (wchar_t ch : r.sha) want += (char)ch;
        bool ok = !got.empty() && _stricmp(got.c_str(), want.c_str()) == 0;
        if (!ok) bad++;
        txt += std::wstring(ok ? L"OK   " : L"FAIL ") + r.id + L"  " + std::to_wstring(r.bytes) + L"  " + r.type + L"\r\n";
    }
    txt += (bad == 0 ? L"SELFTEST-OK" : (L"SELFTEST-FAIL " + std::to_wstring(bad)));
    HANDLE h = CreateFileW(out.c_str(), GENERIC_WRITE, 0, nullptr, CREATE_ALWAYS, FILE_ATTRIBUTE_NORMAL, nullptr);
    if (h != INVALID_HANDLE_VALUE) {
        DWORD wr = 0; std::wstring t = txt; SetFilePointer(h, 0, nullptr, FILE_BEGIN);
        WriteFile(h, t.data(), (DWORD)(t.size() * sizeof(wchar_t)), &wr, nullptr); CloseHandle(h);
    }
    return bad == 0 ? 0 : 1;
}


// --unzip-test <zip> <dir>：真实解压一次，每 100ms 采样进度条，证明百分比是按 tar 条目推进的
static int UnzipTest(const std::wstring& zip, const std::wstring& dir) {
    g_root = ExeDir();
    if (g_root.size() > 4 && _wcsicmp(g_root.c_str() + g_root.size() - 4, L"\\out") == 0) g_root = g_root.substr(0, g_root.size() - 4);
    Row* r = new Row();
    r->id = L"unzip-test"; r->title = L"unzip-test"; r->type = L"zip-to";
    std::atomic<bool> stop{ false };
    std::vector<std::wstring> samples;
    std::thread t([&] { while (!stop.load()) { samples.push_back(std::to_wstring(r->permille.load()) + L"|" + r->GetMsg()); Sleep(20); } });
    ULONGLONG t0 = GetTickCount();
    ExtractZip(zip, dir, r, 400, 600);
    ULONGLONG ms = GetTickCount() - t0;
    stop = true; t.join();

    std::vector<std::wstring> uniq;                     // 只留变化点
    for (auto& s : samples) if (uniq.empty() || uniq.back() != s) uniq.push_back(s);
    int distinctPm = 0; { int last = -1; for (auto& s : samples) { int pm = _wtoi(s.c_str()); if (pm != last) { distinctPm++; last = pm; } } }
    bool doneOk = r->permille.load() == 1000;
    bool sawCounting = false;
    for (auto& s : uniq) if (s.find(L"解压") != std::wstring::npos && s.find(L"/") != std::wstring::npos) sawCounting = true;

    std::wstring txt = L"zip=" + zip + L"\r\ndir=" + dir + L"\r\nms=" + std::to_wstring(ms)
        + L"\r\nsamples=" + std::to_wstring(samples.size())
        + L"\r\ndistinct_permille=" + std::to_wstring(distinctPm)
        + L"\r\nfinal_permille=" + std::to_wstring(r->permille.load())
        + L"\r\nspawn_err=" + std::to_wstring(g_spawnErr)
        + L"\r\ntmp=" + g_dbgTmp
        + L"\r\nbat=" + g_dbgBat + L"  exists=" + std::to_wstring((int)g_dbgBatExists)
        + L"\r\nlog=" + g_dbgLog
        + L"\r\ntotal=" + std::to_wstring(g_dbgTotal)
        + L"\r\nbat_err=" + std::to_wstring(g_batErr)
        + L"\r\n--- 变化点 ---\r\n";
    for (auto& s : uniq) txt += s + L"\r\n";
    bool pass = doneOk && distinctPm >= 3 && sawCounting;
    txt += (pass ? L"UNZIP-PROGRESS-OK" : L"UNZIP-PROGRESS-FAIL");
    CreateDirectoryW((g_root + L"\\out").c_str(), nullptr);
    std::wstring out = g_root + L"\\out\\easyx-unzip-test.txt";
    HANDLE h = CreateFileW(out.c_str(), GENERIC_WRITE, 0, nullptr, CREATE_ALWAYS, FILE_ATTRIBUTE_NORMAL, nullptr);
    if (h != INVALID_HANDLE_VALUE) { DWORD wr = 0; WriteFile(h, txt.data(), (DWORD)(txt.size() * sizeof(wchar_t)), &wr, nullptr); CloseHandle(h); }
    delete r;
    return pass ? 0 : 1;
}

int main(int argc, char** argv) {    BootMarker(std::wstring(L"cmdline=") + GetCommandLineW());
    if (argc > 1 && argv[1] && strcmp(argv[1], "--selftest") == 0) return SelfTest();
    if (argc > 3 && strcmp(argv[1], "--unzip-test") == 0) return UnzipTest(ToW(argv[2]), ToW(argv[3]));
    for (int i = 1; i < argc; i++) if (strcmp(argv[i], "--demo") == 0) g_demo = true;
    { HWND con = GetConsoleWindow(); if (con) ShowWindow(con, SW_HIDE); }   // 双击时不露黑框
    g_root = ExeDir();
    // 产物在 out\ 里 ⇒ 根目录取上一级；也支持 --root <dir>
    if (g_root.size() > 4 && _wcsicmp(g_root.c_str() + g_root.size() - 4, L"\\out") == 0) g_root = g_root.substr(0, g_root.size() - 4);
    for (int i = 1; i + 1 < argc; i++) if (strcmp(argv[i], "--root") == 0) g_root = ToW(argv[i + 1]);
    Trace(L"[1] after args\r\n");
    if (!LoadManifest()) { MessageBoxW(nullptr, L"找不到 payloads\\gui-manifest.tsv", L"清单缺失", MB_ICONERROR); return 1; }
    Trace(L"[2] manifest loaded rows=" + std::to_wstring(g_rows.size()) + L"\r\n");
    { int present = 0; for (auto& p : g_rows) { Row& r = *p; if (IsRowInstalled(r)) { r.phase = P_DONE; r.permille = 1000; r.checked = false; r.SetMsg(L"已安装（系统已有）"); present++; } } Log(L"启动检测：系统已有 " + std::to_wstring(present) + L" / " + std::to_wstring(g_rows.size()) + L" 项"); }
    initgraph(W, H);
    BeginBatchDraw();   // EasyX 双缓冲：所有绘制先进后台缓冲，FlushBatchDraw 一次性上屏
    setbkmode(TRANSPARENT);   // 文字背景透明：否则 outtextxy 会用当前背景色给每段字铺一块黑底
    Trace(L"[3] initgraph hwnd=" + std::to_wstring((long long)(intptr_t)GetHWnd()) + L"\r\n");
    setbkcolor(C_BG); cleardevice();
    SetWindowTextW(GetHWnd(), L"PicoPhone 超级安装器（EasyX）");
    g_sem = new std::counting_semaphore<8>(8);

    g_btns = {
        { 28,  86, 76, 34, L"全选", RGB(52,56,64), C_TXT },
        { 116, 86, 76, 34, L"清空", RGB(52,56,64), C_TXT },
        { 204, 86, 130, 34, L"开始安装", RGB(0,120,212), RGB(255,255,255) },
        { 358, 86, 34, 34, L"-", RGB(52,56,64), C_TXT },
        { 398, 86, 34, 34, L"+", RGB(52,56,64), C_TXT },
        { 500, 86, 150, 34, L"演示模式：关", RGB(70,60,90), C_TXT },
    };
    // --demo 启动时，按钮外观要跟着状态走（否则界面显示“关”但其实是开）
    if (g_demo.load()) {
        g_btns[5].text = L"演示模式：开";
        g_btns[5].bg = RGB(120, 80, 200);
    }

    Log(L"清单载入：" + std::to_wstring(g_rows.size()) + L" 个载荷");
    bool running = true;
    static bool startedAny = false;   // 是否至少提交过一批
    DWORD lastDraw = 0;
    while (running) {
        if (!IsWindow(GetHWnd())) break;
        ExMessage m;
        while (peekmessage(&m, EM_MOUSE | EM_KEY)) {
            if (m.message == WM_CLOSE) { running = false; break; }
            if (m.message == WM_LBUTTONDOWN) {
                // 按钮
                int hit = -1;
                for (int i = 0; i < (int)g_btns.size(); i++) {
                    auto& b = g_btns[i];
                    if (m.x >= b.x && m.x <= b.x + b.w && m.y >= b.y && m.y <= b.y + b.h) { hit = i; break; }
                }
                if (hit == 0) for (auto& p : g_rows) { Row& r = *p; if (!r.busy) r.checked = true; }
                else if (hit == 1) for (auto& p : g_rows) {
                    Row& r = *p;
                    if (r.busy) continue;
                    r.checked = false; r.phase = P_IDLE; r.permille = 0; r.SetMsg(L"待安装");
                }
                else if (hit == 3) { if (g_concurrency > 1) g_concurrency--; }
                else if (hit == 4) { if (g_concurrency < 8) g_concurrency++; }
                else if (hit == 5) {
                    g_demo = !g_demo.load();
                    g_btns[5].text = g_demo.load() ? L"演示模式：开" : L"演示模式：关";
                    g_btns[5].bg = g_demo.load() ? RGB(120, 80, 200) : RGB(70, 60, 90);
                    Log(g_demo.load() ? L"演示模式已开：只跑进度，不动系统" : L"演示模式已关：真实安装");
                }
                else if (hit == 2) {
                    bool checkOnly = false;   // 「仅校验」按钮已删：安装前总会先真校验
                    int started = 0; int skippedDone = 0;
                    for (auto& p : g_rows) {
                        Row& r = *p;
                        if (!r.checked || r.busy) continue;
                        if (r.phase.load() == P_DONE) { skippedDone++; continue; }   // 已完成的不回退
                        if (!checkOnly && !g_demo.load() && !IsAdmin()) {
                            wchar_t self[MAX_PATH]; GetModuleFileNameW(nullptr, self, MAX_PATH);
                            ShellExecuteW(nullptr, L"runas", self, L"--elevated", nullptr, SW_SHOWNORMAL);
                            running = false; break;
                        }
                        r.busy = true; r.phase = P_VERIFY; r.permille = 0; r.SetMsg(L"排队中…");
                        g_running++;
                        g_batchDone = false;
                        g_installMode = !checkOnly;
                        Row* rp = &r;
                        std::thread([rp]() { if (g_sem) g_sem->acquire(); Worker(rp); if (g_sem) g_sem->release(); }).detach();
                        started++;
                    }
                    if (skippedDone > 0) Log(L"跳过已完成 " + std::to_wstring(skippedDone) + L" 项（要重跑请先点「清空」）");
                    if (started) { startedAny = true; g_batchDone = false; }
                    if (started) Log((checkOnly ? L"仅校验 " : L"开始安装 ") + std::to_wstring(started) + L" 项");
                } else {
                    // 行内复选框
                    int idx = (m.y - ROW_TOP) / ROW_H;
                    if (idx >= 0 && idx < (int)g_rows.size() && m.y >= ROW_TOP) {
                        Row& r = *g_rows[idx];
                        int cx = ROW_X + 14, cy = ROW_TOP + idx * ROW_H + 14;
                        if (m.x >= cx - 6 && m.x <= cx + 26 && m.y >= cy - 8 && m.y <= cy + 24 && !r.busy) r.checked = !r.checked;
                    }
                }
            }
        }
        static int frames = 0; if (frames++ < 3) Trace(L"[4] loop frame " + std::to_wstring(frames) + L"\r\n");
        if (g_running.load() == 0 && !g_batchDone.load() && startedAny) {
            g_batchDone = true;
            Log(L"本批任务已全部结束");
            MessageBoxW(GetHWnd(), L"本批任务已全部完成。\n（演示模式不会改动系统）", L"完成", MB_OK | MB_ICONINFORMATION);
        }
        DWORD now = GetTickCount();
        if (now - lastDraw > 33) { DrawAll(-1); FlushBatchDraw(); lastDraw = now; }
        Sleep(8);
    }
    EndBatchDraw();
    closegraph();
    return 0;
}
