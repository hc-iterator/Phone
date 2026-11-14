// picoguard —— 核心状态机
//
// 一条监视线程（supervisor）负责：连接 -> 每秒发 HB -> 收 ACK 判在线 -> 断线按 1/2/5/10s 退避重连。
// 系统事件（关机/睡眠/恢复）由 SessionWatcher 在别的线程回调进来，只改几个标志位，不阻塞它。
using System;
using System.Diagnostics;
using System.Globalization;
using System.Threading;

namespace PicoGuard
{
    public class GuardCore
    {
        // 断线重连退避（毫秒），用完以后一直停在这一档
        static readonly int[] BackoffMs = new int[] { 1000, 2000, 5000, 10000 };

        readonly Options _opt;
        readonly object _wlock = new object();
        readonly ManualResetEvent _stopped = new ManualResetEvent(false);

        ILineTransport _t;
        Thread _sup;

        long _seq;
        long _hbSent;
        long _hbAck;
        DateTime _lastAckUtc = DateTime.MinValue;
        volatile bool _online;
        volatile bool _paused;   // 睡眠中：暂停发心跳，等 resume
        volatile bool _broken;
        volatile bool _stop;
        volatile bool _byeSent;

        public GuardCore(Options opt)
        {
            _opt = opt;
        }

        public long HeartbeatsSent
        {
            get { return Interlocked.Read(ref _hbSent); }
        }

        public long AcksReceived
        {
            get { return Interlocked.Read(ref _hbAck); }
        }

        public bool IsOnline
        {
            get { return _online; }
        }

        public void Start()
        {
            _sup = new Thread(Supervisor);
            _sup.IsBackground = true;
            _sup.Name = "picoguard-heartbeat";
            _sup.Start();
        }

        public bool WaitStopped(int ms)
        {
            return _stopped.WaitOne(ms);
        }

        // 主动退出：先发 BYE 再收摊
        public void Shutdown(string reason)
        {
            _stop = true;
            SendByeSafe(reason);
            CloseTransport();
        }

        // 系统事件入口（shutdown / sleep / resume / bye）
        public void OnSessionEvent(string kind)
        {
            if (kind == "sleep")
            {
                // 睡眠前：发 BYE，然后暂停心跳（进程会被冻结，醒来再发 HELLO）
                SendByeSafe("sleep");
                _paused = true;
                Log.Info("已进入暂停（睡眠），心跳停止");
                return;
            }
            if (kind == "resume")
            {
                _paused = false;
                _lastAckUtc = DateTime.UtcNow;
                SendLineSafe("HELLO reason=resume interval_ms=" + _opt.IntervalMs.ToString(CultureInfo.InvariantCulture));
                Log.Info("已恢复，重新开始心跳");
                return;
            }
            // shutdown / bye / 其他：发完 BYE 就彻底停心跳，不再发包
            Log.Info("准备退出（" + kind + "）：先发 BYE，之后不再发心跳");
            _stop = true;
            SendByeSafe(kind);
            CloseTransport();
        }

        void Supervisor()
        {
            string tp = Priority.ApplyCurrentThread();
            Log.Info("心跳线程优先级：" + tp);

            int bi = 0;
            try
            {
                while (!_stop)
                {
                    bool connected = false;
                    try
                    {
                        ILineTransport t = Transports.Create(_opt);
                        lock (_wlock)
                        {
                            _t = t;
                        }
                        t.LineReceived += OnLine;
                        t.Broken += OnBroken;
                        t.Open();
                        connected = true;
                        bi = 0;
                        _broken = false;
                        _byeSent = false;
                        _lastAckUtc = DateTime.UtcNow;
                        _online = false;
                        Log.Info("传输已连接：" + t.Name);
                        SendLineSafe("HELLO boot=picoguard pid="
                            + Process.GetCurrentProcess().Id.ToString(CultureInfo.InvariantCulture)
                            + " interval_ms=" + _opt.IntervalMs.ToString(CultureInfo.InvariantCulture));
                    }
                    catch (Exception ex)
                    {
                        Log.Warn("连接失败：" + ex.Message);
                        CloseTransport();
                    }

                    if (connected && !_stop)
                    {
                        HeartbeatLoop();
                    }

                    CloseTransport();
                    if (_stop)
                    {
                        break;
                    }

                    int delay = BackoffMs[Math.Min(bi, BackoffMs.Length - 1)];
                    bi++;
                    Log.Info("等待 " + delay.ToString(CultureInfo.InvariantCulture) + " ms 后重连（第 "
                        + bi.ToString(CultureInfo.InvariantCulture) + " 次）");
                    SleepSlices(delay);
                }
            }
            catch (Exception ex)
            {
                Log.Error("监视线程异常退出：" + ex.Message);
            }
            finally
            {
                CloseTransport();
                Log.Info("心跳已停止：共发 " + HeartbeatsSent.ToString(CultureInfo.InvariantCulture)
                    + " 个 HB，收到 " + AcksReceived.ToString(CultureInfo.InvariantCulture) + " 个 ACK");
                _stopped.Set();
            }
        }

        void HeartbeatLoop()
        {
            Stopwatch sw = Stopwatch.StartNew();
            long lastSend = -1000000;
            while (!_stop && !_broken)
            {
                long now = sw.ElapsedMilliseconds;
                if (!_paused && now - lastSend >= _opt.IntervalMs)
                {
                    if (!SendHeartbeat())
                    {
                        break;
                    }
                    lastSend = now;
                }
                CheckOnline();
                Thread.Sleep(10);
            }
            if (_broken)
            {
                Log.Warn("心跳中断：传输已断开");
            }
        }

        bool SendHeartbeat()
        {
            _seq++;
            string line = "HB " + _seq.ToString(CultureInfo.InvariantCulture);
            if (!SendLineSafe(line))
            {
                return false;
            }
            Interlocked.Increment(ref _hbSent);
            Log.Debug("TX " + line);
            return true;
        }

        void CheckOnline()
        {
            if (!_online || _paused)
            {
                return;
            }
            long idle = (long)(DateTime.UtcNow - _lastAckUtc).TotalMilliseconds;
            if (idle > _opt.IntervalMs * 3)
            {
                _online = false;
                Log.Warn("PICO 离线（" + idle.ToString(CultureInfo.InvariantCulture) + " ms 未收到 ACK）");
            }
        }

        void OnLine(string line)
        {
            if (line == null)
            {
                return;
            }
            line = line.Trim();
            if (line.Length == 0)
            {
                return;
            }
            if (line.StartsWith("ACK", StringComparison.OrdinalIgnoreCase))
            {
                string seq = line.Length > 3 ? line.Substring(3).Trim() : "";
                _lastAckUtc = DateTime.UtcNow;
                Interlocked.Increment(ref _hbAck);
                if (!_online)
                {
                    _online = true;
                    Log.Info("PICO 在线（收到 " + line + "）");
                }
                else
                {
                    Log.Debug("RX " + line);
                }
                return;
            }
            if (line.StartsWith("HELLO", StringComparison.OrdinalIgnoreCase))
            {
                Log.Info("RX " + line);
                return;
            }
            Log.Debug("RX 未识别：" + line);
        }

        void OnBroken(string reason)
        {
            _broken = true;
            Log.Warn("传输断开：" + reason);
        }

        bool SendLineSafe(string line)
        {
            ILineTransport t;
            lock (_wlock)
            {
                t = _t;
            }
            if (t == null)
            {
                return false;
            }
            try
            {
                t.WriteLine(line);
                return true;
            }
            catch (Exception ex)
            {
                _broken = true;
                Log.Warn("写入失败：" + ex.Message);
                return false;
            }
        }

        bool SendByeSafe(string reason)
        {
            if (_byeSent)
            {
                return false;
            }
            _byeSent = true;
            string line = "BYE reason=" + reason;
            if (!SendLineSafe(line))
            {
                Log.Warn("BYE 未能发出（传输不可用），reason=" + reason);
                return false;
            }
            Log.Info("TX " + line);
            return true;
        }

        void SleepSlices(int totalMs)
        {
            int left = totalMs;
            while (left > 0 && !_stop)
            {
                int slice = left > 100 ? 100 : left;
                Thread.Sleep(slice);
                left -= slice;
            }
        }

        void CloseTransport()
        {
            ILineTransport t;
            lock (_wlock)
            {
                t = _t;
                _t = null;
            }
            if (t == null)
            {
                return;
            }
            try
            {
                t.LineReceived -= OnLine;
                t.Broken -= OnBroken;
            }
            catch (Exception) { }
            try
            {
                t.Dispose();
            }
            catch (Exception ex)
            {
                Log.Debug("关闭传输异常：" + ex.Message);
            }
        }
    }
}
