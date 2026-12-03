// Boot.cs —— PicoPhone 单文件安装器的最小自解压引导器。
// 结构：boot.exe + 追加的 bundle.zip + 16 字节页脚（offset:Int64, length:Int64）
// 运行时：读自身尾部定位 zip → 解到 %TEMP%\PicoPhone-Setup-<rand> → 跑 setup\setup.cmd → 透传退出码。
using System;
using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Reflection;
using System.Text;

static class Boot
{
    const int FooterSize = 16;

    static int Main(string[] args)
    {
        try
        {
            string self = Assembly.GetExecutingAssembly().Location;
            if (string.IsNullOrEmpty(self)) self = Process.GetCurrentProcess().MainModule.FileName;

            long offset, length;
            using (var fs = new FileStream(self, FileMode.Open, FileAccess.Read, FileShare.ReadWrite))
            {
                if (fs.Length < FooterSize) return Fail("bundle footer missing (file too small)");
                fs.Seek(-FooterSize, SeekOrigin.End);
                var buf = new byte[FooterSize];
                ReadExactly(fs, buf, FooterSize);
                offset = BitConverter.ToInt64(buf, 0);
                length = BitConverter.ToInt64(buf, 8);
                if (offset <= 0 || length <= 0 || offset + length > fs.Length - FooterSize)
                    return Fail("bundle footer invalid");
                fs.Seek(offset, SeekOrigin.Begin);
                var baseDir = PickWritableDir(); if (baseDir == null) return Fail("no writable temp directory"); Console.WriteLine("[boot] tmp=" + baseDir); var zipPath = Path.Combine(baseDir, "PicoPhone-Setup-" + Guid.NewGuid().ToString("N").Substring(0, 8) + ".zip");
                using (var outFs = new FileStream(zipPath, FileMode.Create, FileAccess.Write, FileShare.None))
                {
                    CopyN(fs, outFs, length);
                }
                return ExtractAndRun(zipPath, args);
            }
        }
        catch (Exception ex)
        {
            return Fail(ex.ToString());
        }
    }

    static string PickWritableDir()
    {
        var candidates = new[]
        {
            Path.GetTempPath(),
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData), "PicoPhone-Setup"),
            Path.Combine(Path.GetDirectoryName(Assembly.GetExecutingAssembly().Location) ?? ".", ".pico-install-tmp"),
        };
        foreach (var c in candidates)
        {
            try
            {
                Directory.CreateDirectory(c);
                var probe = Path.Combine(c, ".w" + Guid.NewGuid().ToString("N"));
                File.WriteAllText(probe, "x");
                File.Delete(probe);
                return c;
            }
            catch { }
        }
        return null;
    }
    static int ExtractAndRun(string zipPath, string[] args)
    {
        string root = Path.Combine(PickWritableDir() ?? Path.GetTempPath(), "PicoPhone-Setup-" + Guid.NewGuid().ToString("N").Substring(0, 8));
        Directory.CreateDirectory(root);
        Console.WriteLine("[boot] extracting to " + root);
        ZipFile.ExtractToDirectory(zipPath, root);
        try { File.Delete(zipPath); } catch { }

        string cmd = Path.Combine(root, "setup", "setup.cmd");
        if (!File.Exists(cmd)) return Fail("setup\\setup.cmd not found in bundle");

        var sb = new StringBuilder("/c \"\"" + cmd + "\"");
        foreach (var a in args) sb.Append(' ').Append(a);
        sb.Append('"');
        var psi = new ProcessStartInfo("cmd.exe", sb.ToString())
        {
            UseShellExecute = false,
            WorkingDirectory = root,
        };
        Console.WriteLine("[boot] running " + cmd);
        var p = Process.Start(psi);
        p.WaitForExit();
        return p.ExitCode;
    }

    static void ReadExactly(Stream s, byte[] buf, int n)
    {
        int off = 0;
        while (off < n)
        {
            int r = s.Read(buf, off, n - off);
            if (r <= 0) throw new EndOfStreamException();
            off += r;
        }
    }

    static void CopyN(Stream src, Stream dst, long n)
    {
        var buf = new byte[1 << 20];
        long left = n;
        while (left > 0)
        {
            int want = (int)Math.Min(buf.Length, left);
            int r = src.Read(buf, 0, want);
            if (r <= 0) throw new EndOfStreamException();
            dst.Write(buf, 0, r);
            left -= r;
        }
    }

    static int Fail(string msg)
    {
        Console.Error.WriteLine("[boot] XX " + msg);
        Console.WriteLine("[boot] press Enter to close");
        try { Console.ReadLine(); } catch { }
        return 1;
    }
}
