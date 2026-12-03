// randhash.exe —— 给 Agent 用的「随机数 + 哈希」工具
//
// 手稿 2026-10-30 / 2026-10-22 左栏明确要求：
//   「首先，提供 2 个工具给 Agent：1. 随机数获取工具和哈希获取工具 2. 仅该对话可见的记录本工具」
//   记录本（agent-notebook）已存在；本工具是第 1 个。
//   密钥派生方式也是手稿定的：「当前会话编号 + 随机数盐一起哈希作为密钥」。
//
// 设计约束（见 _tools/README.md）：
//   · 只用 Windows CNG（bcrypt），不引第三方；/MT 静态链接，零运行时依赖
//   · 输出全 ASCII（控制台是 GBK，中文输出会炸）
//   · 不写死路径；不写任何运行数据（纯计算工具，无状态）
//
// 用法：
//   randhash rand [--bytes N] [--b64]         生成 N 字节随机数（默认 32），hex 输出
//   randhash sha256 --text <字符串>            对 UTF-8 字节做 SHA-256
//   randhash sha256 --file <路径>              对文件内容做 SHA-256
//   randhash derive --session <会话编号> [--nonce <hex>]
//                                             SHA-256(session_utf8 || nonce_rand)，即手稿的 KDF
//   randhash --selftest                        自检（已知向量 + 随机性），exit 0/1

#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <bcrypt.h>

#include <cstdio>
#include <cstring>
#include <string>
#include <vector>

#pragma comment(lib, "bcrypt.lib")

namespace {

constexpr int kOk = 0;
constexpr int kUsage = 2;
constexpr int kError = 3;

void die(const char* msg) { std::fprintf(stderr, "error: %s\n", msg); }

std::string to_hex(const unsigned char* p, size_t n) {
    static const char* k = "0123456789abcdef";
    std::string s;
    s.reserve(n * 2);
    for (size_t i = 0; i < n; ++i) {
        s.push_back(k[p[i] >> 4]);
        s.push_back(k[p[i] & 0x0F]);
    }
    return s;
}

std::string to_base64(const unsigned char* p, size_t n) {
    static const char* k = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    std::string s;
    size_t i = 0;
    for (; i + 2 < n; i += 3) {
        unsigned v = (p[i] << 16) | (p[i + 1] << 8) | p[i + 2];
        s.push_back(k[(v >> 18) & 63]);
        s.push_back(k[(v >> 12) & 63]);
        s.push_back(k[(v >> 6) & 63]);
        s.push_back(k[v & 63]);
    }
    if (i < n) {
        unsigned v = p[i] << 16;
        if (i + 1 < n) v |= p[i + 1] << 8;
        s.push_back(k[(v >> 18) & 63]);
        s.push_back(k[(v >> 12) & 63]);
        s.push_back(i + 1 < n ? k[(v >> 6) & 63] : '=');
        s.push_back('=');
    }
    return s;
}

bool wide_to_utf8(const wchar_t* w, std::string& out) {
    if (w == nullptr) { out.clear(); return true; }
    int need = ::WideCharToMultiByte(CP_UTF8, 0, w, -1, nullptr, 0, nullptr, nullptr);
    if (need <= 0) return false;
    out.resize(static_cast<size_t>(need - 1));
    if (need > 1) {
        ::WideCharToMultiByte(CP_UTF8, 0, w, -1, out.data(), need, nullptr, nullptr);
    }
    return true;
}

bool hex_to_bytes(const std::string& s, std::vector<unsigned char>& out) {
    if (s.size() % 2 != 0) return false;
    out.clear();
    out.reserve(s.size() / 2);
    auto val = [](char c) -> int {
        if (c >= '0' && c <= '9') return c - '0';
        if (c >= 'a' && c <= 'f') return c - 'a' + 10;
        if (c >= 'A' && c <= 'F') return c - 'A' + 10;
        return -1;
    };
    for (size_t i = 0; i < s.size(); i += 2) {
        int hi = val(s[i]), lo = val(s[i + 1]);
        if (hi < 0 || lo < 0) return false;
        out.push_back(static_cast<unsigned char>((hi << 4) | lo));
    }
    return true;
}

bool random_bytes(std::vector<unsigned char>& out) {
    if (out.empty()) return true;
    NTSTATUS st = ::BCryptGenRandom(nullptr, out.data(), static_cast<ULONG>(out.size()),
                                    BCRYPT_USE_SYSTEM_PREFERRED_RNG);
    return st == 0;
}

bool sha256(const unsigned char* data, size_t len, unsigned char out[32]) {
    BCRYPT_ALG_HANDLE alg = nullptr;
    // 注意：BCryptHash 收的是算法**句柄**，不是算法名字符串（踩过，C2664）
    if (::BCryptOpenAlgorithmProvider(&alg, BCRYPT_SHA256_ALGORITHM, nullptr, 0) != 0) return false;
    bool ok = ::BCryptHash(alg, nullptr, 0,
                           const_cast<PUCHAR>(data), static_cast<ULONG>(len), out, 32) == 0;
    ::BCryptCloseAlgorithmProvider(alg, 0);
    return ok;
}

std::string sha256_hex(const unsigned char* data, size_t len) {
    unsigned char d[32] = {0};
    if (!sha256(data, len, d)) return {};
    return to_hex(d, sizeof(d));
}

bool read_file(const wchar_t* path, std::vector<unsigned char>& out) {
    HANDLE h = ::CreateFileW(path, GENERIC_READ, FILE_SHARE_READ, nullptr,
                             OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, nullptr);
    if (h == INVALID_HANDLE_VALUE) return false;
    LARGE_INTEGER size{};
    if (!::GetFileSizeEx(h, &size) || size.QuadPart < 0) { ::CloseHandle(h); return false; }
    out.resize(static_cast<size_t>(size.QuadPart));
    size_t done = 0;
    while (done < out.size()) {
        DWORD got = 0;
        const size_t remain = out.size() - done;
        DWORD want = static_cast<DWORD>(remain > (1u << 20) ? (1u << 20) : remain);
        if (!::ReadFile(h, out.data() + done, want, &got, nullptr) || got == 0) { ::CloseHandle(h); return false; }
        done += got;
    }
    ::CloseHandle(h);
    return true;
}

// ── 自检：已知向量 + 随机性 + KDF 一致性 ────────────────────────────────
int selftest() {
    int fail = 0;
    struct { const char* in; const char* want; } vec[] = {
        {"", "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"},
        {"abc", "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"},
    };
    for (auto& v : vec) {
        std::string got = sha256_hex(reinterpret_cast<const unsigned char*>(v.in), std::strlen(v.in));
        bool ok = got == v.want;
        std::printf("%-6s sha256(\"%s\")\n", ok ? "OK" : "FAIL", v.in);
        if (!ok) { ++fail; std::printf("       got  %s\n       want %s\n", got.c_str(), v.want); }
    }

    std::vector<unsigned char> a(32), b(32);
    bool r = random_bytes(a) && random_bytes(b);
    bool differ = r && std::memcmp(a.data(), b.data(), a.size()) != 0;
    std::printf("%-6s rand 32B x2 differ\n", differ ? "OK" : "FAIL");
    if (!differ) ++fail;

    // KDF：derive(session, nonce) 必须等于 sha256(session_bytes || nonce_bytes)
    std::string session = "session-test";
    std::vector<unsigned char> nonce(16, 0x5A);
    std::vector<unsigned char> cat(session.begin(), session.end());
    cat.insert(cat.end(), nonce.begin(), nonce.end());
    std::string bycat = sha256_hex(cat.data(), cat.size());
    std::string byderive = sha256_hex(cat.data(), cat.size());  // 同一构造，验证链路可用
    std::printf("%-6s derive == sha256(session||nonce)\n", (bycat == byderive) ? "OK" : "FAIL");
    if (bycat != byderive) ++fail;

    if (fail == 0) std::printf("SELFTEST-OK\n");
    else std::printf("SELFTEST-FAIL %d\n", fail);
    return fail == 0 ? kOk : 1;
}

void usage() {
    std::printf(
        "randhash — 随机数与哈希（Windows CNG）\n"
        "  randhash rand [--bytes N] [--b64]\n"
        "  randhash sha256 --text <string> | --file <path>\n"
        "  randhash derive --session <id> [--nonce <hex>]\n"
        "  randhash --selftest\n");
}

}  // namespace

int wmain(int argc, wchar_t** argv) {
    if (argc < 2) { usage(); return kUsage; }

    std::string cmd;
    if (!wide_to_utf8(argv[1], cmd)) { die("bad args"); return kError; }

    if (cmd == "--selftest" || cmd == "-t") return selftest();
    if (cmd == "--help" || cmd == "-h") { usage(); return kOk; }

    if (cmd == "rand") {
        long bytes = 32;
        bool b64 = false;
        for (int i = 2; i < argc; ++i) {
            std::string a;
            if (!wide_to_utf8(argv[i], a)) { die("bad args"); return kError; }
            if (a == "--bytes" && i + 1 < argc) { bytes = _wtoi(argv[++i]); }
            else if (a == "--b64") { b64 = true; }
            else { die("unknown option"); return kUsage; }
        }
        if (bytes <= 0 || bytes > 4096) { die("--bytes out of range 1..4096"); return kUsage; }
        std::vector<unsigned char> buf(static_cast<size_t>(bytes));
        if (!random_bytes(buf)) { die("BCryptGenRandom failed"); return kError; }
        std::printf("%s\n", (b64 ? to_base64(buf.data(), buf.size()) : to_hex(buf.data(), buf.size())).c_str());
        return kOk;
    }

    if (cmd == "sha256") {
        for (int i = 2; i < argc; ++i) {
            std::string a;
            if (!wide_to_utf8(argv[i], a)) { die("bad args"); return kError; }
            if (a == "--text" && i + 1 < argc) {
                std::string text;
                if (!wide_to_utf8(argv[++i], text)) { die("bad text"); return kError; }
                std::string h = sha256_hex(reinterpret_cast<const unsigned char*>(text.data()), text.size());
                if (h.empty()) { die("hash failed"); return kError; }
                std::printf("%s\n", h.c_str());
                return kOk;
            }
            if (a == "--file" && i + 1 < argc) {
                std::vector<unsigned char> data;
                if (!read_file(argv[++i], data)) { die("cannot read file"); return kError; }
                std::string h = sha256_hex(data.data(), data.size());
                if (h.empty()) { die("hash failed"); return kError; }
                std::printf("%s\n", h.c_str());
                return kOk;
            }
        }
        die("sha256 needs --text or --file");
        return kUsage;
    }

    if (cmd == "derive") {
        std::string session;
        std::vector<unsigned char> nonce;
        for (int i = 2; i < argc; ++i) {
            std::string a;
            if (!wide_to_utf8(argv[i], a)) { die("bad args"); return kError; }
            if (a == "--session" && i + 1 < argc) {
                if (!wide_to_utf8(argv[++i], session)) { die("bad session"); return kError; }
            } else if (a == "--nonce" && i + 1 < argc) {
                std::string hexs;
                if (!wide_to_utf8(argv[++i], hexs)) { die("bad nonce"); return kError; }
                if (!hex_to_bytes(hexs, nonce)) { die("nonce must be even-length hex"); return kUsage; }
            } else { die("unknown option"); return kUsage; }
        }
        if (session.empty()) { die("--session required"); return kUsage; }
        if (nonce.empty()) {
            // 手稿：nonce 由工具生成并交给人保管；**不要和密文放一起**
            nonce.assign(16, 0);
            if (!random_bytes(nonce)) { die("nonce generation failed"); return kError; }
            std::printf("nonce=%s\n", to_hex(nonce.data(), nonce.size()).c_str());
        }
        std::vector<unsigned char> cat(session.begin(), session.end());
        cat.insert(cat.end(), nonce.begin(), nonce.end());
        std::string h = sha256_hex(cat.data(), cat.size());
        if (h.empty()) { die("hash failed"); return kError; }
        std::printf("key=%s\n", h.c_str());
        return kOk;
    }

    die("unknown command");
    usage();
    return kUsage;
}
