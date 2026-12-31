using System;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Net;
using System.Text;
using System.Threading;
using System.Windows.Forms;

namespace NoteDrop {
    internal static class DesktopExperienceChecks {
        private static void Require(bool ok,string message){if(!ok)throw new Exception(message);}
        private static void Pump(Func<bool> condition,int milliseconds=6000){DateTime end=DateTime.UtcNow.AddMilliseconds(milliseconds);while(DateTime.UtcNow<end){Application.DoEvents();if(condition())return;Thread.Sleep(30);}Require(condition(),"UI condition timed out");}
        private static void Show(Form form){form.StartPosition=FormStartPosition.Manual;form.Location=new Point(-2400,-1800);form.Show();Application.DoEvents();}
        private static void Capture(Form form,string file,Size size){form.Size=size;form.PerformLayout();Application.DoEvents();using(var image=new Bitmap(form.Width,form.Height)){form.DrawToBitmap(image,new Rectangle(Point.Empty,form.Size));image.Save(file,ImageFormat.Png);}var log=new StringBuilder();Dump(form,log,0);File.WriteAllText(file+".layout.txt",log.ToString());}
        private static void Dump(Control control,StringBuilder output,int depth){
            string text=control is TextBox?"[text]":control.Text.Replace("\r"," ").Replace("\n"," ");if(text.Length>50)text=text.Substring(0,50);
            output.AppendLine(new string(' ',depth)+control.GetType().Name+" "+control.Bounds+" client="+control.ClientSize+" visible="+control.Visible+" "+text);
            var list=control as ListView;if(list!=null)foreach(ColumnHeader column in list.Columns)output.AppendLine(" COLUMN "+column.Text+"="+column.Width);
            foreach(Control child in control.Controls)Dump(child,output,depth+1);
        }
        private static byte[] Image(Color color,string text){using(var bitmap=new Bitmap(640,360))using(var graphics=Graphics.FromImage(bitmap))using(var font=TypeFace.Ui(24,FontStyle.Bold))using(var memory=new MemoryStream()){
            graphics.Clear(Color.FromArgb(240,245,255));using(var brush=new SolidBrush(color)){graphics.FillRectangle(brush,20,20,600,90);graphics.DrawString("NoteDrop · "+text,font,brush,new PointF(36,145));}graphics.DrawString("桌面体验验收",font,Brushes.White,new PointF(36,42));bitmap.Save(memory,ImageFormat.Png);return memory.ToArray();}}
        private static string Post(int port,string path,string body,string token=null){using(var wc=new LocalWebClient()){wc.Headers[HttpRequestHeader.ContentType]="application/json";if(token!=null)wc.Headers["X-Note-Token"]=token;return wc.UploadString("http://127.0.0.1:"+port+path,"POST",body);}}
        private static string Get(int port,string path,string token){using(var wc=new LocalWebClient()){wc.Headers["X-Note-Token"]=token;return wc.DownloadString("http://127.0.0.1:"+port+path);}}
        internal static bool Run(ReceiverSupervisor supervisor,int port,string root){
            try{
                string captures=Path.Combine(root,"ux-captures");Directory.CreateDirectory(captures);
                string token=MiniJson.Str(File.ReadAllText(Path.Combine(root,"config.json")),"token");
                byte[] blue=Image(Color.FromArgb(58,99,208),"图片 1 / 2"),green=Image(Color.FromArgb(54,139,123),"图片 2 / 2");
                Post(port,"/api/v1/transfer-policy","{\"mode\":\"direct\"}");
                long now=DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();string id="phone_ux_"+now;
                Post(port,"/api/v1/messages","{\"schema\":\"note.store.v1\",\"id\":"+DesktopUi.Quote(id)+",\"source\":\"phone\",\"deviceId\":\"ux-test\",\"createdAt\":"+now+",\"updatedAt\":"+now+",\"text\":\"桌面体验验收：文字与两张图片分别复制。\\n在这里接收，在历史中搜索。\",\"localOnly\":true,\"images\":[{\"name\":\"01.png\"},{\"name\":\"02.png\"}]}",token);
                int n=0;foreach(byte[] data in new[]{blue,green})using(var wc=new LocalWebClient()){wc.Headers["X-Note-Token"]=token;wc.Headers[HttpRequestHeader.ContentType]="application/octet-stream";wc.UploadData("http://127.0.0.1:"+port+"/api/v1/messages/"+id+"/attachments/0"+(++n)+".png","POST",data);}
                using(var window=new MainWindow(supervisor,port)){Show(window);Pump(()=>window.DisplayedText.Contains("桌面体验验收")&&window.DisplayedImageCount==2);
                    Capture(window,Path.Combine(captures,"home.png"),new Size(760,720));Capture(window,Path.Combine(captures,"home-min.png"),new Size(620,560));Require(window.PreviewUsable,"minimum-size home must keep image preview visible");window.ShowConnectionTab();Capture(window,Path.Combine(captures,"connection.png"),new Size(760,720));}
                TrayLog.Write("selftest: ux-home latest-received+two-images=ok");
                using(var history=new ArchiveWindow(port,root,true)){Show(history);history.SearchText="桌面体验验收";Pump(()=>!history.Loading&&history.LoadedCount==1);Capture(history,Path.Combine(captures,"history.png"),new Size(1060,720));Capture(history,Path.Combine(captures,"history-min.png"),new Size(840,540));}
                TrayLog.Write("selftest: ux-history search+mode=ok");
                bool privacy=true;string draftRoot=Path.Combine(root,"draft-check");
                using(var sender=new SendWindow(port,()=>privacy,draftRoot)){
                    sender.DraftText="隐私草稿：切换后应当保留。";sender.AddImage("图片一.png",blue);sender.FlushDraft();
                    privacy=false;sender.RecheckMode();Require(sender.DraftText.Length==0&&sender.ImageCount==0&&!sender.DraftPrivate,"general draft must not inherit private content");
                    sender.DraftText="通用草稿：文字和图片可以一起发到手机。";sender.AddImage("图片二.png",green);sender.AddImage("重复图片.png",green);Require(sender.ImageCount==1,"same image should not be added twice");sender.FlushDraft();
                    privacy=true;sender.RecheckMode();Require(sender.DraftText.StartsWith("隐私")&&sender.ImageCount==1&&sender.DraftPrivate,"restore private draft");
                    Show(sender);Capture(sender,Path.Combine(captures,"send-private.png"),new Size(760,640));sender.Close();Require(!sender.Visible&&!sender.ShowInTaskbar&&!sender.IsDisposed,"send close should preserve draft and hide");
                }
                using(var restored=new SendWindow(port,()=>privacy,draftRoot)){Require(restored.DraftText.StartsWith("隐私")&&restored.ImageCount==1,"private draft must survive reopening");privacy=false;restored.RecheckMode();Require(restored.DraftText.StartsWith("通用")&&restored.ImageCount==1,"general draft must survive reopening");Show(restored);Capture(restored,Path.Combine(captures,"send-general-min.png"),new Size(670,550));}
                TrayLog.Write("selftest: ux-drafts independent+persistent+deduplicated+close=ok");
                string badRoot=Path.Combine(root,"bad-draft-check"),badPath=Path.Combine(badRoot,"state","desktop-drafts","private","draft.json");Directory.CreateDirectory(Path.GetDirectoryName(badPath));File.WriteAllText(badPath,"{broken");
                using(var broken=new SendWindow(port,()=>true,badRoot)){broken.DraftText="new content";bool refused=false;try{broken.FlushDraft();}catch{refused=true;}Require(refused&&File.ReadAllText(badPath)=="{broken","invalid draft must not be overwritten");}
                TrayLog.Write("selftest: ux-corrupt-draft preserved=ok");
                var shared=SendWindow.Shared(port,()=>true,draftRoot);Require(Object.ReferenceEquals(shared,SendWindow.Shared(port,()=>true,draftRoot)),"tray and home must share composer");shared.Dispose();
                string picturePath=Path.Combine(root,"archive",id,"attachments","01.png");using(var viewer=new ImageViewerWindow(picturePath)){Show(viewer);Capture(viewer,Path.Combine(captures,"image-viewer.png"),new Size(920,740));}
                // A private desktop draft stays private even if the server changes to general before POST.
                Post(port,"/api/v1/transfer-policy","{\"mode\":\"cloud\"}");
                using(var sender=new SendWindow(port,()=>true)){sender.DraftText="route_bound_private_probe";sender.DoSend();Pump(()=>{try{using(var wc=new LocalWebClient()){wc.Headers["X-Note-Token"]=token;string result=wc.DownloadString("http://127.0.0.1:"+port+"/api/v1/latest");return MiniJson.Str(result,"text")=="route_bound_private_probe"&&MiniJson.Bool(result,"localOnly");}}catch{return false;}});}
                Post(port,"/api/v1/transfer-policy","{\"mode\":\"direct\"}");
                Post(port,"/api/v1/transfer-policy","{\"mode\":\"cloud\",\"receiveAll\":true}");
                using(var manual=new SendWindow(port,()=>supervisor.Relay.PrivacyMode,root)){
                    manual.DraftText="手动通用草稿";manual.AddImage("manual.png",blue);manual.FlushDraft();
                    manual.SelectSendMode("direct");Require(manual.DraftPrivate&&manual.DraftText.Length==0&&manual.ImageCount==0,"manual private selection must load its separate draft");
                    manual.DraftText="手动隐私草稿";manual.FlushDraft();manual.SelectSendMode("cloud");
                    Require(!manual.DraftPrivate&&manual.DraftText=="手动通用草稿"&&manual.ImageCount==1,"manual public selection must restore text and pictures");
                    Post(port,"/api/v1/privacy-mode","{}",token);manual.RecheckMode();Require(!manual.DraftPrivate&&manual.DraftText=="手动通用草稿","phone privacy notice must not override manual public send");
                    Show(manual);Capture(manual,Path.Combine(captures,"send-manual-general-min.png"),new Size(670,550));
                    manual.DoSend();Pump(()=>{try{string result=Get(port,"/api/v1/latest?source=desktop",token);return !manual.Sending&&MiniJson.Str(result,"text")=="手动通用草稿"&&!MiniJson.Bool(result,"localOnly");}catch{return false;}});
                    TrayLog.Write("selftest: manual general send completed");manual.SelectSendMode("direct");Require(manual.DraftText=="手动隐私草稿","private draft must survive sending the public one");
                    Capture(manual,Path.Combine(captures,"send-manual-private.png"),new Size(760,640));manual.DoSend();
                    Pump(()=>{try{string result=Get(port,"/api/v1/latest?source=desktop",token);return !manual.Sending&&MiniJson.Str(result,"text")=="手动隐私草稿"&&MiniJson.Bool(result,"localOnly");}catch{return false;}});
                    Require(supervisor.Relay.ReceiveAll,"manual send must preserve combined reception");
                }
                TrayLog.Write("selftest: ux-manual-send selection+drafts+routes+phone-override=ok");
                TrayLog.Write("selftest: ux-private-route-binding=ok");TrayLog.Write("selftest: ux-captures="+captures);return true;
            }catch(Exception ex){TrayLog.Write("selftest: desktop-ux FAILED "+ex.ToString().Replace("\r\n"," | "));return false;}
        }
    }
}

