using System;
using System.Collections.Generic;
using System.Drawing;
using System.IO;
using System.Net;
using System.Threading;
using System.Windows.Forms;

namespace NoteDrop {
    internal sealed class ArchiveWindow : Form {
        private static readonly Dictionary<int,ArchiveWindow> Windows=new Dictionary<int,ArchiveWindow>();
        internal static ArchiveWindow Shared(int port,string root,bool? privacy=null){ArchiveWindow window;if(!Windows.TryGetValue(port,out window)||window.IsDisposed){window=new ArchiveWindow(port,root,privacy);Windows[port]=window;}return window;}

        private sealed class Row {
            internal string Id, Text, Lane, Source, Category;
            internal long CreatedAt;
            internal int Images;
            internal bool Private;
            internal bool Pinned;
        }
        private readonly int _port;
        private readonly string _root;
        private readonly List<Row> _rows=new List<Row>();
        private readonly HashSet<string> _ids=new HashSet<string>();
        private readonly List<string> _images=new List<string>();
        private SoftSearchBox _query;
        private TextBox _preview;
        private SoftSelect _mode,_source,_lane,_category,_tagFilter,_rowCategory;
        private SoftChipToggle _onlyImages;
        private ListView _list;
        private Label _summary,_feedback,_imageLabel;
        private SoftButton _more,_copyText,_copyImage,_pinRow,_prev,_next,_applyCategory;
        private bool _updatingCategoryFilter,_updatingTagFilter;
        private Panel _imagePanel;
        private TableLayoutPanel _previewGrid;
        private PictureBox _picture;
        private readonly System.Windows.Forms.Timer _debounce=new System.Windows.Forms.Timer();
        private int _offset,_generation,_imageIndex;
        private bool _loading,_hasMore;
        internal int LoadedCount { get { return _rows.Count; } }
        internal string SearchText { get { return _query.Text; } set { _query.Text=value; } }
        internal bool Loading { get { return _loading; } }

        internal ArchiveWindow(int port,string root,bool? privacy=null) {
            Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
            _port=port;_root=root;Text="历史记录 · 随记";Size=new Size(1060,720);MinimumSize=new Size(840,540);
            Font=TypeFace.Ui(9.5f);BackColor=Palette.Bg;StartPosition=FormStartPosition.CenterScreen;
            AutoScaleMode=AutoScaleMode.Dpi;AutoScaleDimensions=new SizeF(96,96);KeyPreview=true;
            BuildUi();_mode.SelectedIndex=privacy.HasValue?(privacy.Value?1:2):0;RefreshCategoryFilter();RefreshTagFilter();
            _debounce.Interval=280;_debounce.Tick+=(o,e)=>{_debounce.Stop();LoadRows(true);};
            _query.TextChanged+=(o,e)=>QueueSearch();_mode.SelectedIndexChanged+=(o,e)=>{RefreshCategoryFilter();QueueSearch();};
            _source.SelectedIndexChanged+=(o,e)=>QueueSearch();_lane.SelectedIndexChanged+=(o,e)=>QueueSearch();_category.SelectedIndexChanged+=(o,e)=>{if(!_updatingCategoryFilter)QueueSearch();};_tagFilter.SelectedIndexChanged+=(o,e)=>{if(!_updatingTagFilter)QueueSearch();};_onlyImages.CheckedChanged+=(o,e)=>QueueSearch();
            Shown+=(o,e)=>LoadRows(true);
            KeyDown+=(o,e)=>{
                if(e.Control&&e.KeyCode==Keys.F){FocusSearch();e.SuppressKeyPress=true;}
                else if(e.KeyCode==Keys.F5){LoadRows(true);e.SuppressKeyPress=true;}
                else if(e.Control&&e.Shift&&e.KeyCode==Keys.C){CopyImage();e.SuppressKeyPress=true;}
                else if(e.Control&&e.KeyCode==Keys.C&&_list.Focused){CopyText();e.SuppressKeyPress=true;}
                else if(e.KeyCode==Keys.Escape){Close();e.SuppressKeyPress=true;}
            };
        }
        internal void RefreshHistory(){RefreshTagFilter();if(!_loading)LoadRows(true);}
        internal void FocusSearch(){_query.FocusAndSelectAll();}
        private void QueueSearch(){_generation++;_debounce.Stop();_debounce.Start();}
        private SoftSelect Choice(string[] items,int width){var c=new SoftSelect{Width=width,Margin=new Padding(4,5,4,0)};c.SetItems(items,0);return c;}
        private void BuildUi(){
            var root=new TableLayoutPanel{Dock=DockStyle.Fill,Padding=new Padding(16),ColumnCount=1,RowCount=5};root.ColumnStyles.Add(new ColumnStyle(SizeType.Percent,100));
            foreach(float height in new float[]{50,44,28})root.RowStyles.Add(new RowStyle(SizeType.Absolute,height));root.RowStyles.Add(new RowStyle(SizeType.Percent,100));root.RowStyles.Add(new RowStyle(SizeType.Absolute,46));
            var title=new TableLayoutPanel{Dock=DockStyle.Fill,ColumnCount=2,RowCount=1};title.ColumnStyles.Add(new ColumnStyle(SizeType.Percent,100));title.ColumnStyles.Add(new ColumnStyle(SizeType.AutoSize));title.Controls.Add(DesktopUi.Label("历史记录",18,true),0,0);
            var titleActions=new FlowLayoutPanel{AutoSize=true,WrapContents=false,Padding=new Padding(0,2,0,2)};titleActions.Controls.Add(DesktopUi.Button("刷新",84,(o,e)=>LoadRows(true)));titleActions.Controls.Add(DesktopUi.Button("打开所在目录",132,(o,e)=>OpenFolder()));title.Controls.Add(titleActions,1,0);root.Controls.Add(title,0,0);
            var filters=new TableLayoutPanel{Dock=DockStyle.Fill,ColumnCount=8,RowCount=1};filters.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute,44));filters.ColumnStyles.Add(new ColumnStyle(SizeType.Percent,100));
            foreach(float w in new float[]{104,104,88,108,108,86})filters.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute,w));
            filters.Controls.Add(new Label{Text="搜索",Dock=DockStyle.Fill,TextAlign=ContentAlignment.MiddleLeft,AutoSize=false,Margin=new Padding(0)},0,0);_query=new SoftSearchBox{Dock=DockStyle.Fill,Margin=new Padding(4,5,8,5)};filters.Controls.Add(_query,1,0);
            _mode=Choice(new[]{"全部模式","隐私内容","通用内容"},96);_source=Choice(new[]{"全部方向","手机发来","电脑发出"},96);_lane=Choice(new[]{"全部类型","速传","随记"},80);_category=Choice(new[]{"全部分类","未分类"},100);_tagFilter=Choice(new[]{"全部标签"},100);
            _onlyImages=new SoftChipToggle("仅图片"){Width=80,Margin=new Padding(4,5,0,0)};
            filters.Controls.Add(_mode,2,0);filters.Controls.Add(_source,3,0);filters.Controls.Add(_lane,4,0);filters.Controls.Add(_category,5,0);filters.Controls.Add(_tagFilter,6,0);filters.Controls.Add(_onlyImages,7,0);root.Controls.Add(filters,0,1);
            _summary=new Label{Dock=DockStyle.Fill,ForeColor=Palette.TextSub,TextAlign=ContentAlignment.MiddleLeft,Text="输入文字或标签，在全部历史中查找"};root.Controls.Add(_summary,0,2);
            var split=new TableLayoutPanel{Dock=DockStyle.Fill,ColumnCount=2,RowCount=1};split.ColumnStyles.Add(new ColumnStyle(SizeType.Percent,51));split.ColumnStyles.Add(new ColumnStyle(SizeType.Percent,49));
            var listCard=new SoftCard{Dock=DockStyle.Fill,Padding=new Padding(6),Margin=new Padding(0,0,10,0)};
            _list=new ListView{Dock=DockStyle.Fill,View=View.Details,FullRowSelect=true,MultiSelect=false,HideSelection=false,BorderStyle=BorderStyle.None,BackColor=Palette.Card,ForeColor=Palette.TextMain};
            _list.Columns.Add("时间",96);_list.Columns.Add("方向 / 模式",100);_list.Columns.Add("类型",48);_list.Columns.Add("分类",74);_list.Columns.Add("内容",180);
            _list.Resize+=(o,e)=>FitColumns();
            _list.SelectedIndexChanged+=(o,e)=>ShowRow(_list.SelectedItems.Count>0?_list.SelectedItems[0].Tag as Row:null);
            _list.DoubleClick+=(o,e)=>{if(_images.Count>0)ImageViewerWindow.Open(_images[_imageIndex]);};listCard.Controls.Add(_list);split.Controls.Add(listCard,0,0);
            var previewCard=new SoftCard{Dock=DockStyle.Fill,Padding=new Padding(14),Margin=new Padding(0)};
            _previewGrid=new TableLayoutPanel{Dock=DockStyle.Fill,ColumnCount=1,RowCount=3};_previewGrid.ColumnStyles.Add(new ColumnStyle(SizeType.Percent,100));
            _previewGrid.RowStyles.Add(new RowStyle(SizeType.Percent,100));_previewGrid.RowStyles.Add(new RowStyle(SizeType.Percent,0));_previewGrid.RowStyles.Add(new RowStyle(SizeType.Absolute,78));
            _preview=new TextBox{Multiline=true,ReadOnly=true,ScrollBars=ScrollBars.Vertical,Dock=DockStyle.Fill,BorderStyle=BorderStyle.None,BackColor=Palette.Card,ForeColor=Palette.TextMain,Font=TypeFace.Ui(11),Text="选择左侧记录查看文字与图片"};
            _previewGrid.Controls.Add(_preview,0,0);
            _imagePanel=new Panel{Dock=DockStyle.Fill,BackColor=Palette.Card,Visible=false};
            var nav=new TableLayoutPanel{Dock=DockStyle.Bottom,Height=42,ColumnCount=3,RowCount=1};nav.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute,78));nav.ColumnStyles.Add(new ColumnStyle(SizeType.Percent,100));nav.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute,78));
            _prev=DesktopUi.Button("上一张",70,(o,e)=>ShowImage(_imageIndex-1));_next=DesktopUi.Button("下一张",70,(o,e)=>ShowImage(_imageIndex+1));
            _imageLabel=new Label{Dock=DockStyle.Fill,TextAlign=ContentAlignment.MiddleCenter,AutoEllipsis=true,ForeColor=Palette.TextSub};nav.Controls.Add(_prev,0,0);nav.Controls.Add(_imageLabel,1,0);nav.Controls.Add(_next,2,0);
            _picture=new PictureBox{Dock=DockStyle.Fill,SizeMode=PictureBoxSizeMode.Zoom,BackColor=Palette.Field,Cursor=Cursors.Hand};
            _picture.MouseClick+=(o,e)=>{if(e.Button==MouseButtons.Left&&_images.Count>0)ImageViewerWindow.Open(_images[_imageIndex]);};ImageClipboard.Attach(_picture,OpenFolder);
            _imagePanel.Controls.Add(_picture);_imagePanel.Controls.Add(nav);_previewGrid.Controls.Add(_imagePanel,0,1);
            var actions=new FlowLayoutPanel{Dock=DockStyle.Fill,WrapContents=true,Padding=new Padding(0,2,0,0)};_copyText=DesktopUi.Button("复制文字",88,(o,e)=>CopyText(),true);_copyImage=DesktopUi.Button("复制图片",88,(o,e)=>CopyImage());_pinRow=DesktopUi.Button("置顶",76,(o,e)=>ToggleRowPin());_copyText.Enabled=false;_copyImage.Enabled=false;_pinRow.Enabled=false;
            _rowCategory=Choice(new[]{"未分类"},98);_rowCategory.Enabled=false;_applyCategory=DesktopUi.Button("改分类",72,(o,e)=>ApplyRowCategory());_applyCategory.Enabled=false;
            actions.Controls.Add(_copyText);actions.Controls.Add(_copyImage);actions.Controls.Add(_pinRow);actions.Controls.Add(_rowCategory);actions.Controls.Add(_applyCategory);_previewGrid.Controls.Add(actions,0,2);
            previewCard.Controls.Add(_previewGrid);split.Controls.Add(previewCard,1,0);root.Controls.Add(split,0,3);
            var bottom=new TableLayoutPanel{Dock=DockStyle.Fill,ColumnCount=2,RowCount=1};bottom.ColumnStyles.Add(new ColumnStyle(SizeType.Percent,100));bottom.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute,166));
            _feedback=new Label{Dock=DockStyle.Fill,TextAlign=ContentAlignment.MiddleLeft,ForeColor=Palette.TextSub,Text="Ctrl+F 搜索 · F5 刷新 · 图片可点击放大，或右键复制"};_more=DesktopUi.Button("加载更多",154,(o,e)=>LoadRows(false));_more.Enabled=false;
            bottom.Controls.Add(_feedback,0,0);bottom.Controls.Add(_more,1,0);root.Controls.Add(bottom,0,4);Controls.Add(root);
        }
        private void LoadRows(bool reset){
            _debounce.Stop();if(!reset&&(_loading||!_hasMore))return;
            int generation=reset?++_generation:_generation;int offset=reset?0:_offset;
            string[] modes={"","direct","cloud"},sources={"","phone","desktop"},lanes={"","chat","note"};
            string catQuery=_category.SelectedIndex<=0?"":_category.SelectedIndex==1?"&category=__uncategorized__":"&category="+Uri.EscapeDataString(_category.SelectedItem.ToString());
            string tagQuery=_tagFilter.SelectedIndex<=0?"":"&tag="+Uri.EscapeDataString(_tagFilter.SelectedItem.ToString().TrimStart('#'));
            string url="http://127.0.0.1:"+_port+"/api/v1/desktop-history?limit=100&offset="+offset+"&q="+Uri.EscapeDataString(_query.Text)+"&mode="+modes[_mode.SelectedIndex]+"&source="+sources[_source.SelectedIndex]+"&lane="+lanes[_lane.SelectedIndex]+catQuery+tagQuery+"&images="+(_onlyImages.Checked?"true":"false");
            string selected=_list.SelectedItems.Count>0?((_list.SelectedItems[0].Tag as Row).Id):null;
            _loading=true;_more.Enabled=false;_summary.Text="正在查找历史…";
            ThreadPool.QueueUserWorkItem(o=>{
                string body=null,error=null;try{body=DesktopUi.Get(url);}catch(Exception ex){error=ex.Message;}
                try{if(IsDisposed||!IsHandleCreated)return;BeginInvoke((Action)(()=>{
                    if(IsDisposed||generation!=_generation)return;_loading=false;
                    if(error!=null){_summary.Text="读取失败，已有内容保留；可按 F5 重试";_feedback.Text=error;_more.Enabled=_hasMore;return;}
                    if(reset){_rows.Clear();_ids.Clear();_list.Items.Clear();}
                    _list.BeginUpdate();
                    foreach(string obj in DesktopUi.Objects(body,"messages")){
                        var row=new Row{Id=MiniJson.Str(obj,"id"),Text=MiniJson.Str(obj,"text"),Lane=MiniJson.Str(obj,"lane"),Source=MiniJson.Str(obj,"source"),Category=MiniJson.Str(obj,"category"),CreatedAt=MiniJson.Num(obj,"createdAt"),Images=(int)MiniJson.Num(obj,"imageCount"),Private=MiniJson.Bool(obj,"localOnly"),Pinned=MiniJson.Bool(obj,"pinned")};
                        if(!_ids.Add(row.Id))continue;_rows.Add(row);
                        string when=row.CreatedAt>0?DateTimeOffset.FromUnixTimeMilliseconds(row.CreatedAt).ToLocalTime().ToString("MM-dd HH:mm"):"";
                        string text=row.Text.Replace("\r"," ").Replace("\n"," ");if(text.Length>200)text=text.Substring(0,200);
                        if(text.Length==0)text=row.Images>0?"[图片 "+row.Images+" 张]":"（空内容）";
                        if(row.Pinned)text="📌 "+text;
                        var item=new ListViewItem(new[]{when,(row.Source=="desktop"?"发出":"收到")+" · "+(row.Private?"🔒隐私":"☁️通用"),row.Lane=="note"?"随记":"速传",string.IsNullOrEmpty(row.Category)?"—":row.Category,text}){Tag=row};
                        if(row.Pinned)item.BackColor=Palette.PrimarySoft;
                        _list.Items.Add(item);
                        if(row.Id==selected)item.Selected=true;
                    }
                    _list.EndUpdate();FitColumns();_offset=(int)MiniJson.Num(body,"nextOffset");_hasMore=MiniJson.Bool(body,"hasMore");_more.Enabled=_hasMore;_more.Text=_hasMore?"再加载 100 条":"已全部显示";
                    _summary.Text="显示 "+_rows.Count+" / "+MiniJson.Num(body,"total")+" 条 · 搜索覆盖全部历史";
                    if(_list.SelectedItems.Count==0&&_list.Items.Count>0)_list.Items[0].Selected=true;
                    if(_list.Items.Count==0){ShowRow(null);_preview.Text="没有匹配记录，试试更短的关键词或调整筛选。";}
                }));}catch(InvalidOperationException){}
            });
        }
        private void FitColumns(){if(_list==null||_list.Columns.Count<5)return;int[] widths={96,100,48,74,Math.Max(50,_list.ClientSize.Width-342)};for(int i=0;i<5;i++)if(_list.Columns[i].Width!=widths[i])_list.Columns[i].Width=widths[i];if(_list.IsHandleCreated&&!_list.IsDisposed)_list.BeginInvoke((Action)(()=>{if(!_list.IsDisposed)DesktopUi.HideHorizontalScroll(_list);}));}
        private List<string> FetchCategories(string mode) {
            try { return DesktopUi.Strings(DesktopUi.Get("http://127.0.0.1:" + _port + "/api/v1/categories?mode=" + mode), "items"); }
            catch { return new List<string>(new[] { "日常", "灵感", "工作", "收藏" }); }
        }
        private void RefreshCategoryFilter() {
            var names = new List<string>();
            if (_mode.SelectedIndex == 1) names.AddRange(FetchCategories("direct"));
            else if (_mode.SelectedIndex == 2) names.AddRange(FetchCategories("cloud"));
            else {
                var seen = new HashSet<string>();
                foreach (string c in FetchCategories("direct")) if (seen.Add(c)) names.Add(c);
                foreach (string c in FetchCategories("cloud")) if (seen.Add(c)) names.Add(c);
            }
            string prev = _category.SelectedIndex > 1 ? _category.SelectedItem.ToString() : null;
            _updatingCategoryFilter = true;
            _category.Items.Clear();
            _category.Items.Add("全部分类");
            _category.Items.Add("未分类");
            foreach (string c in names) _category.Items.Add(c);
            int pos = prev != null ? names.IndexOf(prev) : -1;
            int idx = pos >= 0 ? pos + 2 : 0;
            _category.SelectedIndex = idx < _category.Items.Count ? idx : 0;
            _updatingCategoryFilter = false;
        }
        private void RefreshTagFilter() {
            var tags = new List<string>();
            try {
                string json = DesktopUi.Get("http://127.0.0.1:" + _port + "/api/v1/heatmap?days=84");
                foreach (string obj in DesktopUi.Objects(json, "tags")) {
                    string name = MiniJson.Str(obj, "name");
                    if (!string.IsNullOrEmpty(name)) tags.Add("#" + name);
                }
            } catch { }
            string prev = _tagFilter.SelectedIndex > 0 ? _tagFilter.SelectedItem.ToString() : null;
            _updatingTagFilter = true;
            _tagFilter.Items.Clear();
            _tagFilter.Items.Add("全部标签");
            foreach (string t in tags) _tagFilter.Items.Add(t);
            int idx = prev != null ? tags.IndexOf(prev) + 1 : 0;
            _tagFilter.SelectedIndex = idx >= 0 && idx < _tagFilter.Items.Count ? idx : 0;
            _updatingTagFilter = false;
        }
        private void ToggleRowPin() {
            Row row = _list.SelectedItems.Count > 0 ? _list.SelectedItems[0].Tag as Row : null;
            if (row == null) return;
            bool next = !row.Pinned;
            try {
                DesktopUi.Post("http://127.0.0.1:" + _port + "/api/v1/messages/" + Uri.EscapeDataString(row.Id) + "/pin",
                    "{\"pinned\":" + (next ? "true" : "false") + "}");
                row.Pinned = next;
                _pinRow.Text = next ? "取消置顶" : "置顶";
                _feedback.Text = next ? "已置顶，正在刷新排序…" : "已取消置顶";
                LoadRows(true);
            } catch (Exception ex) { _feedback.Text = "置顶失败：" + ex.Message; }
        }
        private void PopulateRowCategory(Row row) {
            _rowCategory.Items.Clear();
            _rowCategory.Items.Add("未分类");
            if (row != null) {
                var list = FetchCategories(row.Private ? "direct" : "cloud");
                if (!string.IsNullOrEmpty(row.Category) && !list.Contains(row.Category)) list.Add(row.Category);
                foreach (string c in list) _rowCategory.Items.Add(c);
                int idx = string.IsNullOrEmpty(row.Category) ? 0 : list.IndexOf(row.Category) + 1;
                _rowCategory.SelectedIndex = idx >= 0 ? idx : 0;
                _rowCategory.Enabled = true; _applyCategory.Enabled = true;
            } else {
                _rowCategory.SelectedIndex = 0; _rowCategory.Enabled = false; _applyCategory.Enabled = false;
            }
        }
        private void ApplyRowCategory() {
            Row row = _list.SelectedItems.Count > 0 ? _list.SelectedItems[0].Tag as Row : null;
            if (row == null) return;
            string next = _rowCategory.SelectedIndex <= 0 ? "" : _rowCategory.SelectedItem.ToString();
            try {
                DesktopUi.Post("http://127.0.0.1:" + _port + "/api/v1/messages/" + Uri.EscapeDataString(row.Id) + "/category", "{\"category\":" + DesktopUi.Quote(next) + "}");
                row.Category = next;
                _list.SelectedItems[0].SubItems[3].Text = string.IsNullOrEmpty(next) ? "—" : next;
                _feedback.Text = "分类已更新为：" + (string.IsNullOrEmpty(next) ? "未分类" : next);
            } catch (Exception ex) { _feedback.Text = "修改分类失败：" + ex.Message; }
        }
        private void ShowRow(Row row){
            var old=_picture.Image;_picture.Image=null;if(old!=null)old.Dispose();_images.Clear();_imageIndex=0;
            _copyText.Enabled=row!=null&&!string.IsNullOrEmpty(row.Text);_copyImage.Enabled=false;_pinRow.Enabled=row!=null;_pinRow.Text=(row!=null&&row.Pinned)?"取消置顶":"置顶";_preview.Text=row==null?"选择一条记录查看内容":row.Text.Replace("\r\n","\n").Replace("\n","\r\n");
            PopulateRowCategory(row);
            if(row!=null){string dir=Path.Combine(_root,"archive",row.Id,"attachments");try{if(Directory.Exists(dir))foreach(string file in Directory.GetFiles(dir))if("|.png|.jpg|.jpeg|.gif|.bmp|.webp|".Contains("|"+Path.GetExtension(file).ToLowerInvariant()+"|"))_images.Add(file);_images.Sort(StringComparer.OrdinalIgnoreCase);}catch{}}
            _imagePanel.Visible=_images.Count>0;_previewGrid.RowStyles[0].Height=_images.Count==0?100:row.Text.Length==0?0:40;_previewGrid.RowStyles[1].Height=_images.Count==0?0:row.Text.Length==0?100:60;
            if(_images.Count>0)ShowImage(0);
        }
        private void ShowImage(int index){
            if(_images.Count==0)return;_imageIndex=Math.Max(0,Math.Min(index,_images.Count-1));
            var old=_picture.Image;_picture.Image=null;if(old!=null)old.Dispose();
            try{using(var ms=new MemoryStream(File.ReadAllBytes(_images[_imageIndex])))using(var image=Image.FromStream(ms))_picture.Image=new Bitmap(image);
                _imageLabel.Text=(_imageIndex+1)+" / "+_images.Count;_copyImage.Enabled=true;
            }catch(Exception ex){_imageLabel.Text="无法预览";_feedback.Text=ex.Message;_copyImage.Enabled=false;}
            _prev.Enabled=_imageIndex>0;_next.Enabled=_imageIndex<_images.Count-1;
        }
        private void CopyText(){if(!_copyText.Enabled)return;try{Clipboard.SetText(_preview.Text);_feedback.Text="文字已复制";}catch(Exception ex){_feedback.Text="复制失败："+ex.Message;}}
        private void CopyImage(){if(_picture.Image==null)return;try{ImageClipboard.Copy(_picture.Image);_feedback.Text="图片已复制，可直接粘贴";}catch(Exception ex){_feedback.Text="复制失败："+ex.Message;}}
        private void OpenFolder(){
            Row row=_list.SelectedItems.Count>0?_list.SelectedItems[0].Tag as Row:null;string folder=row==null?_root:Path.Combine(_root,"archive",row.Id);
            if(_images.Count>0)folder=Path.GetDirectoryName(_images[_imageIndex]);
            try{if(TrayApp.LowIntegrity)throw new IOException("当前会话不能打开资源管理器");System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo("explorer.exe","\""+folder+"\""){UseShellExecute=true});}
            catch(Exception ex){try{Clipboard.SetText(folder);_feedback.Text="目录路径已复制，可粘贴到资源管理器。";}catch{_feedback.Text=ex.Message;}}
        }
        protected override void Dispose(bool disposing){if(disposing){_debounce.Dispose();if(_picture!=null&&_picture.Image!=null){_picture.Image.Dispose();_picture.Image=null;}}base.Dispose(disposing);}
    }
}
