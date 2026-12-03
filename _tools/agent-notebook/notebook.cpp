// notebook.cpp —— 仅本对话可见的加密记录本（MSVC + Windows CNG 版）
//
// 设计依据：手稿 2026-10-22（docs/手稿/2026-10-22/ 纸1 左栏）
//   「2 是一个在工作区外的文件，且用当前会话编号 + 随机数 + 哈希作为密钥加密，
//     仅本对话的 Agent 可访问修改。」
//
// 威胁模型：防的是"顺手读到"，不是有决心的破解者。
//   工作区外目录 + 无语义文件名 ⇒ glob/grep 扫不到；
//   内容 AES-256-GCM ⇒ 被顺手 open 也是乱码。
//
// 密钥派生：key = SHA256(session_id + salt)
//   salt 首次运行生成 32 字节随机数，存数据目录的 s.bin。
//   文件名 n_<sha256(session)[0:8]>.log ⇒ 会话间连文件都看不到（第一层）；
//   密钥按 session 派生 ⇒ 文件被拷走也解不开（第二层）。
//
// 存储：append-only，一条记录一行 base64(iv|tag|ciphertext)。
//   单行 AES-256-GCM，追加不必解密全文，单行损坏只丢一条。
//   明文是二进制长度前缀格式，不引入 JSON 依赖。
//
// 编译（见 build.cmd）：
//   cl /nologo /std:c++20 /EHsc /O2 /utf-8 /MT /W3 notebook.cpp /Fe:notebook.exe bcrypt.lib shell32.lib
//
#define NOMINMAX
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <bcrypt.h>
#include <shlobj.h>
#include <string>
#include <vector>
#include <cstdio>
#include <cstdint>
#include <algorithm>

#pragma comment(lib, "bcrypt.lib")
#pragma comment(lib, "shell32.lib")
#pragma comment(lib, "ole32.lib")

// ───────────────────────── 基础工具 ─────────────────────────
static std::string W2U(const std::wstring& w) {
    if (w.empty()) return {};
    int n = WideCharToMultiByte(CP_UTF8, 0, w.c_str(), (int)w.size(), nullptr, 0, nullptr, nullptr);
    std::string s(n, 0);
    WideCharToMultiByte(CP_UTF8, 0, w.c_str(), (int)w.size(), &s[0], n, nullptr, nullptr);
    return s;
}

static std::wstring U2W(const std::string& s) {
    if (s.empty()) return {};
    int n = MultiByteToWideChar(CP_UTF8, 0, s.c_str(), (int)s.size(), nullptr, 0);
    std::wstring w(n, 0);
    MultiByteToWideChar(CP_UTF8, 0, s.c_str(), (int)s.size(), &w[0], n);
    return w;
}

static bool FileExists(const std::wstring& p) {
    return GetFileAttributesW(p.c_str()) != INVALID_FILE_ATTRIBUTES;
}

static bool ReadFileAll(const std::wstring& p, std::string& out) {
    HANDLE h = CreateFileW(p.c_str(), GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_WRITE,
                           nullptr, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, nullptr);
    if (h == INVALID_HANDLE_VALUE) return false;
    LARGE_INTEGER sz{};
    GetFileSizeEx(h, &sz);
    out.resize((size_t)sz.QuadPart);
    DWORD rd = 0, total = 0;
    while (total < out.size() && ReadFile(h, &out[total], (DWORD)(out.size() - total), &rd, nullptr) && rd > 0)
        total += rd;
    CloseHandle(h);
    out.resize(total);
    return true;
}

static bool WriteFileAll(const std::wstring& p, const std::string& data, bool append) {
    HANDLE h = CreateFileW(p.c_str(), append ? FILE_APPEND_DATA : GENERIC_WRITE,
                           FILE_SHARE_READ, nullptr, append ? OPEN_ALWAYS : CREATE_ALWAYS,
                           FILE_ATTRIBUTE_NORMAL, nullptr);
    if (h == INVALID_HANDLE_VALUE) return false;
    DWORD wr = 0;
    BOOL ok = true;
    if (!data.empty()) ok = WriteFile(h, data.data(), (DWORD)data.size(), &wr, nullptr);
    CloseHandle(h);
    return ok && wr == data.size();
}

// 递归建目录（只处理绝对路径，逐级 CreateDirectoryW）
static bool MkDirAll(const std::wstring& path) {
    if (path.empty()) return false;
    std::wstring cur;
    for (size_t i = 0; i < path.size(); i++) {
        cur += path[i];
        if (path[i] == L'\\' || path[i] == L'/') {
            if (cur.size() > 3) CreateDirectoryW(cur.c_str(), nullptr);
        }
    }
    CreateDirectoryW(path.c_str(), nullptr);
    return FileExists(path);
}

// ───────────────────────── base64 ─────────────────────────
static const char* kB64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

static std::string B64Enc(const std::vector<uint8_t>& in) {
    std::string out;
    out.reserve((in.size() + 2) / 3 * 4);
    size_t i = 0;
    for (; i + 2 < in.size(); i += 3) {
        uint32_t v = (in[i] << 16) | (in[i + 1] << 8) | in[i + 2];
        out += kB64[(v >> 18) & 63]; out += kB64[(v >> 12) & 63];
        out += kB64[(v >> 6) & 63];  out += kB64[v & 63];
    }
    if (i + 1 == in.size()) {
        uint32_t v = in[i] << 16;
        out += kB64[(v >> 18) & 63]; out += kB64[(v >> 12) & 63]; out += "==";
    } else if (i + 2 == in.size()) {
        uint32_t v = (in[i] << 16) | (in[i + 1] << 8);
        out += kB64[(v >> 18) & 63]; out += kB64[(v >> 12) & 63];
        out += kB64[(v >> 6) & 63];  out += '=';
    }
    return out;
}

static int B64Val(char c) {
    if (c >= 'A' && c <= 'Z') return c - 'A';
    if (c >= 'a' && c <= 'z') return c - 'a' + 26;
    if (c >= '0' && c <= '9') return c - '0' + 52;
    if (c == '+') return 62;
    if (c == '/') return 63;
    return -1;
}

static bool B64Dec(const std::string& s, std::vector<uint8_t>& out) {
    out.clear();
    uint32_t buf = 0;
    int bits = 0;
    for (char c : s) {
        if (c == '=' || c == '\r' || c == '\n' || c == ' ') continue;
        int v = B64Val(c);
        if (v < 0) return false;
        buf = (buf << 6) | (uint32_t)v;
        bits += 6;
        if (bits >= 8) {
            bits -= 8;
            out.push_back((uint8_t)((buf >> bits) & 0xFF));
        }
    }
    return true;
}

// ───────────────────────── CNG: SHA-256 / AES-256-GCM / 随机 ─────────────────────────
static bool Sha256(const uint8_t* data, size_t len, uint8_t out[32]) {
    BCRYPT_ALG_HANDLE alg = nullptr;
    BCRYPT_HASH_HANDLE h = nullptr;
    if (BCryptOpenAlgorithmProvider(&alg, BCRYPT_SHA256_ALGORITHM, nullptr, 0) != 0) return false;
    DWORD objLen = 0, cb = 0;
    if (BCryptGetProperty(alg, BCRYPT_OBJECT_LENGTH, (PUCHAR)&objLen, sizeof(objLen), &cb, 0) != 0) {
        BCryptCloseAlgorithmProvider(alg, 0);
        return false;
    }
    std::vector<uint8_t> obj(objLen ? objLen : 64);
    bool ok = BCryptCreateHash(alg, &h, obj.data(), (ULONG)obj.size(), nullptr, 0, 0) == 0
           && BCryptHashData(h, (PUCHAR)data, (ULONG)len, 0) == 0
           && BCryptFinishHash(h, out, 32, 0) == 0;
    if (h) BCryptDestroyHash(h);
    BCryptCloseAlgorithmProvider(alg, 0);
    return ok;
}

static bool RandomBytes(uint8_t* buf, size_t len) {
    return BCryptGenRandom(nullptr, buf, (ULONG)len, BCRYPT_USE_SYSTEM_PREFERRED_RNG) == 0;
}

struct AesCtx {
    BCRYPT_ALG_HANDLE alg = nullptr;
    BCRYPT_KEY_HANDLE key = nullptr;
};

static bool AesOpen(AesCtx& c, const uint8_t keyBytes[32]) {
    if (BCryptOpenAlgorithmProvider(&c.alg, BCRYPT_AES_ALGORITHM, nullptr, 0) != 0) return false;
    if (BCryptSetProperty(c.alg, BCRYPT_CHAINING_MODE, (PUCHAR)BCRYPT_CHAIN_MODE_GCM,
                          (ULONG)sizeof(BCRYPT_CHAIN_MODE_GCM), 0) != 0) return false;
    return BCryptGenerateSymmetricKey(c.alg, &c.key, nullptr, 0, (PUCHAR)keyBytes, 32, 0) == 0;
}

static void AesClose(AesCtx& c) {
    if (c.key) BCryptDestroyKey(c.key);
    if (c.alg) BCryptCloseAlgorithmProvider(c.alg, 0);
    c.key = nullptr;
    c.alg = nullptr;
}

// 输出 iv(12) | tag(16) | ciphertext
static bool AesSeal(AesCtx& c, const std::string& plain, std::vector<uint8_t>& out) {
    uint8_t iv[12], tag[16];
    if (!RandomBytes(iv, sizeof(iv))) return false;
    BCRYPT_AUTHENTICATED_CIPHER_MODE_INFO info;
    BCRYPT_INIT_AUTH_MODE_INFO(info);
    info.pbNonce = iv; info.cbNonce = sizeof(iv);
    info.pbTag = tag;  info.cbTag = sizeof(tag);

    std::vector<uint8_t> ct(plain.size() + 32);
    ULONG done = 0;
    if (BCryptEncrypt(c.key, (PUCHAR)plain.data(), (ULONG)plain.size(), &info,
                      nullptr, 0, ct.data(), (ULONG)ct.size(), &done, 0) != 0) return false;
    ct.resize(done);

    out.clear();
    out.insert(out.end(), iv, iv + sizeof(iv));
    out.insert(out.end(), tag, tag + sizeof(tag));
    out.insert(out.end(), ct.begin(), ct.end());
    return true;
}

// 输入 iv(12) | tag(16) | ciphertext
static bool AesOpen_(AesCtx& c, const std::vector<uint8_t>& in, std::string& plain) {
    if (in.size() < 29) return false;
    PUCHAR iv = (PUCHAR)in.data();
    PUCHAR tag = (PUCHAR)in.data() + 12;
    PUCHAR ct = (PUCHAR)in.data() + 28;
    ULONG ctLen = (ULONG)(in.size() - 28);

    BCRYPT_AUTHENTICATED_CIPHER_MODE_INFO info;
    BCRYPT_INIT_AUTH_MODE_INFO(info);
    info.pbNonce = iv; info.cbNonce = 12;
    info.pbTag = tag;  info.cbTag = 16;

    std::vector<uint8_t> pt(ctLen + 16);
    ULONG done = 0;
    if (BCryptDecrypt(c.key, ct, ctLen, &info, nullptr, 0, pt.data(), (ULONG)pt.size(), &done, 0) != 0)
        return false;
    plain.assign((char*)pt.data(), done);
    return true;
}

// ───────────────────────── 记录格式（二进制长度前缀）─────────────────────────
struct Rec {
    std::string t, session, tag, text;
    bool broken = false;
};

static void PutU32(std::string& s, uint32_t v) {
    s.push_back((char)(v & 0xFF)); s.push_back((char)((v >> 8) & 0xFF));
    s.push_back((char)((v >> 16) & 0xFF)); s.push_back((char)((v >> 24) & 0xFF));
}

static void PutStr(std::string& s, const std::string& v) {
    PutU32(s, (uint32_t)v.size());
    s += v;
}

static bool GetU32(const std::string& s, size_t& p, uint32_t& v) {
    if (p + 4 > s.size()) return false;
    v = (uint8_t)s[p] | ((uint8_t)s[p + 1] << 8) | ((uint8_t)s[p + 2] << 16) | ((uint32_t)(uint8_t)s[p + 3] << 24);
    p += 4;
    return true;
}

static bool GetStr(const std::string& s, size_t& p, std::string& v) {
    uint32_t n = 0;
    if (!GetU32(s, p, n)) return false;
    if (p + n > s.size()) return false;
    v.assign(s, p, n);
    p += n;
    return true;
}

static std::string Serialize(const Rec& r) {
    std::string s;
    PutStr(s, r.t); PutStr(s, r.session); PutStr(s, r.tag); PutStr(s, r.text);
    return s;
}

static bool Deserialize(const std::string& s, Rec& r) {
    size_t p = 0;
    return GetStr(s, p, r.t) && GetStr(s, p, r.session) && GetStr(s, p, r.tag) && GetStr(s, p, r.text);
}

// ───────────────────────── 路径与密钥 ─────────────────────────
static std::wstring ExeDir() {
    wchar_t buf[MAX_PATH] = L"";
    DWORD n = GetModuleFileNameW(nullptr, buf, MAX_PATH);
    if (n == 0 || n >= MAX_PATH) return L".";
    std::wstring p(buf, n);
    size_t i = p.find_last_of(L"\\/");
    return i == std::wstring::npos ? L"." : p.substr(0, i);
}

static std::wstring LocalAppData() {
    wchar_t buf[MAX_PATH] = L"";
    DWORD n = GetEnvironmentVariableW(L"LOCALAPPDATA", buf, MAX_PATH);
    if (n > 0 && n < MAX_PATH) return buf;
    wchar_t* p = nullptr;
    if (SUCCEEDED(SHGetKnownFolderPath(FOLDERID_LocalAppData, 0, nullptr, &p))) {
        std::wstring r(p);
        CoTaskMemFree(p);
        return r;
    }
    return L"C:\\";
}

static std::wstring LocatorPath(const std::wstring& cache) {
    return cache + L"\\.nb-locator";
}

// 数据目录：%LOCALAPPDATA%\Cache\<8位hex>，由 .nb-locator 记住
static std::wstring DataDir(const std::wstring& explicitDir, std::string& err) {
    if (!explicitDir.empty()) {
        if (!MkDirAll(explicitDir)) err = "无法创建目录: " + W2U(explicitDir);
        return explicitDir;
    }
    std::wstring cache = LocalAppData() + L"\\Cache";
    if (!MkDirAll(cache)) {
        // 降级：受限会话里（某些沙箱/受限令牌）写不了 %LOCALAPPDATA%，
        // 退到 exe 同级的 .data（该目录一定可写，否则连 exe 都没法编译）。
        cache = ExeDir() + L"\\.data";
        if (!MkDirAll(cache)) { err = "无法创建数据目录: " + W2U(cache); return L""; }
    }

    std::wstring loc = LocatorPath(cache);
    std::string txt;
    if (ReadFileAll(loc, txt)) {
        std::wstring d = U2W(txt);
        while (!d.empty() && (d.back() == L'\r' || d.back() == L'\n' || d.back() == L' ')) d.pop_back();
        if (!d.empty() && MkDirAll(d)) return d;
    }
    uint8_t r[4];
    if (!RandomBytes(r, sizeof(r))) { err = "随机数失败"; return L""; }
    wchar_t hex[9];
    swprintf_s(hex, L"%02x%02x%02x%02x", r[0], r[1], r[2], r[3]);
    std::wstring dir = cache + L"\\" + hex;
    if (!MkDirAll(dir)) { err = "无法创建 " + W2U(dir); return L""; }
    WriteFileAll(loc, W2U(dir), false);
    return dir;
}

// key = SHA256(session + salt)
static bool LoadKey(const std::wstring& dir, const std::string& session, uint8_t key[32], std::string& err) {
    std::wstring saltPath = dir + L"\\s.bin";
    std::string salt;
    if (!ReadFileAll(saltPath, salt) || salt.size() != 32) {
        uint8_t buf[32];
        if (!RandomBytes(buf, sizeof(buf))) { err = "随机数失败"; return false; }
        salt.assign((char*)buf, sizeof(buf));
        if (!WriteFileAll(saltPath, salt, false)) { err = "无法写 s.bin: " + W2U(saltPath); return false; }
    }
    std::string material = session;
    material += salt;
    return Sha256((const uint8_t*)material.data(), material.size(), key);
}

static std::wstring BookPath(const std::wstring& dir, const std::string& session) {
    uint8_t h[32];
    Sha256((const uint8_t*)session.data(), session.size(), h);
    wchar_t tag[9];
    swprintf_s(tag, L"%02x%02x%02x%02x", h[0], h[1], h[2], h[3]);
    return dir + L"\\n_" + tag + L".log";
}

// ───────────────────────── 读写记录 ─────────────────────────
static std::vector<Rec> ReadAll(const std::wstring& bookPath, AesCtx& aes) {
    std::vector<Rec> out;
    std::string raw;
    if (!ReadFileAll(bookPath, raw)) return out;
    size_t start = 0;
    while (start < raw.size()) {
        size_t nl = raw.find('\n', start);
        if (nl == std::string::npos) nl = raw.size();
        std::string line = raw.substr(start, nl - start);
        start = nl + 1;
        if (line.empty()) continue;
        std::vector<uint8_t> bin;
        Rec r;
        std::string plain;
        if (B64Dec(line, bin) && AesOpen_(aes, bin, plain) && Deserialize(plain, r)) {
            out.push_back(r);
        } else {
            r.broken = true;
            out.push_back(r);
        }
    }
    return out;
}

// ───────────────────────── 命令行 ─────────────────────────
struct Cli {
    std::string cmd;
    std::vector<std::string> pos;
    std::string session, dir, tag;
    int n = 20;
    bool hasN = false;
};

static void Usage() {
    printf(
        "notebook —— 仅本对话可见的加密记录本\n\n"
        "用法:\n"
        "  notebook add <内容> [--tag 主题] [--session 会话]\n"
        "  notebook list [--n 20] [--session 会话]\n"
        "  notebook search <关键词> [--session 会话]\n"
        "  notebook count [--session 会话]\n"
        "  notebook path [--session 会话]\n\n"
        "选项:\n"
        "  --session <id>  会话标识（缺省读 DSH_SESSION_ID，再缺省 default）\n"
        "  --dir <path>    数据目录（缺省 %%LOCALAPPDATA%%\\Cache\\<8位hex>）\n");
}

int wmain(int argc, wchar_t** argv) {
    SetConsoleOutputCP(CP_UTF8);

    Cli cli;
    std::vector<std::string> args;
    for (int i = 1; i < argc; i++) args.push_back(W2U(argv[i]));

    for (size_t i = 0; i < args.size(); i++) {
        const std::string& a = args[i];
        if (a == "--session" && i + 1 < args.size()) cli.session = args[++i];
        else if (a == "--dir" && i + 1 < args.size()) cli.dir = args[++i];
        else if (a == "--tag" && i + 1 < args.size()) cli.tag = args[++i];
        else if (a == "--n" && i + 1 < args.size()) { cli.n = atoi(args[++i].c_str()); cli.hasN = true; }
        else if (cli.cmd.empty()) cli.cmd = a;
        else cli.pos.push_back(a);
    }

    if (cli.cmd.empty() || cli.cmd == "help" || cli.cmd == "--help") { Usage(); return 2; }

    if (cli.session.empty()) {
        char buf[256] = "";
        DWORD n = GetEnvironmentVariableA("DSH_SESSION_ID", buf, sizeof(buf));
        cli.session = (n > 0 && n < sizeof(buf)) ? std::string(buf) : "default";
    }

    std::string err;
    std::wstring dir = DataDir(U2W(cli.dir), err);
    if (dir.empty()) { fprintf(stderr, "%s\n", err.c_str()); return 1; }

    uint8_t key[32];
    if (!LoadKey(dir, cli.session, key, err)) { fprintf(stderr, "%s\n", err.c_str()); return 1; }

    AesCtx aes;
    if (!AesOpen(aes, key)) { fprintf(stderr, "AES 初始化失败\n"); return 1; }
    std::wstring book = BookPath(dir, cli.session);

    int rc = 0;
    if (cli.cmd == "path") {
        printf("%s\n%s\n", W2U(dir).c_str(), W2U(book).c_str());
    } else if (cli.cmd == "add") {
        std::string text;
        for (size_t i = 0; i < cli.pos.size(); i++) {
            if (i) text += " ";
            text += cli.pos[i];
        }
        if (text.empty()) { fprintf(stderr, "add 需要一个内容参数\n"); rc = 2; }
        else {
            SYSTEMTIME st; GetLocalTime(&st);
            char iso[32];
            sprintf_s(iso, "%04d-%02d-%02dT%02d:%02d:%02d",
                      st.wYear, st.wMonth, st.wDay, st.wHour, st.wMinute, st.wSecond);
            Rec r;
            r.t = iso;
            r.session = cli.session;
            r.tag = cli.tag;
            r.text = text;

            std::vector<uint8_t> sealed;
            if (!AesSeal(aes, Serialize(r), sealed)) { fprintf(stderr, "加密失败\n"); rc = 1; }
            else {
                std::string lineB64 = B64Enc(sealed) + "\n";
                if (!WriteFileAll(book, lineB64, true)) {
                    fprintf(stderr, "写入失败: %s\n", W2U(book).c_str());
                    rc = 1;
                } else {
                    auto all = ReadAll(book, aes);
                    printf("已记录 (#%d)\n", (int)all.size());
                }
            }
        }
    } else if (cli.cmd == "list" || cli.cmd == "count" || cli.cmd == "search") {
        auto recs = ReadAll(book, aes);
        if (cli.cmd == "count") {
            printf("%d 条（session=%s）\n", (int)recs.size(), cli.session.c_str());
        } else {
            if (cli.cmd == "search") {
                std::string kw;
                for (size_t i = 0; i < cli.pos.size(); i++) {
                    if (i) kw += " ";
                    kw += cli.pos[i];
                }
                std::vector<Rec> hit;
                for (auto& r : recs)
                    if (!r.broken && r.text.find(kw) != std::string::npos) hit.push_back(r);
                recs.swap(hit);
            }
            if (recs.empty()) { printf("（空）\n"); }
            else {
                int total = (int)recs.size();
                int shown = (cli.hasN && cli.n > 0 && cli.n < total) ? cli.n : total;
                for (int i = total - shown; i < total; i++) {
                    auto& r = recs[i];
                    if (r.broken) { printf("#? <无法解密>\n"); continue; }
                    if (r.tag.empty()) printf("#%d %s\n", i + 1, r.t.c_str());
                    else printf("#%d %s [%s]\n", i + 1, r.t.c_str(), r.tag.c_str());
                    printf("   %s\n", r.text.c_str());
                }
            }
        }
    } else {
        fprintf(stderr, "未知命令: %s\n", cli.cmd.c_str());
        Usage();
        rc = 2;
    }

    AesClose(aes);
    SecureZeroMemory(key, sizeof(key));
    return rc;
}
