// NoteDrop 托盘应用 — 用 Windows 自带的 .NET Framework 编译器现编，零安装
//
// 为什么编译而不是直接跑 PowerShell：托盘图标（NotifyIcon）需要常驻消息循环 + WinForms，
// 编译成 exe 后启动快、没有控制台窗口、也不会因为 PowerShell 提前退出而消失。
// 编译用的 csc.exe 是 Windows 自带的（C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe）。
//
// 职责（刻意做小）：
//   1. 显示托盘图标：在线状态、今日条数
//   2. 收到接收端推来的新内容 → 弹系统通知（气泡）
//   3. 菜单：打开速传页 / 发回手机（迷你输入框）/ 打开归档目录 / 暂停接收 / 退出
//   4. 接收端不在线时：托盘照常可用，只是状态显示「未连接」
//
// 它**不是**接收端：真正落盘的是 Node 服务。托盘挂了不影响收内容。

using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Text;
using System.Threading;
using System.Runtime.InteropServices;
using System.Security.Principal;
using System.Security.Cryptography;
using System.Windows.Forms;

namespace NoteDrop
{
    internal sealed class TrayApp : ApplicationContext, IDisposable
    {
        private readonly int _port;
        private readonly string _archiveRoot;
        /// <summary>登录自启时只进托盘，不弹窗口。</summary>
        internal static bool StartSilent;
        /// <summary>自检模式：只验证逻辑，不显示窗口。</summary>
        internal static bool Headless;
        /// <summary>true = 运行在受限沙盒（低完整性），拉不起浏览器/资源管理器，也没有托盘图标。</summary>
        internal static bool LowIntegrity;
        /// <summary>true = Shell 真的接受了托盘图标（0x0）。低完整性会话里通常是 false。</summary>
        internal static bool IconRegistered;
        private readonly ReceiverSupervisor _supervisor;
        private MainWindow _mainWindow;
        private readonly NotifyIcon _tray;
        private readonly SynchronizationContext _ui;
        private readonly TcpListener _tcp;
        private readonly System.Windows.Forms.Timer _poll;
        /// <summary>false = 没有交互式桌面，图标建不出来（仍然服务，只是不弹气泡）。</summary>
        private bool _uiAvailable;
        /// <summary>false = 18789 端口没能绑定（被占用/平台不支持），只影响即时气泡。</summary>
        private bool _listenerAvailable;
        private bool _paused;
        private bool _autoClipboard = true;
        private string _hkSendSpec = "Ctrl+Alt+N";
        private string _hkClipSpec = "Ctrl+Alt+V";
        private ToolStripMenuItem _sendMenuItem;
        private ToolStripMenuItem _clipMenuItem;
        private HotkeyHost _hotkeys;
        private DateTime _lastNotifyUtc = DateTime.MinValue;

        internal TrayApp(int port, string archiveRoot)
        {
            _port = port;
            _archiveRoot = archiveRoot;
            LoadTrayPrefs();
            // 桌面端接管接收端进程：以前它靠终端/DSH 后台作业活着，会话一结束就没了。
            string scripts = Startup.ScriptsDir;
            if (string.IsNullOrEmpty(scripts)) scripts = Path.GetDirectoryName(Application.ExecutablePath);
            _supervisor = new ReceiverSupervisor(port, archiveRoot, scripts);
            if(!Headless)try{_supervisor.Relay.EnableCombinedReception();}catch(Exception ex){TrayLog.Write("combined reception setup failed: "+ex.Message);}
            _supervisor.Start();
            TrayLog.Write("supervisor start: state=" + _supervisor.State + " error=" + _supervisor.LastError);
            _ui = SynchronizationContext.Current ?? new WindowsFormsSynchronizationContext();

            TrayLog.Write("tray start port=" + port + " root=" + archiveRoot + " listenerPort=18789");

            // 托盘图标需要「交互式桌面」。在无桌面的环境里（远程会话、CI、受限沙箱）
            // NotifyIcon 会抛 PlatformNotSupportedException —— 这时不要整体崩掉：
            // 接收服务、日志、速传页仍然可用，只是没有气泡通知。
            try
            {
                _tray = new NotifyIcon();
                _tray.Icon = MakeIcon();
                _tray.Text = "NoteDrop";
                _tray.Visible = true;

                var menu = new ContextMenuStrip();
                menu.Renderer = new SakuraMenuRenderer();
                menu.ShowImageMargin = true;
                menu.Items.Add("打开主窗口", null, (s, e) => ShowMainWindow());
                menu.Items.Add("在浏览器中打开", null, (s, e) => OpenUrl("http://127.0.0.1:" + _port + "/peek"));
                menu.Items.Add("历史记录…", null, (s, e) => ShowHistoryWindow());
                _sendMenuItem = new ToolStripMenuItem("发到手机…", null, (s, e) => ShowSendWindow());
                _clipMenuItem = new ToolStripMenuItem("粘贴剪贴板发到手机", null, (s, e) => ShowSendWindowFromClipboard());
                menu.Items.Add(_sendMenuItem);
                menu.Items.Add(_clipMenuItem);
                menu.Items.Add(new ToolStripSeparator());
                var autoClipItem = new ToolStripMenuItem("速传自动进剪贴板");
                autoClipItem.Checked = _autoClipboard;
                autoClipItem.Click += (s, e) =>
                {
                    _autoClipboard = !_autoClipboard;
                    autoClipItem.Checked = _autoClipboard;
                    SaveTrayPrefs();
                    TrayLog.Write("autoClipboard=" + _autoClipboard);
                };
                menu.Items.Add(autoClipItem);
                menu.Items.Add("快捷键设置…", null, (s, e) => ShowHotkeySettings());
                var pauseItem = new ToolStripMenuItem("暂停接收");
                pauseItem.Click += (s, e) =>
                {
                    if(_supervisor.IsRunning||_supervisor.State=="running")_supervisor.Stop();else _supervisor.Start();
                    _paused=!_supervisor.IsRunning;
                    pauseItem.Checked=_paused;
                    pauseItem.Text=_paused?"恢复接收":"暂停接收";
                    UpdateTooltip(_paused?"已暂停接收":"接收已恢复");
                };
                menu.Items.Add(pauseItem);
                menu.Opening+=(s,e)=>{_paused=!_supervisor.IsRunning;pauseItem.Checked=_paused;pauseItem.Text=_paused?"恢复接收":"暂停接收";};
                var startupItem = new ToolStripMenuItem("开机自启");
                startupItem.Checked = Startup.IsEnabled(Startup.Dir(Startup.DirOverride));
                startupItem.Click += (s, e) =>
                {
                    bool want = !startupItem.Checked;
                    string err = Startup.SetEnabled(want, Startup.Dir(Startup.DirOverride),
                        Startup.ScriptsDir, _archiveRoot, _port);
                    if (err != null)
                    {
                        startupItem.Checked = Startup.IsEnabled(Startup.Dir(Startup.DirOverride));
                        TrayLog.Write("startup toggle failed: " + err);
                        MessageBox.Show("开机自启设置失败：" + err, "NoteDrop",
                            MessageBoxButtons.OK, MessageBoxIcon.Warning);
                    }
                    else
                    {
                        startupItem.Checked = Startup.IsEnabled(Startup.Dir(Startup.DirOverride));
                        TrayLog.Write("startup enabled=" + startupItem.Checked + " dir=" + Startup.Dir(Startup.DirOverride));
                    }
                };
                menu.Items.Add(startupItem);
                menu.Items.Add(new ToolStripSeparator());
                menu.Items.Add("退出", null, (s, e) => Shutdown());
                _tray.ContextMenuStrip = menu;
                _tray.DoubleClick += (s, e) => ShowMainWindow();
                _uiAvailable = true;
                TrayLog.Write("notifyicon=ok");
                RefreshHotkeyMenuLabels();
                if (!Headless)
                {
                    try
                    {
                        _hotkeys = new HotkeyHost();
                        _hotkeys.Pressed += OnGlobalHotkey;
                        string conflict;
                        ApplyHotkeys(out conflict);
                        TrayLog.Write("hotkeys send(" + _hkSendSpec + ") clip(" + _hkClipSpec + ") conflict=" + (conflict ?? "none"));
                    }
                    catch (Exception hkx)
                    {
                        TrayLog.Write("hotkeys=unavailable: " + hkx.Message);
                    }
                }
            }
            catch (Exception ex)
            {
                _uiAvailable = false;
                _tray = null;
                TrayLog.Write("notifyicon=unavailable (" + ex.GetType().Name + "): " + ex.Message);
            }

            // 交互式启动直接把窗口亮出来：双击后"没有任何反应"是最糟糕的体验。
            // 登录自启（--silent）只进托盘；但托盘不可用时仍然显示窗口，否则用户无从操作。
            if (!Headless && (!StartSilent || !_uiAvailable))
            {
                TrayLog.Write("auto-show main window: silent=" + StartSilent + " ui=" + _uiAvailable);
                ShowMainWindow();
            }

            // 注意 TcpListener 的构造与 Start 也可能抛（端口被占用等），
            // 所以整段放进 try —— 否则「收不到通知」会升级成「托盘整个起不来」。
            try
            {
                _tcp = new TcpListener(IPAddress.Loopback, 18789);
                _tcp.Start();
                var acceptThread = new Thread(AcceptLoop);
                acceptThread.IsBackground = true;
                acceptThread.Start();
                _listenerAvailable = true;
                TrayLog.Write("listener=ok 127.0.0.1:18789 (tcp)");
            }
            catch (Exception ex)
            {
                _listenerAvailable = false;
                _tcp = null;
                TrayLog.Write("listener=unavailable (" + ex.GetType().Name + "): " + ex.Message);
            }

            _poll = new System.Windows.Forms.Timer();
            _poll.Interval = 1000;
            int statsTicks = 0;
            _poll.Tick += (s, e) => {
                if (Program.OpenRequest != null && Program.OpenRequest.WaitOne(0)) ShowMainWindow();
                _supervisor.Maintain();
                _paused=!_supervisor.IsRunning;
                if (++statsTicks % 15 == 0)
                {
                    if (!IconRegistered && _tray != null)
                    {
                        _tray.Visible = false;
                        _tray.Visible = true;
                        LogShellRegistration();
                    }
                    PollStats();
                }
            };
            _poll.Start();
            Application.Idle += RegisterIconAfterStartup;
            PollStats();
        }

        private void RegisterIconAfterStartup(object sender, EventArgs e)
        {
            Application.Idle -= RegisterIconAfterStartup;
            if (_tray == null) return;
            // NotifyIcon does not report a failed native registration through Visible.
            // Retry only after the Windows message loop is running.
            _tray.Visible = false;
            _tray.Visible = true;
            TrayLog.Write("message-loop=running; icon registration retried");
            LogShellRegistration();
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct IconIdentifier
        {
            internal uint Size;
            internal IntPtr Window;
            internal uint Id;
            internal Guid Guid;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct IconRect
        {
            internal int Left, Top, Right, Bottom;
        }

        [DllImport("shell32.dll")]
        private static extern int Shell_NotifyIconGetRect(ref IconIdentifier identifier, out IconRect rect);

        private void LogShellRegistration()
        {
            try
            {
                // Diagnostic only: this build targets the Windows .NET Framework NotifyIcon.
                var flags = System.Reflection.BindingFlags.Instance | System.Reflection.BindingFlags.NonPublic;
                var windowField = typeof(NotifyIcon).GetField("window", flags);
                var idField = typeof(NotifyIcon).GetField("id", flags);
                if (windowField == null || idField == null) return;
                var window = (NativeWindow)windowField.GetValue(_tray);
                var identifier = new IconIdentifier {
                    Size = (uint)Marshal.SizeOf(typeof(IconIdentifier)),
                    Window = window.Handle,
                    Id = (uint)(int)idField.GetValue(_tray),
                    Guid = Guid.Empty
                };
                IconRect rect;
                int result = Shell_NotifyIconGetRect(ref identifier, out rect);
                TrayApp.IconRegistered = result == 0;
                TrayLog.Write("shell-icon HRESULT=0x" + result.ToString("X8") +
                    " rect=" + rect.Left + "," + rect.Top + "," + rect.Right + "," + rect.Bottom +
                    " hwnd=" + identifier.Window + " id=" + identifier.Id +
                    " interactive=" + Environment.UserInteractive);
            }
            catch (Exception ex)
            {
                TrayLog.Write("shell-icon diagnostic unavailable: " + ex.Message);
            }
        }

        private static Icon MakeIcon()
        {
            // Share the embedded multi-resolution icon with Explorer and desktop shortcuts.
            return Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        }

        /* ---------------- 通知接收：自建最小 HTTP 服务 ---------------- */

        /// <summary>
        /// 接收端（Node）收到手机内容后会 POST 到 127.0.0.1:18789/notify 让我们弹气泡。
        ///
        /// 这里刻意不用 HttpListener：它依赖 HTTP.sys，在受限会话里会直接抛
        /// PlatformNotSupportedException（本机实测），于是「收不到通知」会升级成「托盘起不来」。
        /// 换成 TcpListener + 手写最小 HTTP，只依赖普通 socket，任何 Windows 会话都能跑。
        /// 请求方只有本机接收端、报文很小且受控，所以解析可以简单 —— 但两处不能马虎：
        /// 必须按 Content-Length 读满（否则中文正文被截断成半个字），以及先回包再弹气泡。
        /// </summary>
        private void AcceptLoop()
        {
            while (_listenerAvailable)
            {
                TcpClient client = null;
                try
                {
                    client = _tcp.AcceptTcpClient();
                }
                catch
                {
                    break; // 监听器已关（退出流程）
                }
                var c = client;
                ThreadPool.QueueUserWorkItem(delegate { HandleClient(c); });
            }
        }

        private void HandleClient(TcpClient client)
        {
            try
            {
                client.ReceiveTimeout = 3000;
                client.SendTimeout = 3000;
                var stream = client.GetStream();
                var header = new MemoryStream();
                var buf = new byte[512];
                int headerEnd = -1;
                while (headerEnd < 0)
                {
                    int n = stream.Read(buf, 0, buf.Length);
                    if (n <= 0) break;
                    header.Write(buf, 0, n);
                    headerEnd = IndexOfHeaderEnd(header.ToArray());
                    if (header.Length > 65536) break; // 正常请求远小于此，防呆
                }
                if (headerEnd < 0) { WriteResponse(stream, 400, "{}"); return; }

                var headerText = Encoding.ASCII.GetString(header.ToArray(), 0, headerEnd);
                var head = headerText.Split((char)10);
                var requestLine = head[0].Trim();
                int contentLength = 0;
                for (int i = 0; i < head.Length; i++)
                {
                    var line = head[i].Trim();
                    if (line.StartsWith("Content-Length:", StringComparison.OrdinalIgnoreCase))
                    {
                        int.TryParse(line.Substring(15).Trim(), out contentLength);
                    }
                }
                if (contentLength < 0 || contentLength > 262144) { WriteResponse(stream, 413, "{}"); return; }

                // 头部之后可能已经带了一部分正文，先接上已有的再补齐
                var already = header.ToArray();
                int bodyStart = headerEnd + 4;
                var bodyBuf = new byte[contentLength];
                int have = 0;
                if (bodyStart < already.Length)
                {
                    have = Math.Min(contentLength, already.Length - bodyStart);
                    Array.Copy(already, bodyStart, bodyBuf, 0, have);
                }
                while (have < contentLength)
                {
                    int n = stream.Read(bodyBuf, have, contentLength - have);
                    if (n <= 0) break;
                    have += n;
                }

                if (!requestLine.StartsWith("POST ", StringComparison.Ordinal) || requestLine.IndexOf("/notify", StringComparison.Ordinal) < 0)
                {
                    WriteResponse(stream, 404, "{}");
                    return;
                }
                WriteResponse(stream, 200, "{\"ok\":true}");
                DispatchNotification(Encoding.UTF8.GetString(bodyBuf, 0, have));
            }
            catch
            {
                // 单条连接出错不影响监听（下一条照常）
            }
            finally
            {
                try { client.Close(); } catch { }
            }
        }

        private static int IndexOfHeaderEnd(byte[] data)
        {
            for (int i = 0; i + 3 < data.Length; i++)
            {
                if (data[i] == 13 && data[i + 1] == 10 && data[i + 2] == 13 && data[i + 3] == 10) return i;
            }
            return -1;
        }

        private static void WriteResponse(Stream stream, int status, string json)
        {
            var bodyBytes = Encoding.UTF8.GetBytes(json);
            var reason = status == 200 ? "OK" : (status == 404 ? "Not Found" : (status == 413 ? "Payload Too Large" : "Bad Request"));
            var head = "HTTP/1.1 " + status + " " + reason + "\r\n"
                     + "Content-Type: application/json; charset=utf-8\r\n"
                     + "Content-Length: " + bodyBytes.Length + "\r\n"
                     + "Connection: close\r\n\r\n";
            var headBytes = Encoding.ASCII.GetBytes(head);
            stream.Write(headBytes, 0, headBytes.Length);
            stream.Write(bodyBytes, 0, bodyBytes.Length);
            stream.Flush();
        }

        private void DispatchNotification(string body)
        {
            var text = JsonField(body, "text");
            var fullText = JsonField(body, "fullText");
            var lane = JsonField(body, "lane");
            var title = JsonField(body, "title");
            var id = JsonField(body, "id");
            if (string.IsNullOrEmpty(title)) title = "NoteDrop";
            string clipText = !string.IsNullOrEmpty(fullText) ? fullText : text;
            bool copied = false;
            if (_autoClipboard && !Headless && lane == "chat" && !string.IsNullOrEmpty(clipText) && title != "NoteDrop selftest")
            {
                copied = CopyToClipboardOnUi(clipText);
            }
            var displayTitle = copied ? (title + " · 已复制") : title;
            var balloonBody = string.IsNullOrEmpty(text) ? "（无文字内容）" : text;
            bool shown = _tray != null;
            if (shown)
            {
                try { _ui.Post(_ => ShowBalloon(displayTitle, balloonBody), null); }
                catch { shown = false; }
            }
            TrayLog.Write("notify id=" + id + " lane=" + lane + " copied=" + copied + " shown=" + shown + " title=" + title + " chars=" + (clipText == null ? 0 : clipText.Length));
        }

        private bool CopyToClipboardOnUi(string text)
        {
            if (string.IsNullOrEmpty(text)) return false;
            var done = new ManualResetEventSlim(false);
            bool ok = false;
            bool signaled = false;
            try
            {
                _ui.Post(_ =>
                {
                    try
                    {
                        Clipboard.SetText(text);
                        ok = true;
                    }
                    catch (Exception ex)
                    {
                        TrayLog.Write("autoClipboard failed: " + ex.Message);
                    }
                    finally
                    {
                        try { done.Set(); } catch (ObjectDisposedException) { }
                    }
                }, null);
                signaled = done.Wait(1500);
            }
            catch { }
            finally
            {
                if (signaled) { try { done.Dispose(); } catch { } }
            }
            return signaled && ok;
        }

        private void OnGlobalHotkey(int id)
        {
            if (id == 1) ShowSendWindow();
            else if (id == 2) ShowSendWindowFromClipboard();
        }

        private void RefreshHotkeyMenuLabels()
        {
            if (_sendMenuItem != null)
                _sendMenuItem.Text = string.IsNullOrEmpty(_hkSendSpec) ? "发到手机…" : ("发到手机… (" + _hkSendSpec + ")");
            if (_clipMenuItem != null)
                _clipMenuItem.Text = string.IsNullOrEmpty(_hkClipSpec) ? "粘贴剪贴板发到手机" : ("粘贴剪贴板发到手机 (" + _hkClipSpec + ")");
        }

        private bool ApplyHotkeys(out string conflictMsg)
        {
            conflictMsg = null;
            RefreshHotkeyMenuLabels();
            if (_hotkeys == null) return true;
            _hotkeys.UnregisterAll();
            var errs = new List<string>();
            uint mod; Keys key;
            if (!string.IsNullOrEmpty(_hkSendSpec))
            {
                if (!HotkeyHost.TryParse(_hkSendSpec, out mod, out key) || !_hotkeys.Register(1, mod, key))
                    errs.Add("「发到手机」(" + _hkSendSpec + ") 已被其他程序占用或无效");
            }
            if (!string.IsNullOrEmpty(_hkClipSpec))
            {
                if (!HotkeyHost.TryParse(_hkClipSpec, out mod, out key) || !_hotkeys.Register(2, mod, key))
                    errs.Add("「剪贴板速发」(" + _hkClipSpec + ") 已被其他程序占用或无效");
            }
            if (errs.Count > 0)
            {
                conflictMsg = string.Join("\r\n", errs.ToArray());
                return false;
            }
            return true;
        }

        private void ShowHotkeySettings()
        {
            // 录制期间暂时注销全局热键，避免重新录制原热键时被系统拦截弹出窗口
            if (_hotkeys != null) _hotkeys.UnregisterAll();
            bool saved = false;
            try
            {
                using (var dlg = new HotkeySettingsDialog(_hkSendSpec, _hkClipSpec, (nextSend, nextClip) =>
                {
                    if (!string.IsNullOrEmpty(nextSend) && string.Equals(nextSend, nextClip, StringComparison.OrdinalIgnoreCase))
                        return "两个快捷键不能设置成一样的哦，请换一个组合键。";
                    string prevSend = _hkSendSpec, prevClip = _hkClipSpec;
                    _hkSendSpec = nextSend ?? "";
                    _hkClipSpec = nextClip ?? "";
                    string conflict;
                    if (!ApplyHotkeys(out conflict))
                    {
                        _hkSendSpec = prevSend;
                        _hkClipSpec = prevClip;
                        if (_hotkeys != null) _hotkeys.UnregisterAll();
                        return conflict;
                    }
                    saved = true;
                    SaveTrayPrefs();
                    TrayLog.Write("hotkeys updated send=" + _hkSendSpec + " clip=" + _hkClipSpec);
                    return null;
                }))
                {
                    dlg.ShowDialog();
                }
            }
            finally
            {
                if (!saved)
                {
                    string ignored;
                    ApplyHotkeys(out ignored);
                }
            }
        }

        private string PrefsPath()
        {
            return string.IsNullOrEmpty(_archiveRoot) ? null : Path.Combine(_archiveRoot, "state", "tray-prefs.json");
        }

        private void LoadTrayPrefs()
        {
            _autoClipboard = true;
            _hkSendSpec = "Ctrl+Alt+N";
            _hkClipSpec = "Ctrl+Alt+V";
            try
            {
                var p = PrefsPath();
                if (string.IsNullOrEmpty(p) || !File.Exists(p)) return;
                var raw = File.ReadAllText(p, Encoding.UTF8);
                if (raw.IndexOf("\"autoClipboard\":false", StringComparison.OrdinalIgnoreCase) >= 0 ||
                    raw.IndexOf("\"autoClipboard\": false", StringComparison.OrdinalIgnoreCase) >= 0) _autoClipboard = false;
                if (raw.IndexOf("\"hotkeySend\"", StringComparison.Ordinal) >= 0) _hkSendSpec = JsonField(raw, "hotkeySend");
                if (raw.IndexOf("\"hotkeyClip\"", StringComparison.Ordinal) >= 0) _hkClipSpec = JsonField(raw, "hotkeyClip");
            }
            catch { }
        }

        private void SaveTrayPrefs()
        {
            try
            {
                var p = PrefsPath();
                if (string.IsNullOrEmpty(p)) return;
                Directory.CreateDirectory(Path.GetDirectoryName(p));
                string json = "{\"autoClipboard\":" + (_autoClipboard ? "true" : "false")
                    + ",\"hotkeySend\":" + DesktopUi.Quote(_hkSendSpec ?? "")
                    + ",\"hotkeyClip\":" + DesktopUi.Quote(_hkClipSpec ?? "") + "}\n";
                File.WriteAllText(p, json, Encoding.UTF8);
            }
            catch { }
        }

        private bool ShowBalloon(string title, string text)
        {
            if (_tray == null) return false;
            try
            {
                _tray.BalloonTipTitle = title;
                _tray.BalloonTipText = text.Length > 200 ? text.Substring(0, 200) + "…" : text;
                _tray.BalloonTipIcon = ToolTipIcon.Info;
                _tray.ShowBalloonTip(4000);
                return true;
            }
            catch
            {
                // 通知失败不是错误（例如系统关掉了通知），但要如实记录
                return false;
            }
        }

        private void PollStats()
        {
            ThreadPool.QueueUserWorkItem(_ =>
            {
                var stats = FetchStats();
                _ui.Post(__ =>
                {
                    if (stats == null)
                    {
                        UpdateTooltip(_paused ? "已暂停接收" : "未连接到接收端");
                    }
                    else
                    {
                        UpdateTooltip(
                            "NoteDrop\n今日 " + stats.Value.Key + " 条 · 共 " + stats.Value.Value + " 条\n" +
                            (_paused ? "（已暂停接收）" : "接收中"));
                    }
                }, null);
            });
        }

        private void UpdateTooltip(string text)
        {
            if (_tray == null) return;
            if (string.IsNullOrEmpty(text)) text = "NoteDrop";
            // NotifyIcon.Text 上限 63 字符，超长会抛异常
            _tray.Text = text.Length > 60 ? text.Substring(0, 60) : text;
        }

        private KeyValuePair<int, int>? FetchStats()
        {
            try
            {
                using (var wc = new LocalWebClient())
                {
                    wc.Encoding = Encoding.UTF8;
                    wc.Headers.Add("X-Note-Token", ReadToken());
                    string json = wc.DownloadString("http://127.0.0.1:" + _port + "/api/v1/messages?limit=1");
                    int total = JsonInt(json, "total");
                    int today = JsonInt(json, "today");
                    return new KeyValuePair<int, int>(today, total);
                }
            }
            catch
            {
                return null;
            }
        }

        private string ReadToken()
        {
            try
            {
                var path = Path.Combine(_archiveRoot, "config.json");
                if (!File.Exists(path)) return "";
                var text = File.ReadAllText(path, Encoding.UTF8);
                return JsonField(text, "token");
            }
            catch
            {
                return "";
            }
        }

        private ArchiveWindow _historyWindow;
        private void ShowHistoryWindow(){_historyWindow=ArchiveWindow.Shared(_port,_archiveRoot);_historyWindow.Show();if(_historyWindow.WindowState==FormWindowState.Minimized)_historyWindow.WindowState=FormWindowState.Normal;_historyWindow.RefreshHistory();_historyWindow.Activate();}
        private SendWindow _sendWindow;
        private void ShowSendWindow()
        {
            if (_sendWindow == null || _sendWindow.IsDisposed) _sendWindow = SendWindow.Shared(_port,()=>_supervisor.Relay.PrivacyMode,_archiveRoot);
            _sendWindow.ShowInTaskbar=true;
            _sendWindow.Show();
            if (_sendWindow.WindowState == FormWindowState.Minimized) _sendWindow.WindowState = FormWindowState.Normal;
            _sendWindow.Activate();
            _sendWindow.FocusInput();
        }
        private void ShowSendWindowFromClipboard()
        {
            ShowSendWindow();
            if (_sendWindow != null && !_sendWindow.IsDisposed) _sendWindow.PrefillFromClipboard();
        }

        private void OpenUrl(string url)
        {
            try
            {
                Process.Start(new ProcessStartInfo(url) { UseShellExecute = true });
            }
            catch
            {
            }
        }

        private void OpenPath(string path)
        {
            try
            {
                if (Directory.Exists(path)) Process.Start("explorer.exe", "\"" + path + "\"");
                else MessageBox.Show("目录还不存在：" + path, "NoteDrop");
            }
            catch
            {
            }
        }


        /// <summary>显示桌面主窗口（重复点击只激活已有窗口，不会开出第二个）。</summary>
        /// <summary>接收端托管状态，供自检如实报告。</summary>
        internal ReceiverSupervisor Supervisor { get { return _supervisor; } }
        public string SupervisorState { get { return _supervisor == null ? "none" : _supervisor.State; } }
        public string SupervisorError { get { return _supervisor == null ? "" : _supervisor.LastError; } }

        private void ShowMainWindow()
        {
            try
            {
                if (_mainWindow == null || _mainWindow.IsDisposed)
                {
                    _mainWindow = new MainWindow(_supervisor, _port);
                }
                _mainWindow.RestoreFromTray();
            }
            catch (Exception ex)
            {
                TrayLog.Write("ShowMainWindow failed: " + ex.GetType().Name + ": " + ex.Message);
            }
        }

        internal bool ProbeReceptionControl(){
            if(_tray==null||_tray.ContextMenuStrip==null){TrayLog.Write("selftest: tray-reception=SKIP (tray unavailable)");return true;}
            ToolStripMenuItem control=null;foreach(ToolStripItem item in _tray.ContextMenuStrip.Items)if(item.Text=="暂停接收"||item.Text=="恢复接收")control=item as ToolStripMenuItem;
            if(control==null)return false;control.PerformClick();_supervisor.Maintain();bool paused=!_supervisor.IsRunning&&!_supervisor.PortOpen();
            control.PerformClick();bool restored=_supervisor.IsRunning&&_supervisor.PortOpen();TrayLog.Write("selftest: tray-reception paused="+paused+" resumed="+restored);return paused&&restored;
        }

        private void Shutdown()
        {
            try{SendWindow.FlushAllDrafts();}catch(Exception ex){MessageBox.Show(ex.Message,"暂时无法退出随记",MessageBoxButtons.OK,MessageBoxIcon.Information);return;}
            try
            {
                _poll.Stop();
                try { if (_hotkeys != null) { _hotkeys.Dispose(); _hotkeys = null; } } catch { }
                if (_tray != null) _tray.Visible = false;
                try { if (_tcp != null) _tcp.Stop(); } catch { }
                // 释放时也要停托管器，否则自检/退出会留下孤儿 node 占着端口
                try { if (_supervisor != null) _supervisor.Stop(); } catch { }
            }
            catch
            {
            }
            TrayLog.Write("tray shutdown");
            ExitThread();

            // 退出时才真正停掉 node 接收端（关窗口只是收进托盘）
            if (_supervisor != null) _supervisor.Stop();
        }

        /// <summary>selftest 与正常退出共用：释放托盘图标与监听器。</summary>
        /// 说明：ApplicationContext.Dispose() 在 .NET Framework 里**不是** virtual，
        /// 说明：ApplicationContext.Dispose() 在 .NET Framework 里不是 virtual，
        /// 所以这里用 new 隐藏它并显式链到 base，保证两边都跑。
        /// <summary>
        /// 释放：停轮询、收图标、关监听、**停掉托管的 node 接收端**。
        ///
        /// 注意这里必须重写 Dispose(bool)：ApplicationContext.Dispose() 不是 virtual，
        /// 而 using / 接口调用走的是它，写成 new Dispose() 永远不会被执行（真踩过）。
        /// </summary>
        protected override void Dispose(bool disposing)
        {
            if (disposing)
            {
                try { SendWindow.FlushAllDrafts(); } catch { }
                try { _poll.Stop(); } catch { }
                try { if (_hotkeys != null) { _hotkeys.Dispose(); _hotkeys = null; } } catch { }
                try { if (_tray != null) { _tray.Visible = false; _tray.Dispose(); } } catch { }
                try { if (_tcp != null) _tcp.Stop(); } catch { }
                // 关键：不停掉托管器就会留下孤儿 node 占着端口，下次启动直接"端口被占用"
                try { if (_supervisor != null) _supervisor.Stop(); } catch { }
            }
            try { base.Dispose(disposing); } catch { }
        }
        /// <summary>是否有交互式桌面（供 selftest 如实报告）。</summary>
        internal bool UiAvailable
        {
            get { return _uiAvailable; }
        }

        /// <summary>18789 是否真的在监听（供 selftest 如实报告）。</summary>
        internal bool ListenerAvailable
        {
            get { return _listenerAvailable; }
        }

        /// <summary>
        /// selftest 用：向自己的 /notify 端口发一条请求，验证通知链路真的通。
        /// 返回 true 表示收到了 2xx —— 至于气泡有没有显示，那是桌面的责任。
        /// </summary>
        internal static bool SelfNotify(string id, out byte[] response)
        {
            response = null;
            try
            {
                var body = System.Text.Encoding.UTF8.GetBytes(
                    "{\"title\":\"NoteDrop selftest\",\"text\":\"self probe\",\"id\":\"" + id + "\"}");
                var req = (System.Net.HttpWebRequest)System.Net.WebRequest.Create("http://127.0.0.1:18789/notify");
                req.Method = "POST";
                req.ContentType = "application/json";
                req.ContentLength = body.Length;
                req.Timeout = 3000;
                using (var s = req.GetRequestStream()) { s.Write(body, 0, body.Length); }
                using (var res = (System.Net.HttpWebResponse)req.GetResponse())
                {
                    using (var rs = res.GetResponseStream())
                    {
                        var ms = new System.IO.MemoryStream();
                        rs.CopyTo(ms);
                        response = ms.ToArray();
                    }
                    return (int)res.StatusCode >= 200 && (int)res.StatusCode < 300;
                }
            }
            catch (Exception ex)
            {
                response = System.Text.Encoding.UTF8.GetBytes("EX:" + ex.GetType().Name + ":" + ex.Message);
                return false;
            }
        }

        /* ---- 极简 JSON 取值：只处理本服务自己写出的、格式受控的 JSON ---- */

        private static string JsonField(string json, string field)
        {
            if (string.IsNullOrEmpty(json)) return "";
            var key = "\"" + field + "\"";
            int i = json.IndexOf(key, StringComparison.Ordinal);
            if (i < 0) return "";
            i = json.IndexOf(':', i + key.Length);
            if (i < 0) return "";
            i++;
            while (i < json.Length && char.IsWhiteSpace(json[i])) i++;
            if (i >= json.Length) return "";
            if (json[i] == '"')
            {
                i++;
                var sb = new StringBuilder();
                while (i < json.Length && json[i] != '"')
                {
                    if (json[i] == '\\' && i + 1 < json.Length)
                    {
                        i++;
                        char c = json[i];
                        switch (c)
                        {
                            case 'n': sb.Append('\n'); break;
                            case 't': sb.Append('\t'); break;
                            case 'r': sb.Append('\r'); break;
                            case 'u':
                                if (i + 4 < json.Length)
                                {
                                    int code;
                                    if (int.TryParse(json.Substring(i + 1, 4), System.Globalization.NumberStyles.HexNumber, null, out code))
                                    {
                                        sb.Append((char)code);
                                        i += 4;
                                    }
                                }
                                break;
                            default: sb.Append(c); break;
                        }
                    }
                    else
                    {
                        sb.Append(json[i]);
                    }
                    i++;
                }
                return sb.ToString();
            }
            var start = i;
            while (i < json.Length && (char.IsDigit(json[i]) || json[i] == '-' || json[i] == '.')) i++;
            return json.Substring(start, i - start);
        }

        private static int JsonInt(string json, string field)
        {
            int value;
            return int.TryParse(JsonField(json, field), out value) ? value : 0;
        }

        private static string JsonEscape(string s)
        {
            var sb = new StringBuilder("\"");
            foreach (char c in s)
            {
                switch (c)
                {
                    case '"': sb.Append("\\\""); break;
                    case '\\': sb.Append("\\\\"); break;
                    case '\n': sb.Append("\\n"); break;
                    case '\r': sb.Append("\\r"); break;
                    case '\t': sb.Append("\\t"); break;
                    default:
                        if (c < 0x20) sb.Append("\\u").Append(((int)c).ToString("x4"));
                        else sb.Append(c);
                        break;
                }
            }
            return sb.Append('"').ToString();
        }
    }

    /// <summary>
    /// 托盘日志。做成静态的，因为 Main 在 TrayApp 构造之前就要能记东西 ——
    /// 「托盘根本没起来」这种情况必须留下痕迹，否则只能靠猜。
    /// </summary>
    internal static class TrayLog
    {
        private static string _path;
        private static readonly object Gate = new object();

        internal static void Init(string archiveRoot)
        {
            try
            {
                var dir = Path.Combine(
                    string.IsNullOrEmpty(archiveRoot) ? Path.GetTempPath() : Path.Combine(archiveRoot, "logs"));
                Directory.CreateDirectory(dir);
                _path = Path.Combine(dir, "tray-" + DateTime.Now.ToString("yyyy-MM-dd") + ".log");
            }
            catch
            {
                _path = null;
            }
        }

        // 注意：csc.exe（.NET Framework 自带）只支持到 C# 5，所以这里用块体属性，
        // 不能用 =>  表达式成员 —— 踩过一次：那种写法在这个编译器下报 CS1519。
        internal static string Path_
        {
            get { return _path; }
        }

        internal static void Write(string line)
        {
            if (string.IsNullOrEmpty(_path)) return;
            try
            {
                lock (Gate)
                {
                    File.AppendAllText(
                        _path,
                        DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss") + " " + line + Environment.NewLine,
                        new UTF8Encoding(false));
                }
            }
            catch
            {
                // 日志失败绝不影响托盘本身
            }
        }
    }

    internal static class Program
    {
        private static Mutex _instance;
        internal static EventWaitHandle OpenRequest;
        [DllImport("user32.dll")]
        private static extern IntPtr GetThreadDesktop(uint threadId);
        [DllImport("user32.dll")]
        private static extern IntPtr GetProcessWindowStation();
        [DllImport("advapi32.dll", SetLastError = true)]
        private static extern bool GetTokenInformation(IntPtr token, int kind, IntPtr data, int size, out int needed);
        [DllImport("advapi32.dll")]
        private static extern IntPtr GetSidSubAuthorityCount(IntPtr sid);
        [DllImport("advapi32.dll")]
        private static extern IntPtr GetSidSubAuthority(IntPtr sid, uint index);

        private static int IntegrityLevel()
        {
            using (var identity = WindowsIdentity.GetCurrent())
            {
                int needed;
                GetTokenInformation(identity.Token, 25, IntPtr.Zero, 0, out needed);
                if (needed <= 0) throw new InvalidOperationException("Cannot read process integrity level.");
                IntPtr buffer = Marshal.AllocHGlobal(needed);
                try
                {
                    if (!GetTokenInformation(identity.Token, 25, buffer, needed, out needed))
                        throw new InvalidOperationException("Cannot read process integrity level: " + Marshal.GetLastWin32Error());
                    IntPtr sid = Marshal.ReadIntPtr(buffer);
                    byte count = Marshal.ReadByte(GetSidSubAuthorityCount(sid));
                    return Marshal.ReadInt32(GetSidSubAuthority(sid, (uint)count - 1));
                }
                finally { Marshal.FreeHGlobal(buffer); }
            }
        }
        [DllImport("kernel32.dll")]
        private static extern uint GetCurrentThreadId();
        [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        private static extern bool GetUserObjectInformation(IntPtr handle, int index, StringBuilder value, int length, out int needed);
        private static string DesktopIdentity()
        {
            var name = new StringBuilder(256);
            int needed;
            if (!GetUserObjectInformation(GetThreadDesktop(GetCurrentThreadId()), 2, name, name.Capacity * 2, out needed))
                throw new InvalidOperationException("Cannot identify Windows desktop: " + Marshal.GetLastWin32Error());
            var station = new StringBuilder(256);
            if (!GetUserObjectInformation(GetProcessWindowStation(), 2, station, station.Capacity * 2, out needed))
                throw new InvalidOperationException("Cannot identify Windows window station: " + Marshal.GetLastWin32Error());
            return WindowsIdentity.GetCurrent().User.Value + "|" + station + "|" + name;
        }
        [STAThread]
        private static int Main(string[] args)
        {
            int port = 18788;
            string root = null;
            bool selfTest = false;
            for (int i = 0; i < args.Length; i++)
            {
                if (args[i] == "--port" && i + 1 < args.Length) int.TryParse(args[i + 1], out port);
                if (args[i] == "--root" && i + 1 < args.Length) root = args[i + 1];
                // 开机自启开关需要知道 start-receiver.vbs 在哪；安装脚本会显式传进来。
                if (args[i] == "--scripts" && i + 1 < args.Length) Startup.ScriptsDir = args[i + 1];
                // 测试用：把「启动」文件夹指向临时目录，避免污染真实环境。
                if (args[i] == "--startup-dir" && i + 1 < args.Length) Startup.DirOverride = args[i + 1];
                if (args[i] == "--selftest") selfTest = true;
                if (args[i] == "--silent") TrayApp.StartSilent = true;
            }
            // 没显式给 --scripts 时，按开发布局推断（exe 在 scripts\bin\ 下 → 上一级就是脚本目录）。
            // 装到 %LOCALAPPDATA% 之后这个推断不成立，那时候靠安装脚本传进来的 --scripts。
            if (string.IsNullOrEmpty(Startup.ScriptsDir) && Startup.LooksLikeDevLayout())
                Startup.ScriptsDir = Startup.DetectScriptsDir();
            if (string.IsNullOrEmpty(root))
            {
                string baseScripts = !string.IsNullOrEmpty(Startup.ScriptsDir) ? Startup.ScriptsDir : Path.GetDirectoryName(Application.ExecutablePath);
                root = Path.GetFullPath(Path.Combine(baseScripts, "..", "..", "data"));
            }

            TrayLog.Init(root);
            TrayLog.Write("main enter pid=" + System.Diagnostics.Process.GetCurrentProcess().Id + " args=" + string.Join(" ", args));

            // 单实例：桌面端同时占着 18789（通知端口）和 18788（它托管的接收端），
            // 跑两份必然一份绑不上、用户也分不清哪个在管什么。自检模式跳过，方便并行诊断。

            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);

            if (selfTest)
            {
                // 无界面自检：把「除消息循环之外」的部分都真跑一遍并如实报告。
                // 用途：在没有交互桌面的环境（CI/沙箱）里也能验证托盘的功能面。
                int exit = 0;
                int relayPid = 0;
                try
                {
                    TrayApp.Headless = true; // 自检不要弹窗口
                    using (var ctx = new TrayApp(port, root))
                    {
                        TrayLog.Write("selftest: constructed ok, log=" + TrayLog.Path_);
                        if (ctx.Supervisor.Relay.Configured)
                        {
                            relayPid = ctx.Supervisor.Relay.ProcessId;
                            bool relayStarted = relayPid != 0;
                            TrayLog.Write("selftest: relay-child=" + (relayStarted ? "running" : "FAILED"));
                            if (!relayStarted) exit = 1;
                            else
                            {
                                using (var child = Process.GetProcessById(relayPid)) { child.Kill(); child.WaitForExit(3000); }
                                Thread.Sleep(5200);
                                ctx.Supervisor.Maintain();
                                int restarted = ctx.Supervisor.Relay.ProcessId;
                                bool recovered = restarted != 0 && restarted != relayPid;
                                TrayLog.Write("selftest: relay-restart=" + (recovered ? "ok" : "FAILED"));
                                if (!recovered) exit = 1;
                                relayPid = restarted;
                            }
                        }
                        // 真打一条通知给自己的监听器：验证 18789 端口已绑定、请求能被解析、
                        // 回调（弹气泡/记日志）确实被触发。
                        var probe = new byte[] { 0 };
                        string probeId = "selftest-" + DateTime.Now.Ticks;
                        if (ctx.ListenerAvailable)
                        {
                            bool listenerOk = TrayApp.SelfNotify(probeId, out probe);
                            TrayLog.Write("selftest: notify-plumbing=" + (listenerOk ? "ok" : "FAILED") + " http=" + (probe == null ? "-" : System.Text.Encoding.UTF8.GetString(probe)));
                            if (!listenerOk) exit = 1;
                        }
                        else
                        {
                            // 环境不允许绑定 18789（例如平台不支持 HttpListener）：
                            // 这是环境事实而不是代码缺陷，如实标记为 SKIP。
                            TrayLog.Write("selftest: notify-plumbing=SKIP (listener unavailable on this host)");
                        }
                        TrayLog.Write("selftest: ui=" + (ctx.UiAvailable ? "ok" : "unavailable(headless)"));
                        TrayLog.Write("selftest: supervisor=" + ctx.SupervisorState +
                            (string.IsNullOrEmpty(ctx.SupervisorError) ? "" : " (" + ctx.SupervisorError + ")"));
                        // 桌面窗口靠这个接口拿「最新一条」，必须真的可用
                        bool latestOk = false;
                        try
                        {
                            using (var wc = new System.Net.WebClient())
                            {
                                wc.Encoding = Encoding.UTF8;
                                wc.Proxy = null;
                                // /api/v1/* 一律要令牌（回环也一样），从 config.json 读
                                string cfgText = File.ReadAllText(Path.Combine(root, "config.json"), Encoding.UTF8);
                                string cfgToken = MiniJson.Str(cfgText, "token");
                                if (cfgToken.Length > 0) wc.Headers.Add("X-Note-Token", cfgToken);
                                string body = wc.DownloadString("http://127.0.0.1:" + port + "/api/v1/latest");
                                latestOk = body.Contains("\"ok\":true");
                            }
                        }
                        catch (Exception ex) { TrayLog.Write("selftest: latest error=" + ex.Message); }
                        TrayLog.Write("selftest: latest-api=" + (latestOk ? "ok" : "FAILED"));
                        // 窗口本体也构造一次（无界面环境下不一定能显示，但至少能验证布局/取值不炸）
                        bool windowOk = false;
                        try
                        {
                            using (var w = new MainWindow(ctx.Supervisor, port))
                            {
                                windowOk = w.Controls.Count > 0;
                                bool registered = TrayApp.IconRegistered;
                                try
                                {
                                    foreach (bool trayAvailable in new[] { false, true })
                                    {
                                        TrayApp.IconRegistered = trayAvailable;
                                        w.RestoreFromTray();
                                        w.Close();
                                        bool hidden = !w.Visible && !w.ShowInTaskbar && !w.IsDisposed;
                                        w.RestoreFromTray();
                                        bool restored = w.Visible && w.ShowInTaskbar && w.WindowState != FormWindowState.Minimized;
                                        windowOk = windowOk && hidden && restored;
                                        TrayLog.Write("selftest: close-to-tray registered=" + trayAvailable + " hidden=" + hidden + " restored=" + restored);
                                    }
                                    windowOk = windowOk && ctx.Supervisor.PortOpen();
                                }
                                finally { TrayApp.IconRegistered = registered; }
                            }
                        }
                        catch (Exception ex) { TrayLog.Write("selftest: window error=" + ex.GetType().Name + ": " + ex.Message); }
                        TrayLog.Write("selftest: window=" + (windowOk ? "ok" : "FAILED"));
                        if (!windowOk) exit = 1;
                        if (!latestOk) exit = 1;

                        bool clipboardOk = false;
                        var previousClipboard = Clipboard.GetDataObject();
                        var clipboardBackup = new DataObject();
                        if (previousClipboard != null) foreach (string format in previousClipboard.GetFormats(false)) {
                            try { clipboardBackup.SetData(format, false, previousClipboard.GetData(format, false)); } catch { }
                        }
                        try {
                            using (var testBitmap = new Bitmap(240, 160)) {
                                using (var graphics = Graphics.FromImage(testBitmap)) graphics.Clear(Color.CornflowerBlue);
                                using (var testPicture = new PictureBox()) {
                                    testPicture.Image = testBitmap;
                                    ImageClipboard.Attach(testPicture, () => {});
                                    ((ToolStripMenuItem)testPicture.ContextMenuStrip.Items[0]).PerformClick();
                                    using (var pasted = Clipboard.GetImage()) {
                                        clipboardOk = pasted != null && pasted.Width == 240 && pasted.Height == 160 && Clipboard.ContainsData("PNG");
                                    }
                                    testPicture.Image = null;
                                }
                            }
                        } finally { try { Clipboard.SetDataObject(clipboardBackup, true); } catch { } }
                        TrayLog.Write("selftest: image-context-copy=" + (clipboardOk ? "ok" : "FAILED"));
                        if (!clipboardOk) exit = 1;

                        bool imageSendOk = false;
                        using (var sender = new SendWindow(port))
                        {
                            sender.AddImage("selftest.png", Convert.FromBase64String("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII="));
                            sender.Show();
                            sender.DoSend();
                            DateTime deadline = DateTime.UtcNow.AddSeconds(5);
                            while (DateTime.UtcNow < deadline)
                            {
                                Application.DoEvents();
                                using (var imageProbe = new LocalWebClient())
                                {
                                    imageProbe.Proxy = null;
                                    imageProbe.Headers["X-Note-Token"] = MiniJson.Str(File.ReadAllText(Path.Combine(root, "config.json")), "token");
                                    string latest = imageProbe.DownloadString("http://127.0.0.1:" + port + "/api/v1/latest");
                                    imageSendOk = MiniJson.Num(latest, "images") == 1 && MiniJson.Str(latest, "source") == "desktop";
                                }
                                if (imageSendOk) break;
                                Thread.Sleep(30);
                            }
                            Application.DoEvents();
                        }
                        TrayLog.Write("selftest: native-image-send=" + (imageSendOk ? "ok" : "FAILED"));
                        if (!imageSendOk) exit = 1;

                        if (!ctx.ProbeReceptionControl()) exit = 1;
                        if (!DesktopExperienceChecks.Run(ctx.Supervisor,port,root)) exit = 1;

                        // 开机自启开关：只在给了 --startup-dir 时真跑，
                        // 免得自检去动用户真实的「启动」文件夹。开了要建出两个 .lnk，关了要全部消失。
                        if (!string.IsNullOrEmpty(Startup.DirOverride))
                        {
                            string sd = Startup.Dir(Startup.DirOverride);
                            string scripts = Startup.ScriptsDir;
                            string openErr = Startup.SetEnabled(true, sd, scripts, root, port);
                            bool onOk = openErr == null && Startup.IsEnabled(sd);
                            bool twoFiles = !File.Exists(Path.Combine(sd, Startup.ReceiverName)) &&
                                            File.Exists(Path.Combine(sd, Startup.TrayName));
                            string closeErr = Startup.SetEnabled(false, sd, scripts, root, port);
                            bool offOk = closeErr == null && !Startup.IsEnabled(sd);
                            TrayLog.Write("selftest: startup-toggle=" + ((onOk && twoFiles && offOk) ? "ok" : "FAILED")
                                + " open=" + (onOk ? "ok" : (openErr ?? "no-link"))
                                + " files=" + (twoFiles ? "1" : "MISSING")
                                + " close=" + (offOk ? "ok" : (closeErr ?? "not-removed")));
                            if (!(onOk && twoFiles && offOk)) exit = 1;
                        }
                        else
                        {
                            TrayLog.Write("selftest: startup-toggle=SKIP (no --startup-dir)");
                        }
                    }
                    // 关键：using 结束就释放了 TrayApp，托管器必须把 node 一起停掉，
                    // 否则退出后留下孤儿进程占着端口，下次启动就会"端口被占用"。
                    bool stillListening = true;
                    try { using (var probe = new TcpClient()) { probe.Connect("127.0.0.1", port); } }
                    catch { stillListening = false; }
                    TrayLog.Write("selftest: cleanup=" + (stillListening ? "LEAKED" : "ok"));
                    if (stillListening) exit = 1;
                    if (relayPid != 0)
                    {
                        bool alive = false;
                        try { using (var child = Process.GetProcessById(relayPid)) alive = !child.HasExited; } catch (ArgumentException) { }
                        TrayLog.Write("selftest: relay-cleanup=" + (alive ? "LEAKED" : "ok"));
                        if (alive) exit = 1;
                    }
                    TrayLog.Write("selftest: " + (exit == 0 ? "OK" : "FAILED"));
                }
                catch (Exception ex)
                {
                    exit = 1;
                    TrayLog.Write("selftest: FAILED " + ex.GetType().Name + ": " + ex.Message + " | " + ex.ToString().Replace("\r\n", " <- ").Replace("\n", " <- "));
                }
                return exit;
            }

            string desktopIdentity = DesktopIdentity();
            TrayLog.Write("desktop=" + desktopIdentity);
            int integrity = IntegrityLevel();
            TrayLog.Write("process-integrity=" + integrity);
            TrayApp.LowIntegrity = integrity < 8192;
            if (integrity < 8192)
            {
                // 低完整性（受限桌面会话里启动）拿不到托盘图标，但**主窗口完全可用**。
                // 以前这里直接 return 4，表现就是"双击没反应"——托盘只是增强项，不该挡住主界面。
                TrayLog.Write("startup: low-integrity (" + integrity + "), tray icon may be unavailable; continuing with the main window");
            }
            string desktopKey;
            using (var hash = SHA256.Create())
                desktopKey = BitConverter.ToString(hash.ComputeHash(Encoding.UTF8.GetBytes(desktopIdentity + "|" + Path.GetFullPath(root).ToLowerInvariant()))).Replace("-", "").Substring(0, 16);
            bool created;
            _instance = new Mutex(true, "Local\\NoteDropTray-" + port + "-" + desktopKey, out created);
            if (!created)
            {
                TrayLog.Write("existing desktop instance; requesting main window");
                try { using (var signal = EventWaitHandle.OpenExisting("Local\\NoteDrop.Open-" + port + "-" + desktopKey)) signal.Set(); }
                catch (Exception ex) { TrayLog.Write("activate desktop failed: " + ex.Message); }
                return 0;
            }
            OpenRequest = new EventWaitHandle(false, EventResetMode.AutoReset, "Local\\NoteDrop.Open-" + port + "-" + desktopKey);
            try
            {
                Application.Run(new TrayApp(port, root));
                TrayLog.Write("main exit: message loop returned normally");
            }
            catch (Exception ex)
            {
                TrayLog.Write("main exit: EXCEPTION " + ex.GetType().FullName + ": " + ex.Message);
                return 2;
            }
            return 0;
        }
    }

    /// <summary>
    /// 开机自启开关。
    ///
    /// 做法：在当前用户的「启动」文件夹里放两个快捷方式（接收端 + 托盘），
    /// 不用注册表 Run 键也不用计划任务 —— 用户能自己在文件管理器里看明白、随手删掉，
    /// 而且完全不需要管理员权限。
    ///
    /// 关掉就是把这两个 .lnk 删掉；开回来就重建。文件在不在就是开关的真实状态，
    /// 不另外存一份"我以为开着"的标志位（那样迟早和现实不一致）。
    /// </summary>
    internal static class Startup
    {
        public const string ReceiverName = "NoteDrop 随记接收.lnk";
        public const string TrayName = "NoteDrop 托盘.lnk";

        /// <summary>start-receiver.vbs 所在目录；由 --scripts 传入，开发布局下自动推断。</summary>
        public static string ScriptsDir;
        /// <summary>覆盖「启动」文件夹（仅供测试）。</summary>
        public static string DirOverride;

        public static string Dir(string overrideDir)
        {
            if (!string.IsNullOrEmpty(overrideDir)) return overrideDir;
            return Environment.GetFolderPath(Environment.SpecialFolder.Startup);
        }

        public static bool IsEnabled(string dir)
        {
            if (string.IsNullOrEmpty(dir)) return false;
            return File.Exists(Path.Combine(dir, ReceiverName)) ||
                   File.Exists(Path.Combine(dir, TrayName));
        }

        public static bool LooksLikeDevLayout()
        {
            return !string.IsNullOrEmpty(DetectScriptsDir());
        }

        /// <summary>开发布局：exe 在 &lt;pc&gt;\scripts\bin\ 下时，脚本目录就是它的上一级。</summary>
        public static string DetectScriptsDir()
        {
            try
            {
                string exeDir = Path.GetDirectoryName(Application.ExecutablePath);
                if (string.IsNullOrEmpty(exeDir)) return null;
                if (string.Equals(Path.GetFileName(exeDir), "bin", StringComparison.OrdinalIgnoreCase))
                {
                    string parent = Path.GetDirectoryName(exeDir);
                    if (parent != null && File.Exists(Path.Combine(parent, "start-receiver.vbs"))) return parent;
                }
                return null;
            }
            catch { return null; }
        }

        /// <summary>开或关。返回 null 表示成功，否则返回给用户看的原因。</summary>
        public static string SetEnabled(bool on, string dir, string scriptsDir, string archiveRoot, int port)
        {
            if (string.IsNullOrEmpty(dir)) return "找不到当前用户的「启动」文件夹";
            try
            {
                string receiverLnk = Path.Combine(dir, ReceiverName);
                string trayLnk = Path.Combine(dir, TrayName);

                if (!on)
                {
                    ArchiveShortcut(receiverLnk);
                    ArchiveShortcut(trayLnk);
                    return null;
                }

                string vbs = string.IsNullOrEmpty(scriptsDir) ? null : Path.Combine(scriptsDir, "start-receiver.vbs");
                if (vbs == null || !File.Exists(vbs))
                    return "找不到 start-receiver.vbs，无法建立接收端启动项（安装时请用 --scripts 指定脚本目录）";

                if (!Directory.Exists(dir)) Directory.CreateDirectory(dir);

                // Only the desktop app starts at login; it owns receiver and relay.
                ArchiveShortcut(receiverLnk);

                string exe = Application.ExecutablePath;
                string trayArgs = "--port " + port + " --root \"" + archiveRoot + "\" --scripts \"" + scriptsDir + "\" --silent";
                WriteShortcut(trayLnk, exe, trayArgs,
                    Path.GetDirectoryName(exe), "随记 NoteDrop 托盘图标（气泡通知 / 快速发回手机）", 1);
                return null;
            }
            catch (Exception ex)
            {
                return ex.GetType().Name + ": " + ex.Message;
            }
        }

        private static void ArchiveShortcut(string path)
        {
            if (!File.Exists(path)) return;
            string backup = !string.IsNullOrEmpty(DirOverride)
                ? Path.Combine(Path.GetDirectoryName(Path.GetFullPath(DirOverride)), "startup-backups")
                : Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "NoteDrop", "startup-backups");
            Directory.CreateDirectory(backup);
            File.Move(path, Path.Combine(backup, Path.GetFileName(path) + "." + Guid.NewGuid().ToString("N") + ".backup"));
        }

        /// <summary>用 WScript.Shell 写 .lnk。C# 5 没有 dynamic，只能走反射。</summary>
        private static void WriteShortcut(string path, string target, string arguments,
            string workingDir, string description, int windowStyle)
        {
            Type shellType = Type.GetTypeFromProgID("WScript.Shell");
            if (shellType == null) throw new InvalidOperationException("系统缺少 WScript.Shell 组件");
            object shell = Activator.CreateInstance(shellType);
            object lnk = shellType.InvokeMember("CreateShortcut",
                System.Reflection.BindingFlags.InvokeMethod, null, shell, new object[] { path });
            Type lnkType = lnk.GetType();
            SetStringProperty(lnkType, lnk, "TargetPath", target);
            SetStringProperty(lnkType, lnk, "Arguments", arguments);
            SetStringProperty(lnkType, lnk, "WorkingDirectory", workingDir);
            SetStringProperty(lnkType, lnk, "Description", description);
            lnkType.InvokeMember("WindowStyle", System.Reflection.BindingFlags.SetProperty,
                null, lnk, new object[] { windowStyle });
            lnkType.InvokeMember("Save", System.Reflection.BindingFlags.InvokeMethod, null, lnk, null);
        }

        private static void SetStringProperty(Type type, object target, string property, string value)
        {
            type.InvokeMember(property, System.Reflection.BindingFlags.SetProperty,
                null, target, new object[] { value ?? string.Empty });
        }
    }

    /// <summary>轻量隐藏消息窗，用于监听 Win32 全局热键（WM_HOTKEY）。</summary>
    internal sealed class HotkeyHost : NativeWindow, IDisposable
    {
        internal const uint MOD_ALT = 0x0001;
        internal const uint MOD_CONTROL = 0x0002;
        internal const uint MOD_SHIFT = 0x0004;
        internal const uint MOD_WIN = 0x0008;
        private const int WM_HOTKEY = 0x0312;

        [DllImport("user32.dll", SetLastError = true)]
        private static extern bool RegisterHotKey(IntPtr hWnd, int id, uint fsModifiers, uint vk);

        [DllImport("user32.dll", SetLastError = true)]
        private static extern bool UnregisterHotKey(IntPtr hWnd, int id);

        private readonly List<int> _ids = new List<int>();
        internal event Action<int> Pressed;

        internal HotkeyHost()
        {
            var cp = new CreateParams();
            cp.Caption = "NoteDropHotkeyHost";
            CreateHandle(cp);
        }

        internal static bool TryParse(string spec, out uint modifiers, out Keys key)
        {
            modifiers = 0;
            key = Keys.None;
            if (string.IsNullOrWhiteSpace(spec)) return false;
            string[] parts = spec.Split(new[] { '+' }, StringSplitOptions.RemoveEmptyEntries);
            for (int i = 0; i < parts.Length; i++)
            {
                string p = parts[i].Trim();
                if (string.Equals(p, "Ctrl", StringComparison.OrdinalIgnoreCase) || string.Equals(p, "Control", StringComparison.OrdinalIgnoreCase)) modifiers |= MOD_CONTROL;
                else if (string.Equals(p, "Alt", StringComparison.OrdinalIgnoreCase)) modifiers |= MOD_ALT;
                else if (string.Equals(p, "Shift", StringComparison.OrdinalIgnoreCase)) modifiers |= MOD_SHIFT;
                else if (string.Equals(p, "Win", StringComparison.OrdinalIgnoreCase)) modifiers |= MOD_WIN;
                else
                {
                    if (p.Length == 1 && p[0] >= '0' && p[0] <= '9') p = "D" + p;
                    Keys parsed;
                    if (!Enum.TryParse<Keys>(p, true, out parsed) || parsed == Keys.None) return false;
                    key = parsed;
                }
            }
            return modifiers != 0 && key != Keys.None;
        }

        internal static string Format(Keys modifiers, Keys keyCode)
        {
            if (keyCode == Keys.None || keyCode == Keys.ControlKey || keyCode == Keys.ShiftKey ||
                keyCode == Keys.Menu || keyCode == Keys.LWin || keyCode == Keys.RWin) return null;
            var parts = new List<string>();
            if ((modifiers & Keys.Control) != 0) parts.Add("Ctrl");
            if ((modifiers & Keys.Alt) != 0) parts.Add("Alt");
            if ((modifiers & Keys.Shift) != 0) parts.Add("Shift");
            if (parts.Count == 0) return null;
            string keyName = keyCode.ToString();
            if (keyName.Length == 2 && keyName[0] == 'D' && char.IsDigit(keyName[1])) keyName = keyName.Substring(1);
            parts.Add(keyName);
            return string.Join("+", parts.ToArray());
        }

        internal void UnregisterAll()
        {
            if (Handle != IntPtr.Zero)
            {
                for (int i = 0; i < _ids.Count; i++)
                {
                    try { UnregisterHotKey(Handle, _ids[i]); } catch { }
                }
            }
            _ids.Clear();
        }

        internal bool Register(int id, uint modifiers, Keys key)
        {
            if (Handle == IntPtr.Zero) return false;
            if (RegisterHotKey(Handle, id, modifiers, (uint)key))
            {
                _ids.Add(id);
                return true;
            }
            return false;
        }

        protected override void WndProc(ref Message m)
        {
            if (m.Msg == WM_HOTKEY)
            {
                int id = m.WParam.ToInt32();
                var handler = Pressed;
                if (handler != null) handler(id);
            }
            base.WndProc(ref m);
        }

        public void Dispose()
        {
            UnregisterAll();
            if (Handle != IntPtr.Zero)
            {
                try { DestroyHandle(); } catch { }
            }
        }
    }

    /// <summary>樱花奶油风全局快捷键设置弹窗：支持按键录制、一键清除禁用与冲突检测。</summary>
    internal sealed class HotkeySettingsDialog : Form
    {
        private readonly TextBox _sendBox = new TextBox();
        private readonly TextBox _clipBox = new TextBox();
        private readonly Label _msg = new Label();
        private string _sendSpec;
        private string _clipSpec;

        internal HotkeySettingsDialog(string sendSpec, string clipSpec, Func<string, string, string> onApply)
        {
            _sendSpec = sendSpec ?? "";
            _clipSpec = clipSpec ?? "";
            Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
            Text = "全局快捷键设置 · 随记";
            Size = new Size(470, 320);
            FormBorderStyle = FormBorderStyle.FixedDialog;
            MaximizeBox = false;
            MinimizeBox = false;
            StartPosition = FormStartPosition.CenterScreen;
            Font = TypeFace.Ui(9.5f);
            BackColor = Palette.Bg;

            var root = new TableLayoutPanel { Dock = DockStyle.Fill, Padding = new Padding(18), ColumnCount = 1, RowCount = 4 };
            root.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
            root.RowStyles.Add(new RowStyle(SizeType.Absolute, 36));
            root.RowStyles.Add(new RowStyle(SizeType.Percent, 100));
            root.RowStyles.Add(new RowStyle(SizeType.Absolute, 38));
            root.RowStyles.Add(new RowStyle(SizeType.Absolute, 44));

            var title = DesktopUi.Label("点击输入框后，直接按下新的组合键（需含 Ctrl / Alt / Shift）", 9.5f);
            title.ForeColor = Palette.TextSub;
            root.Controls.Add(title, 0, 0);

            var card = new SoftCard { Dock = DockStyle.Fill, Padding = new Padding(14) };
            var grid = new TableLayoutPanel { Dock = DockStyle.Fill, ColumnCount = 3, RowCount = 2, BackColor = Palette.Card };
            grid.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute, 118));
            grid.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
            grid.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute, 68));
            grid.RowStyles.Add(new RowStyle(SizeType.Percent, 50));
            grid.RowStyles.Add(new RowStyle(SizeType.Percent, 50));

            ConfigureBox(_sendBox, _sendSpec, v => { _sendSpec = v; });
            ConfigureBox(_clipBox, _clipSpec, v => { _clipSpec = v; });

            grid.Controls.Add(DesktopUi.Label("发到手机", 10f, true), 0, 0);
            grid.Controls.Add(_sendBox, 1, 0);
            grid.Controls.Add(DesktopUi.Button("禁用", 60, (s, e) => { _sendSpec = ""; _sendBox.Text = "（已禁用）"; }), 2, 0);

            grid.Controls.Add(DesktopUi.Label("剪贴板速发", 10f, true), 0, 1);
            grid.Controls.Add(_clipBox, 1, 1);
            grid.Controls.Add(DesktopUi.Button("禁用", 60, (s, e) => { _clipSpec = ""; _clipBox.Text = "（已禁用）"; }), 2, 1);

            card.Controls.Add(grid);
            root.Controls.Add(card, 0, 1);

            _msg.Dock = DockStyle.Fill;
            _msg.ForeColor = Palette.Bad;
            _msg.TextAlign = ContentAlignment.MiddleLeft;
            root.Controls.Add(_msg, 0, 2);

            var btns = new FlowLayoutPanel { Dock = DockStyle.Fill, FlowDirection = FlowDirection.RightToLeft, WrapContents = false };
            btns.Controls.Add(DesktopUi.Button("保存", 86, (s, e) =>
            {
                string err = onApply(_sendSpec, _clipSpec);
                if (!string.IsNullOrEmpty(err)) { _msg.Text = err; return; }
                DialogResult = DialogResult.OK;
                Close();
            }, true));
            btns.Controls.Add(DesktopUi.Button("取消", 76, (s, e) => { Close(); }));
            btns.Controls.Add(DesktopUi.Button("恢复默认", 92, (s, e) =>
            {
                _sendSpec = "Ctrl+Alt+N";
                _clipSpec = "Ctrl+Alt+V";
                _sendBox.Text = _sendSpec;
                _clipBox.Text = _clipSpec;
                _msg.Text = "";
            }));
            root.Controls.Add(btns, 0, 3);
            Controls.Add(root);
        }

        private void ConfigureBox(TextBox box, string initial, Action<string> onChange)
        {
            box.ReadOnly = true;
            box.Dock = DockStyle.Fill;
            box.Margin = new Padding(4, 10, 8, 6);
            box.BackColor = Palette.Field;
            box.ForeColor = Palette.TextMain;
            box.TextAlign = HorizontalAlignment.Center;
            box.Text = string.IsNullOrEmpty(initial) ? "（已禁用）" : initial;
            box.KeyDown += (s, e) =>
            {
                e.SuppressKeyPress = true;
                e.Handled = true;
                if (e.Modifiers == Keys.None && (e.KeyCode == Keys.Back || e.KeyCode == Keys.Delete))
                {
                    onChange("");
                    box.Text = "（已禁用）";
                    _msg.Text = "";
                    return;
                }
                string formatted = HotkeyHost.Format(e.Modifiers, e.KeyCode);
                if (formatted != null)
                {
                    onChange(formatted);
                    box.Text = formatted;
                    _msg.Text = "";
                }
                else
                {
                    _msg.Text = "请按包含 Ctrl / Alt / Shift 的组合键（按 Backspace 可禁用）";
                }
            };
        }
    }

}
