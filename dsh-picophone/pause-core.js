/**
 * 可暂停任务核心（接口可暂停化 · 最小闭环）
 *
 * 现有 DSH JobRegistry 只有 running|stopping|completed|killed|failed：
 * 没有 paused，kill 也不可恢复。本模块在 jobs 之上加一层「协作式暂停闸门」：
 *   - job 仍是 running（复用 jobs 的登记/输出/完成通知/取消）；
 *   - pause 时把进度行写成「⏸ 已暂停（paused）」，后台任务栏可见；
 *   - 真正挂起子进程（NtSuspendProcess，整棵进程树），不是杀；
 *   - 计时器（超时）在暂停期间冻结剩余时间，恢复后接着走。
 *
 * 暂停/恢复入口：pico_job_pause / pico_job_resume（DSH 工具）。
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** 当前工具调用所处的暂停闸门（runProcess/sessionRequest 从 AsyncLocalStorage 取）。 */
export const currentGate = new AsyncLocalStorage();

/** jobId → gate，供 pause/resume 工具查找。 */
export const gates = new Map();

const PAUSE_SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'job-pause.ps1');

/** 调 PowerShell 挂起/恢复一棵进程树；成功返回 true。 */
export function runSuspend(action, pid) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (ok) => { if (!done) { done = true; resolve(ok); } };
    try {
      // Windows PowerShell 5.1 在本机报 AuthorizationManager check failed；用 pwsh 7。
      const ps = process.env.DSH_PAUSE_PS || 'pwsh';
      const child = spawn(ps, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', PAUSE_SCRIPT, action, String(pid)], {
        windowsHide: true, stdio: 'ignore',
      });
      child.on('exit', (code) => finish(code === 0));
      child.on('error', () => finish(false));
      const killer = setTimeout(() => { if (!done) { try { child.kill(); } catch {} finish(false); } }, 30000);
      if (killer.unref) killer.unref();
    } catch {
      finish(false);
    }
  });
}

/** 建一个暂停闸门。bind(jobHandle) 后 pause/resume 会顺带改进度行。 */
export function createGate() {
  let paused = false;
  let handle;
  let canceller;
  const listeners = new Set();
  const children = new Map();

  const emit = () => {
    for (const fn of [...listeners]) { try { fn(paused); } catch {} }
  };

  const gate = {
    get paused() { return paused; },
    bind(jobHandle) {
      handle = jobHandle;
      if (paused) { try { handle.updateProgress('⏸ 已暂停（paused）'); } catch {} }
    },
    async pause() {
      if (paused) return false;
      paused = true;
      if (handle) { try { handle.updateProgress('⏸ 已暂停（paused）'); } catch {} }
      emit();
      await Promise.all([...children.keys()].map((pid) => runSuspend('suspend', pid)));
      return true;
    },
    async resume() {
      if (!paused) return false;
      await Promise.all([...children.keys()].map((pid) => runSuspend('resume', pid)));
      paused = false;
      if (handle) { try { handle.updateProgress('▶ 运行中（resumed）'); } catch {} }
      emit();
      return true;
    },
    trackChild(child) {
      if (!child || !child.pid) return;
      children.set(child.pid, child);
      if (typeof child.once === 'function') child.once('exit', () => children.delete(child.pid));
      if (paused) void runSuspend('suspend', child.pid);
    },
    onState(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    onCancel(fn) { canceller = fn; },
    cancel(reason) {
      try { if (canceller) canceller(reason); } catch {}
      if (paused) { paused = false; emit(); }
      for (const child of children.values()) { try { child.kill(); } catch {} }
    },
  };
  return gate;
}

/**
 * 可暂停的 setTimeout：暂停期间剩余时间冻结，恢复后继续倒计时。
 * 没有 gate 时等价于普通 setTimeout，返回 { clear() }。
 */
export function pausableTimeout(gate, fn, ms) {
  if (!gate) {
    const t = setTimeout(fn, ms);
    return { clear() { clearTimeout(t); } };
  }
  let remaining = Math.max(0, Number(ms) || 0);
  let started = 0;
  let t = null;
  let cleared = false;
  let off = () => {};
  const pause = () => {
    if (cleared || t === null) return;
    clearTimeout(t); t = null;
    remaining -= Date.now() - started;
    if (remaining < 0) remaining = 0;
  };
  const arm = () => {
    if (cleared || t !== null) return;
    started = Date.now();
    t = setTimeout(() => { cleared = true; off(); fn(); }, remaining);
  };
  off = gate.onState((p) => { if (p) pause(); else arm(); });
  arm();
  return {
    clear() {
      if (cleared) return;
      cleared = true; off();
      if (t !== null) { clearTimeout(t); t = null; }
    },
  };
}
