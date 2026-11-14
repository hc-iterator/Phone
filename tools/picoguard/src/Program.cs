// picoguard —— 程序入口
// 装配顺序：解析参数 -> 日志 -> 最高优先级 + 1ms 定时器精度 -> 系统事件窗口 -> 心跳监视线程
using System;
using System.Globalization;
using System.Threading;

namespace PicoGuard
{
    internal static class Program
    {
        static int Main(string[] args)
        {
            Options opt;
            try
            {
                opt = Options.Parse(args);
            }
            catch (ShowHelpException)
            {
                Console.WriteLine(Options.Usage());
                return 0;
            }
            catch (ArgumentException ex)
            {
                Console.Error.WriteLine("参数错误：" + ex.Message);
                Console.Error.WriteLine();
                Console.Error.WriteLine(Options.Usage());
                return 2;
            }

            Log.Init(opt.LogDir, opt.LogMaxBytes, opt.Verbose);
            Log.Info("==== picoguard 启动 ====");
            Log.Info("参数：" + opt.Describe());

            string procPri = Priority.ApplyProcess(!opt.NoRealtime);
            Log.Info("进程优先级：" + procPri);
            bool timerOk = Priority.BeginHighResTimer();
            Log.Info("timeBeginPeriod(1)：" + (timerOk ? "成功" : "失败（定时精度可能只有 15.6ms）"));

            GuardCore core = new GuardCore(opt);
            SessionWatcher watcher = new SessionWatcher(core, opt.TriggerFile);
            watcher.Start();
            core.Start();

            if (opt.DurationMs > 0)
            {
                core.WaitStopped(opt.DurationMs);
                core.Shutdown("duration");
                core.WaitStopped(5000);
            }
            else
            {
                // 常驻：监视线程自己做重连，只有系统事件或 Ctrl+C 才会让它停
                core.WaitStopped(Timeout.Infinite);
            }

            watcher.Stop();
            Priority.EndHighResTimer();
            Log.Info("==== picoguard 退出 ==== exit_code=0");
            return 0;
        }
    }
}
