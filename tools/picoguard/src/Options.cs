// picoguard —— 命令行参数解析
// 目标框架：.NET Framework 4.x（用系统自带 csc.exe 编译，语法限制在 C# 5）
using System;
using System.Globalization;
using System.IO;

namespace PicoGuard
{
    // --help 时抛这个，由 Main 打印用法后正常退出
    public class ShowHelpException : Exception
    {
    }

    public class Options
    {
        // auto   = 先按 VID 2E8A 找串口，找不到再退化
        // serial = 指定串口
        // tcp    = 连本机 127.0.0.1:tcp-port（无硬件时的测试传输，假 Pico 当服务端）
        // file   = 读写一对回环文件（无硬件时的备用测试传输）
        public string Transport = "auto";
        public string ComPort = "";
        public int Baud = 115200;
        public int TcpPort = 47999;
        public string FileBase = "";
        public int IntervalMs = 1000;
        public string LogDir = "";
        public long LogMaxBytes = 2L * 1024 * 1024;
        // 测试钩子：出现这个文件就按文件内容模拟一次系统事件（shutdown/sleep/resume/bye）
        public string TriggerFile = "";
        // >0 时跑这么多毫秒后自行退出（台架用）
        public int DurationMs = 0;
        public bool Verbose = false;
        public bool NoRealtime = false;

        public Options()
        {
            LogDir = Path.Combine(Path.GetTempPath(), "picoguard");
        }

        public static Options Parse(string[] args)
        {
            Options o = new Options();
            for (int i = 0; i < args.Length; i++)
            {
                string a = args[i];
                switch (a)
                {
                    case "--transport":
                        o.Transport = NextValue(args, ref i, a).ToLowerInvariant();
                        break;
                    case "--com":
                    case "--port":
                        o.ComPort = NextValue(args, ref i, a);
                        break;
                    case "--baud":
                        o.Baud = ParseInt(NextValue(args, ref i, a), a);
                        break;
                    case "--tcp-port":
                        o.TcpPort = ParseInt(NextValue(args, ref i, a), a);
                        break;
                    case "--file":
                        o.FileBase = NextValue(args, ref i, a);
                        break;
                    case "--interval":
                        o.IntervalMs = ParseInt(NextValue(args, ref i, a), a);
                        break;
                    case "--log-dir":
                        o.LogDir = NextValue(args, ref i, a);
                        break;
                    case "--log-max-bytes":
                        o.LogMaxBytes = ParseLong(NextValue(args, ref i, a), a);
                        break;
                    case "--trigger-file":
                        o.TriggerFile = NextValue(args, ref i, a);
                        break;
                    case "--duration":
                        o.DurationMs = ParseInt(NextValue(args, ref i, a), a);
                        break;
                    case "--verbose":
                        o.Verbose = true;
                        break;
                    case "--no-realtime":
                        o.NoRealtime = true;
                        break;
                    case "--help":
                    case "-h":
                    case "/?":
                        throw new ShowHelpException();
                    default:
                        throw new ArgumentException("未知参数：" + a);
                }
            }
            o.Validate();
            return o;
        }

        static string NextValue(string[] args, ref int i, string name)
        {
            if (i + 1 >= args.Length)
            {
                throw new ArgumentException(name + " 后面缺少取值");
            }
            i++;
            return args[i];
        }

        static int ParseInt(string s, string name)
        {
            int v;
            if (!int.TryParse(s, NumberStyles.Integer, CultureInfo.InvariantCulture, out v))
            {
                throw new ArgumentException(name + " 需要整数，收到：" + s);
            }
            return v;
        }

        static long ParseLong(string s, string name)
        {
            long v;
            if (!long.TryParse(s, NumberStyles.Integer, CultureInfo.InvariantCulture, out v))
            {
                throw new ArgumentException(name + " 需要整数，收到：" + s);
            }
            return v;
        }

        void Validate()
        {
            if (Transport != "auto" && Transport != "serial" && Transport != "tcp" && Transport != "file")
            {
                throw new ArgumentException("--transport 只能是 auto/serial/tcp/file，收到：" + Transport);
            }
            if (Transport == "file" && string.IsNullOrEmpty(FileBase))
            {
                throw new ArgumentException("--transport file 必须同时给 --file <基准路径>");
            }
            if (Transport == "serial" && string.IsNullOrEmpty(ComPort))
            {
                throw new ArgumentException("--transport serial 必须同时给 --com COMx");
            }
            if (TcpPort < 1 || TcpPort > 65535)
            {
                throw new ArgumentException("--tcp-port 超出范围：" + TcpPort);
            }
            if (IntervalMs < 100 || IntervalMs > 60000)
            {
                throw new ArgumentException("--interval 必须在 100~60000 毫秒之间：" + IntervalMs);
            }
            if (LogMaxBytes < 1024)
            {
                throw new ArgumentException("--log-max-bytes 至少 1024：" + LogMaxBytes);
            }
            if (DurationMs < 0)
            {
                throw new ArgumentException("--duration 不能为负：" + DurationMs);
            }
        }

        public string Describe()
        {
            return string.Format(
                CultureInfo.InvariantCulture,
                "transport={0} com={1} baud={2} tcp_port={3} file={4} interval_ms={5} log_dir={6} log_max_bytes={7} trigger_file={8} duration_ms={9} verbose={10}",
                Transport, ComPort, Baud, TcpPort, FileBase, IntervalMs, LogDir, LogMaxBytes, TriggerFile, DurationMs, Verbose);
        }

        public static string Usage()
        {
            return
@"picoguard —— 电脑端守护服务（串口心跳 + 关机/睡眠前通知）

用法：
  picoguard.exe [选项]

选项：
  --transport auto|serial|tcp|file  传输方式，默认 auto（按 VID 2E8A 自动找串口）
  --com COM3                        串口名（--transport serial 时必需）
  --baud 115200                     波特率
  --tcp-port 47999                  测试传输：连本机 127.0.0.1:端口
  --file <基准路径>                 测试传输：读写 <基准路径>.to_pico / .to_guard
  --interval 1000                   心跳间隔（毫秒）
  --log-dir <目录>                  日志目录，默认 %TEMP%\picoguard
  --log-max-bytes 2097152           单个日志文件上限，超过就滚动到 log.1.txt
  --trigger-file <文件>             （测试钩子）文件内容即模拟事件：shutdown/sleep/resume/bye
  --duration <毫秒>                 跑这么久后自行退出，0 表示常驻
  --verbose                         同时把 DEBUG 级也写进日志
  --no-realtime                     不申请 REALTIME 优先级（用于排查）
  --help                            显示本帮助

协议（每行一条，\n 结尾）：
  电脑 -> Pico : HELLO boot=... interval_ms=... | HB <seq> | BYE reason=...
  Pico -> 电脑 : ACK [seq]

退出码：0 正常 / 2 参数错误 / 3 传输无法建立（仅 auto/serial 首次失败）
";
        }
    }
}
