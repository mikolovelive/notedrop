// NoteDrop 自提权启动器
//
// 为什么需要它：
//   托盘图标要求程序完整性 ≥ 桌面的完整性。DSH 沙箱把所有子进程强制降到 4096（低完整性），
//   普通启动时 Shell_NotifyIcon 一律返回 0x80004005，图标永远出不来。
//   而创建"最高权限"的计划任务本身需要管理员（本机 schtasks 和任务计划 COM 都是 Access denied），
//   所以只能由这个启动器在开机时主动请求 UAC 提权。
//
// 行为：
//   1. 先试 runas 提权启动真正的程序
//   2. 用户点"否"/UAC 不可用 → 自动退回普通启动（收发照常，只是没有托盘图标）
//   3. 全过程写日志到 data\logs\launcher-<日期>.log，出问题能查

using System;
using System.Diagnostics;
using System.IO;
using System.Text;
using System.Windows.Forms;

namespace NoteDrop
{
    internal static class Launcher
    {
        private const string TrayExe = "NoteDropTray.exe";

        [STAThread]
        private static void Main(string[] argv)
        {
            string exeDir = Path.GetDirectoryName(Application.ExecutablePath);
            string trayPath = Path.Combine(exeDir, TrayExe);
            string projectRoot = Path.GetFullPath(Path.Combine(exeDir, "..", "..", ".."));
            string logDir = Path.Combine(projectRoot, "data", "logs");

            bool forcePlain = false;
            var passThrough = new StringBuilder();
            foreach (string a in argv)
            {
                if (string.Equals(a, "--no-elevate", StringComparison.OrdinalIgnoreCase))
                {
                    forcePlain = true;
                    continue;
                }
                if (passThrough.Length > 0) passThrough.Append(' ');
                passThrough.Append(Quote(a));
            }
            string argLine = passThrough.ToString();

            Log(logDir, "launcher start: tray=" + trayPath + " args=" + argLine + " forcePlain=" + forcePlain);

            if (!File.Exists(trayPath))
            {
                Log(logDir, "FAILED: 找不到 " + trayPath);
                MessageBox.Show("找不到主程序：\r\n" + trayPath, "随记", MessageBoxButtons.OK, MessageBoxIcon.Error);
                return;
            }

            if (!forcePlain)
            {
                try
                {
                    var elevated = new ProcessStartInfo(trayPath);
                    elevated.Arguments = argLine;
                    elevated.WorkingDirectory = exeDir;
                    elevated.UseShellExecute = true;
                    elevated.Verb = "runas";
                    Process.Start(elevated);
                    Log(logDir, "elevated launch ok");
                    return;
                }
                catch (Exception ex)
                {
                    // 1223 = 用户在 UAC 点了"否"；其余是 UAC 不可用
                    Log(logDir, "elevated launch failed (" + ex.GetType().Name + "): " + ex.Message + " -> fallback to plain");
                }
            }

            try
            {
                var plain = new ProcessStartInfo(trayPath);
                plain.Arguments = argLine;
                plain.WorkingDirectory = exeDir;
                plain.UseShellExecute = false;
                Process.Start(plain);
                Log(logDir, "plain launch ok");
            }
            catch (Exception ex)
            {
                Log(logDir, "FAILED plain launch: " + ex.Message);
                MessageBox.Show("启动失败：" + ex.Message, "随记", MessageBoxButtons.OK, MessageBoxIcon.Error);
            }
        }

        private static string Quote(string s)
        {
            if (s.IndexOf(' ') < 0 && s.IndexOf('"') < 0) return s;
            return "\"" + s.Replace("\"", "\\\"") + "\"";
        }

        private static void Log(string dir, string message)
        {
            try
            {
                Directory.CreateDirectory(dir);
                string file = Path.Combine(dir, "launcher-" + DateTime.Now.ToString("yyyy-MM-dd") + ".log");
                File.AppendAllText(file,
                    DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss") + " " + message + Environment.NewLine,
                    new UTF8Encoding(false));
            }
            catch
            {
                // 日志失败不能影响启动
            }
        }
    }
}
