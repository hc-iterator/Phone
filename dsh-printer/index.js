/**
 * dsh-printer —— 打印接口（Windows + 本机 Word COM）
 *
 * 为什么要这个插件：
 *   之前每次打印都要现写 VBS/COM，踩过的坑只有当时的会话知道——
 *   比如 Word 的 PrintOut 里 Range 不设成 4(wdPrintRangeOfPages)，Pages:="2,4,6" 会被**无视**，
 *   结果是整本 16 页全打出来（浪费了 32 张纸）。这些教训不该重复交学费。
 *
 * 提供的工具：
 *   printer_list        列打印机（名字/默认/离线/状态）
 *   printer_page_count  用 Word 数页数、取纸张尺寸（毫米+磅）
 *   printer_print       打印：文件 + 页码范围 + 份数 + 打印机（可选按纸张缩放撑满）
 *   printer_duplex_plan 手动双面分批：偶数页倒序 / 奇数页正序，给出两批页码串
 *
 * 关键实现要点：
 *   - Word COM 用 cscript(VBS) 调，因为 PowerShell 的 [ref] 传参在 PrintOut 上一路类型不匹配；
 *   - 中文路径：先复制到 %TEMP% 下面的纯 ASCII 文件名再打开（Word 对非 ASCII 路径偶发打不开）；
 *   - 页码范围必须是 Range=4；不传 Pages 就 Range=0（全文）；
 *   - 多份/逐份：Copies 给 1，Collate 不设——手动双面时绝不能"逐份打印"；
 *   - 打印是**副作用**：只有用户（或项目管理员）明确说"打"才调用 printer_print；plan/count/list 不会出纸。
 */

import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync, existsSync, copyFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, basename, extname } from 'node:path';

const OUTPUT_SCHEMA = {
  type: 'object',
  additionalProperties: true,
  properties: {
    ok: { type: 'boolean' },
    text: { type: 'string' },
  },
  required: ['ok', 'text'],
};

/** 把 path 塞进 VBS 双引号字符串里：反斜杠要翻倍、双引号翻倍。 */
function vbsStr(p) {
  return String(p).replace(/\\/g, '\\\\').replace(/"/g, '""');
}

function runVbs(code, timeoutMs = 300000) {
  const dir = mkdtempSync(join(tmpdir(), 'dshpr-'));
  const file = join(dir, 'run.vbs');
  writeFileSync(file, code, 'ascii');
  try {
    const out = execFileSync('cscript.exe', ['//nologo', file], {
      encoding: 'latin1',
      timeout: timeoutMs,
      windowsHide: true,
    });
    return String(out);
  } finally {
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}

/** 把文件复制到 temp 的 ASCII 文件名，返回副本路径。 */
function asciiCopy(file, ext) {
  const dir = mkdtempSync(join(tmpdir(), 'dshprdoc-'));
  const dst = join(dir, 'doc' + (ext || '.docx'));
  copyFileSync(file, dst);
  return { dir, dst };
}

const WORD_OPEN = (p) => [
  'Set w = CreateObject("Word.Application")',
  'w.Visible = False',
  'w.DisplayAlerts = 0',
  `Set d = w.Documents.Open("${vbsStr(p)}", False, True)`,
].join('\r\n');

// ─────────────────────────────────────────────────────────────────────────────
// 工具实现
// ─────────────────────────────────────────────────────────────────────────────

function listPrinters() {
  const ps = [
    '[Console]::OutputEncoding=[Text.Encoding]::UTF8',
    "Get-CimInstance Win32_Printer | ForEach-Object { \"$($_.Name)|$($_.Default)|$($_.WorkOffline)|$($_.PrinterStatus)|$($_.DriverName)|$($_.PortName)\" }",
  ].join('; ');
  const out = execFileSync('powershell.exe', ['-NoProfile', '-Command', ps], {
    encoding: 'utf8', timeout: 60000, windowsHide: true,
  });
  const lines = out.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  const rows = lines.map((l) => {
    const [name, def, off, st, drv, port] = l.split('|');
    return { name, default: def === 'True', offline: off === 'True', status: st, driver: drv, port };
  });
  const text = rows.map((r) =>
    `${r.default ? '* ' : '  '}${r.name}  [${r.driver} / ${r.port}]  ${r.offline ? '离线' : '在线'} 状态=${r.status}`
  ).join('\n');
  return { ok: true, text: `打印机（* = 默认）：\n${text}`, printers: rows };
}

function pageCount(file) {
  if (!existsSync(file)) return { ok: false, text: `文件不存在：${file}` };
  const { dir, dst } = asciiCopy(file, extname(file) || '.docx');
  try {
    const code = [
      'On Error Resume Next',
      WORD_OPEN(dst),
      'If Err.Number <> 0 Then WScript.Echo "ERR=" & Err.Number & " " & Err.Description : w.Quit : WScript.Quit 1',
      'WScript.Echo "PAGES=" & d.ComputeStatistics(2)',
      'WScript.Echo "WIDTH_PT=" & d.PageSetup.PageWidth',
      'WScript.Echo "HEIGHT_PT=" & d.PageSetup.PageHeight',
      'WScript.Echo "SECTIONS=" & d.Sections.Count',
      'd.Close 0',
      'w.Quit',
    ].join('\r\n');
    const out = runVbs(code);
    if (out.startsWith('ERR=')) return { ok: false, text: `Word 打不开：${out.trim()}` };
    const g = (k) => { const m = out.match(new RegExp(k + '=([0-9.]+)')); return m ? Number(m[1]) : null; };
    const pages = g('PAGES'), wpt = g('WIDTH_PT'), hpt = g('HEIGHT_PT'), sections = g('SECTIONS');
    const mm = (pt) => pt == null ? '?' : (pt * 25.4 / 72).toFixed(1);
    return {
      ok: true,
      pages, widthPt: wpt, heightPt: hpt, sections,
      text: `《${basename(file)}》共 ${pages} 页，${mm(wpt)}×${mm(hpt)} mm（${wpt}×${hpt} pt），${sections} 节。`,
      raw: out,
    };
  } finally {
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}

/** 把 "2,4,6" / "1-3,5" 归一化成 Word 认识的逗号列表（只做展开，不排序、不改顺序）。 */
function normalizePages(pages) {
  if (pages == null) return null;
  const s = String(pages).trim();
  if (!s || /^all$/i.test(s) || s === '全文') return null;
  const out = [];
  for (const part of s.split(/[,，\s]+/).filter(Boolean)) {
    const m = part.match(/^(\d+)\s*[-~～]\s*(\d+)$/);
    if (m) {
      let a = Number(m[1]), b = Number(m[2]);
      const step = a <= b ? 1 : -1;
      for (let i = a; i !== b + step; i += step) out.push(i);
    } else if (/^\d+$/.test(part)) out.push(Number(part));
    else return { bad: part };
  }
  return out;
}

function makePlan(pagesCount) {
  const n = Number(pagesCount) || 0;
  const evenDesc = [];
  for (let i = n - (n % 2 === 0 ? 0 : 1); i >= 2; i -= 2) evenDesc.push(i); // 不必...
  const even = [];
  for (let i = n; i >= 1; i--) if (i % 2 === 0) even.push(i);
  const odd = [];
  for (let i = 1; i <= n; i++) if (i % 2 === 1) odd.push(i);
  return { n, evenDesc: even, oddAsc: odd, evenStr: even.join(','), oddStr: odd.join(',') };
}

async function opPrint(args) {
  const file = args.file;
  if (!file || !existsSync(file)) return { ok: false, text: `文件不存在：${file}` };
  const printer = args.printer || '默认';
  const copies = Number(args.copies || 1);
  const fit = args.fit === true || args.fit === 'page' || args.fit === 'paper';
  const norm = normalizePages(args.pages);
  if (norm && norm.bad) return { ok: false, text: `页码范围写法不对：${norm.bad}` };
  const pagesArg = norm ? norm.join(',') : '';
  const range = pagesArg ? 4 : 0; // 4 = wdPrintRangeOfPages，少了它 Pages 会被忽略！
  const { dir, dst } = asciiCopy(file, extname(file) || '.docx');
  try {
    const lines = [
      'On Error Resume Next',
      'Set w = CreateObject("Word.Application")',
      'w.Visible = False',
      'w.DisplayAlerts = 0',
      `w.ActivePrinter = "${vbsStr(args.printer || 'Canon LBP2900Plus')}"`,
      'If Err.Number <> 0 Then WScript.Echo "ERR=activePrinter " & Err.Description : w.Quit : WScript.Quit 1',
      `Set d = w.Documents.Open("${vbsStr(dst)}", False, True)`,
      'If Err.Number <> 0 Then WScript.Echo "ERR=open " & Err.Description : w.Quit : WScript.Quit 1',
      'WScript.Echo "PAGES=" & d.ComputeStatistics(2)',
    ];
    if (fit) {
      lines.push('zoomW = d.PageSetup.PageWidth');
      lines.push('zoomH = d.PageSetup.PageHeight');
    }
    // 参数位：Background, Append, Range, OutputFileName, From, To, Item, Copies, Pages,
    //         PageType, PrintToFile, Collate, ActivePrinterMacGX, ManualDuplexPrint,
    //         PrintZoomColumn, PrintZoomRow, PrintZoomPaperWidth, PrintZoomPaperHeight
    if (fit) {
      lines.push(`d.PrintOut , , ${range}, , , , , ${copies}, "${pagesArg}", , , , , , , , zoomW, zoomH`);
    } else {
      lines.push(`d.PrintOut , , ${range}, , , , , ${copies}, "${pagesArg}"`);
    }
    lines.push('If Err.Number <> 0 Then WScript.Echo "ERR=print " & Err.Description');
    lines.push('WScript.Echo "SUBMITTED"');
    lines.push('d.Close 0');
    lines.push('w.Quit');
    const out = runVbs(lines.join('\r\n'));
    const err = out.match(/ERR=([^\r\n]*)/);
    if (err) return { ok: false, text: `打印失败：${err[1].trim()}` };
    const totalPages = (out.match(/PAGES=(\d+)/) || [])[1] || '?';
    const summary = `已提交：${basename(file)} → ${args.printer || 'Canon LBP2900Plus'}` +
      `，${pagesArg ? '页码 ' + pagesArg : '全部页'}，${copies} 份${fit ? '，按纸张大小缩放' : ''}（文档共 ${totalPages} 页）`;
    return { ok: true, text: summary, pages: totalPages, submitted: pagesArg || 'all' };
  } finally {
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}

async function opDuplexPlan(args) {
  let n = Number(args.pagesCount || 0);
  if (!n && args.file) {
    const pc = pageCount(args.file);
    if (!pc.ok) return pc;
    n = pc.pages;
  }
  if (!n) return { ok: false, text: '需要 file 或 pagesCount' };
  const p = makePlan(n);
  const text = [
    `手动双面打印计划（共 ${n} 页，用纸 ${Math.ceil(n / 2)} 张）：`,
    `第 1 批：偶数页倒序 → ${p.evenStr || '（无）'}（${p.evenDesc.length} 页）`,
    `第 2 批：把整叠纸翻面（不要重新排纸），再打奇数页正序 → ${p.oddStr}（${p.oddAsc.length} 页）`,
    '',
    '要点：',
    '· 每批用 printer_print 的 pages 参数传上面那串，copies 必须为 1，不要逐份打印；',
    '· Word 的 Pages 只有在 Range=4 时才生效——插件已处理，别绕过它直接调 Word；',
    '· 两批之间必须停下来等用户翻纸；打完一批查 Get-PrintJob，队列空了再让用户翻；',
    '· 出纸顺序取决于 Pages 串的顺序（Word 按给定顺序发页），所以偶数页串是倒序的。',
  ].join('\n');
  return { ok: true, text, plan: p };
}

// ─────────────────────────────────────────────────────────────────────────────
// 工具注册
// ─────────────────────────────────────────────────────────────────────────────

function tool(name, description, parameters, run) {
  return {
    name,
    description,
    parameters,
    output: {
      schema: OUTPUT_SCHEMA,
      render: (_args, value) => [{ type: 'text', text: typeof value?.text === 'string' ? value.text : JSON.stringify(value) }],
    },
    async execute(args) {
      try {
        return await run(args ?? {});
      } catch (e) {
        return { ok: false, text: `printer 插件出错：${e?.message || e}` };
      }
    },
  };
}

function buildToolDefinitions() {
  return [
    tool(
      'printer_list',
      'List printers on this Windows machine (name, default, offline, status, driver, port). Read-only; never prints.',
      { type: 'object', additionalProperties: false, properties: {} },
      async () => listPrinters(),
    ),
    tool(
      'printer_page_count',
      'Open a Word document read-only with Word COM and return its page count and paper size. Read-only; never prints. Use this BEFORE planning any page-range print (do not trust a claimed page count).',
      {
        type: 'object',
        additionalProperties: false,
        properties: {
          file: { type: 'string', description: 'Absolute path to a .docx file.' },
        },
        required: ['file'],
      },
      async (args) => pageCount(args.file),
    ),
    tool(
      'printer_print',
      'PRINT (side effect: sends paper out). Print a Word document to a printer: a page list like "2,4,6" or "1-3,5", copies, optional fit-to-paper zoom. Use the user-approved printer (default Canon LBP2900Plus). For manual duplex use printer_duplex_plan and one batch at a time.',
      {
        type: 'object',
        additionalProperties: false,
        properties: {
          file: { type: 'string', description: 'Absolute path to a .docx file.' },
          pages: { type: 'string', description: 'Page list e.g. "2,4,6" or "1-3,5"; omit for all pages. Order is preserved by Word.' },
          copies: { type: 'number', description: 'Copies (default 1).' },
          printer: { type: 'string', description: 'Printer name, default Canon LBP2900Plus.' },
          fit: { type: 'boolean', description: 'Scale content to the paper size (撑满页面).' },
        },
        required: ['file'],
      },
      async (args) => opPrint(args),
    ),
    tool(
      'printer_duplex_plan',
      'Manual-duplex plan for a document: batch 1 = even pages in DESCENDING order, flip the stack, batch 2 = odd pages in ASCENDING order. Read-only; returns the two page strings and instructions for the next printer_print calls.',
      {
        type: 'object',
        additionalProperties: false,
        properties: {
          file: { type: 'string', description: 'Absolute path to .docx; page count is read with Word.' },
          pagesCount: { type: 'number', description: 'Or give the page count directly.' },
        },
      },
      async (args) => opDuplexPlan(args),
    ),
  ];
}

export const inject = ['tools'];

export async function apply(ctx) {
  for (const definition of buildToolDefinitions()) {
    ctx.effect(() => ctx.tools.register(definition), `dsh-printer: ${definition.name}`);
  }
}
