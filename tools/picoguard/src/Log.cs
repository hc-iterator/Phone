// picoguard —— 滚动日志
// 单文件不超过 _max：超了就把当前文件挪成 log.1.txt（只保留一份历史），再新建空文件。
using System;
using System.Globalization;
using System.IO;
using System.Text;

namespace PicoGuard
{
    public enum LogLevel
    {
        Debug = 0,
        Info = 1,
        Warn = 2,
        Error = 3
    }

    public static class Log
    {
        static readonly object _lock = new object();
        static readonly Encoding _enc = new UTF8Encoding(false);
        static string _cur = "";
        static string _bak = "";
        static long _max = 2L * 1024 * 1024;
        static long _size;
        static bool _verbose;

        public static void Init(string dir, long maxBytes, bool verbose)
        {
            lock (_lock)
            {
                Directory.CreateDirectory(dir);
                _cur = Path.Combine(dir, "log.txt");
                _bak = Path.Combine(dir, "log.1.txt");
                _max = maxBytes < 1024 ? 1024 : maxBytes;
                _verbose = verbose;
                FileInfo fi = new FileInfo(_cur);
                _size = fi.Exists ? fi.Length : 0;
                // 上次跑完刚好写满，开机先滚一次，保证任何时刻单文件都不超过上限
                if (_size >= _max && _size > 0)
                {
                    RotateLocked();
                }
            }
        }

        public static string CurrentFile
        {
            get { lock (_lock) { return _cur; } }
        }

        public static void Debug(string msg)
        {
            Write(LogLevel.Debug, msg);
        }

        public static void Info(string msg)
        {
            Write(LogLevel.Info, msg);
        }

        public static void Warn(string msg)
        {
            Write(LogLevel.Warn, msg);
        }

        public static void Error(string msg)
        {
            Write(LogLevel.Error, msg);
        }

        static void Write(LogLevel lvl, string msg)
        {
            if (lvl == LogLevel.Debug && !_verbose)
            {
                return;
            }
            string line = DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss.fff", CultureInfo.InvariantCulture)
                + " [" + lvl.ToString().ToUpperInvariant() + "] " + msg + "\r\n";
            byte[] buf = _enc.GetBytes(line);
            lock (_lock)
            {
                if (_cur.Length == 0)
                {
                    return; // 未 Init：不写，避免抛异常把主流程带崩
                }
                if (_size > 0 && _size + buf.Length > _max)
                {
                    RotateLocked();
                }
                try
                {
                    using (FileStream fs = new FileStream(_cur, FileMode.Append, FileAccess.Write, FileShare.ReadWrite))
                    {
                        fs.Write(buf, 0, buf.Length);
                    }
                    _size += buf.Length;
                }
                catch (IOException)
                {
                    // 盘满/被占用：日志写不进去也不能让守护服务停摆
                }
                catch (UnauthorizedAccessException)
                {
                }
            }
            if (_verbose)
            {
                try
                {
                    Console.Out.Write(line);
                }
                catch (IOException)
                {
                }
            }
        }

        static void RotateLocked()
        {
            try
            {
                if (File.Exists(_bak))
                {
                    File.Delete(_bak);
                }
                if (File.Exists(_cur))
                {
                    File.Move(_cur, _bak);
                }
            }
            catch (IOException)
            {
            }
            catch (UnauthorizedAccessException)
            {
            }
            _size = 0;
        }
    }
}
