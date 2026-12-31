using System;
using System.Diagnostics;
using System.IO;

namespace NoteDrop
{
    // The desktop app owns this child just as it owns the local receiver.
    internal sealed class ManagedRelay : IDisposable
    {
        private readonly string _root, _scripts;
        private readonly int _port;
        private Process _process;
        private DateTime _lastAttempt = DateTime.MinValue;
        private string _error = "";
        internal ManagedRelay(string root, string scripts, int port) { _root = root; _scripts = scripts; _port = port; }
        internal string ConfigPath { get { return Path.Combine(_root, "state", "remote-desktop.json"); } }
        internal string StatusPath { get { return Path.Combine(_root, "state", "relay-status.json"); } }
        internal bool Configured { get { return File.Exists(ConfigPath); } }
        internal bool ReceiveAll { get { try { return MiniJson.Bool(File.ReadAllText(Path.Combine(_root,"state","transfer-policy.json")),"receiveAll"); } catch { return false; } } }
        internal void EnableCombinedReception() {
            string path=Path.Combine(_root,"state","transfer-policy.json"), mode="auto";
            if(File.Exists(path)){mode=MiniJson.Str(File.ReadAllText(path),"mode");if(mode!="direct"&&mode!="cloud"&&mode!="auto")throw new IOException("发送模式配置损坏，原文件已保留");}
            DesktopUi.AtomicWrite(path,System.Text.Encoding.UTF8.GetBytes("{\"schema\":\"note.transfer-policy.v1\",\"mode\":"+DesktopUi.Quote(mode)+",\"receiveAll\":true}"));
        }
        internal bool PhoneModeKnown { get { return File.Exists(Path.Combine(_root,"state","phone-mode.json")); } }
        internal bool Automatic { get {
            try { return MiniJson.Str(File.ReadAllText(Path.Combine(_root,"state","transfer-policy.json")),"mode") == "auto"; }
            catch { return false; }
        } }
        internal bool PrivacyMode { get {
            string path = Path.Combine(_root,"state","transfer-policy.json");
            if (!File.Exists(path)) return false;
            try {
                string mode=MiniJson.Str(File.ReadAllText(path),"mode");
                if(mode=="auto") {
                    string phonePath=Path.Combine(_root,"state","phone-mode.json");
                    return !File.Exists(phonePath)||MiniJson.Str(File.ReadAllText(phonePath),"mode")!="cloud";
                }
                return mode != "cloud";
            }
            catch { return true; }
        } }
        internal bool Running { get { try { return _process != null && !_process.HasExited; } catch { return false; } } }
        internal int ProcessId { get { return Running ? _process.Id : 0; } }
        internal string Summary
        {
            get
            {
                if (ReceiveAll) {
                    string receive=!Configured?"直连已就绪 · 云中转未配置":!Running?"直连已就绪 · 云接收重连中":"直连 + 云中转同时接收";
                    try { string state=File.ReadAllText(StatusPath); if(Configured&&Running&&(!MiniJson.Bool(state,"connected")||MiniJson.Num(state,"lastSuccessAt")<DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()-30000))receive="直连已就绪 · 云接收重连中"; } catch {if(Configured)receive="直连已就绪 · 云接收连接中";}
                    return receive+" · 发送："+(Automatic?"跟随手机":PrivacyMode?"隐私直连":"通用中转");
                }
                if (PrivacyMode)
                {
                    if(!Automatic)return "隐私模式 · Tailscale 直连 · 云中转已停止";
                    if(!PhoneModeKnown)return "等待手机模式通知 · 新内容按隐私保护";
                    try {
                        string status=File.ReadAllText(StatusPath);
                        if(!Running || MiniJson.Num(status,"pid")!=ProcessId || !MiniJson.Bool(status,"connected") ||
                           MiniJson.Num(status,"lastSuccessAt")<DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()-30000)
                            return "隐私模式保持 · 模式状态等待重连 · 内容不上传";
                    } catch {return "隐私模式保持 · 模式状态等待连接 · 内容不上传";}
                    return "跟随手机 · 隐私模式 · 仅同步模式状态，不上传内容";
                }
                if (!Configured) return "通用模式 · 云中转未配置";
                if (!Running) return "云中转未运行" + (_error.Length == 0 ? "" : "：" + _error);
                try
                {
                    string status = File.ReadAllText(StatusPath);
                    long success = MiniJson.Num(status, "lastSuccessAt");
                    if (MiniJson.Num(status, "pid") != ProcessId) return "云中转正在连接…";
                    if (MiniJson.Bool(status, "connected") && success > DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() - 30000)
                        return (Automatic ? "跟随手机 · 通用模式 · " : "云中转已连接 · ") + MiniJson.Str(status, "baseUrl");
                    string error = MiniJson.Str(status, "error");
                    return error.Length == 0 ? "云中转正在同步…" : "云中转重试中：" + error;
                }
                catch { return "云中转正在连接…"; }
            }
        }
        internal void EnsureRunning()
        {
            if (PrivacyMode&&!Automatic&&!ReceiveAll) { Stop(); return; }
            if (!Configured || Running || DateTime.UtcNow - _lastAttempt < TimeSpan.FromSeconds(5)) return;
            _lastAttempt = DateTime.UtcNow;
            try
            {
                if (_process != null) _process.Dispose();
                string node = ReceiverSupervisor.FindNode();
                if (node == null) throw new IOException("找不到 Node.js");
                string cli = Path.GetFullPath(Path.Combine(_scripts, "..", "src", "relay-client.mjs"));
                if (!File.Exists(cli)) throw new IOException("找不到云中转脚本");
                _process = Process.Start(new ProcessStartInfo(node) {
                    Arguments = "\"" + cli + "\" --root \"" + _root + "\" --config \"" + ConfigPath +
                        "\" --local-port " + _port + " --status-file \"" + StatusPath + "\"",
                    UseShellExecute = false, CreateNoWindow = true, WorkingDirectory = _scripts
                });
                _error = "";
                TrayLog.Write("relay-supervisor started pid=" + _process.Id);
            }
            catch (Exception ex) { _error = ex.Message; TrayLog.Write("relay-supervisor failed: " + _error); }
        }
        internal void Stop()
        {
            var child = _process;
            _process = null;
            if (child == null) return;
            try { if (!child.HasExited) { child.Kill(); child.WaitForExit(3000); } } catch { }
            child.Dispose();
        }
        public void Dispose() { Stop(); }
    }
}
