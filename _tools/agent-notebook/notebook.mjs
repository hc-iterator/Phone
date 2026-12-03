#!/usr/bin/env node
/**
 * notebook.mjs —— 仅本对话可见的加密记录本
 *
 * 设计依据（手稿 2026-10-22 左栏）：
 *   "2 是一个在工作区外的文件，且用当前会话编号 + 随机数 + 哈希作为密钥加密，
 *    仅本对话的 Agent 可访问修改。"
 *
 * 威胁模型（作者明确）：防的是"顺手读到"，不是有决心的破解者。
 *   —— 盐放在工作区外、文件名不带语义，正常 glob/grep 扫不到，这就够了。
 *
 * 密钥派生：key = SHA256(session_id + salt)
 *   session_id 由调用方给（DSH 侧注入或 --session 指定），salt 是首次运行生成的 32 字节随机数，
 *   存在数据目录的 s.bin 里（与密文同目录，但名字无语义、目录不在工作区）。
 *
 * 存储：append-only，一条记录一行 base64。
 *   每行独立 AES-256-GCM（iv|tag|ciphertext），所以追加不用解密全文，
 *   单独一行损坏也只丢一条 —— 记忆文件最怕的是"一次误写清空"，不是变大。
 *
 * 用法:
 *   node notebook.mjs add "记住这件事" [--tag 主题]
 *   node notebook.mjs list [--n 20]
 *   node notebook.mjs search "关键词"
 *   node notebook.mjs count
 *   node notebook.mjs path            # 打印数据目录
 *
 * 选项:
 *   --session <id>   会话标识（缺省读 DSH_SESSION_ID，再缺省 "default"）
 *   --dir <path>     数据目录（缺省 %LOCALAPPDATA%\Cache\<8位随机>）
 */
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// ── 数据目录：工作区外、名字无语义 ───────────────────────────────────────────
function dataDir(explicit) {
  if (explicit) return path.resolve(explicit);
  if (process.env.NOTEBOOK_DIR) return path.resolve(process.env.NOTEBOOK_DIR);
  const base = process.env.LOCALAPPDATA || path.join(os.homedir(), ".cache");
  const cache = path.join(base, "Cache");
  fs.mkdirSync(cache, { recursive: true });
  // 目录名固定为 8 位十六进制，看起来像普通缓存目录
  const marker = path.join(cache, ".nb-locator");
  let dir;
  if (fs.existsSync(marker)) {
    dir = fs.readFileSync(marker, "utf8").trim();
  } else {
    dir = path.join(cache, crypto.randomBytes(4).toString("hex"));
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(marker, dir, "utf8");
  }
  return dir;
}

function sessionId(cli) {
  return cli.session || process.env.DSH_SESSION_ID || "default";
}

// ── 盐与密钥 ────────────────────────────────────────────────────────────────
function loadKey(dir, session) {
  const saltPath = path.join(dir, "s.bin");
  let salt;
  if (fs.existsSync(saltPath)) {
    salt = fs.readFileSync(saltPath);
  } else {
    salt = crypto.randomBytes(32);
    fs.writeFileSync(saltPath, salt, { mode: 0o600 });
  }
  // key = SHA256(session_id + salt) —— 手稿指定的派生方式
  return crypto.createHash("sha256").update(session + salt.toString("hex")).digest();
}

function bookPath(dir, session) {
  // 每个会话一个文件，文件名是会话哈希前 8 位（不可逆、不可枚举会话名）
  const tag = crypto.createHash("sha256").update(session).digest("hex").slice(0, 8);
  return path.join(dir, `n_${tag}.log`);
}

// ── 单条加解密 ──────────────────────────────────────────────────────────────
function seal(obj, key) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv("aes-256-gcm", key, iv);
  const body = Buffer.concat([c.update(JSON.stringify(obj), "utf8"), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), body]).toString("base64");
}

function open(line, key) {
  const b = Buffer.from(line.trim(), "base64");
  if (b.length < 29) throw new Error("记录太短");
  const iv = b.subarray(0, 12);
  const tag = b.subarray(12, 28);
  const body = b.subarray(28);
  const d = crypto.createDecipheriv("aes-256-gcm", key, iv);
  d.setAuthTag(tag);
  return JSON.parse(Buffer.concat([d.update(body), d.final()]).toString("utf8"));
}

function readAll(dir, session, key) {
  const p = bookPath(dir, session);
  if (!fs.existsSync(p)) return [];
  const out = [];
  for (const line of fs.readFileSync(p, "utf8").split("\n")) {
    if (!line.trim()) continue;
    try {
      out.push(open(line, key));
    } catch {
      out.push({ _broken: true }); // 单行坏了不影响其它记录
    }
  }
  return out;
}

// ── 命令行 ──────────────────────────────────────────────────────────────────
function parseArgs(argv) {
  const cli = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--session") cli.session = argv[++i];
    else if (a === "--dir") cli.dir = argv[++i];
    else if (a === "--tag") cli.tag = argv[++i];
    else if (a === "--n") cli.n = Number(argv[++i]);
    else cli._.push(a);
  }
  return cli;
}

function main() {
  const cli = parseArgs(process.argv.slice(2));
  const cmd = cli._[0];
  const dir = dataDir(cli.dir);
  fs.mkdirSync(dir, { recursive: true });
  const session = sessionId(cli);
  const key = loadKey(dir, session);

  if (cmd === "path") {
    console.log(dir);
    console.log(bookPath(dir, session));
    return 0;
  }

  if (cmd === "add") {
    const text = cli._.slice(1).join(" ");
    if (!text) {
      console.error("add 需要一个内容参数");
      return 2;
    }
    const rec = {
      t: new Date().toISOString(),
      session,
      tag: cli.tag || null,
      text,
    };
    fs.appendFileSync(bookPath(dir, session), seal(rec, key) + "\n", { mode: 0o600 });
    console.log(`已记录 (#${readAll(dir, session, key).length})`);
    return 0;
  }

  if (cmd === "list" || cmd === "count" || cmd === "search") {
    let recs = readAll(dir, session, key);
    if (cmd === "count") {
      console.log(`${recs.length} 条（session=${session}）`);
      return 0;
    }
    if (cmd === "search") {
      const kw = cli._.slice(1).join(" ");
      recs = recs.filter((r) => !r._broken && (r.text || "").includes(kw));
    }
    const n = cli.n || 20;
    const shown = recs.slice(-n);
    if (!shown.length) {
      console.log("（空）");
      return 0;
    }
    shown.forEach((r, i) => {
      if (r._broken) {
        console.log(`#? <无法解密>（密钥或会话不匹配，或该行损坏）`);
        return;
      }
      const idx = recs.length - shown.length + i + 1;
      const tag = r.tag ? ` [${r.tag}]` : "";
      console.log(`#${idx} ${r.t}${tag}`);
      console.log(`   ${r.text}`);
    });
    return 0;
  }

  console.log(fs.readFileSync(new URL(import.meta.url)).toString().split("\n").slice(1, 32).join("\n").replace(/^\/?\*+ ?/gm, ""));
  return 2;
}

process.exit(main());
