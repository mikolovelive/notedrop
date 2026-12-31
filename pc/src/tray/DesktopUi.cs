using System;
using System.Collections.Generic;
using System.Drawing;
using System.IO;
using System.Net;
using System.Text;
using System.Runtime.InteropServices;
using System.Windows.Forms;

namespace NoteDrop {
    internal sealed class LocalWebClient : WebClient {
        internal LocalWebClient() { Proxy = null; Encoding = Encoding.UTF8; }
        protected override WebRequest GetWebRequest(Uri address) {
            var request = base.GetWebRequest(address); request.Timeout = 3000;
            var http = request as HttpWebRequest; if(http != null) http.ReadWriteTimeout = 3000;
            return request;
        }
    }
    internal static class DesktopUi {
        [DllImport("user32.dll",EntryPoint="GetWindowLongW")] private static extern int GetWindowLong(IntPtr window,int index);
        [DllImport("user32.dll")] private static extern bool ShowScrollBar(IntPtr window,int bar,bool show);
        internal static void HideHorizontalScroll(ListView list){if(list.IsHandleCreated&&(GetWindowLong(list.Handle,-16)&0x00100000)!=0)ShowScrollBar(list.Handle,0,false);}

        internal static SoftButton Button(string text, int width, EventHandler action, bool primary = false) {
            var button = new SoftButton { Text=text, Width=width, Height=36, Primary=primary, Margin=new Padding(4) };
            button.Click += action; return button;
        }
        internal static Label Label(string text, float size = 10, bool bold = false) {
            return new Label { Text=text, AutoSize=true, ForeColor=Palette.TextMain, BackColor=Color.Transparent,
                Font=TypeFace.Ui(size, bold ? FontStyle.Bold : FontStyle.Regular), Margin=new Padding(4,3,4,3) };
        }
        internal static string Get(string url) { using(var wc=new LocalWebClient()) return wc.DownloadString(url); }
        internal static string Post(string url, string jsonBody) {
            using(var wc=new LocalWebClient()) {
                wc.Headers[HttpRequestHeader.ContentType]="application/json; charset=utf-8";
                return wc.UploadString(url, "POST", jsonBody);
            }
        }
        internal static List<string> Strings(string json, string key) {
            var result = new List<string>(); if(string.IsNullOrEmpty(json)) return result;
            string marker = "\"" + key + "\":[";
            int at = json.IndexOf(marker, StringComparison.Ordinal); if(at < 0) return result;
            int i = at + marker.Length;
            while(i < json.Length) {
                while(i < json.Length && (json[i]==' '||json[i]=='\t'||json[i]=='\r'||json[i]=='\n'||json[i]==',')) i++;
                if(i >= json.Length || json[i] == ']') break;
                if(json[i] != '"') { while(i < json.Length && json[i] != ',' && json[i] != ']') i++; continue; }
                i++; var sb = new StringBuilder();
                while(i < json.Length && json[i] != '"') {
                    if(json[i] == '\\' && i + 1 < json.Length) {
                        i++; char e = json[i];
                        if(e == 'n') sb.Append('\n');
                        else if(e == 'r') sb.Append('\r');
                        else if(e == 't') sb.Append('\t');
                        else if(e == 'u' && i + 4 < json.Length) {
                            int code; if(int.TryParse(json.Substring(i + 1, 4), System.Globalization.NumberStyles.HexNumber, null, out code)) { sb.Append((char)code); i += 4; }
                        } else sb.Append(e);
                    } else sb.Append(json[i]);
                    i++;
                }
                if(i < json.Length && json[i] == '"') i++;
                result.Add(sb.ToString());
            }
            return result;
        }
        internal static string Quote(string text) {
            var result = new StringBuilder("\"");
            foreach(char c in text ?? "") {
                if(c=='"' || c=='\\') result.Append('\\').Append(c);
                else if(c<' ') result.Append("\\u").Append(((int)c).ToString("x4"));
                else result.Append(c);
            }
            return result.Append('"').ToString();
        }
        internal static List<string> Objects(string json, string key) {
            var result=new List<string>(); string marker="\""+key+"\":[";
            int at=json.IndexOf(marker,StringComparison.Ordinal); if(at<0)return result;
            int depth=0,start=-1; bool inString=false, escape=false;
            for(int i=at+marker.Length;i<json.Length;i++) {
                char c=json[i];
                if(inString) {if(escape)escape=false;else if(c=='\\')escape=true;else if(c=='"')inString=false;continue;}
                if(c=='"'){inString=true;continue;}
                if(c=='{'){if(depth==0)start=i;depth++;}
                else if(c=='}'){depth--;if(depth==0&&start>=0){result.Add(json.Substring(start,i-start+1));start=-1;}}
                else if(c==']'&&depth==0)break;
            }
            return result;
        }
        internal static void AtomicWrite(string path, byte[] data) {
            Directory.CreateDirectory(Path.GetDirectoryName(path)); string temp=path+".tmp";
            File.WriteAllBytes(temp,data);
            if(File.Exists(path)) {try {File.Replace(temp,path,null);return;}catch(IOException){}catch(UnauthorizedAccessException){}}
            else {File.Move(temp,path);return;}
            File.Copy(temp,path,true);File.Delete(temp);
        }
    }
}
