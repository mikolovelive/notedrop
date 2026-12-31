using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Net;
using System.Security.Cryptography;
using System.Text;
using System.Windows.Forms;

namespace NoteDrop {
    internal sealed class SendWindow : Form {
        private sealed class Attachment {internal string Name,Hash;internal byte[] Data;}
        private static readonly Dictionary<int,SendWindow> SharedWindows=new Dictionary<int,SendWindow>();
        internal static SendWindow Shared(int port,Func<bool> privacy,string root) {
            SendWindow window;if(!SharedWindows.TryGetValue(port,out window)||window.IsDisposed){window=new SendWindow(port,privacy,root);SharedWindows[port]=window;}return window;
        }
        internal static void FlushAllDrafts(){foreach(var window in SharedWindows.Values)if(!window.IsDisposed){if(window._sending)throw new IOException("正在保存内容，请完成后再退出。草稿已经保留。");window.SaveDraft();}}
        private readonly int _port;
        private readonly Func<bool> _privacyProvider;
        private readonly string _root;
        private readonly List<Attachment> _images=new List<Attachment>();
        private readonly HashSet<bool> _brokenDrafts=new HashSet<bool>();
        private readonly SoftSelect _modeChoice=new SoftSelect();
        private readonly SoftSelect _categoryChoice=new SoftSelect();
        private bool _updatingModeChoice,_updatingCategoryChoice;
        private string _draftCategory="";
        private readonly TextBox _input=new TextBox();
        private readonly ListBox _files=new ListBox();
        private readonly PictureBox _preview=new PictureBox();
        private readonly Label _status=new Label(),_modeHint=new Label(),_attachmentLabel=new Label();
        private readonly FlowLayoutPanel _buttons=new FlowLayoutPanel();
        private readonly SoftButton _send=new SoftButton(),_remove=new SoftButton(),_clear=new SoftButton();
        private readonly System.Windows.Forms.Timer _modeTimer=new System.Windows.Forms.Timer(),_draftTimer=new System.Windows.Forms.Timer();
        private bool _sending,_draftPrivate,_restoring,_dirty,_assetsDirty;
        internal string DraftText {get{return _input.Text;}set{_input.Text=value;}}
        internal int ImageCount {get{return _images.Count;}}
        internal bool Sending {get{return _sending;}}
        internal bool DraftPrivate {get{return _draftPrivate;}}
        internal void RecheckMode(){UpdateMode();}
        internal void FlushDraft(){SaveDraft();}
        internal void FocusInput(){_input.Focus();_input.SelectionStart=_input.TextLength;}
        internal void PrefillFromClipboard(){
            if(_sending)return;
            try{
                if(Clipboard.ContainsImage()||Clipboard.ContainsFileDropList()){PasteImages();}
                else if(Clipboard.ContainsText()){
                    var clip=Clipboard.GetText();
                    if(!string.IsNullOrEmpty(clip)){
                        _input.Text=string.IsNullOrWhiteSpace(_input.Text)?clip:(_input.Text.TrimEnd()+"\r\n"+clip);
                        _status.Text="已从剪贴板填入，按 Ctrl+Enter 发送。";
                    }
                }
            }catch{}
            FocusInput();
        }
        internal SendWindow(int port,Func<bool> privacyProvider=null,string archiveRoot=null) {
            Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
            _port=port;_privacyProvider=privacyProvider;_root=archiveRoot;
            _draftPrivate=privacyProvider==null||privacyProvider();
            Text="发到手机 · 随记";Size=new Size(760,640);MinimumSize=new Size(670,550);Font=TypeFace.Ui(10);BackColor=Palette.Bg;
            StartPosition=FormStartPosition.CenterScreen;AutoScaleMode=AutoScaleMode.Dpi;AutoScaleDimensions=new SizeF(96,96);KeyPreview=true;
            BuildUi();TryLoadDraft(_draftPrivate);
            _input.TextChanged+=(o,e)=>{if(!_restoring){_dirty=true;_draftTimer.Stop();_draftTimer.Start();}UpdateButtons();};
            _draftTimer.Interval=600;_draftTimer.Tick+=(o,e)=>{_draftTimer.Stop();try{SaveDraft();}catch(Exception ex){_status.Text="草稿暂未落盘，请保留窗口："+ex.Message;}};
            _modeTimer.Interval=800;_modeTimer.Tick+=(o,e)=>UpdateMode();_modeTimer.Start();
            Shown+=(o,e)=>{UpdateMode();_input.Focus();};
            KeyDown+=(o,e)=>{
                if(e.Control&&e.KeyCode==Keys.Enter){e.SuppressKeyPress=true;DoSend();}
                else if(e.Control&&e.KeyCode==Keys.V&&!_sending&&(Clipboard.ContainsImage()||Clipboard.ContainsFileDropList())){e.SuppressKeyPress=true;PasteImages();}
                else if(e.KeyCode==Keys.Delete&&_files.Focused){e.SuppressKeyPress=true;RemoveSelected();}
                else if(e.KeyCode==Keys.Escape){e.SuppressKeyPress=true;Close();}
            };
            FormClosing+=(o,e)=>{
                if(_sending&&e.CloseReason==CloseReason.UserClosing){e.Cancel=true;_status.Text="正在保存，请稍候。";return;}
                try{SaveDraft();}catch(Exception ex){if(e.CloseReason==CloseReason.UserClosing){e.Cancel=true;_status.Text="草稿保存失败，暂不关闭："+ex.Message;return;}}
                if(e.CloseReason==CloseReason.UserClosing){e.Cancel=true;Hide();ShowInTaskbar=false;}
            };
            UpdateMode();UpdateButtons();
        }
        private void BuildUi(){
            var grid=new TableLayoutPanel{Dock=DockStyle.Fill,Padding=new Padding(18),ColumnCount=1,RowCount=6};grid.ColumnStyles.Add(new ColumnStyle(SizeType.Percent,100));
            grid.RowStyles.Add(new RowStyle(SizeType.Absolute,64));grid.RowStyles.Add(new RowStyle(SizeType.Percent,100));grid.RowStyles.Add(new RowStyle(SizeType.Absolute,32));
            grid.RowStyles.Add(new RowStyle(SizeType.Absolute,158));grid.RowStyles.Add(new RowStyle(SizeType.Absolute,50));grid.RowStyles.Add(new RowStyle(SizeType.Absolute,46));
            var header=new TableLayoutPanel{Dock=DockStyle.Fill,ColumnCount=3,RowCount=2};header.ColumnStyles.Add(new ColumnStyle(SizeType.Percent,100));header.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute,150));header.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute,210));header.RowStyles.Add(new RowStyle(SizeType.Absolute,34));header.RowStyles.Add(new RowStyle(SizeType.Percent,100));header.Controls.Add(DesktopUi.Label("发到手机",18,true),0,0);
            _categoryChoice.Dock=DockStyle.Fill;_categoryChoice.AccessibleName="发送分类";
            _categoryChoice.SetItems(new[]{"分类：未分类"},0);
            _categoryChoice.SelectedIndexChanged+=(o,e)=>{if(!_updatingCategoryChoice&&_categoryChoice.SelectedIndex>=0){_draftCategory=_categoryChoice.SelectedIndex==0?"":_categoryChoice.SelectedItem.ToString();if(!_restoring){_dirty=true;_draftTimer.Stop();_draftTimer.Start();}}};
            header.Controls.Add(_categoryChoice,1,0);
            _modeChoice.Dock=DockStyle.Fill;_modeChoice.AccessibleName="发送模式";
            _modeChoice.SetItems(new[]{"发送：隐私直连","发送：通用中转","发送：自动跟随手机"},0);
            _modeChoice.SelectedIndexChanged+=(o,e)=>{if(!_updatingModeChoice&&_modeChoice.SelectedIndex>=0)SelectSendMode(_modeChoice.SelectedIndex==0?"direct":_modeChoice.SelectedIndex==1?"cloud":"auto");};header.Controls.Add(_modeChoice,2,0);
            _modeHint.Dock=DockStyle.Fill;_modeHint.AutoEllipsis=true;_modeHint.ForeColor=Palette.TextSub;header.Controls.Add(_modeHint,0,1);header.SetColumnSpan(_modeHint,3);grid.Controls.Add(header,0,0);
            var card=new SoftCard{Dock=DockStyle.Fill,Padding=new Padding(12),Margin=new Padding(0)};
            _input.Multiline=true;_input.ScrollBars=ScrollBars.Vertical;_input.Dock=DockStyle.Fill;_input.BorderStyle=BorderStyle.None;_input.BackColor=Palette.Card;_input.ForeColor=Palette.TextMain;_input.Font=TypeFace.Ui(11);card.Controls.Add(_input);grid.Controls.Add(card,0,1);
            _attachmentLabel.Dock=DockStyle.Fill;_attachmentLabel.TextAlign=ContentAlignment.MiddleLeft;_attachmentLabel.ForeColor=Palette.TextSub;grid.Controls.Add(_attachmentLabel,0,2);
            var assets=new TableLayoutPanel{Dock=DockStyle.Fill,ColumnCount=2,RowCount=1,Margin=new Padding(0)};assets.ColumnStyles.Add(new ColumnStyle(SizeType.Percent,60));assets.ColumnStyles.Add(new ColumnStyle(SizeType.Percent,40));
            _files.Dock=DockStyle.Fill;_files.BorderStyle=BorderStyle.None;_files.BackColor=Palette.Card;_files.ForeColor=Palette.TextMain;_files.DrawMode=DrawMode.OwnerDrawFixed;_files.ItemHeight=34;
            _files.DrawItem+=(o,e)=>{if(e.Index<0)return;e.DrawBackground();var rectangle=new Rectangle(e.Bounds.X+8,e.Bounds.Y,e.Bounds.Width-16,e.Bounds.Height);TextRenderer.DrawText(e.Graphics,_files.Items[e.Index].ToString(),Font,rectangle,(e.State&DrawItemState.Selected)!=0?SystemColors.HighlightText:Palette.TextMain,TextFormatFlags.VerticalCenter|TextFormatFlags.EndEllipsis);e.DrawFocusRectangle();};
            _files.SelectedIndexChanged+=(o,e)=>{ShowPreview();UpdateButtons();};_preview.Dock=DockStyle.Fill;_preview.SizeMode=PictureBoxSizeMode.Zoom;_preview.BackColor=Palette.Field;assets.Controls.Add(_files,0,0);assets.Controls.Add(_preview,1,0);grid.Controls.Add(assets,0,3);
            _buttons.Dock=DockStyle.Fill;_buttons.WrapContents=false;
            _buttons.Controls.Add(DesktopUi.Button("添加图片…",104,(o,e)=>PickImages()));_buttons.Controls.Add(DesktopUi.Button("粘贴图片",100,(o,e)=>PasteImages()));
            _remove.Text="移除选中";_remove.Size=new Size(108,36);_remove.Margin=new Padding(4);_remove.Click+=(o,e)=>RemoveSelected();_buttons.Controls.Add(_remove);
            _clear.Text="清空草稿";_clear.Size=new Size(100,36);_clear.Margin=new Padding(4);_clear.Click+=(o,e)=>{if(MessageBox.Show(this,"只清空当前模式的文字和选图，另一种模式的草稿保留。","清空这份草稿？",MessageBoxButtons.OKCancel,MessageBoxIcon.Question)==DialogResult.OK){_input.Clear();_images.Clear();_assetsDirty=true;RefreshFiles();PersistChanges();}};_buttons.Controls.Add(_clear);
            _send.Text="发送到手机";_send.Size=new Size(124,36);_send.Margin=new Padding(4);_send.Primary=true;_send.Click+=(o,e)=>DoSend();_buttons.Controls.Add(_send);grid.Controls.Add(_buttons,0,4);
            _status.Dock=DockStyle.Fill;_status.ForeColor=Palette.TextSub;_status.Text="Ctrl+Enter 发送 · Esc 收起，草稿保留\r\n图片可拖入或 Ctrl+V 粘贴，最多 8 张 / 总计 20 MB。";grid.Controls.Add(_status,0,5);Controls.Add(grid);
            foreach(Control target in new Control[]{this,_input,_files,_preview}){target.AllowDrop=true;target.DragEnter+=(o,e)=>e.Effect=!_sending&&e.Data.GetDataPresent(DataFormats.FileDrop)?DragDropEffects.Copy:DragDropEffects.None;target.DragDrop+=(o,e)=>{if(!_sending&&e.Data.GetDataPresent(DataFormats.FileDrop))AddPaths((string[])e.Data.GetData(DataFormats.FileDrop));};}
        }
        private string DraftDirectory(bool privacy){return _root==null?null:Path.Combine(_root,"state","desktop-drafts",privacy?"private":"general");}
        private static string Hash(byte[] bytes){using(var hash=SHA256.Create())return BitConverter.ToString(hash.ComputeHash(bytes)).Replace("-","").ToLowerInvariant();}
        private bool TryLoadDraft(bool privacy){
            if(_root==null){_draftPrivate=privacy;return true;}
            string dir=DraftDirectory(privacy),path=Path.Combine(dir,"draft.json");var images=new List<Attachment>();string text="",category="";
            try{
                if(File.Exists(path)){
                    string raw=File.ReadAllText(path,Encoding.UTF8);if(MiniJson.Str(raw,"schema")!="note.desktop-draft.v1")throw new IOException("草稿格式无法识别，原文件已保留");text=MiniJson.Str(raw,"text");category=MiniJson.Str(raw,"category");long total=0;
                    foreach(string obj in DesktopUi.Objects(raw,"images")){
                        string hash=MiniJson.Str(obj,"sha256");if(hash.Length!=64||!System.Text.RegularExpressions.Regex.IsMatch(hash,"^[0-9a-f]{64}$"))throw new IOException("草稿图片索引无效");
                        string file=Path.Combine(dir,hash+".bin");var info=new FileInfo(file);if(!info.Exists||info.Length<=0||info.Length>10*1024*1024||(total+=info.Length)>20*1024*1024||images.Count>=8)throw new IOException("草稿图片缺失或超限，原文件已保留");
                        byte[] data=File.ReadAllBytes(file);if(Hash(data)!=hash)throw new IOException("草稿图片校验失败，原文件已保留");images.Add(new Attachment{Name=Path.GetFileName(MiniJson.Str(obj,"name")),Hash=hash,Data=data});
                    }
                }
                _restoring=true;_input.Text=text;_draftCategory=category;_images.Clear();_images.AddRange(images);_draftPrivate=privacy;_dirty=false;_assetsDirty=false;RefreshFiles();RefreshCategories(privacy,category);_restoring=false;_brokenDrafts.Remove(privacy);return true;
            }catch(Exception ex){_brokenDrafts.Add(privacy);_restoring=false;_status.Text="无法切换草稿，已有内容保留："+ex.Message;return false;}
        }
        private void SaveDraft(){
            if(_root==null)return;
            if(_brokenDrafts.Contains(_draftPrivate))throw new IOException("原草稿读取失败，已阻止覆盖，请保留原文件恢复");
            if(!_dirty&&!_assetsDirty)return;
            string dir=DraftDirectory(_draftPrivate);Directory.CreateDirectory(dir);var used=new HashSet<string>();var body=new StringBuilder("{\"schema\":\"note.desktop-draft.v1\",\"text\":"+DesktopUi.Quote(_input.Text)+",\"category\":"+DesktopUi.Quote(_draftCategory)+",\"images\":[");
            for(int i=0;i<_images.Count;i++){
                var image=_images[i];string file=Path.Combine(dir,image.Hash+".bin");used.Add(Path.GetFileName(file));
                if(_assetsDirty&&(!File.Exists(file)||Hash(File.ReadAllBytes(file))!=image.Hash))DesktopUi.AtomicWrite(file,image.Data);
                if(i>0)body.Append(',');body.Append("{\"name\":").Append(DesktopUi.Quote(image.Name)).Append(",\"sha256\":").Append(DesktopUi.Quote(image.Hash)).Append('}');
            }
            body.Append("]}");DesktopUi.AtomicWrite(Path.Combine(dir,"draft.json"),Encoding.UTF8.GetBytes(body.ToString()));
            if(_assetsDirty)foreach(string file in Directory.GetFiles(dir,"*.bin"))if(System.Text.RegularExpressions.Regex.IsMatch(Path.GetFileName(file),"^[0-9a-f]{64}\\.bin$")&&!used.Contains(Path.GetFileName(file))){try{File.Delete(file);}catch(IOException){}catch(UnauthorizedAccessException){}}
            _dirty=false;_assetsDirty=false;
        }
        private void PersistChanges(){_dirty=true;try{SaveDraft();}catch(Exception ex){_status.Text="草稿保留在窗口，落盘失败："+ex.Message;}}
        private string SendPreference(){
            if(_root==null)return "auto";string path=Path.Combine(_root,"state","transfer-policy.json");
            if(!File.Exists(path))return "auto";string mode=MiniJson.Str(File.ReadAllText(path),"mode");
            if(mode!="direct"&&mode!="cloud"&&mode!="auto")throw new IOException("发送模式配置无效");return mode;
        }
        internal void SelectSendMode(string mode){
            if(_sending)return;
            try{
                SaveDraft();
                using(var wc=new LocalWebClient()){wc.Headers[HttpRequestHeader.ContentType]="application/json";wc.UploadString("http://127.0.0.1:"+_port+"/api/v1/transfer-policy","POST","{\"mode\":"+DesktopUi.Quote(mode)+",\"receiveAll\":true}");}
                UpdateMode();_status.Text="已选择"+(mode=="direct"?"隐私直连":mode=="cloud"?"通用中转":"自动跟随手机")+"；两种模式的接收保持开启。";
            }catch(Exception ex){UpdateMode();_status.Text="发送模式未切换，草稿保留："+ex.Message;}
        }
        private void UpdateMode(){
            if(_sending)return;bool privacy=_draftPrivate;
            try{if(_privacyProvider!=null)privacy=_privacyProvider();}catch{_modeHint.Text="模式暂不可读，隐私草稿不会上传云端";return;}
            if(privacy!=_draftPrivate){try{SaveDraft();if(!TryLoadDraft(privacy))return;_status.Text="已切换到"+(privacy?"隐私":"通用")+"草稿，另一种模式的内容保留。";}catch(Exception ex){_status.Text="草稿未切换："+ex.Message;return;}}
            try{string preference=SendPreference();_updatingModeChoice=true;_modeChoice.SelectedIndex=preference=="direct"?0:preference=="cloud"?1:2;}catch{_modeHint.Text="暂时无法读取发送模式，草稿保留";return;}finally{_updatingModeChoice=false;}
            _modeChoice.Enabled=!_sending;_categoryChoice.Enabled=!_sending;_modeHint.Text=(_draftPrivate?"隐私草稿 · 内容仅直连":"通用草稿 · 通过云端中转")+" · 接收包含隐私和通用内容";UpdateButtons();
        }
        private void RefreshCategories(bool privacy, string selected) {
            var items = new List<string>();
            try {
                string raw = DesktopUi.Get("http://127.0.0.1:" + _port + "/api/v1/categories?mode=" + (privacy ? "direct" : "cloud"));
                items = DesktopUi.Strings(raw, "items");
            } catch {
                items = new List<string>(new[] { "日常", "灵感", "工作", "收藏" });
            }
            _updatingCategoryChoice = true;
            _categoryChoice.Items.Clear();
            _categoryChoice.Items.Add("分类：未分类");
            foreach (string c in items) _categoryChoice.Items.Add(c);
            int idx = string.IsNullOrEmpty(selected) ? 0 : items.IndexOf(selected) + 1;
            _categoryChoice.SelectedIndex = idx >= 0 ? idx : 0;
            _draftCategory = _categoryChoice.SelectedIndex == 0 ? "" : _categoryChoice.SelectedItem.ToString();
            _updatingCategoryChoice = false;
        }
        private void UpdateButtons(){bool content=_input.Text.Trim().Length>0||_images.Count>0;_send.Enabled=!_sending&&content;_remove.Enabled=!_sending&&_files.SelectedIndex>=0;_clear.Enabled=!_sending&&content;}
        private void PickImages(){using(var picker=new OpenFileDialog{Multiselect=true,Title="选择发到手机的图片",Filter="图片|*.png;*.jpg;*.jpeg;*.webp;*.gif;*.bmp"})if(picker.ShowDialog(this)==DialogResult.OK)AddPaths(picker.FileNames);}
        private void AddPaths(IEnumerable<string> paths){try{foreach(string path in paths){string ext=Path.GetExtension(path).ToLowerInvariant();if(!"|.png|.jpg|.jpeg|.webp|.gif|.bmp|".Contains("|"+ext+"|"))throw new IOException("请选择图片文件");if(new FileInfo(path).Length>10*1024*1024)throw new IOException("单张图片不能超过 10 MB");AddImage(Path.GetFileName(path),File.ReadAllBytes(path));}}catch(Exception ex){_status.Text="部分图片未添加："+ex.Message;}}
        private void PasteImages(){if(_sending)return;try{if(Clipboard.ContainsFileDropList()){var paths=new List<string>();foreach(string path in Clipboard.GetFileDropList())paths.Add(path);AddPaths(paths);}else if(Clipboard.ContainsImage()){using(var image=Clipboard.GetImage())using(var stream=new MemoryStream()){image.Save(stream,ImageFormat.Png);AddImage("截图.png",stream.ToArray());}}else _status.Text="剪贴板里没有图片，可复制图片文件或截图后粘贴。";}catch(Exception ex){_status.Text="粘贴失败："+ex.Message;}}
        internal void AddImage(string name,byte[] data){
            string hash=Hash(data);for(int i=0;i<_images.Count;i++)if(_images[i].Hash==hash){_files.SelectedIndex=i;_status.Text="这张图片已在当前草稿中";return;}
            long total=data.Length;foreach(var image in _images)total+=image.Data.Length;
            if(_images.Count>=8||data.Length==0||data.Length>10*1024*1024||total>20*1024*1024)throw new IOException("最多 8 张，单张 10 MB，总计 20 MB。");
            _images.Add(new Attachment{Name=Path.GetFileName(name),Hash=hash,Data=data});_assetsDirty=true;RefreshFiles();_files.SelectedIndex=_images.Count-1;PersistChanges();_status.Text=_preview.Image==null?"已添加图片，当前格式暂不可预览，发送时会再次校验。":"已添加图片；可逐张检查、移除，或添加文字一起发送。";
        }
        private void RemoveSelected(){if(_sending||_files.SelectedIndex<0)return;int index=_files.SelectedIndex;_images.RemoveAt(index);_assetsDirty=true;RefreshFiles();if(_images.Count>0)_files.SelectedIndex=Math.Min(index,_images.Count-1);PersistChanges();}
        private void RefreshFiles(){int index=_files.SelectedIndex;_files.Items.Clear();long total=0;foreach(var image in _images){_files.Items.Add(image.Name+" · "+((image.Data.Length+1023)/1024)+" KB");total+=image.Data.Length;}_attachmentLabel.Text=_images.Count==0?"图片 · 拖入图片，或 Ctrl+V 粘贴截图":"图片 · "+_images.Count+" / 8 张 · "+(total/1024.0/1024).ToString("0.0")+" / 20 MB";if(_images.Count>0)_files.SelectedIndex=Math.Max(0,Math.Min(index,_images.Count-1));else ShowPreview();UpdateButtons();}
        private void ShowPreview(){var old=_preview.Image;_preview.Image=null;if(old!=null)old.Dispose();if(_files.SelectedIndex<0||_files.SelectedIndex>=_images.Count)return;try{using(var ms=new MemoryStream(_images[_files.SelectedIndex].Data))using(var image=Image.FromStream(ms))_preview.Image=new Bitmap(image);}catch{_status.Text="此图片暂不可预览，发送时会再次校验。";}}
        internal void DoSend(){
            if(_sending)return;UpdateMode();
            try{if(_privacyProvider!=null&&_privacyProvider()!=_draftPrivate){_status.Text="草稿尚未完成模式切换，当前内容已保留，请稍后重试。";return;}}catch{_status.Text="暂时无法确认模式，草稿已保留。";return;}
            if(_input.Text.Trim().Length==0&&_images.Count==0){_status.Text="先写文字或添加图片";return;}
            try{SaveDraft();}catch(Exception ex){_status.Text="草稿无法保存，请稍后重试："+ex.Message;return;}
            var body=new StringBuilder("{\"sendMode\":"+DesktopUi.Quote(_draftPrivate?"direct":"cloud")+",\"text\":"+DesktopUi.Quote(_input.Text)+",\"category\":"+DesktopUi.Quote(_draftCategory)+",\"localOnly\":"+(_draftPrivate?"true":"false")+",\"images\":[");
            for(int i=0;i<_images.Count;i++){if(i>0)body.Append(',');body.Append("{\"base64\":\"").Append(Convert.ToBase64String(_images[i].Data)).Append("\"}");}body.Append("]}");
            var wc=new LocalWebClient();wc.Headers[HttpRequestHeader.ContentType]="application/json; charset=utf-8";_sending=true;_modeChoice.Enabled=false;_buttons.Enabled=false;_files.Enabled=false;_input.ReadOnly=true;_status.Text="正在把文字和图片保存到电脑…";
            wc.UploadStringCompleted+=(o,e)=>{
                Action complete=()=>{
                    if(IsDisposed){wc.Dispose();return;}
                    try{
                        if(e.Error!=null||e.Cancelled){_status.Text="保存失败，草稿已保留："+(e.Error==null?"已取消":e.Error.Message);return;}
                        // Keep mode switching locked until this exact draft has been cleared and saved.
                        _restoring=true;_input.Clear();_images.Clear();_restoring=false;_dirty=true;_assetsDirty=true;RefreshFiles();
                        try{SaveDraft();}catch(Exception ex){_status.Text="内容已保存，但草稿清理失败，请勿重复发送："+ex.Message;return;}
                        _status.Text=MiniJson.Bool(e.Result,"localOnly")?"上条内容已在电脑保存 · 隐私直连，等待手机同步。":"上条内容已在电脑保存 · 通用中转，等待手机同步。";
                    }finally{
                        _sending=false;wc.Dispose();_modeChoice.Enabled=true;_buttons.Enabled=true;_files.Enabled=true;_input.ReadOnly=false;UpdateMode();UpdateButtons();
                    }
                };
                if(IsDisposed){wc.Dispose();return;}
                if(IsHandleCreated&&InvokeRequired){try{BeginInvoke(complete);}catch(InvalidOperationException){wc.Dispose();}}else complete();
            };
            try{wc.UploadStringAsync(new Uri("http://127.0.0.1:"+_port+"/api/v1/desktop-message"),"POST",body.ToString());}catch(Exception ex){wc.Dispose();_sending=false;_modeChoice.Enabled=true;_buttons.Enabled=true;_files.Enabled=true;_input.ReadOnly=false;UpdateButtons();_status.Text="保存失败，草稿已保留："+ex.Message;}
        }
        protected override void Dispose(bool disposing){if(disposing){_modeTimer.Dispose();_draftTimer.Dispose();try{SaveDraft();}catch{}if(_preview.Image!=null){_preview.Image.Dispose();_preview.Image=null;}}base.Dispose(disposing);}
    }
}
