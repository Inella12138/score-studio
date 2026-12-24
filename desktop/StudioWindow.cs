using System;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.IO;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

internal sealed class StudioWindow : Form {
    [System.Runtime.InteropServices.DllImport("user32.dll")]
    static extern IntPtr GetForegroundWindow();
    [System.Runtime.InteropServices.DllImport("user32.dll")]
    static extern bool ShowWindow(IntPtr handle, int command);
    readonly WebView2 view = new WebView2();
    readonly Uri home;
    readonly NowPlayingWindow mini = new NowPlayingWindow();
    readonly Timer pulse = new Timer { Interval = 140 };
    long lastFrame;
    Screen display;
    internal StudioWindow(string url, Icon icon) {
        home = new Uri(url + "&managed=1&library=1");
        Text = "简谱工坊 · Score Studio";
        Icon = icon;
        StartPosition = FormStartPosition.CenterScreen;
        MinimumSize = new Size(800, 540);
        Size = new Size(1280, 840);
        WindowState = FormWindowState.Maximized;
        BackColor = Color.FromArgb(253,253,250);
        view.DefaultBackgroundColor = BackColor;
        view.Dock = DockStyle.Fill;
        Controls.Add(view);
        pulse.Tick += delegate {
            if (Stopwatch.GetTimestamp() - lastFrame > 4L * Stopwatch.Frequency) { HideMini(); return; }
            if (WindowState == FormWindowState.Minimized && view.CoreWebView2 != null)
                view.CoreWebView2.PostWebMessageAsString("mini-pulse");
        };
        FormClosed += delegate { pulse.Dispose(); mini.Dispose(); };
        Shown += Initialize;
    }
    void HideMini() {
        pulse.Stop();
        if (!mini.IsDisposed) mini.Hide();
    }
    void ReceiveMini(object sender, CoreWebView2WebMessageReceivedEventArgs args) {
        Uri source;
        if (IsDisposed || mini.IsDisposed || !Uri.TryCreate(args.Source, UriKind.Absolute, out source)
            || source.GetLeftPart(UriPartial.Authority) != home.GetLeftPart(UriPartial.Authority)
            || (source.AbsolutePath != "/" && source.AbsolutePath != "/index.html")) return;
        try {
            string msg = args.TryGetWebMessageAsString();
            if (msg == "mini-hide") { HideMini(); return; }
            if (msg == null || msg.Length > 350000 || !msg.StartsWith("mini:", StringComparison.Ordinal)) return;
            string[] parts = msg.Split(new char[] { ':' }, 4);
            int position;
            if (parts.Length != 4 || !Int32.TryParse(parts[1], out position) || position < 0 || position > 5) return;
            if (!mini.Visible || display == null) display = Screen.FromControl(this);
            mini.Present(Convert.FromBase64String(parts[3]), display.WorkingArea, position);
            lastFrame = Stopwatch.GetTimestamp();
            pulse.Start();
            if (parts[2] == "1" && WindowState != FormWindowState.Minimized)
                ShowWindow(Handle, GetForegroundWindow() == Handle ? 6 : 7); // SW_MINIMIZE / SW_SHOWMINNOACTIVE
        } catch (Exception) { HideMini(); }
    }
    async void Initialize(object sender, EventArgs e) {
        Shown -= Initialize;
        try {
            string profile = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, ".local", "studio-profile");
            var environment = await CoreWebView2Environment.CreateAsync(null, profile);
            if (IsDisposed) return;
            await view.EnsureCoreWebView2Async(environment);
            if (IsDisposed) return;
            var core = view.CoreWebView2;
            core.Settings.AreDevToolsEnabled = false;
            core.Settings.AreHostObjectsAllowed = false;
            core.Settings.IsWebMessageEnabled = true;
            core.WebMessageReceived += ReceiveMini;
            core.ProcessFailed += delegate { HideMini(); };
            core.Settings.IsStatusBarEnabled = false;
            core.Settings.IsZoomControlEnabled = true;
            core.DocumentTitleChanged += delegate {
                if (!IsDisposed && !String.IsNullOrWhiteSpace(core.DocumentTitle)) Text = core.DocumentTitle;
            };
            core.NavigationStarting += (s, args) => {
                HideMini();
                Uri destination;
                args.Cancel = !Uri.TryCreate(args.Uri, UriKind.Absolute, out destination)
                    || destination.GetLeftPart(UriPartial.Authority) != home.GetLeftPart(UriPartial.Authority)
                    || (destination.AbsolutePath != "/" && destination.AbsolutePath != "/index.html");
            };
            core.NewWindowRequested += (s, args) => {
                args.Handled = true;
                if (args.IsUserInitiated && args.Uri == "https://git-scm.com/install/windows") {
                    try { Process.Start(new ProcessStartInfo(args.Uri) { UseShellExecute = true }); }
                    catch { MessageBox.Show(this, "请访问 https://git-scm.com/install/windows 下载 Git。"); }
                }
            };
            core.WindowCloseRequested += delegate { BeginInvoke((Action)Close); };
            core.NavigationCompleted += (s, args) => {
                if (!args.IsSuccess && !IsDisposed)
                    MessageBox.Show(this, "无法连接本地曲库，请退出托盘程序后重试。", "简谱工坊");
            };
            core.Navigate(home.AbsoluteUri);
        } catch (Exception ex) {
            if (IsDisposed) return;
            var answer = MessageBox.Show(this, "内置窗口启动失败。请检查 Microsoft Edge WebView2 运行时。\n"
                + ex.Message + "\n\n是否临时使用默认浏览器打开工作区？", "简谱工坊",
                MessageBoxButtons.YesNo, MessageBoxIcon.Warning);
            if (answer == DialogResult.Yes) {
                try { Process.Start(new ProcessStartInfo(home.AbsoluteUri.Replace("&managed=1", "")) { UseShellExecute = true }); }
                catch { MessageBox.Show(this, "无法打开浏览器，请安装 WebView2 运行时后重试。"); }
            }
            Close();
        }
    }
    internal void ShowCatalog() {
        if (WindowState == FormWindowState.Minimized) WindowState = FormWindowState.Normal;
        Activate();
        if (view.CoreWebView2 != null)
            view.CoreWebView2.ExecuteScriptAsync("if (!document.querySelector('dialog[open]')) document.getElementById('catalogTab').click()");
    }
}

// The entire surface is layered and click-through, including the progress strip.
internal sealed class NowPlayingWindow : Form {
    Bitmap frame;
    internal NowPlayingWindow() {
        FormBorderStyle = FormBorderStyle.None;
        StartPosition = FormStartPosition.Manual;
        ShowInTaskbar = false;
        TopMost = true;
        Opacity = 0.96;
        DoubleBuffered = true;
        BackColor = Color.FromArgb(25, 48, 43);
    }
    protected override bool ShowWithoutActivation { get { return true; } }
    protected override CreateParams CreateParams {
        get {
            var cp = base.CreateParams;
            // WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW | WS_EX_LAYERED | WS_EX_TRANSPARENT
            cp.ExStyle |= 0x08000000 | 0x80 | 0x80000 | 0x20;
            return cp;
        }
    }
    internal void Present(byte[] data, Rectangle area, int position) {
        if (data.Length < 33 || BitConverter.ToUInt64(data,0) != 0x0A1A0A0D474E5089UL ||
            BitConverter.ToUInt32(data,12) != 0x52444849U) return;
        int w = System.Net.IPAddress.NetworkToHostOrder(BitConverter.ToInt32(data,16));
        int h = System.Net.IPAddress.NetworkToHostOrder(BitConverter.ToInt32(data,20));
        if ((w != 360 && w != 500 && w != 680) || h < 40 || h > 230) return;
        using (var stream = new MemoryStream(data, false))
        using (var png = Image.FromStream(stream, false, true)) {
            var next = new Bitmap(png);
            if (frame != null) frame.Dispose();
            frame = next;
        }
        int x = position % 3 == 0 ? area.Left + 20 : position % 3 == 1 ? area.Left + (area.Width-w)/2 : area.Right-w-20;
        int y = position < 3 ? area.Top + 20 : area.Bottom-h-20;
        if (Width != w || Height != h) {
            using (var outline = new GraphicsPath()) {
                const int d = 26;
                outline.AddArc(0,0,d,d,180,90); outline.AddArc(w-d,0,d,d,270,90);
                outline.AddArc(w-d,h-d,d,d,0,90); outline.AddArc(0,h-d,d,d,90,90);
                outline.CloseFigure();
                Region = new Region(outline);
            }
        }
        var bounds = new Rectangle(x,y,w,h);
        if (Bounds != bounds) Bounds = bounds;
        if (!Visible) Show();
        Invalidate();
    }
    protected override void OnPaint(PaintEventArgs e) {
        if (frame != null) e.Graphics.DrawImageUnscaled(frame, 0, 0);
    }
    protected override void Dispose(bool disposing) {
        if (disposing && frame != null) { frame.Dispose(); frame = null; }
        base.Dispose(disposing);
    }
}
