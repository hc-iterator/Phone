// picoguard —— 系统事件订阅（关机 / 注销 / 睡眠 / 恢复）
//
// 原理：起一个专用线程，注册一个 0x0 的不可见【顶层】窗口跑消息循环。
//   * 必须用顶层窗口，不能用 HWND_MESSAGE 消息窗：消息窗收不到广播的
//     WM_QUERYENDSESSION / WM_POWERBROADCAST，这是最容易踩的坑。
//   * 控制台 Ctrl+C / 关窗口另走 SetConsoleCtrlHandler。
//   * 事件回调统一转成 kind：shutdown / sleep / resume / bye，交给 GuardCore 处理。
using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;

namespace PicoGuard
{
    public class SessionWatcher
    {
        readonly GuardCore _core;
        readonly string _triggerFile;
        readonly ManualResetEvent _ready = new ManualResetEvent(false);

        Thread _uiThread;
        Thread _pollThread;
        volatile bool _stop;
        volatile bool _closing;
        IntPtr _hwnd = IntPtr.Zero;
        string _className;

        // 委托必须存成字段并保持引用，否则被 GC 回收后原生回调会崩
        Native.WndProcDelegate _wndProc;

        // 控制台回调只能是静态的，故这里按单实例处理（服务只跑一份）
        static Native.ConsoleCtrlHandlerDelegate _ctrlHandler;
        static SessionWatcher _instance;

        public SessionWatcher(GuardCore core, string triggerFile)
        {
            _core = core;
            _triggerFile = triggerFile;
        }

        public void Start()
        {
            _instance = this;
            _uiThread = new Thread(UiLoop);
            _uiThread.IsBackground = true;
            _uiThread.Name = "picoguard-window";
            _uiThread.Start();
            if (!_ready.WaitOne(3000))
            {
                Log.Warn("系统事件窗口 3 秒内未就绪，关机/睡眠通知可能收不到");
            }

            _ctrlHandler = new Native.ConsoleCtrlHandlerDelegate(OnConsoleCtrl);
            if (!Native.SetConsoleCtrlHandler(_ctrlHandler, true))
            {
                Log.Warn("SetConsoleCtrlHandler 失败：错误码 " + Marshal.GetLastWin32Error());
            }

            if (!string.IsNullOrEmpty(_triggerFile))
            {
                _pollThread = new Thread(PollTrigger);
                _pollThread.IsBackground = true;
                _pollThread.Name = "picoguard-trigger";
                _pollThread.Start();
            }
        }

        public void Stop()
        {
            _closing = true;
            _stop = true;
            IntPtr h = _hwnd;
            if (h != IntPtr.Zero)
            {
                Native.PostMessage(h, Native.WM_CLOSE, IntPtr.Zero, IntPtr.Zero);
            }
            if (_uiThread != null)
            {
                _uiThread.Join(2000);
            }
            if (_pollThread != null)
            {
                _pollThread.Join(500);
            }
        }

        void UiLoop()
        {
            try
            {
                _className = "PicoGuardHidden_" + Guid.NewGuid().ToString("N");
                _wndProc = new Native.WndProcDelegate(WndProc);

                Native.WNDCLASSEX wc = new Native.WNDCLASSEX();
                wc.cbSize = (uint)Marshal.SizeOf(typeof(Native.WNDCLASSEX));
                wc.lpfnWndProc = Marshal.GetFunctionPointerForDelegate(_wndProc);
                wc.hInstance = Native.GetModuleHandle(null);
                wc.lpszClassName = _className;

                if (Native.RegisterClassEx(ref wc) == 0)
                {
                    Log.Error("RegisterClassEx 失败：错误码 " + Marshal.GetLastWin32Error());
                    _ready.Set();
                    return;
                }

                _hwnd = Native.CreateWindowEx(
                    0, _className, "picoguard", Native.WS_POPUP,
                    0, 0, 0, 0, IntPtr.Zero, IntPtr.Zero, wc.hInstance, IntPtr.Zero);

                if (_hwnd == IntPtr.Zero)
                {
                    Log.Error("CreateWindowEx 失败：错误码 " + Marshal.GetLastWin32Error());
                    _ready.Set();
                    return;
                }

                Log.Info("系统事件窗口已就绪 hwnd=0x" + _hwnd.ToInt64().ToString("X"));
                _ready.Set();

                Native.MSG m;
                while (Native.GetMessage(out m, IntPtr.Zero, 0, 0) > 0)
                {
                    Native.TranslateMessage(ref m);
                    Native.DispatchMessage(ref m);
                }
                Log.Info("系统事件消息循环退出");
            }
            catch (Exception ex)
            {
                Log.Error("系统事件线程异常：" + ex.Message);
                _ready.Set();
            }
        }

        IntPtr WndProc(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam)
        {
            switch (msg)
            {
                case Native.WM_QUERYENDSESSION:
                    // 关机/注销前的询问：先发 BYE 再回 TRUE 放行
                    Fire("shutdown", "WM_QUERYENDSESSION");
                    return new IntPtr(1);

                case Native.WM_ENDSESSION:
                    if (wParam.ToInt64() != 0)
                    {
                        Fire("shutdown", "WM_ENDSESSION");
                    }
                    return IntPtr.Zero;

                case Native.WM_POWERBROADCAST:
                    uint ev = (uint)wParam.ToInt64();
                    if (ev == Native.PBT_APMSUSPEND)
                    {
                        Fire("sleep", "PBT_APMSUSPEND");
                    }
                    else if (ev == Native.PBT_APMRESUMESUSPEND || ev == Native.PBT_APMRESUMEAUTOMATIC)
                    {
                        Fire("resume", "PBT_APMRESUME");
                    }
                    return IntPtr.Zero;

                case Native.WM_CLOSE:
                    if (!_closing)
                    {
                        Fire("bye", "WM_CLOSE");
                    }
                    Native.DestroyWindow(hWnd);
                    // 必须显式投递 WM_QUIT：销毁最后一个窗口不会让 GetMessage 返回 0，
                    // 少了这一句消息循环会一直挂着，进程退不干净（实测多等 2 秒）
                    Native.PostQuitMessage(0);
                    return IntPtr.Zero;
            }
            return Native.DefWindowProc(hWnd, msg, wParam, lParam);
        }

        static bool OnConsoleCtrl(uint ctrlType)
        {
            // 0=CTRL_C 1=CTRL_BREAK 2=CTRL_CLOSE 5=CTRL_LOGOFF 6=CTRL_SHUTDOWN
            string kind = (ctrlType == 5 || ctrlType == 6) ? "shutdown" : "bye";
            SessionWatcher inst = _instance;
            if (inst != null)
            {
                inst.Fire(kind, "ConsoleCtrl:" + ctrlType);
            }
            return true;
        }

        // 测试钩子：无硬件台架上用文件模拟系统事件，走的是与真实事件完全相同的处理路径
        void PollTrigger()
        {
            Log.Info("（测试钩子）监听触发文件：" + _triggerFile);
            while (!_stop)
            {
                try
                {
                    if (File.Exists(_triggerFile))
                    {
                        string text = File.ReadAllText(_triggerFile).Trim().ToLowerInvariant();
                        File.Delete(_triggerFile);
                        if (text.Length > 0)
                        {
                            Fire(text, "trigger-file");
                        }
                    }
                }
                catch (IOException)
                {
                }
                catch (UnauthorizedAccessException)
                {
                }
                catch (Exception ex)
                {
                    Log.Warn("触发文件处理异常：" + ex.Message);
                }
                Thread.Sleep(50);
            }
        }

        void Fire(string kind, string source)
        {
            Log.Info("系统事件：" + kind + "（来源 " + source + "）");
            try
            {
                _core.OnSessionEvent(kind);
            }
            catch (Exception ex)
            {
                Log.Error("处理系统事件异常：" + ex.Message);
            }
        }
    }
}
