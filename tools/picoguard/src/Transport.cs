// picoguard —— 传输层：真串口 / 测试用 TCP / 测试用回环文件
//
// 设计要点：上层（GuardCore）只认 ILineTransport 三件事——打开、写一行、收到一行。
// 这样"没有板子"时可以用 TCP 或回环文件把整条状态机跑起来，真串口只在最后接线时才替换。
using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Management;
using System.Net;
using System.Net.Sockets;
using System.Text;
using System.Threading;
using System.IO.Ports;

namespace PicoGuard
{
    public interface ILineTransport : IDisposable
    {
        string Name { get; }
        void Open();
        void WriteLine(string line);
        event Action<string> LineReceived;
        event Action<string> Broken;
    }

    public abstract class TransportBase : ILineTransport
    {
        protected readonly object WriteLock = new object();
        protected volatile bool Closed;

        public event Action<string> LineReceived;
        public event Action<string> Broken;

        public abstract string Name { get; }
        public abstract void Open();
        public abstract void WriteLine(string line);
        public abstract void Dispose();

        protected void RaiseLine(string line)
        {
            Action<string> h = LineReceived;
            if (h != null)
            {
                try
                {
                    h(line);
                }
                catch (Exception ex)
                {
                    Log.Error("行回调异常：" + ex.Message);
                }
            }
        }

        protected void RaiseBroken(string reason)
        {
            Action<string> h = Broken;
            if (h != null)
            {
                try
                {
                    h(reason);
                }
                catch (Exception ex)
                {
                    Log.Error("断线回调异常：" + ex.Message);
                }
            }
        }
    }

    // 测试传输：连本机 TCP。假 Pico（fake_pico.mjs）当服务端，最贴近"插座线"的真实行为。
    public class TcpTransport : TransportBase
    {
        readonly int _port;
        TcpClient _client;
        StreamWriter _writer;
        StreamReader _reader;
        Thread _readThread;

        public TcpTransport(int port)
        {
            _port = port;
        }

        public override string Name
        {
            get { return "tcp://127.0.0.1:" + _port.ToString(CultureInfo.InvariantCulture); }
        }

        public override void Open()
        {
            TcpClient c = new TcpClient();
            IAsyncResult ar = c.BeginConnect(IPAddress.Loopback, _port, null, null);
            if (!ar.AsyncWaitHandle.WaitOne(3000, false))
            {
                try { c.Close(); }
                catch (Exception) { }
                throw new IOException("连接 " + Name + " 超时（3000ms）");
            }
            try
            {
                c.EndConnect(ar);
            }
            catch (Exception ex)
            {
                try { c.Close(); }
                catch (Exception) { }
                Exception inner = ex is AggregateException ? ((AggregateException)ex).InnerException : ex;
                throw new IOException("连接 " + Name + " 失败：" + (inner == null ? ex.Message : inner.Message));
            }

            // 发送设超时：关机瞬间要发 BYE，链路断了就快速失败，不能卡住关机流程
            c.NoDelay = true;
            c.SendTimeout = 2000;
            NetworkStream ns = c.GetStream();
            _writer = new StreamWriter(ns, new UTF8Encoding(false));
            _writer.NewLine = "\n";
            _writer.AutoFlush = true;
            _reader = new StreamReader(ns, new UTF8Encoding(false));
            _client = c;

            _readThread = new Thread(ReadLoop);
            _readThread.IsBackground = true;
            _readThread.Name = "picoguard-tcp-read";
            _readThread.Start();
        }

        void ReadLoop()
        {
            try
            {
                while (!Closed)
                {
                    string line = _reader.ReadLine();
                    if (line == null)
                    {
                        if (!Closed)
                        {
                            RaiseBroken("对端关闭连接");
                        }
                        return;
                    }
                    RaiseLine(line);
                }
            }
            catch (Exception ex)
            {
                if (!Closed)
                {
                    RaiseBroken("读取异常：" + ex.Message);
                }
            }
        }

        public override void WriteLine(string line)
        {
            lock (WriteLock)
            {
                if (Closed || _writer == null)
                {
                    throw new IOException("传输已关闭");
                }
                _writer.WriteLine(line);
            }
        }

        public override void Dispose()
        {
            Closed = true;
            try
            {
                if (_client != null)
                {
                    _client.Close();
                }
            }
            catch (Exception) { }
            _client = null;
            _writer = null;
            if (_readThread != null && _readThread.IsAlive)
            {
                _readThread.Join(1000);
            }
            _readThread = null;
        }
    }

    // 测试传输（备用）：一对回环文件。<基准>.to_pico 是电脑写、假 Pico 读；<基准>.to_guard 反过来。
    // 当沙箱/环境禁掉本地端口时用这个，行为与串口"字节流 + 换行分帧"一致。
    public class FileTransport : TransportBase
    {
        readonly string _base;
        readonly StringBuilder _buf = new StringBuilder();
        string _txPath;
        string _rxPath;
        FileStream _tx;
        StreamWriter _tw;
        Thread _readThread;
        long _rxOffset;

        public FileTransport(string basePath)
        {
            _base = basePath;
        }

        public override string Name
        {
            get { return "file:" + _base; }
        }

        public override void Open()
        {
            string dir = Path.GetDirectoryName(_base);
            if (!string.IsNullOrEmpty(dir))
            {
                Directory.CreateDirectory(dir);
            }
            _txPath = _base + ".to_pico";
            _rxPath = _base + ".to_guard";
            _tx = new FileStream(_txPath, FileMode.Append, FileAccess.Write, FileShare.ReadWrite);
            _tw = new StreamWriter(_tx, new UTF8Encoding(false));
            _tw.NewLine = "\n";
            _tw.AutoFlush = true;

            _readThread = new Thread(ReadLoop);
            _readThread.IsBackground = true;
            _readThread.Name = "picoguard-file-read";
            _readThread.Start();
        }

        void ReadLoop()
        {
            try
            {
                while (!Closed)
                {
                    if (File.Exists(_rxPath))
                    {
                        byte[] chunk = null;
                        using (FileStream fs = new FileStream(_rxPath, FileMode.Open, FileAccess.Read, FileShare.ReadWrite))
                        {
                            if (fs.Length > _rxOffset)
                            {
                                fs.Seek(_rxOffset, SeekOrigin.Begin);
                                int n = (int)(fs.Length - _rxOffset);
                                chunk = new byte[n];
                                int got = 0;
                                while (got < n)
                                {
                                    int r = fs.Read(chunk, got, n - got);
                                    if (r <= 0)
                                    {
                                        break;
                                    }
                                    got += r;
                                }
                                _rxOffset += got;
                            }
                        }
                        if (chunk != null && chunk.Length > 0)
                        {
                            lock (_buf)
                            {
                                _buf.Append(Encoding.UTF8.GetString(chunk));
                                while (true)
                                {
                                    string all = _buf.ToString();
                                    int idx = all.IndexOf('\n');
                                    if (idx < 0)
                                    {
                                        break;
                                    }
                                    string line = all.Substring(0, idx).TrimEnd('\r');
                                    _buf.Remove(0, idx + 1);
                                    RaiseLine(line);
                                }
                            }
                        }
                    }
                    Thread.Sleep(5);
                }
            }
            catch (Exception ex)
            {
                if (!Closed)
                {
                    RaiseBroken("读文件异常：" + ex.Message);
                }
            }
        }

        public override void WriteLine(string line)
        {
            lock (WriteLock)
            {
                if (Closed || _tw == null)
                {
                    throw new IOException("传输已关闭");
                }
                _tw.WriteLine(line);
            }
        }

        public override void Dispose()
        {
            Closed = true;
            try
            {
                if (_tw != null)
                {
                    _tw.Flush();
                }
            }
            catch (Exception) { }
            if (_readThread != null && _readThread.IsAlive)
            {
                _readThread.Join(1000);
            }
            _readThread = null;
            try
            {
                if (_tw != null)
                {
                    _tw.Dispose();
                }
            }
            catch (Exception) { }
            _tw = null;
            _tx = null;
        }
    }

    // 真串口。注意：这一段【没有板上验证过】——本次交付时台架上没有板子。
    // 用 DataReceived 事件累积缓冲再按 '\n' 分帧，避免 SerialPort.ReadLine 超时丢半包的老问题。
    public class SerialTransport : TransportBase
    {
        readonly string _portName;
        readonly int _baud;
        readonly StringBuilder _buf = new StringBuilder();
        SerialPort _sp;

        public SerialTransport(string portName, int baud)
        {
            _portName = portName;
            _baud = baud;
        }

        public override string Name
        {
            get { return "serial:" + _portName + "@" + _baud.ToString(CultureInfo.InvariantCulture); }
        }

        public override void Open()
        {
            SerialPort sp = new SerialPort(_portName, _baud, Parity.None, 8, StopBits.One);
            sp.ReadTimeout = 500;
            sp.WriteTimeout = 2000;
            sp.DataReceived += OnData;
            sp.Open();
            // DTR 要在 Open 之后再设：端口未打开时设置这些属性会抛 InvalidOperationException
            try
            {
                sp.DtrEnable = true;
            }
            catch (Exception ex)
            {
                Log.Debug("设置 DTR 失败（不影响心跳）：" + ex.Message);
            }
            _sp = sp;
        }

        void OnData(object sender, SerialDataReceivedEventArgs e)
        {
            try
            {
                SerialPort sp = _sp;
                if (sp == null || !sp.IsOpen)
                {
                    return;
                }
                string chunk = sp.ReadExisting();
                if (string.IsNullOrEmpty(chunk))
                {
                    return;
                }
                lock (_buf)
                {
                    _buf.Append(chunk);
                    while (true)
                    {
                        string all = _buf.ToString();
                        int idx = all.IndexOf('\n');
                        if (idx < 0)
                        {
                            break;
                        }
                        string line = all.Substring(0, idx).TrimEnd('\r');
                        _buf.Remove(0, idx + 1);
                        RaiseLine(line);
                    }
                }
            }
            catch (Exception ex)
            {
                if (!Closed)
                {
                    RaiseBroken("串口读异常：" + ex.Message);
                }
            }
        }

        public override void WriteLine(string line)
        {
            lock (WriteLock)
            {
                SerialPort sp = _sp;
                if (Closed || sp == null || !sp.IsOpen)
                {
                    throw new IOException("串口未打开");
                }
                sp.Write(line + "\n");
            }
        }

        public override void Dispose()
        {
            Closed = true;
            SerialPort sp = _sp;
            _sp = null;
            if (sp != null)
            {
                try
                {
                    sp.DataReceived -= OnData;
                    if (sp.IsOpen)
                    {
                        sp.Close();
                    }
                }
                catch (Exception) { }
                try
                {
                    sp.Dispose();
                }
                catch (Exception) { }
            }
        }
    }

    public static class Transports
    {
        public static ILineTransport Create(Options o)
        {
            switch (o.Transport)
            {
                case "tcp":
                    return new TcpTransport(o.TcpPort);
                case "file":
                    return new FileTransport(o.FileBase);
                case "serial":
                    return new SerialTransport(o.ComPort, o.Baud);
                default:
                    return new SerialTransport(FindPicoPort(), o.Baud);
            }
        }

        // 按 USB VID 2E8A（树莓派 RP2040/2350 官方 VID）挑串口
        static string FindPicoPort()
        {
            List<string> seen = new List<string>();
            try
            {
                using (ManagementObjectSearcher searcher = new ManagementObjectSearcher(
                    "SELECT DeviceID, PNPDeviceID FROM Win32_SerialPort"))
                {
                    using (ManagementObjectCollection rows = searcher.Get())
                    {
                        foreach (ManagementBaseObject row in rows)
                        {
                            string id = Convert.ToString(row["DeviceID"], CultureInfo.InvariantCulture);
                            string pnp = Convert.ToString(row["PNPDeviceID"], CultureInfo.InvariantCulture);
                            if (!string.IsNullOrEmpty(id))
                            {
                                seen.Add(id);
                            }
                            if (pnp != null && pnp.IndexOf("VID_2E8A", StringComparison.OrdinalIgnoreCase) >= 0)
                            {
                                return id;
                            }
                        }
                    }
                }
            }
            catch (Exception ex)
            {
                throw new IOException("自动查找串口失败（WMI 不可用：" + ex.Message + "），请显式指定 --com COMx");
            }
            throw new IOException("没有找到 VID 2E8A 的设备（已知串口：[" + string.Join(", ", seen.ToArray()) + "]），请插好板子或用 --com COMx 指定");
        }
    }
}
