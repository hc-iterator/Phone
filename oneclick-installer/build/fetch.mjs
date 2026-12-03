#!/usr/bin/env node
/**
 * fetch.mjs —— 【构建机·联网】用 Node 自带 TLS 抓载荷（不走 Windows Schannel）。
 *
 * 为什么单独有这一份：受限令牌/沙箱下 Schannel 会报 "安全包中没有可用的凭证"，
 * 而 `Invoke-WebRequest` 依赖 Schannel ⇒ HTTPS 全挂。Node 用 OpenSSL ⇒ 正常。
 * PowerShell 版 fetch.ps1 保留给"有完整桌面权限"的构建机（它能跑 vs 引导器）。
 *
 * 用法：
 *   node build/fetch.mjs --root <oneclick-installer 目录> [--only cmake,python,node,ninja] [--force]
 *
 * 产物：payloads\<文件> + payloads\manifest.lock.json（按 id 合并，已有条目保留）
 */
import fs from 'node:fs';
import path from 'node:path';
import https from 'node:https';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const args = process.argv.slice(2);
function argOf(name, dflt) {
  const i = args.indexOf('--' + name);
  return i >= 0 && args[i + 1] ? args[i + 1] : dflt;
}
const ROOT = path.resolve(argOf('root', path.join(__dirname, '..')));
const ONLY = (argOf('only', '') || '').split(',').map((s) => s.trim()).filter(Boolean);
const FORCE = args.includes('--force');
const PAYLOADS = path.join(ROOT, 'payloads');
const LOCK = path.join(PAYLOADS, 'manifest.lock.json');

fs.mkdirSync(PAYLOADS, { recursive: true });

function log(m) { console.log('[fetch] ' + m); }
function die(m) { console.error('[fetch] XX ' + m); process.exit(1); }

function get(url, { redirects = 6 } = {}) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { headers: { 'user-agent': 'oneclick-fetch/1' } }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && redirects > 0) {
        res.resume();
        return resolve(get(new URL(res.headers.location, url).toString(), { redirects: redirects - 1 }));
      }
      if (res.statusCode !== 200) {
        res.resume();
        return reject(new Error('HTTP ' + res.statusCode + ' ' + url));
      }
      resolve(res);
    });
    req.on('error', reject);
    req.setTimeout(60000, () => req.destroy(new Error('timeout ' + url)));
  });
}

async function getJson(url) {
  const res = await get(url);
  let buf = '';
  res.setEncoding('utf8');
  for await (const c of res) buf += c;
  return JSON.parse(buf);
}

async function download(url, dest) {
  const part = dest + '.part';
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = await get(url);
      const total = Number(res.headers['content-length'] || 0);
      const t0 = Date.now();
      let got = 0, lastPct = -10;
      const out = fs.createWriteStream(part);
      await new Promise((resolve, reject) => {
        res.on('data', (b) => {
          got += b.length;
          if (b.length) {
            const pct = total ? Math.floor((got / total) * 100) : 0;
            if (pct - lastPct >= 10) { lastPct = pct; log('  ' + pct + '%  ' + (got / 1048576).toFixed(1) + '/' + (total / 1048576).toFixed(1) + ' MB'); }
          }
        });
        res.on('error', reject);
        out.on('error', reject);
        out.on('finish', resolve);
        res.pipe(out);
      });
      const s = (Date.now() - t0) / 1000;
      fs.renameSync(part, dest);
      log('  完成 ' + path.basename(dest) + '  ' + (got / 1048576).toFixed(1) + ' MB  ' + s.toFixed(1) + 's  ' + (got / 1048576 / s).toFixed(2) + ' MB/s');
      return;
    } catch (e) {
      log('  第 ' + attempt + ' 次失败: ' + e.message);
      try { fs.unlinkSync(part); } catch { /* ignore */ }
      if (attempt === 3) throw e;
      await new Promise((r) => setTimeout(r, 1500 * attempt));
    }
  }
}

function sha256(file) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256');
    const s = fs.createReadStream(file);
    s.on('data', (b) => h.update(b));
    s.on('end', () => resolve(h.digest('hex')));
    s.on('error', reject);
  });
}

(async () => {
  const src = JSON.parse(fs.readFileSync(path.join(ROOT, 'sources.json'), 'utf8'));
  let lock = { schema: 1, generatedAt: new Date().toISOString(), generatedOn: process.env.COMPUTERNAME || 'local', payloads: [] };
  if (fs.existsSync(LOCK)) {
    try { lock = JSON.parse(fs.readFileSync(LOCK, 'utf8').replace(/^\uFEFF/, '')); } catch { /* 坏锁文件就重建 */ }
  }
  const byId = new Map(lock.payloads.map((p) => [p.id, p]));

  for (const c of src.components) {
    if (ONLY.length && !ONLY.includes(c.id)) continue;
    if (c.kind !== 'file' && c.kind !== 'node-msi') { log('跳过 ' + c.id + '（' + c.kind + ' 需要 PowerShell/子进程路径）'); continue; }

    let version = c.version, url, file;
    if (c.kind === 'node-msi') {
      log('解析 Node.js LTS…');
      const idx = await getJson(c.indexUrl);
      const lts = idx.find((x) => x.lts);
      if (!lts) die('Node 索引里找不到 LTS');
      version = lts.version.replace(/^v/, '');
      url = 'https://nodejs.org/dist/v' + version + '/node-v' + version + '-x64.msi';
      file = 'node-v' + version + '-x64.msi';
    } else {
      if (c.version === 'latest-lts') die(c.id + ': file 类型必须写死 version');
      url = c.urlTemplate.replace(/\{version\}/g, version);
      file = c.fileName.replace(/\{version\}/g, version);
    }

    const dest = path.join(PAYLOADS, file);
    log('== ' + c.id + '  ' + version + '  ' + url);
    const prev = byId.get(c.id);
    if (fs.existsSync(dest) && !FORCE) {
      const h = await sha256(dest);
      if (prev && prev.sha256 === h) { log('  已存在且哈希一致，跳过'); continue; }
      if (!prev) log('  已存在（无锁记录），保留文件并补记哈希');
    } else {
      await download(url, dest);
    }
    const h = await sha256(dest);
    const entry = {
      id: c.id, title: c.title, kind: 'file', version,
      file: 'payloads\\' + file, sha256: h, bytes: fs.statSync(dest).size,
      source: url, install: c.install, verify: c.verify,
    };
    byId.set(c.id, entry);
    log('  sha256=' + h.slice(0, 16) + '…');
  }

  lock.payloads = Array.from(byId.values());
  lock.generatedAt = new Date().toISOString();
  fs.writeFileSync(LOCK, JSON.stringify(lock, null, 2), 'utf8');
  log('写入 ' + LOCK + '（' + lock.payloads.length + ' 个载荷）');
})().catch((e) => { console.error('[fetch] XX ' + (e && e.stack ? e.stack : e)); process.exit(1); });
