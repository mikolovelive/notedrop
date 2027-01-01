// NoteDrop 桌面端 —— 主窗口 + 接收端进程托管
//
// 为什么单独一个文件：
//   NoteDropTray.cs 已经很长的，再把窗口和进程管理塞进去会变得难以维护。
//   csc 支持一次编译多个源文件，所以拆开没有任何代价。
//
// 它做的事（刻意做小）：
//   1. 托管 Node 接收端：启动 / 停止 / 报告状态（窗口关掉不停止，退出才停）
//   2. 显示最新一条内容，一键复制
//   3. 显示当前可用的配对串，一键复制
//
// 它不做什么：不碰归档格式、不做导出、不实现自己的存储 —— 那些仍由 Node 接收端负责。

using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Net;
using System.Net.NetworkInformation;
using System.Net.Sockets;
using System.Text;
using System.Threading;
using System.Windows.Forms;

namespace NoteDrop
{
    /// <summary>
    /// 极简 JSON 取值。只处理「平铺对象 + 字符串/数字」这种形状，
    /// 够读 /api/v1/latest 的返回，不需要引入任何 JSON 库。
    /// </summary>
    internal static class MiniJson
    {
        /// <summary>取字符串字段（自动反转义）。找不到返回 ""。</summary>
        public static string Str(string json, string field)
        {
            string raw = Raw(json, field);
            return raw == null ? "" : Unescape(raw);
        }

        /// <summary>取数字字段（用于 createdAt）。找不到返回 0。</summary>
        public static long Num(string json, string field)
        {
            string raw = Raw(json, field);
            long v;
            return raw != null && long.TryParse(raw, out v) ? v : 0;
        }

        public static bool Bool(string json, string field)
        {
            string raw = Raw(json, field);
            return raw != null && raw.Trim() == "true";
        }

        /// <summary>抓 "field": 后面那个值的原始文本（字符串去引号，数字原样）。</summary>
        private static string Raw(string json, string field)
        {
            if (string.IsNullOrEmpty(json)) return null;
            string needle = "\"" + field + "\"";
            int i = json.IndexOf(needle, StringComparison.Ordinal);
            if (i < 0) return null;
            i = json.IndexOf(':', i + needle.Length);
            if (i < 0) return null;
            i++;
            while (i < json.Length && char.IsWhiteSpace(json[i])) i++;
            if (i >= json.Length) return null;
            if (json[i] == '"')
            {
                int start = i + 1;
                int j = start;
                while (j < json.Length)
                {
                    if (json[j] == '\\') { j += 2; continue; }
                    if (json[j] == '"') break;
                    j++;
                }
                if (j > json.Length) return null;
                return json.Substring(start, j - start);
            }
            int k = i;
            while (k < json.Length && json[k] != ',' && json[k] != '}' && json[k] != ']') k++;
            return json.Substring(i, k - i).Trim();
        }

        /// <summary>把 JSON 字符串里的转义序列还原成真实字符。</summary>
        public static string Unescape(string s)
        {
            if (string.IsNullOrEmpty(s) || s.IndexOf('\\') < 0) return s;
            var sb = new StringBuilder(s.Length);
            for (int i = 0; i < s.Length; i++)
            {
                char c = s[i];
                if (c != '\\' || i + 1 >= s.Length) { sb.Append(c); continue; }
                char n = s[++i];
                switch (n)
                {
                    case 'n': sb.Append('\n'); break;
                    case 'r': sb.Append('\r'); break;
                    case 't': sb.Append('\t'); break;
                    case 'b': sb.Append('\b'); break;
                    case 'f': sb.Append('\f'); break;
                    case '"': sb.Append('"'); break;
                    case '\\': sb.Append('\\'); break;
                    case '/': sb.Append('/'); break;
                    case 'u':
                        if (i + 4 < s.Length)
                        {
                            int code;
                            if (int.TryParse(s.Substring(i + 1, 4), System.Globalization.NumberStyles.HexNumber,
                                    System.Globalization.CultureInfo.InvariantCulture, out code))
                            {
                                sb.Append((char)code);
                                i += 4;
                                break;
                            }
                        }
                        sb.Append("\\u");
                        break;
                    default: sb.Append(n); break;
                }
            }
            return sb.ToString();
        }
    }

    /// <summary>
    /// 托管 Node 接收端进程。
    ///
    /// 为什么要由桌面端来起：接收端以前是由终端/DSH 后台作业拉起的，那些会话一结束，
    /// 进程就被回收，手机表现为「连不上电脑端」，但网络其实完全正常。
    /// 交给这个常驻窗口程序托管之后，它的生命周期跟着窗口程序走，跟任何终端无关。
    ///
    /// 实现取舍：用 cmd /c 把 stdout 重定向到文件，而不是 RedirectStandardOutput。
    /// 管道方式在某些受限环境里会直接失败（spawn EPERM），重定向到文件在任何地方都稳。
    /// </summary>
    internal sealed class ReceiverSupervisor : IDisposable
    {
        private readonly int _port;
        private readonly string _archiveRoot;
        private readonly string _scriptsDir;
        private Process _proc;
        private readonly ManagedRelay _relay;
        private bool _wanted;
        private DateTime _lastRestart = DateTime.MinValue;
        internal ManagedRelay Relay { get { return _relay; } }

        /// <summary>stopped / starting / running / failed</summary>
        public string State = "stopped";
        public string LastError = "";

        public ReceiverSupervisor(int port, string archiveRoot, string scriptsDir)
        {
            _port = port;
            _archiveRoot = archiveRoot;
            _scriptsDir = scriptsDir;
            _relay = new ManagedRelay(archiveRoot, scriptsDir, port);
        }

        public int Port { get { return _port; } }
        public string ArchiveRoot { get { return _archiveRoot; } }

        public bool IsRunning
        {
            get
            {
                try { return _proc != null && !_proc.HasExited; }
                catch { return false; }
            }
        }

        public string CliPath
        {
            get
            {
                if (string.IsNullOrEmpty(_scriptsDir)) return "";
                return Path.GetFullPath(Path.Combine(_scriptsDir, "..", "src", "cli.mjs"));
            }
        }

        /// <summary>找 node.exe：先查 PATH，再看常见安装位置。</summary>
        public static string FindNode()
        {
            string pathVar = Environment.GetEnvironmentVariable("PATH") ?? "";
            foreach (string dir in pathVar.Split(';'))
            {
                if (dir.Trim().Length == 0) continue;
                try
                {
                    string p = Path.Combine(dir.Trim(), "node.exe");
                    if (File.Exists(p)) return p;
                }
                catch { }
            }
            string[] common = new string[]
            {
                @"C:\Program Files\nodejs\node.exe",
                @"C:\Program Files (x86)\nodejs\node.exe",
            };
            foreach (string p in common) if (File.Exists(p)) return p;
            return null;
        }

        public void Start()
        {
            _wanted = true;
            if (IsRunning) { _relay.EnsureRunning(); return; }
            _relay.Stop();
            LastError = "";
            if (PortOpen()) { State = "failed"; LastError = "端口已被其他程序占用，请先退出旧的随记接收端"; return; }

            string node = FindNode();
            if (node == null)
            {
                State = "failed";
                LastError = "找不到 node.exe —— 接收端需要 Node.js，请确认已安装并在 PATH 里";
                return;
            }
            string cli = CliPath;
            if (string.IsNullOrEmpty(cli) || !File.Exists(cli))
            {
                State = "failed";
                LastError = "找不到接收端脚本：" + (cli == "" ? "(未指定脚本目录)" : cli);
                return;
            }

            // 直接起 node，不套 cmd：这样 _proc 就是真进程，Stop() 能确实杀掉它（不依赖 taskkill）。
            // 控制台输出不再捕获 —— 接收端自己会写 notes\logs\receiver-<日期>.log，诊断信息在那里。
            var psi = new ProcessStartInfo(node);
            psi.Arguments = "\"" + cli + "\" --root \"" + _archiveRoot + "\" --port " + _port;
            psi.UseShellExecute = false;
            psi.CreateNoWindow = true;
            psi.WorkingDirectory = _scriptsDir;

            State = "starting";
            try { _proc = Process.Start(psi); }
            catch (Exception ex)
            {
                State = "failed";
                LastError = ex.GetType().Name + ": " + ex.Message;
                return;
            }

            // 等端口真的开始监听，再报「运行中」——不猜。
            for (int i = 0; i < 25; i++)
            {
                Thread.Sleep(150);
                if (PortOpen() && IsRunning) { State = "running"; _relay.EnsureRunning(); return; }
                if (IsRunning == false) break;
            }
            if (PortOpen() && IsRunning)
            {
                State = "running";
                _relay.EnsureRunning();
                return;
            }
            State = "failed";
            LastError = "接收端没能监听 " + _port + " 端口（多半是端口被占用，或脚本报错）。详见 logs\\desk-console.log";
        }

        public void Stop()
        {
            _wanted = false;
            _relay.Stop();
            Process proc = _proc;
            _proc = null;
            if (proc != null)
            {
                try
                {
                    if (!proc.HasExited)
                    {
                        // 我们直接持有着 node 进程句柄，Kill 是可靠的；
                        // taskkill 在受限环境里可能被拒绝，只作为兜底。
                        try { proc.Kill(); } catch { }
                        try { proc.WaitForExit(3000); } catch { }
                        try
                        {
                            var k = Process.Start(new ProcessStartInfo("taskkill", "/PID " + proc.Id + " /T /F")
                            {
                                UseShellExecute = false,
                                CreateNoWindow = true,
                            });
                            if (k != null) k.WaitForExit(2000);
                        }
                        catch { }
                    }
                }
                catch { }
                try { proc.Dispose(); } catch { }
            }
            State = "stopped";
            LastError = "";
        }

        /// <summary>端口是否已在监听（用来判断服务真的起来了）。</summary>
        public bool PortOpen()
        {
            try
            {
                using (var c = new TcpClient())
                {
                    IAsyncResult ar = c.BeginConnect(IPAddress.Loopback, _port, null, null);
                    bool ok = ar.AsyncWaitHandle.WaitOne(400);
                    if (!ok) return false;
                    c.EndConnect(ar);
                    return true;
                }
            }
            catch { return false; }
        }

        public void Dispose() { Stop(); }

        public void Maintain()
        {
            if (!_wanted) return;
            if (IsRunning) { _relay.EnsureRunning(); return; }
            if (DateTime.UtcNow - _lastRestart < TimeSpan.FromSeconds(10)) return;
            _lastRestart = DateTime.UtcNow;
            Start();
        }
    }

    /// <summary>一条待显示的内容（从 /api/v1/latest 拿到的扁平结果）。</summary>
    internal sealed class LatestItem
    {
        public bool Has;
        public string Id = "";
        public string Text = "";
        public string Lane = "";
        public string Source = "";
        public long CreatedAt;
        public int Images;
        public bool LocalOnly;
        public bool Pinned;
    }

    /// <summary>桌面主窗口：状态 + 樱花热力图 + 最新一条 + 置顶/复制 + 配对串。</summary>
    internal sealed class MainWindow : Form
    {
        private readonly ReceiverSupervisor _sup;
        private readonly int _port;

        private SoftPill _statusDot;
        private Label _relayStatus;
        private SoftButton _modeButton;
        private bool? _lastPrivacyMode;
        private SoftButton _toggleBtn;
        private Label _metaLabel;
        private SoftCard _bodyCard;
        private TextBox _body;
        private Label _emptyHint;
        private Panel _imagePanel;
        private PictureBox _picBox;
        private TextBox _pairBox;
        private PictureBox _qrBox;
        private Label _qrCaption;
        private SoftSelect _pairChoice;
        private readonly List<string> _pairings = new List<string>();
        private System.Windows.Forms.Timer _timer;

        private string _shownId = "";
        private bool _shownPinned;
        /// <summary>临时提示显示到这个时刻为止（期间轮询不去覆盖说明行）</summary>
        private DateTime _hintUntil = DateTime.MinValue;
        private ArchiveWindow _archiveWin;
        private SendWindow _sendWin;
        private SoftSegment _segment;
        private Panel _workPage, _connectPage;
        private SakuraHeatmap _heatmap;
        private Label _heatStat;
        private DateTime _lastHeatmapFetch = DateTime.MinValue;
        private SoftSelect _latestSource;
        private SoftButton _copyText, _copyImage, _pinBtn, _previousImage, _nextImage;
        private Label _imageCounter;
        private readonly List<string> _latestImages = new List<string>();
        private int _imageIndex, _latestEpoch;
        private bool _fetching;
        private TableLayoutPanel _contentGrid;
        private string _imageFingerprint = "";
        internal string DisplayedText {get{return _body.Text;}}
        internal int DisplayedImageCount {get{return _latestImages.Count;}}
        internal bool PreviewUsable {get{return _picBox.Visible&&_picBox.Width>=80&&_picBox.Height>=40;}}
        internal void ShowConnectionTab(){if(_segment!=null)_segment.SelectedIndex=1;}


        public MainWindow(ReceiverSupervisor sup, int port)
        {
            _sup = sup;
            Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
            _port = port;

            Text = "随记 · NoteDrop";
            Width = 760;
            Height = 720;
            MinimumSize = new Size(620, 560);
            AutoScaleMode = AutoScaleMode.Dpi;
            AutoScaleDimensions = new SizeF(96,96);
            KeyPreview = true;
            StartPosition = FormStartPosition.CenterScreen;
            Font = TypeFace.Ui(9.5f);
            BackColor = Palette.Bg;

            BuildUi();
            RefreshState();

            _timer = new System.Windows.Forms.Timer();
            _timer.Interval = 1200;
            _timer.Tick += (s, e) => RefreshState();
            _timer.Start();
        }

        private void BuildUi()
        {
            SuspendLayout();
            var root = new TableLayoutPanel { Dock=DockStyle.Fill, Padding=new Padding(16), ColumnCount=1, RowCount=3 };
            root.ColumnStyles.Add(new ColumnStyle(SizeType.Percent,100));
            root.RowStyles.Add(new RowStyle(SizeType.Absolute,128));
            root.RowStyles.Add(new RowStyle(SizeType.Percent,100));
            root.RowStyles.Add(new RowStyle(SizeType.Absolute,30));
            var header = new SoftCard { Dock=DockStyle.Fill, Padding=new Padding(16,10,16,10), Margin=new Padding(0,0,0,10) };
            var headerGrid = new TableLayoutPanel { Dock=DockStyle.Fill, ColumnCount=2, RowCount=3, BackColor=Palette.Card };
            headerGrid.ColumnStyles.Add(new ColumnStyle(SizeType.Percent,100)); headerGrid.ColumnStyles.Add(new ColumnStyle(SizeType.AutoSize));
            headerGrid.RowStyles.Add(new RowStyle(SizeType.Absolute,40)); headerGrid.RowStyles.Add(new RowStyle(SizeType.Absolute,32)); headerGrid.RowStyles.Add(new RowStyle(SizeType.Percent,100));
            headerGrid.Controls.Add(DesktopUi.Label("随记 · 桌面工作台",17,true),0,0);
            var primary = new FlowLayoutPanel { AutoSize=true, WrapContents=false, Dock=DockStyle.Fill };
            primary.Controls.Add(DesktopUi.Button("发到手机",104,(o,e)=>ShowSendWindow(),true));
            primary.Controls.Add(DesktopUi.Button("历史记录",92,(o,e)=>ShowArchiveWindow()));
            primary.Controls.Add(DesktopUi.Button("网页版",80,(o,e)=>OpenUrl("http://127.0.0.1:"+_port+"/")));
            headerGrid.Controls.Add(primary,1,0);
            _statusDot=new SoftPill { Text="正在检查…", Margin=new Padding(2,0,0,0) }; headerGrid.Controls.Add(_statusDot,0,1);
            _modeButton=DesktopUi.Button("跟随手机",188,(o,e)=>ShowSendWindow());
            _modeButton.Height=28;_modeButton.Margin=new Padding(0);headerGrid.Controls.Add(_modeButton,1,1);
            _relayStatus=new Label { Dock=DockStyle.Fill, AutoEllipsis=true, ForeColor=Palette.TextSub, Text=_sup.Relay.Summary, TextAlign=ContentAlignment.MiddleLeft };
            headerGrid.Controls.Add(_relayStatus,0,2);headerGrid.SetColumnSpan(_relayStatus,2);header.Controls.Add(headerGrid);root.Controls.Add(header,0,0);

            var bodyShell=new TableLayoutPanel { Dock=DockStyle.Fill, ColumnCount=1, RowCount=2, BackColor=Palette.Bg };
            bodyShell.ColumnStyles.Add(new ColumnStyle(SizeType.Percent,100));
            bodyShell.RowStyles.Add(new RowStyle(SizeType.Absolute,44));
            bodyShell.RowStyles.Add(new RowStyle(SizeType.Percent,100));
            var segRow=new TableLayoutPanel { Dock=DockStyle.Fill, ColumnCount=2, RowCount=1, BackColor=Palette.Bg };
            segRow.ColumnStyles.Add(new ColumnStyle(SizeType.AutoSize)); segRow.ColumnStyles.Add(new ColumnStyle(SizeType.Percent,100));
            _segment=new SoftSegment("最新内容","连接与配对") { Margin=new Padding(0,2,0,0) };
            _heatStat=new Label { Dock=DockStyle.Fill, TextAlign=ContentAlignment.MiddleRight, ForeColor=Palette.TextSub, Font=TypeFace.Ui(9f), Text="" };
            segRow.Controls.Add(_segment,0,0); segRow.Controls.Add(_heatStat,1,0);
            bodyShell.Controls.Add(segRow,0,0);

            var pageHost=new Panel { Dock=DockStyle.Fill, BackColor=Palette.Bg };
            _workPage=new Panel { Dock=DockStyle.Fill, BackColor=Palette.Bg, Padding=new Padding(0,4,0,0) };
            _connectPage=new Panel { Dock=DockStyle.Fill, BackColor=Palette.Bg, Padding=new Padding(6), AutoScroll=true, Visible=false };
            pageHost.Controls.Add(_workPage); pageHost.Controls.Add(_connectPage);
            _segment.SelectedIndexChanged+=(o,e)=> { _workPage.Visible=_segment.SelectedIndex==0; _connectPage.Visible=_segment.SelectedIndex==1; };

            var workGrid=new TableLayoutPanel { Dock=DockStyle.Fill, ColumnCount=1, RowCount=4 };
            workGrid.ColumnStyles.Add(new ColumnStyle(SizeType.Percent,100));
            workGrid.RowStyles.Add(new RowStyle(SizeType.Absolute,86));workGrid.RowStyles.Add(new RowStyle(SizeType.Absolute,24));
            workGrid.RowStyles.Add(new RowStyle(SizeType.Percent,100));workGrid.RowStyles.Add(new RowStyle(SizeType.Absolute,46));

            var topBar=new TableLayoutPanel { Dock=DockStyle.Fill, ColumnCount=2, RowCount=1, BackColor=Palette.Bg };
            topBar.ColumnStyles.Add(new ColumnStyle(SizeType.Percent,100)); topBar.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute,180));
            var viewCol=new FlowLayoutPanel { Dock=DockStyle.Fill, FlowDirection=FlowDirection.TopDown, WrapContents=false };
            var viewBar=new FlowLayoutPanel { AutoSize=true, WrapContents=false, Margin=new Padding(0,4,0,0) };
            viewBar.Controls.Add(DesktopUi.Label("查看"));
            _latestSource=new SoftSelect { Width=178, Margin=new Padding(8,2,0,0) };
            _latestSource.SetItems(new[] { "最近收到的内容", "最近发到手机的内容", "最近一条（全部）" }, 0);
            _latestSource.SelectedIndexChanged+=(o,e)=> { _latestEpoch++;_shownId=""; RefreshState(); };
            viewBar.Controls.Add(_latestSource);
            viewCol.Controls.Add(viewBar);
            var tipLbl=DesktopUi.Label("近 12 周记录热力图 · 悬浮右侧方块查看每日条数",8.5f); tipLbl.ForeColor=Palette.TextSub; tipLbl.Margin=new Padding(2,10,0,0);
            viewCol.Controls.Add(tipLbl);
            _heatmap=new SakuraHeatmap { Dock=DockStyle.Fill, Margin=new Padding(4,2,0,2) };
            topBar.Controls.Add(viewCol,0,0); topBar.Controls.Add(_heatmap,1,0);
            workGrid.Controls.Add(topBar,0,0);

            _metaLabel=new Label { Dock=DockStyle.Fill, ForeColor=Palette.TextSub, TextAlign=ContentAlignment.MiddleLeft, Text="等待手机发来内容" };workGrid.Controls.Add(_metaLabel,0,1);
            _bodyCard=new SoftCard { Dock=DockStyle.Fill, Padding=new Padding(14), Margin=new Padding(0,0,0,6) };
            _body=new TextBox { Multiline=true, ReadOnly=true, ScrollBars=ScrollBars.Vertical, Dock=DockStyle.Fill,
                BorderStyle=BorderStyle.None, BackColor=Palette.Card, ForeColor=Palette.TextMain, Font=TypeFace.Ui(11) };
            _emptyHint=new Label { Dock=DockStyle.Fill, TextAlign=ContentAlignment.MiddleCenter, BackColor=Palette.Card, ForeColor=Palette.TextSub,
                Text="这里显示当前模式下的最新内容\r\n\r\n复制文字或图片，直接粘贴到正在使用的应用。" };
            _imagePanel=new Panel { Dock=DockStyle.Bottom, Height=230, BackColor=Palette.Card, Visible=false };
            var imageBar=new TableLayoutPanel { Dock=DockStyle.Bottom, Height=40, ColumnCount=3, RowCount=1 };
            imageBar.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute,66));imageBar.ColumnStyles.Add(new ColumnStyle(SizeType.Percent,100));imageBar.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute,66));
            _previousImage=DesktopUi.Button("上一张",60,(o,e)=>ShowLatestImageAt(_imageIndex-1));
            _nextImage=DesktopUi.Button("下一张",60,(o,e)=>ShowLatestImageAt(_imageIndex+1));
            _imageCounter=new Label { Dock=DockStyle.Fill, TextAlign=ContentAlignment.MiddleCenter, ForeColor=Palette.TextSub };
            imageBar.Controls.Add(_previousImage,0,0);imageBar.Controls.Add(_imageCounter,1,0);imageBar.Controls.Add(_nextImage,2,0);
            _picBox=new PictureBox { Dock=DockStyle.Fill, SizeMode=PictureBoxSizeMode.Zoom, BackColor=Palette.Field, Cursor=Cursors.Hand };
            _picBox.MouseClick+=(o,e)=> { if(e.Button==MouseButtons.Left && _latestImages.Count>0) ImageViewerWindow.Open(_latestImages[_imageIndex]); };
            ImageClipboard.Attach(_picBox,()=> { if(_latestImages.Count>0)OpenPath(Path.GetDirectoryName(_latestImages[_imageIndex])); });
            _imagePanel.Controls.Add(_picBox);_imagePanel.Controls.Add(imageBar);
            _contentGrid=new TableLayoutPanel { Dock=DockStyle.Fill, ColumnCount=2, RowCount=1, BackColor=Palette.Card };
            _contentGrid.ColumnStyles.Add(new ColumnStyle(SizeType.Percent,100));_contentGrid.ColumnStyles.Add(new ColumnStyle(SizeType.Percent,0));
            _contentGrid.RowStyles.Add(new RowStyle(SizeType.Percent,100));_contentGrid.Controls.Add(_body,0,0);_contentGrid.Controls.Add(_imagePanel,1,0);
            _imagePanel.Dock=DockStyle.Fill;_imagePanel.Margin=new Padding(8,0,0,0);
            _bodyCard.Controls.Add(_contentGrid);_bodyCard.Controls.Add(_emptyHint);
            workGrid.Controls.Add(_bodyCard,0,2);
            var contentActions=new FlowLayoutPanel { Dock=DockStyle.Fill, WrapContents=false };
            _copyText=DesktopUi.Button("复制文字",104,(o,e)=>CopyLatestText(),true);_copyText.Enabled=false;
            _copyImage=DesktopUi.Button("复制当前图片",124,(o,e)=>CopyLatestImage());_copyImage.Enabled=false;
            _pinBtn=DesktopUi.Button("置顶",84,(o,e)=>ToggleLatestPin());_pinBtn.Enabled=false;
            contentActions.Controls.Add(_copyText);contentActions.Controls.Add(_copyImage);contentActions.Controls.Add(_pinBtn);
            contentActions.Controls.Add(DesktopUi.Button("查看历史",96,(o,e)=>ShowArchiveWindow()));workGrid.Controls.Add(contentActions,0,3);_workPage.Controls.Add(workGrid);
            var connectCard=new SoftCard { Dock=DockStyle.Top, AutoSize=true, Padding=new Padding(16), Margin=new Padding(0,4,0,0) };
            var connectSplit=new TableLayoutPanel { Dock=DockStyle.Top, AutoSize=true, ColumnCount=2, RowCount=1, BackColor=Palette.Card };
            connectSplit.ColumnStyles.Add(new ColumnStyle(SizeType.Percent,100));
            connectSplit.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute,220));
            var connectGrid=new TableLayoutPanel { Dock=DockStyle.Top, AutoSize=true, ColumnCount=1, RowCount=6, Padding=new Padding(4,4,12,4), BackColor=Palette.Card };
            connectGrid.ColumnStyles.Add(new ColumnStyle(SizeType.Percent,100));
            var intro=DesktopUi.Label("首次配对\r\n\r\n1. 打开手机「随记 → 设置 → 拍照扫码配对」，直接扫描右侧二维码。\r\n2. 可切换下拉框分别扫码保存隐私直连与通用云中转预设。\r\n3. 此后只在手机切换模式，电脑自动跟随。",10.2f,true);
            intro.MaximumSize=new Size(460,0);connectGrid.Controls.Add(intro,0,0);
            var pairRow=new TableLayoutPanel { Dock=DockStyle.Top, Height=48, ColumnCount=2, RowCount=1, BackColor=Palette.Card };
            pairRow.ColumnStyles.Add(new ColumnStyle(SizeType.Percent,100));pairRow.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute,124));
            _pairChoice=new SoftSelect { Dock=DockStyle.Fill, Margin=new Padding(4,7,8,6) };
            _pairChoice.SelectedIndexChanged+=(o,e)=> { if(_pairChoice.SelectedIndex>=0){ _pairBox.Text=_pairings[_pairChoice.SelectedIndex]; UpdatePairingQr(_pairings[_pairChoice.SelectedIndex]); } };
            _pairChoice.DropDown+=(o,e)=>RefreshPairings();
            pairRow.Controls.Add(_pairChoice,0,0);pairRow.Controls.Add(DesktopUi.Button("复制配对串",114,(o,e)=> {
                if(_pairChoice.SelectedIndex<0)return;try{Clipboard.SetText(_pairings[_pairChoice.SelectedIndex]);FlashHint("配对串已复制，到手机设置中粘贴");}catch(Exception ex){FlashHint("复制失败："+ex.Message);}
            },true),1,0);connectGrid.Controls.Add(pairRow,0,1);
            _pairBox=new TextBox { Dock=DockStyle.Top, ReadOnly=true, UseSystemPasswordChar=true, BackColor=Palette.Field, Margin=new Padding(4,4,4,8) };
            connectGrid.Controls.Add(_pairBox,0,2);
            var reveal=new SoftChipToggle("显示完整配对串") { Width=142, Margin=new Padding(4,4,4,8) };
            reveal.CheckedChanged+=(o,e)=>_pairBox.UseSystemPasswordChar=!reveal.Checked;connectGrid.Controls.Add(reveal,0,3);
            var detail=DesktopUi.Label("选择配对串不会切换电脑的实际模式。隐私内容仅走直连；云端仍用于模式通知。",9);
            detail.MaximumSize=new Size(460,0);detail.ForeColor=Palette.TextSub;connectGrid.Controls.Add(detail,0,4);
            var serviceRow=new FlowLayoutPanel { Dock=DockStyle.Top, AutoSize=true, WrapContents=true, BackColor=Palette.Card };
            _toggleBtn=DesktopUi.Button("暂停接收",104,(o,e)=>ToggleService());serviceRow.Controls.Add(_toggleBtn);
            serviceRow.Controls.Add(DesktopUi.Button("重新识别手机",126,(o,e)=>ChangeTransferMode()));
            serviceRow.Controls.Add(DesktopUi.Button("一键诊断",100,(o,e)=>OpenUrl("http://127.0.0.1:"+_port+"/pair")));
            if(TrayApp.LowIntegrity)serviceRow.Controls.Add(DesktopUi.Button("以管理员重启",144,(o,e)=>RestartElevated()));
            connectGrid.Controls.Add(serviceRow,0,5);

            var qrPanel=new Panel { Dock=DockStyle.Top, Height=236, Padding=new Padding(8,6,4,6), BackColor=Palette.Card };
            var qrFrame=new Panel { Width=198, Height=198, Left=10, Top=6, BackColor=Color.White, Padding=new Padding(3) };
            _qrBox=new PictureBox { Dock=DockStyle.Fill, SizeMode=PictureBoxSizeMode.Zoom, BackColor=Color.White };
            qrFrame.Controls.Add(_qrBox);
            _qrCaption=DesktopUi.Label("手机拍照扫码配对",8.8f);
            _qrCaption.ForeColor=Palette.TextSub;
            _qrCaption.AutoSize=false; _qrCaption.TextAlign=ContentAlignment.MiddleCenter;
            _qrCaption.SetBounds(6, 208, 206, 24);
            qrPanel.Controls.Add(qrFrame); qrPanel.Controls.Add(_qrCaption);

            connectSplit.Controls.Add(connectGrid,0,0);
            connectSplit.Controls.Add(qrPanel,1,0);
            connectCard.Controls.Add(connectSplit);_connectPage.Controls.Add(connectCard);
            bodyShell.Controls.Add(pageHost,0,1);
            root.Controls.Add(bodyShell,0,1);
            var footer=DesktopUi.Label("Ctrl+Alt+N 全局发到手机  ·  Ctrl+Alt+V 剪贴板速发  ·  Ctrl+F 查历史  ·  关闭后驻留托盘",8.5f);footer.ForeColor=Palette.TextSub;root.Controls.Add(footer,0,2);
            Controls.Add(root);RefreshPairings();
            Shown+=(o,e)=>RefreshState();
            KeyDown+=(o,e)=> { if(e.Control&&e.KeyCode==Keys.N){ShowSendWindow();e.SuppressKeyPress=true;}
                else if(e.Control&&(e.KeyCode==Keys.F||e.KeyCode==Keys.H)){ShowArchiveWindow();if(_archiveWin!=null)_archiveWin.FocusSearch();e.SuppressKeyPress=true;}
                else if(e.Control&&e.Shift&&e.KeyCode==Keys.C){CopyLatestImage();e.SuppressKeyPress=true;}
                else if(e.KeyCode==Keys.Escape){Close();e.SuppressKeyPress=true;} };
            ResumeLayout();
        }
        private void CopyLatestText() {
            if(_body.TextLength==0)return;try{Clipboard.SetText(_body.Text);FlashHint("文字已复制，可以直接粘贴");}catch(Exception ex){FlashHint("复制失败："+ex.Message);}
        }
        private void CopyLatestImage() {
            if(_picBox.Image==null)return;try{ImageClipboard.Copy(_picBox.Image);FlashHint("图片已复制，可以粘贴到聊天或编辑器");}catch(Exception ex){FlashHint("复制失败："+ex.Message);}
        }

        /// <summary>列出可用的配对串：虚拟内网（Tailscale 等）优先，其次局域网。</summary>
        private string BuildPairingLines()
        {
            string token = ReadToken();
            if (token.Length == 0) return "（读不到 config.json 里的令牌）";

            var virtualNet = new List<string>();
            var lan = new List<string>();
            try
            {
                foreach (NetworkInterface ni in NetworkInterface.GetAllNetworkInterfaces())
                {
                    if (ni.OperationalStatus != OperationalStatus.Up) continue;
                    if (ni.NetworkInterfaceType == NetworkInterfaceType.Loopback) continue;
                    foreach (UnicastIPAddressInformation info in ni.GetIPProperties().UnicastAddresses)
                    {
                        if (info.Address.AddressFamily != AddressFamily.InterNetwork) continue;
                        string ip = info.Address.ToString();
                        string[] parts = ip.Split('.');
                        if (parts.Length != 4) continue;
                        int a, b;
                        if (!int.TryParse(parts[0], out a) || !int.TryParse(parts[1], out b)) continue;

                        // 100.64/10 = CGNAT，Tailscale 就分在这个段
                        if (a == 100 && b >= 64 && b <= 127)
                        {
                            virtualNet.Add("NOTE1 http://" + ip + ":" + _port + " " + token);
                        }
                        else if (a == 192 && b == 168 || a == 10 || (a == 172 && b >= 16 && b <= 31))
                        {
                            // 跳过虚拟机网卡（VMware/WSL/Hyper-V），它们手机连不上
                            string name = ni.Name.ToLowerInvariant();
                            if (name.Contains("vmware") || name.Contains("vethernet") ||
                                name.Contains("wsl") || name.Contains("hyper-v") || name.Contains("docker")) continue;
                            lan.Add("NOTE1 http://" + ip + ":" + _port + " " + token);
                        }
                    }
                }
            }
            catch { }

            var sb = new StringBuilder();
            try
            {
                string remotePath = Path.Combine(_sup.ArchiveRoot, "state", "remote-phone.txt");
                string remote = File.Exists(remotePath) ? File.ReadAllText(remotePath).Trim() : "";
                string[] pieces = remote.Split(new[] { ' ', '\r', '\n', '\t' }, StringSplitOptions.RemoveEmptyEntries);
                Uri endpoint;
                if (pieces.Length == 3 && pieces[0] == "NOTE2" && Uri.TryCreate(pieces[1], UriKind.Absolute, out endpoint) && endpoint.Scheme == "https")
                    sb.AppendLine(string.Join(" ", pieces));
            }
            catch { }
            if (virtualNet.Count > 0)
            {
                sb.AppendLine("[出门] 虚拟内网：");
                foreach (string s in virtualNet) sb.AppendLine(s);
            }
            if (lan.Count > 0)
            {
                sb.AppendLine("[在家] 局域网：");
                foreach (string s in lan) sb.AppendLine(s);
            }
            if (sb.Length == 0) return "（没找到可用的网络地址）";
            return sb.ToString().TrimEnd();
        }

        private string ReadToken()
        {
            try
            {
                string path = Path.Combine(_sup.ArchiveRoot, "config.json");
                if (!File.Exists(path)) return "";
                return MiniJson.Str(File.ReadAllText(path, Encoding.UTF8), "token");
            }
            catch { return ""; }
        }

        private void ToggleService()
        {
            if (_sup.IsRunning || _sup.State == "running")
            {
                _sup.Stop();
            }
            else
            {
                _sup.Start();
            }
            RefreshState();
        }

        /// <summary>刷新状态与最新内容。窗口可见时才拉数据，不做无谓轮询。</summary>
        private void RefreshPairings()
        {
            if (_pairChoice == null || _pairBox == null) return;
            string selected = _pairChoice.SelectedIndex >= 0 && _pairChoice.SelectedIndex < _pairings.Count ? _pairings[_pairChoice.SelectedIndex] : "";
            _pairChoice.Items.Clear(); _pairings.Clear();
            bool privacy = _sup.Relay.PrivacyMode;
            foreach (string line in BuildPairingLines().Split(new[] {'\r','\n'},StringSplitOptions.RemoveEmptyEntries))
            {
                string value = line.Trim();
                if (!value.StartsWith("NOTE1 ") && !value.StartsWith("NOTE2 ")) continue;
                bool privatePair=value.StartsWith("NOTE1 ");
                string[] parts = value.Split(' ');
                bool tail = parts[1].Contains("//100.") || parts[1].Contains(".ts.net");
                _pairings.Add(value);
                _pairChoice.Items.Add((privatePair ? tail ? "隐私 · Tailscale · " : "隐私 · 局域网 · " : "通用 · 云中转 · ") + parts[1]);
            }
            int target = _pairings.IndexOf(selected);
            if (target < 0 && privacy) target = _pairings.FindIndex(p=>p.StartsWith("NOTE1 ")&&(p.Contains("//100.") || p.Contains(".ts.net")));
            if (target < 0) target = _pairings.FindIndex(p=>p.StartsWith(privacy?"NOTE1 ":"NOTE2 "));
            if (target < 0 && _pairings.Count > 0) target = 0;
            _pairChoice.SelectedIndex = target;
            _pairBox.Text = target >= 0
                ? _pairings[target]
                : (privacy ? "请先连接 Tailscale，再展开此列表刷新地址。" : "尚未配置公网中转配对串。");
            UpdatePairingQr(target >= 0 ? _pairings[target] : "");
        }

        private void UpdatePairingQr(string pairingText)
        {
            if (_qrBox == null) return;
            if (string.IsNullOrEmpty(pairingText))
            {
                var oldEmpty = _qrBox.Image; _qrBox.Image = null; if (oldEmpty != null) oldEmpty.Dispose();
                if (_qrCaption != null) _qrCaption.Text = "暂无可用配对串";
                return;
            }
            System.Threading.ThreadPool.QueueUserWorkItem(_ => {
                Bitmap bmp = null;
                try
                {
                    string json;
                    using (var wc = new LocalWebClient())
                    {
                        wc.Proxy = null; wc.Encoding = Encoding.UTF8;
                        json = wc.DownloadString("http://127.0.0.1:" + _port + "/api/v1/qr-matrix?text=" + Uri.EscapeDataString(pairingText));
                    }
                    var matches = System.Text.RegularExpressions.Regex.Matches(json, "\"([01]{21,65})\"");
                    if (matches.Count >= 21)
                    {
                        int n = matches.Count;
                        int margin = 4;
                        int scale = Math.Max(3, 192 / (n + margin * 2));
                        int dim = (n + margin * 2) * scale;
                        bmp = new Bitmap(dim, dim);
                        using (var g = Graphics.FromImage(bmp))
                        {
                            g.Clear(Color.White);
                            using (var brush = new SolidBrush(Color.FromArgb(61, 37, 44)))
                            {
                                for (int r = 0; r < n; r++)
                                {
                                    string row = matches[r].Groups[1].Value;
                                    for (int c = 0; c < row.Length && c < n; c++)
                                    {
                                        if (row[c] == '1') g.FillRectangle(brush, (c + margin) * scale, (r + margin) * scale, scale, scale);
                                    }
                                }
                            }
                        }
                    }
                }
                catch { }
                try
                {
                    if (!IsDisposed && IsHandleCreated)
                    {
                        BeginInvoke((Action)(() => {
                            if (IsDisposed || _qrBox == null) { if (bmp != null) bmp.Dispose(); return; }
                            var prev = _qrBox.Image;
                            _qrBox.Image = bmp;
                            if (prev != null) prev.Dispose();
                            if (_qrCaption != null) _qrCaption.Text = bmp != null ? "手机拍照扫码配对" : "点左下角「一键诊断」查看二维码";
                        }));
                    }
                    else if (bmp != null) bmp.Dispose();
                }
                catch { if (bmp != null) bmp.Dispose(); }
            });
        }

        private void ChangeTransferMode()
        {
            try {
                using (var wc = new LocalWebClient()) {
                    wc.Proxy = null; wc.Encoding = Encoding.UTF8;
                    wc.Headers[HttpRequestHeader.ContentType] = "application/json";
                    wc.UploadString("http://127.0.0.1:"+_port+"/api/v1/transfer-policy","POST","{\"mode\":\"auto\"}");
                }
                _sup.Relay.EnsureRunning(); RefreshState();
            } catch (Exception ex) { MessageBox.Show("切换失败："+ex.Message,"随记"); }
        }

        private void RefreshState()
        {
            _modeButton.Text = "发送："+(_sup.Relay.Automatic?"跟随手机":_sup.Relay.PrivacyMode?"隐私直连":"通用中转")+" ▾";
            if (_lastPrivacyMode != _sup.Relay.PrivacyMode) { _lastPrivacyMode = _sup.Relay.PrivacyMode; _latestEpoch++; _shownId=""; RefreshPairings(); }
            if (DateTime.Now >= _hintUntil)
            {
                _relayStatus.Text = TrayApp.LowIntegrity
                    ? "⚠ 受限模式 · 无托盘图标（UIPI 限制）"
                    : _sup.Relay.Summary;
                _relayStatus.ForeColor = TrayApp.LowIntegrity ? Palette.Bad : Palette.TextSub;
            }
            bool running = _sup.PortOpen();
            if (running)
            {
                _statusDot.DotColor = Palette.Ok;
                _statusDot.Text = "本机接收已就绪";
                _toggleBtn.Text = "暂停接收";
            }
            else
            {
                _statusDot.DotColor = _sup.State == "failed" ? Palette.Bad : Palette.Idle;
                _statusDot.Text = _sup.State == "failed"
                    ? "服务未运行：" + _sup.LastError
                    : "服务未运行";
                _toggleBtn.Text = "启动接收";
            }

            if (!running || !Visible || _fetching) return;
            if ((DateTime.UtcNow - _lastHeatmapFetch).TotalSeconds >= 20)
            {
                _lastHeatmapFetch = DateTime.UtcNow;
                FetchHeatmapAsync();
            }
            string source=_latestSource.SelectedIndex==0?"phone":_latestSource.SelectedIndex==1?"desktop":"";
            string mode="all";int epoch=_latestEpoch;_fetching=true;
            ThreadPool.QueueUserWorkItem(o=> {
                LatestItem item=FetchLatest(source,mode);
                try { if(IsDisposed||!IsHandleCreated)return; BeginInvoke((Action)(()=> {
                    _fetching=false;if(IsDisposed||epoch!=_latestEpoch)return;ApplyLatest(item);
                })); }catch(InvalidOperationException){}
            });
        }
        private void FetchHeatmapAsync()
        {
            ThreadPool.QueueUserWorkItem(o =>
            {
                try
                {
                    string json = DesktopUi.Get("http://127.0.0.1:" + _port + "/api/v1/heatmap?days=84");
                    int max = (int)MiniJson.Num(json, "max");
                    long total = MiniJson.Num(json, "total");
                    long today = MiniJson.Num(json, "today");
                    var dates = new List<string>();
                    var counts = new List<int>();
                    foreach (string cell in DesktopUi.Objects(json, "cells"))
                    {
                        dates.Add(MiniJson.Str(cell, "date"));
                        counts.Add((int)MiniJson.Num(cell, "count"));
                    }
                    if (IsDisposed || !IsHandleCreated) return;
                    BeginInvoke((Action)(() =>
                    {
                        if (IsDisposed) return;
                        if (_heatmap != null) _heatmap.SetData(dates.ToArray(), counts.ToArray(), max);
                        if (_heatStat != null) _heatStat.Text = "今日 " + today + " 条 · 共 " + total + " 条";
                    }));
                }
                catch { }
            });
        }
        private void ToggleLatestPin()
        {
            if (string.IsNullOrEmpty(_shownId)) return;
            bool next = !_shownPinned;
            try
            {
                DesktopUi.Post("http://127.0.0.1:" + _port + "/api/v1/messages/" + Uri.EscapeDataString(_shownId) + "/pin",
                    "{\"pinned\":" + (next ? "true" : "false") + "}");
                _shownPinned = next;
                _pinBtn.Text = _shownPinned ? "取消置顶" : "置顶";
                _bodyCard.BorderColor = _shownPinned ? Palette.Primary : Palette.CardBorder;
                _bodyCard.Invalidate();
                FlashHint(_shownPinned ? "已置顶该条内容" : "已取消置顶");
            }
            catch (Exception ex) { FlashHint("置顶失败：" + ex.Message); }
        }
        private void ApplyLatest(LatestItem item) {
            if(item==null)return;
            if(!item.Has) {
                _body.Clear();_body.Visible=false;_contentGrid.Visible=false;_emptyHint.Visible=true;_emptyHint.BringToFront();_imagePanel.Visible=false;
                _copyText.Enabled=false;_copyImage.Enabled=false;_pinBtn.Enabled=false;_pinBtn.Text="置顶";
                _bodyCard.BorderColor=Palette.CardBorder;_bodyCard.Invalidate();
                _metaLabel.Text="暂无匹配内容";_shownId="";_shownPinned=false;return;
            }
            bool changed=item.Id!=_shownId;
            if(changed||_body.Text!=item.Text.Replace("\r\n","\n").Replace("\n","\r\n"))
                _body.Text=item.Text.Replace("\r\n","\n").Replace("\n","\r\n");
            _shownId=item.Id;_shownPinned=item.Pinned;_emptyHint.Visible=false;_contentGrid.Visible=true;_body.Visible=item.Text.Length>0;
            _copyText.Enabled=item.Text.Length>0;_pinBtn.Enabled=true;_pinBtn.Text=_shownPinned?"取消置顶":"置顶";
            _bodyCard.BorderColor=_shownPinned?Palette.Primary:Palette.CardBorder;_bodyCard.Invalidate();
            string when=item.CreatedAt>0?DateTimeOffset.FromUnixTimeMilliseconds(item.CreatedAt).ToLocalTime().ToString("MM-dd HH:mm"):"";
            _metaLabel.Text=(_shownPinned?"📌 已置顶 · ":"")+(item.Source=="desktop"?"电脑发出":"手机发来")+" · "+when+" · "+(item.Lane=="note"?"随记":"速传")+(item.Images>0?" · "+item.Images+" 张图片":"")+" · "+(item.LocalOnly?"🔒 隐私":"☁️ 通用");
            if(changed){_imageFingerprint="";_imageIndex=0;}ShowLatestImage(item);
        }

        /// <summary>最新一条有图片就显示第一张；没有就收起图片区。</summary>
        private void ShowLatestImage(LatestItem item) {
            string dir=Path.Combine(_sup.ArchiveRoot,"archive",item.Id,"attachments");
            var files=new List<string>();string fingerprint="";
            try { if(Directory.Exists(dir))foreach(string path in Directory.GetFiles(dir)) {
                if("|.jpg|.jpeg|.png|.gif|.bmp|.webp|".Contains("|"+Path.GetExtension(path).ToLowerInvariant()+"|"))files.Add(path);
            } files.Sort(StringComparer.OrdinalIgnoreCase);
            foreach(string path in files){var info=new FileInfo(path);fingerprint+=path+"|"+info.Length+"|"+info.LastWriteTimeUtc.Ticks;}
            }catch {return;}
            if(fingerprint!=_imageFingerprint || (files.Count>0&&_picBox.Image==null)) {
                _imageFingerprint=fingerprint;_latestImages.Clear();_latestImages.AddRange(files);
                if(files.Count>0)ShowLatestImageAt(Math.Min(_imageIndex,files.Count-1));
                else {var old=_picBox.Image;_picBox.Image=null;if(old!=null)old.Dispose();}
            }
            _imagePanel.Visible=files.Count>0;_copyImage.Enabled=_picBox.Image!=null&&files.Count>0;
            _contentGrid.ColumnStyles[0].Width=files.Count==0?100:_body.TextLength==0?0:55;
            _contentGrid.ColumnStyles[1].Width=files.Count==0?0:_body.TextLength==0?100:45;
        }
        private void ShowLatestImageAt(int index) {
            if(_latestImages.Count==0)return;_imageIndex=Math.Max(0,Math.Min(index,_latestImages.Count-1));
            try {using(var ms=new MemoryStream(File.ReadAllBytes(_latestImages[_imageIndex])))using(var image=Image.FromStream(ms)) {
                var old=_picBox.Image;_picBox.Image=new Bitmap(image);if(old!=null)old.Dispose();
            }_copyImage.Enabled=true;_imageCounter.Text=(_imageIndex+1)+" / "+_latestImages.Count;
            }catch(Exception ex){var old=_picBox.Image;_picBox.Image=null;if(old!=null)old.Dispose();_copyImage.Enabled=false;_imageCounter.Text="预览失败："+ex.Message;}
            _previousImage.Enabled=_imageIndex>0;_nextImage.Enabled=_imageIndex<_latestImages.Count-1;
        }
        private LatestItem FetchLatest(string source,string mode) {
            try {using(var wc=new LocalWebClient()) {
                string token=ReadToken();if(token.Length>0)wc.Headers.Add("X-Note-Token",token);
                string json=wc.DownloadString("http://127.0.0.1:"+_port+"/api/v1/latest?source="+source+"&mode="+mode);
                if(!MiniJson.Bool(json,"has"))return new LatestItem();
                return new LatestItem {Has=true,Id=MiniJson.Str(json,"id"),Text=MiniJson.Str(json,"text"),Lane=MiniJson.Str(json,"lane"),Source=MiniJson.Str(json,"source"),
                    CreatedAt=MiniJson.Num(json,"createdAt"),Images=(int)MiniJson.Num(json,"images"),LocalOnly=MiniJson.Bool(json,"localOnly"),Pinned=MiniJson.Bool(json,"pinned")};
            }}catch{return null;}
        }

        /// <summary>
        /// 以管理员身份重启自己。
        /// 低完整性进程没法往中完整性的任务栏注册图标（UIPI），提权到高完整性就能注册成功。
        /// </summary>
        private void RestartElevated()
        {
            try
            {
                string exe = Application.ExecutablePath;
                string exeDir = System.IO.Path.GetDirectoryName(exe);
                string scripts = System.IO.Path.GetDirectoryName(exeDir);
                var psi = new System.Diagnostics.ProcessStartInfo(exe);
                psi.Arguments = "--port " + _port +
                                " --root \"" + _sup.ArchiveRoot + "\"" +
                                " --scripts \"" + scripts + "\"";
                psi.UseShellExecute = true;
                psi.Verb = "runas";          // 触发 UAC
                System.Diagnostics.Process.Start(psi);
                TrayLog.Write("restart-elevated: launched");
                try { _sup.Stop(); } catch { }
                Application.Exit();
            }
            catch (Exception ex)
            {
                TrayLog.Write("restart-elevated FAILED: " + ex.GetType().Name + ": " + ex.Message);
                MessageBox.Show("提权重启失败：" + ex.Message + "\r\n\r\n你也可以右键「随记」→「以管理员身份运行」。",
                    "随记 · NoteDrop", MessageBoxButtons.OK, MessageBoxIcon.Warning);
            }
        }
        /// <summary>打开归档浏览窗口（复用同一个窗口）。</summary>
        private void ShowArchiveWindow()
        {
            try
            {
                if (_archiveWin == null || _archiveWin.IsDisposed)
                    _archiveWin = ArchiveWindow.Shared(_port, _sup.ArchiveRoot);
                _archiveWin.Show();
                if(_archiveWin.WindowState==FormWindowState.Minimized)_archiveWin.WindowState=FormWindowState.Normal;
                _archiveWin.RefreshHistory();
                _archiveWin.BringToFront();
                _archiveWin.Activate();
            }
            catch (Exception ex)
            {
                TrayLog.Write("show-archive FAILED: " + ex.GetType().Name + ": " + ex.Message);
                MessageBox.Show("打不开归档窗口：" + ex.Message, "随记 · NoteDrop",
                    MessageBoxButtons.OK, MessageBoxIcon.Warning);
            }
        }

        /// <summary>打开「发回手机」窗口（复用同一个窗口）。</summary>
        private void ShowSendWindow()
        {
            try
            {
                if (_sendWin == null || _sendWin.IsDisposed)
                    _sendWin = SendWindow.Shared(_port,()=>_sup.Relay.PrivacyMode,_sup.ArchiveRoot);
                _sendWin.ShowInTaskbar=true;
                if(_sendWin.WindowState==FormWindowState.Minimized)_sendWin.WindowState=FormWindowState.Normal;
                _sendWin.Show();
                _sendWin.BringToFront();
                _sendWin.Activate();
            }
            catch (Exception ex)
            {
                TrayLog.Write("show-send FAILED: " + ex.GetType().Name + ": " + ex.Message);
                MessageBox.Show("打不开发送窗口：" + ex.Message, "随记 · NoteDrop",
                    MessageBoxButtons.OK, MessageBoxIcon.Warning);
            }
        }
        /// <summary>在说明行上闪一条临时提示（约 2.6 秒），期间轮询不去覆盖它。</summary>
        private void FlashHint(string text)
        {
            _hintUntil = DateTime.Now.AddMilliseconds(2600);
            _relayStatus.Text = "✓ " + text;
            _relayStatus.ForeColor = Palette.Accent;
        }
        /// <summary>执行一个 Shell 动作；成功返回 null，失败返回错误描述。</summary>
        private static string TryShell(Action action)
        {
            try { action(); return null; }
            catch (Exception ex) { return ex.GetType().Name + ": " + ex.Message; }
        }

        private static void OpenFailed(string kind, string target, string err)
        {
            TrayLog.Write("open-" + kind + " FAILED target=" + target + " err=" + err);
            try
            {
                MessageBox.Show(
                    "打不开" + (kind == "folder" ? "归档目录" : "浏览器") + "：\r\n" + target +
                    "\r\n\r\n原因：" + err +
                    "\r\n\r\n详情已写入 data\\logs\\tray-<日期>.log",
                    "随记 · NoteDrop", MessageBoxButtons.OK, MessageBoxIcon.Warning);
            }
            catch { }
        }

        /// <summary>
        /// 打开归档目录。依次尝试 explorer → cmd start。
        /// 以前是 catch { } 直接吞掉异常，用户只看到"点了没反应"，无从排查。
        /// </summary>
        private void OpenPath(string path)
        {
            TrayLog.Write("open-folder: " + path);
            if (TrayApp.LowIntegrity)
            {
                // 低完整性沙盒里拉起 explorer 会被策略挡掉（实测子进程 0xC0000142）。
                // 直接复制路径 + 行内提示，比每次弹模态框舒服得多。
                try { Clipboard.SetText(path); } catch { }
                FlashHint("已复制归档路径到剪贴板 · 受限模式打不开资源管理器");
                return;
            }
            if (string.IsNullOrEmpty(path)) { OpenFailed("folder", "(空路径)", "归档目录未设置"); return; }
            try { System.IO.Directory.CreateDirectory(path); } catch { }

            string err = TryShell(delegate
            {
                var psi = new ProcessStartInfo("explorer.exe", "\"" + path + "\"");
                psi.UseShellExecute = true;
                Process.Start(psi);
            });
            if (err == null) { TrayLog.Write("open-folder ok via explorer"); return; }
            TrayLog.Write("open-folder explorer failed: " + err);

            err = TryShell(delegate
            {
                var psi = new ProcessStartInfo("cmd.exe", "/c start \"\" \"" + path + "\"");
                psi.UseShellExecute = false;
                psi.CreateNoWindow = true;
                Process.Start(psi);
            });
            if (err == null) { TrayLog.Write("open-folder ok via cmd start"); return; }
            OpenFailed("folder", path, err);
        }

        /// <summary>用默认浏览器打开。ShellExecute → cmd start 兜底。</summary>
        private void OpenUrl(string url)
        {
            TrayLog.Write("open-url: " + url);
            if (TrayApp.LowIntegrity)
            {
                try { Clipboard.SetText(url); } catch { }
                FlashHint("已复制网页地址到剪贴板 · 受限模式打不开浏览器");
                return;
            }
            string err = TryShell(delegate
            {
                var psi = new ProcessStartInfo(url);
                psi.UseShellExecute = true;
                Process.Start(psi);
            });
            if (err == null) { TrayLog.Write("open-url ok via shellexecute"); return; }
            TrayLog.Write("open-url shellexecute failed: " + err);

            err = TryShell(delegate
            {
                var psi = new ProcessStartInfo("cmd.exe", "/c start \"\" \"" + url + "\"");
                psi.UseShellExecute = false;
                psi.CreateNoWindow = true;
                Process.Start(psi);
            });
            if (err == null) { TrayLog.Write("open-url ok via cmd start"); return; }
            OpenFailed("url", url, err);
        }

        /// <summary>点 X 只是收进托盘，不退出；真正退出走托盘菜单。</summary>
        internal void RestoreFromTray()
        {
            ShowInTaskbar = true;
            if (WindowState == FormWindowState.Minimized) WindowState = FormWindowState.Normal;
            Show();
            Activate();
        }

        protected override void OnFormClosing(FormClosingEventArgs e)
        {
            if (e.CloseReason == CloseReason.UserClosing)
            {
                // 登录时 Explorer 可能尚未就绪，旧的图标查询结果不能决定关窗行为。
                // 即使托盘暂不可用，也能通过桌面快捷方式唤回现有窗口。
                e.Cancel = true;
                Hide();
                ShowInTaskbar = false;
                return;
            }
            base.OnFormClosing(e);
        }

        protected override void Dispose(bool disposing)
        {
            if (disposing && _timer != null) _timer.Dispose();
            if (disposing && _picBox != null && _picBox.Image != null) { _picBox.Image.Dispose(); _picBox.Image=null; }
            base.Dispose(disposing);
        }
    }
}
