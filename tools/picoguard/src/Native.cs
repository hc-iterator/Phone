// picoguard —— Win32 P/Invoke 声明
// 只用到三样东西：进程/线程优先级、timeBeginPeriod、隐藏窗口消息循环（订阅关机/睡眠广播）。
using System;
using System.Runtime.InteropServices;

namespace PicoGuard
{
    internal static class Native
    {
        // ---- 优先级 ----
        internal const uint REALTIME_PRIORITY_CLASS = 0x00000100;
        internal const uint HIGH_PRIORITY_CLASS = 0x00000080;
        internal const uint ABOVE_NORMAL_PRIORITY_CLASS = 0x00008000;
        internal const int THREAD_PRIORITY_TIME_CRITICAL = 15;

        [DllImport("kernel32.dll", SetLastError = true)]
        internal static extern IntPtr GetCurrentProcess();

        [DllImport("kernel32.dll", SetLastError = true)]
        internal static extern bool SetPriorityClass(IntPtr hProcess, uint dwPriorityClass);

        // 注意：GetCurrentThread 返回的是"伪句柄"，专给当前线程自己用，不能跨线程传
        [DllImport("kernel32.dll", SetLastError = true)]
        internal static extern IntPtr GetCurrentThread();

        [DllImport("kernel32.dll", SetLastError = true)]
        internal static extern bool SetThreadPriority(IntPtr hThread, int nPriority);

        [DllImport("winmm.dll", SetLastError = true)]
        internal static extern uint timeBeginPeriod(uint uPeriod);

        [DllImport("winmm.dll", SetLastError = true)]
        internal static extern uint timeEndPeriod(uint uPeriod);

        // ---- 窗口消息 ----
        internal const uint WM_DESTROY = 0x0002;
        internal const uint WM_CLOSE = 0x0010;
        internal const uint WM_QUERYENDSESSION = 0x0011;
        internal const uint WM_ENDSESSION = 0x0016;
        internal const uint WM_POWERBROADCAST = 0x0218;

        internal const uint PBT_APMSUSPEND = 0x0004;
        internal const uint PBT_APMRESUMESUSPEND = 0x0007;
        internal const uint PBT_APMRESUMEAUTOMATIC = 0x0012;

        internal const uint WS_POPUP = 0x80000000;

        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
        internal struct WNDCLASSEX
        {
            public uint cbSize;
            public uint style;
            public IntPtr lpfnWndProc;
            public int cbClsExtra;
            public int cbWndExtra;
            public IntPtr hInstance;
            public IntPtr hIcon;
            public IntPtr hCursor;
            public IntPtr hbrBackground;
            [MarshalAs(UnmanagedType.LPWStr)]
            public string lpszMenuName;
            [MarshalAs(UnmanagedType.LPWStr)]
            public string lpszClassName;
            public IntPtr hIconSm;
        }

        [StructLayout(LayoutKind.Sequential)]
        internal struct MSG
        {
            public IntPtr hwnd;
            public uint message;
            public IntPtr wParam;
            public IntPtr lParam;
            public uint time;
            public int ptX;
            public int ptY;
        }

        internal delegate IntPtr WndProcDelegate(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam);
        internal delegate bool ConsoleCtrlHandlerDelegate(uint ctrlType);

        [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        internal static extern ushort RegisterClassEx(ref WNDCLASSEX lpwcx);

        [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        internal static extern IntPtr CreateWindowEx(
            uint dwExStyle, string lpClassName, string lpWindowName, uint dwStyle,
            int x, int y, int nWidth, int nHeight,
            IntPtr hWndParent, IntPtr hMenu, IntPtr hInstance, IntPtr lpParam);

        [DllImport("user32.dll")]
        internal static extern IntPtr DefWindowProc(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam);

        [DllImport("user32.dll")]
        internal static extern int GetMessage(out MSG lpMsg, IntPtr hWnd, uint wMsgFilterMin, uint wMsgFilterMax);

        [DllImport("user32.dll")]
        internal static extern bool TranslateMessage(ref MSG lpMsg);

        [DllImport("user32.dll")]
        internal static extern IntPtr DispatchMessage(ref MSG lpMsg);

        [DllImport("user32.dll", SetLastError = true)]
        internal static extern bool PostMessage(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam);

        [DllImport("user32.dll", SetLastError = true)]
        internal static extern bool DestroyWindow(IntPtr hWnd);

        [DllImport("user32.dll")]
        internal static extern void PostQuitMessage(int nExitCode);

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        internal static extern IntPtr GetModuleHandle(string lpModuleName);

        [DllImport("kernel32.dll", SetLastError = true)]
        internal static extern bool SetConsoleCtrlHandler(ConsoleCtrlHandlerDelegate handler, bool add);
    }

    // 优先级策略：先要 REALTIME，没有权限就逐级降级，并把真实结果如实返回给日志
    internal static class Priority
    {
        internal static string ApplyProcess(bool wantRealtime)
        {
            uint target = wantRealtime ? Native.REALTIME_PRIORITY_CLASS : Native.HIGH_PRIORITY_CLASS;
            string got;
            if (Native.SetPriorityClass(Native.GetCurrentProcess(), target))
            {
                got = NameOf(target);
                return got;
            }
            int err = Marshal.GetLastWin32Error();
            got = NameOf(target) + " 失败(错误码 " + err + ")";
            if (Native.SetPriorityClass(Native.GetCurrentProcess(), Native.HIGH_PRIORITY_CLASS))
            {
                return got + " -> 降级 " + NameOf(Native.HIGH_PRIORITY_CLASS);
            }
            err = Marshal.GetLastWin32Error();
            if (Native.SetPriorityClass(Native.GetCurrentProcess(), Native.ABOVE_NORMAL_PRIORITY_CLASS))
            {
                return got + " -> 降级 ABOVE_NORMAL";
            }
            return got + " -> HIGH/ABOVE_NORMAL 也失败(错误码 " + err + ")，保持默认";
        }

        // 必须在本线程内部调用（伪句柄只对自己有效）
        internal static string ApplyCurrentThread()
        {
            if (Native.SetThreadPriority(Native.GetCurrentThread(), Native.THREAD_PRIORITY_TIME_CRITICAL))
            {
                return "TIME_CRITICAL";
            }
            return "TIME_CRITICAL 失败(错误码 " + Marshal.GetLastWin32Error() + ")";
        }

        internal static bool BeginHighResTimer()
        {
            return Native.timeBeginPeriod(1) == 0;
        }

        internal static void EndHighResTimer()
        {
            Native.timeEndPeriod(1);
        }

        static string NameOf(uint cls)
        {
            if (cls == Native.REALTIME_PRIORITY_CLASS)
            {
                return "REALTIME";
            }
            if (cls == Native.HIGH_PRIORITY_CLASS)
            {
                return "HIGH";
            }
            return "0x" + cls.ToString("X");
        }
    }
}
