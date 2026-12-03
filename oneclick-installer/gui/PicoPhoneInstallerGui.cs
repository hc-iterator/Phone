// PicoPhoneInstallerGui.cs —— PicoPhone 超级安装器的图形界面（WinForms，csc 直接编译，无 .NET SDK 依赖）
// 能力：勾选要装的载荷 → 并行安装（每人一条进度条）→ 装的过程中还能继续勾选加入队列。
// 安全：--selftest 只做 sha256 校验、不写任何系统目录，方便在开发机上验收。
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Security.Cryptography;
using System.Security.Principal;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;

namespace PicoPhoneInstaller
{
    sealed class Payload
    {
        public string Id = "", Title = "", File = "", Sha256 = "", InstallType = "", Target = "", PathEntry = "", VerifyFile = "";
        public long Bytes;
        public List<string> Args = new List<string>();
        public Dictionary<string, string> Env = new Dictionary<string, string>();
        public override string ToString() { return Id; }
    }

    static class Manifest
    {
        public static List<Payload> Load(string root)
        {
            var lockPath = Path.Combine(root, "payloads", "manifest.lock.json");
            if (!File.Exists(lockPath)) throw new FileNotFoundException("找不到 " + lockPath);
            var json = File.ReadAllText(lockPath, Encoding.UTF8).TrimStart('\uFEFF');
            var ser = new JavaScriptSerializer { MaxJsonLength = int.MaxValue };
            var doc = ser.Deserialize<Dictionary<string, object>>(json);
            var list = new List<Payload>();
            var arr = doc["payloads"] as System.Collections.ArrayList;
            if (arr == null) return list;
            foreach (object item in arr)
            {
                var p = item as Dictionary<string, object>;
                if (p == null) continue;
                var pl = new Payload
                {
                    Id = Str(p, "id"), Title = Str(p, "title"), File = Str(p, "file"),
                    Sha256 = Str(p, "sha256"), Bytes = Long(p, "bytes"),
                };
                var ins = p.ContainsKey("install") ? p["install"] as Dictionary<string, object> : null;
                if (ins != null)
                {
                    pl.InstallType = Str(ins, "type");
                    pl.Target = Str(ins, "target");
                    pl.PathEntry = Str(ins, "pathEntry");
                    var a = ins.ContainsKey("args") ? ins["args"] as System.Collections.ArrayList : null;
                    if (a != null) foreach (object x in a) pl.Args.Add(Convert.ToString(x));
                    var env = ins.ContainsKey("env") ? ins["env"] as Dictionary<string, object> : null;
                    if (env != null) foreach (var kv in env) pl.Env[kv.Key] = Convert.ToString(kv.Value);
                }
                var ver = p.ContainsKey("verify") ? p["verify"] as Dictionary<string, object> : null;
                if (ver != null) pl.VerifyFile = Str(ver, "file");
                list.Add(pl);
            }            return list;
        }
        static string Str(Dictionary<string, object> d, string k) { return d.ContainsKey(k) && d[k] != null ? Convert.ToString(d[k]) : ""; }
        static long Long(Dictionary<string, object> d, string k) { long v; return d.ContainsKey(k) && long.TryParse(Convert.ToString(d[k]), out v) ? v : 0; }
    }

    sealed class ItemRow : Panel
    {
        public Payload P;
        public CheckBox Check;
        public Label Title;
        public Label Status;
        public ProgressBar Bar;
        public bool Busy;

        public ItemRow(Payload p, int width)
        {
            P = p;
            Width = width; Height = 52; Margin = new Padding(4, 2, 4, 2); BorderStyle = BorderStyle.FixedSingle;
            Check = new CheckBox { Left = 8, Top = 16, Width = 18 };
            Title = new Label { Left = 32, Top = 6, Width = width - 300, Height = 18, Text = p.Title, Font = new Font("Microsoft YaHei UI", 9F, FontStyle.Bold) };
            var size = new Label { Left = 32, Top = 26, Width = 160, Height = 16, Text = Human(p.Bytes) + "   " + p.InstallType, ForeColor = Color.Gray, Font = new Font("Microsoft YaHei UI", 8F) };
            Bar = new ProgressBar { Left = width - 300, Top = 20, Width = 180, Height = 16, Minimum = 0, Maximum = 1000 };
            Status = new Label { Left = width - 110, Top = 20, Width = 104, Height = 16, Text = "待安装", ForeColor = Color.DimGray, Font = new Font("Microsoft YaHei UI", 8F) };
            Controls.AddRange(new Control[] { Check, Title, size, Bar, Status });
        }
        public static string Human(long b)
        {
            if (b >= 1L << 30) return (b / 1073741824.0).ToString("0.00") + " GB";
            if (b >= 1L << 20) return (b / 1048576.0).ToString("0.0") + " MB";
            return (b / 1024.0).ToString("0.0") + " KB";
        }
        public void SetStatus(string s, Color? c = null) { if (Status.Text != s) Status.Text = s; if (c.HasValue) Status.ForeColor = c.Value; }
        public void SetPercent(double f)
        {
            int v = (int)Math.Max(0, Math.Min(1000, f * 1000));
            if (Bar.Value != v) Bar.Value = v;
        }
        public void Marquee(bool on) { Bar.Style = on ? ProgressBarStyle.Marquee : ProgressBarStyle.Continuous; Bar.MarqueeAnimationSpeed = on ? 30 : 0; }
    }

    sealed class MainForm : Form
    {
        readonly string root;
        List<Payload> payloads = new List<Payload>();
        readonly List<ItemRow> rows = new List<ItemRow>();
        FlowLayoutPanel list;
        TextBox log;
        ProgressBar overall;
        Label summary;
        NumericUpDown concurrency;
        Button btnStart, btnCheck, btnAll, btnNone, btnRefresh;
        CancellationTokenSource cts;
        int running, total;

        public MainForm(string root)
        {
            this.root = root;
            Text = "PicoPhone 超级安装器（离线）";
            Width = 980; Height = 700; StartPosition = FormStartPosition.CenterScreen;
            Font = new Font("Microsoft YaHei UI", 9F);
            BackColor = Color.FromArgb(248, 249, 251);

            var top = new Panel { Dock = DockStyle.Top, Height = 52, BackColor = Color.White };
            btnRefresh = Btn("刷新", 10, 12, 66); btnRefresh.Click += (s, e) => Reload();
            btnAll = Btn("全选", 82, 12, 66); btnAll.Click += (s, e) => Tick(true);
            btnNone = Btn("清空", 154, 12, 66); btnNone.Click += (s, e) => Tick(false);
            btnCheck = Btn("仅校验", 226, 12, 88); btnCheck.BackColor = Color.FromArgb(240, 243, 247); btnCheck.Click += (s, e) => StartRun(true);
            btnStart = Btn("开始安装", 320, 12, 110); btnStart.BackColor = Color.FromArgb(0, 120, 212); btnStart.ForeColor = Color.White; btnStart.Click += (s, e) => StartRun(false);
            var lbl = new Label { Left = 444, Top = 18, Width = 60, Text = "并发数", ForeColor = Color.DimGray };
            concurrency = new NumericUpDown { Left = 506, Top = 15, Width = 48, Minimum = 1, Maximum = 8, Value = 3 };
            summary = new Label { Left = 566, Top = 18, Width = 380, Text = "", ForeColor = Color.DimGray };
            top.Controls.AddRange(new Control[] { btnRefresh, btnAll, btnNone, btnCheck, btnStart, lbl, concurrency, summary });

            list = new FlowLayoutPanel { Dock = DockStyle.Fill, AutoScroll = true, FlowDirection = FlowDirection.TopDown, WrapContents = false, Padding = new Padding(6) };
            log = new TextBox { Dock = DockStyle.Bottom, Height = 120, Multiline = true, ReadOnly = true, ScrollBars = ScrollBars.Vertical, Font = new Font("Consolas", 8.5F), BackColor = Color.FromArgb(30, 32, 36), ForeColor = Color.FromArgb(200, 205, 210) };
            overall = new ProgressBar { Dock = DockStyle.Bottom, Height = 8, Maximum = 1000 };

            Controls.Add(list); Controls.Add(log); Controls.Add(overall); Controls.Add(top);
            Load += (s, e) => Reload();
        }

        Button Btn(string t, int x, int y, int w) { return new Button { Text = t, Left = x, Top = y, Width = w, Height = 28, FlatStyle = FlatStyle.Flat }; }

        void Log(string m)
        {
            if (log.IsDisposed) return;
            var line = DateTime.Now.ToString("HH:mm:ss") + "  " + m + Environment.NewLine;
            if (log.InvokeRequired) { log.BeginInvoke(new Action(() => log.AppendText(line))); return; }
            log.AppendText(line);
        }

        // 无窗口冒烟：只构造控件并加载清单，不显示窗口（用于自动化验证）
        public int SmokeTest()
        {
            Reload();
            int n = this.rows.Count;
            string line = "SMOKE " + (n == this.payloads.Count ? "OK" : "FAIL") + " rows=" + n + " payloads=" + this.payloads.Count;
            Console.WriteLine(line);
            try { File.WriteAllText(Path.Combine(this.root, "out", "gui-smoke.txt"), line + Environment.NewLine, Encoding.UTF8); } catch { }
            return n == this.payloads.Count ? 0 : 1;
        }

        void Reload()
        {
            try { payloads = Manifest.Load(root); }
            catch (Exception ex) { MessageBox.Show(this, ex.Message, "读取清单失败"); return; }
            list.SuspendLayout();
            list.Controls.Clear(); rows.Clear();
            foreach (var p in payloads)
            {
                var r = new ItemRow(p, list.ClientSize.Width - 24);
                rows.Add(r); list.Controls.Add(r);
            }
            list.ResumeLayout();
            summary.Text = payloads.Count + " 个载荷，共 " + ItemRow.Human(payloads.Sum(p => p.Bytes));
            Log("清单载入：" + payloads.Count + " 个载荷");
        }

        void Tick(bool on) { foreach (var r in rows) if (!r.Busy) r.Check.Checked = on; }

        void StartRun(bool checkOnly)
        {
            var sel = rows.Where(r => r.Check.Checked && !r.Busy).ToList();
            if (sel.Count == 0) { MessageBox.Show(this, "先勾选要处理的载荷（可勾多个）。", "没有选中项"); return; }
            if (!checkOnly && !IsAdmin())
            {
                var r = MessageBox.Show(this, "安装需要管理员权限。现在以管理员身份重启界面吗？\n（勾选会保留）", "需要提权", MessageBoxButtons.YesNo, MessageBoxIcon.Question);
                if (r == DialogResult.Yes) RelaunchElevated();
                return;
            }
            if (cts == null) cts = new CancellationTokenSource();
            total += sel.Count;
            var sem = new SemaphoreSlim((int)concurrency.Value);
            foreach (var row in sel)
            {
                row.Busy = true; row.Check.Enabled = false;
                row.SetStatus(checkOnly ? "校验中…" : "排队中", Color.SteelBlue);
                var captured = row;
                Task.Run(async () =>
                {
                    await sem.WaitAsync();
                    try
                    {
                        Interlocked.Increment(ref running);
                        UpdateSummary();
                        await ProcessOne(captured, checkOnly);
                    }
                    catch (Exception ex) { UI(() => { captured.Marquee(false); captured.SetStatus("失败", Color.Firebrick); }); Log(captured.P.Id + " 失败：" + ex.Message); }
                    finally
                    {
                        Interlocked.Decrement(ref running);
                        sem.Release();
                        UI(() => { captured.Busy = false; captured.Check.Enabled = true; });
                        UpdateSummary();
                    }
                });
            }
            Log((checkOnly ? "仅校验" : "开始安装") + "：" + sel.Count + " 项，并发 " + concurrency.Value);
        }

        void UpdateSummary()
        {
            UI(() => summary.Text = "进行中 " + running + " 项 / 本次提交 " + total + " 项");
        }

        void UI(Action a) { if (IsDisposed) return; if (InvokeRequired) BeginInvoke(a); else a(); }

        async Task ProcessOne(ItemRow row, bool checkOnly)
        {
            var p = row.P;
            var file = Path.Combine(root, p.File);
            UI(() => { row.Marquee(false); row.SetPercent(0); row.SetStatus(checkOnly ? "校验中…" : "校验中…"); });

            // 1) sha256
            var ok = await Task.Run(() => VerifySha(file, p.Sha256, f => UI(() => row.SetPercent(f * 0.4))));
            if (!ok) { UI(() => row.SetStatus("校验失败", Color.Firebrick)); Log(p.Id + " 哈希不符，已阻止安装"); return; }
            if (checkOnly) { UI(() => { row.SetPercent(1.0); row.SetStatus("校验通过", Color.ForestGreen); }); Log(p.Id + " 校验通过"); return; }

            // 2) 安装
            UI(() => row.SetStatus("安装中…", Color.SteelBlue));
            switch (p.InstallType)
            {
                case "msi":
                    await RunProc("msiexec.exe", "\"/i\" \"" + file + "\" /qn /norestart " + string.Join(" ", p.Args), 0.4, row);
                    break;
                case "exe":
                    await RunProc(file, "/quiet " + string.Join(" ", p.Args), 0.4, row);
                    break;
                case "copy-file":
                    await CopyFile(file, Expand(p.Target), row);
                    break;
                case "zip-to":
                    await ExtractZip(file, Expand(p.Target), row);
                    break;
                default:
                    throw new InvalidOperationException("未知安装类型: " + p.InstallType);
            }
            if (!string.IsNullOrEmpty(p.PathEntry)) AddMachinePath(Expand(p.PathEntry));
            foreach (var kv in p.Env) SetMachineEnv(kv.Key, Expand(kv.Value));

            // 3) 验证
            if (!string.IsNullOrEmpty(p.VerifyFile))
            {
                var vp = Expand(p.VerifyFile);
                if (!File.Exists(vp)) throw new FileNotFoundException("验证失败，缺少 " + vp);
            }
            UI(() => { row.SetPercent(1.0); row.Marquee(false); row.SetStatus("完成", Color.ForestGreen); });
            Log(p.Id + " 安装完成");
        }

        string Expand(string s)
        {
            if (string.IsNullOrEmpty(s)) return s;
            s = s.Replace("%ProgramFiles%", Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles));
            s = s.Replace("%USERPROFILE%", Environment.GetFolderPath(Environment.SpecialFolder.UserProfile));
            var dsh = Environment.GetEnvironmentVariable("DSH_HOME");
            if (string.IsNullOrEmpty(dsh)) dsh = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), ".dsh");
            s = s.Replace("%DSH_HOME%", dsh);
            return Environment.ExpandEnvironmentVariables(s);
        }

        async Task CopyFile(string src, string targetDir, ItemRow row)
        {
            Directory.CreateDirectory(targetDir);
            var dst = Path.Combine(targetDir, Path.GetFileName(src));
            await Task.Run(() =>
            {
                using (var i = File.OpenRead(src))
                using (var o = File.Create(dst))
                {
                    var buf = new byte[1 << 20]; long done = 0; int n;
                    while ((n = i.Read(buf, 0, buf.Length)) > 0)
                    {
                        o.Write(buf, 0, n); done += n;
                        var f = 0.4 + 0.6 * (double)done / Math.Max(1, i.Length);
                        UI(() => row.SetPercent(f));
                    }
                }
            });
        }

        async Task ExtractZip(string zipPath, string targetDir, ItemRow row)
        {
            Directory.CreateDirectory(targetDir);
            await Task.Run(() =>
            {
                using (var zip = ZipFile.OpenRead(zipPath))
                {
                    long totalBytes = 0; foreach (var e in zip.Entries) totalBytes += e.Length;
                    long done = 0;
                    foreach (var e in zip.Entries)
                    {
                        var dest = Path.Combine(targetDir, e.FullName.Replace('/', Path.DirectorySeparatorChar));
                        if (string.IsNullOrEmpty(e.Name)) { Directory.CreateDirectory(dest); continue; }
                        Directory.CreateDirectory(Path.GetDirectoryName(dest));
                        if (e.Length == 0) { using (var o = File.Create(dest)) { } continue; }
                        using (var i = e.Open()) using (var o = File.Create(dest))
                        {
                            var buf = new byte[1 << 20]; int n;
                            while ((n = i.Read(buf, 0, buf.Length)) > 0)
                            {
                                o.Write(buf, 0, n); done += n;
                                if (totalBytes > 0)
                                {
                                    var f = 0.4 + 0.6 * (double)done / totalBytes;
                                    UI(() => row.SetPercent(f));
                                }
                            }
                        }
                    }
                }
            });
        }

        async Task RunProc(string exe, string args, double baseFrac, ItemRow row)
        {
            UI(() => row.Marquee(true));
            var psi = new ProcessStartInfo(exe, args) { UseShellExecute = false, CreateNoWindow = true };
            var p = Process.Start(psi);
            await Task.Run(() => p.WaitForExit());
            UI(() => row.Marquee(false));
            if (p.ExitCode != 0 && p.ExitCode != 3010) throw new Exception(exe + " 退出码 " + p.ExitCode);
            UI(() => row.SetPercent(1.0));
        }

        static bool VerifySha(string file, string expected, Action<double> progress)
        {
            if (!File.Exists(file)) return false;
            using (var fs = File.OpenRead(file))
            using (var sha = SHA256.Create())
            {
                var buf = new byte[1 << 20]; long done = 0; int n;
                while ((n = fs.Read(buf, 0, buf.Length)) > 0)
                {
                    sha.TransformBlock(buf, 0, n, null, 0); done += n;
                    if (progress != null) progress((double)done / Math.Max(1, fs.Length));
                }
                sha.TransformFinalBlock(new byte[0], 0, 0);
                var hex = BitConverter.ToString(sha.Hash).Replace("-", "").ToLowerInvariant();
                return hex == (expected ?? "").ToLowerInvariant();
            }
        }

        static void AddMachinePath(string dir)
        {
            var cur = Environment.GetEnvironmentVariable("Path", EnvironmentVariableTarget.Machine) ?? "";
            if (cur.Split(';').Any(x => string.Equals(x.Trim(), dir, StringComparison.OrdinalIgnoreCase))) return;
            Environment.SetEnvironmentVariable("Path", cur.TrimEnd(';') + ";" + dir, EnvironmentVariableTarget.Machine);
        }
        static void SetMachineEnv(string k, string v) { Environment.SetEnvironmentVariable(k, v, EnvironmentVariableTarget.Machine); }

        static bool IsAdmin()
        {
            using (var id = WindowsIdentity.GetCurrent())
                return new WindowsPrincipal(id).IsInRole(WindowsBuiltInRole.Administrator);
        }

        void RelaunchElevated()
        {
            try
            {
                var psi = new ProcessStartInfo(Application.ExecutablePath, "--elevated") { UseShellExecute = true, Verb = "runas" };
                Process.Start(psi);
                Close();
            }
            catch (Exception ex) { MessageBox.Show(this, "提权失败：" + ex.Message); }
        }

        // ---------- 无界面自检：仅校验哈希 ----------
        public static int SelfTest(string root)
        {
            var sb = new StringBuilder();
            Action<string> W = delegate (string s) { sb.AppendLine(s); Console.WriteLine(s); };
            var list = Manifest.Load(root);
            W("payloads=" + list.Count);
            int bad = 0;
            foreach (var p in list)
            {
                var f = Path.Combine(root, p.File);
                var ok = VerifySha(f, p.Sha256, null);
                W((ok ? "OK   " : "FAIL ") + p.Id.PadRight(14) + p.Bytes.ToString().PadLeft(12) + "  " + p.InstallType);
                if (!ok) bad++;
            }
            W(bad == 0 ? "SELFTEST-OK" : ("SELFTEST-FAIL " + bad));
            try { File.WriteAllText(Path.Combine(root, "out", "gui-selftest.txt"), sb.ToString(), Encoding.UTF8); } catch { }
            return bad == 0 ? 0 : 1;
        }
    }

    static class Program
    {
        [STAThread]
        static int Main(string[] args)
        {
            string root = AppDomain.CurrentDomain.BaseDirectory;
            for (int i = 0; i < args.Length; i++)
                if (args[i] == "--root" && i + 1 < args.Length) root = args[i + 1];
            if (args.Any(a => a == "--selftest")) return MainForm.SelfTest(root);
            if (args.Any(a => a == "--smoke"))
            {
                Application.EnableVisualStyles();
                using (var f = new MainForm(root)) { return f.SmokeTest(); }
            }

            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            Application.Run(new MainForm(root));
            return 0;
        }
    }
}
