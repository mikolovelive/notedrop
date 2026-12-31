using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.IO;
using System.Windows.Forms;

namespace NoteDrop
{
    /// <summary>双缓冲看图画布：支持以鼠标光标/中心为锚点平滑缩放、左键拖拽平移、双击切换适配。</summary>
    internal sealed class ImageCanvas : Control
    {
        private readonly Image _image;
        private bool _fit = true;
        private float _scale = 1f;
        private float _offsetX;
        private float _offsetY;
        private bool _dragging;
        private Point _dragStart;
        private float _dragOriginX;
        private float _dragOriginY;

        internal event Action<string> StatusChanged;

        internal ImageCanvas(Image image)
        {
            _image = image;
            SetStyle(ControlStyles.Opaque | ControlStyles.AllPaintingInWmPaint | ControlStyles.UserPaint |
                     ControlStyles.OptimizedDoubleBuffer | ControlStyles.ResizeRedraw | ControlStyles.Selectable, true);
            TabStop = true;
            BackColor = Palette.Field;
            Cursor = Cursors.Hand;
        }

        internal float FitScale()
        {
            if (_image == null || _image.Width <= 0 || _image.Height <= 0 || ClientSize.Width <= 16 || ClientSize.Height <= 16)
                return 1f;
            float sx = (float)(ClientSize.Width - 16) / _image.Width;
            float sy = (float)(ClientSize.Height - 16) / _image.Height;
            return Math.Max(0.05f, Math.Min(1f, Math.Min(sx, sy)));
        }

        internal void FitToWindow()
        {
            _fit = true;
            _scale = FitScale();
            CenterImage();
            Invalidate();
            NotifyStatus();
        }

        internal void ResetActualSize()
        {
            _fit = false;
            _scale = 1f;
            CenterImage();
            Invalidate();
            NotifyStatus();
        }

        internal void ZoomAt(Point anchor, float factor)
        {
            if (_image == null) return;
            if (_fit)
            {
                _scale = FitScale();
                CenterImage();
                _fit = false;
            }
            float oldScale = _scale;
            float minScale = Math.Min(0.1f, FitScale());
            float nextScale = Math.Max(minScale, Math.Min(8f, oldScale * factor));
            if (Math.Abs(nextScale - oldScale) < 0.0001f) return;

            // 锚点对应的图片像素坐标在缩放前后保持屏幕位置不变
            float imgX = (anchor.X - _offsetX) / oldScale;
            float imgY = (anchor.Y - _offsetY) / oldScale;
            _scale = nextScale;
            _offsetX = anchor.X - imgX * _scale;
            _offsetY = anchor.Y - imgY * _scale;
            ClampOffsets();
            Invalidate();
            NotifyStatus();
        }

        private void CenterImage()
        {
            if (_image == null) return;
            float w = _image.Width * _scale;
            float h = _image.Height * _scale;
            _offsetX = (ClientSize.Width - w) / 2f;
            _offsetY = (ClientSize.Height - h) / 2f;
        }

        private void ClampOffsets()
        {
            if (_image == null) return;
            float w = _image.Width * _scale;
            float h = _image.Height * _scale;
            if (w <= ClientSize.Width)
                _offsetX = (ClientSize.Width - w) / 2f;
            else
                _offsetX = Math.Max(ClientSize.Width - w, Math.Min(0f, _offsetX));

            if (h <= ClientSize.Height)
                _offsetY = (ClientSize.Height - h) / 2f;
            else
                _offsetY = Math.Max(ClientSize.Height - h, Math.Min(0f, _offsetY));
        }

        private void NotifyStatus()
        {
            var h = StatusChanged;
            if (h == null) return;
            int pct = (int)Math.Round((_fit ? FitScale() : _scale) * 100f);
            h(_fit ? ("适应窗口 (" + pct + "%) · 滚轮指哪放哪 · 左键拖拽") : (pct + "% · 滚轮指哪放哪 · 左键拖拽"));
        }

        protected override void OnResize(EventArgs e)
        {
            base.OnResize(e);
            if (_fit)
            {
                _scale = FitScale();
                CenterImage();
            }
            else
            {
                ClampOffsets();
            }
            Invalidate();
            NotifyStatus();
        }

        protected override void OnMouseEnter(EventArgs e)
        {
            base.OnMouseEnter(e);
            if (FindForm() == Form.ActiveForm) Focus();
        }

        protected override void OnMouseWheel(MouseEventArgs e)
        {
            base.OnMouseWheel(e);
            if (e.Delta == 0) return;
            float factor = e.Delta > 0 ? 1.18f : (1f / 1.18f);
            ZoomAt(e.Location, factor);
        }

        protected override void OnMouseDown(MouseEventArgs e)
        {
            base.OnMouseDown(e);
            Focus();
            if (e.Button == MouseButtons.Left && e.Clicks == 1)
            {
                _dragging = true;
                _dragStart = e.Location;
                _dragOriginX = _offsetX;
                _dragOriginY = _offsetY;
                Cursor = Cursors.SizeAll;
            }
        }

        protected override void OnMouseCaptureChanged(EventArgs e)
        {
            base.OnMouseCaptureChanged(e);
            if (_dragging)
            {
                _dragging = false;
                Cursor = Cursors.Hand;
            }
        }

        protected override void OnMouseMove(MouseEventArgs e)
        {
            base.OnMouseMove(e);
            if (!_dragging) return;
            _offsetX = _dragOriginX + (e.X - _dragStart.X);
            _offsetY = _dragOriginY + (e.Y - _dragStart.Y);
            ClampOffsets();
            Invalidate();
        }

        protected override void OnMouseUp(MouseEventArgs e)
        {
            base.OnMouseUp(e);
            if (_dragging && e.Button == MouseButtons.Left)
            {
                _dragging = false;
                Cursor = Cursors.Hand;
            }
        }

        protected override void OnMouseDoubleClick(MouseEventArgs e)
        {
            base.OnMouseDoubleClick(e);
            if (e.Button != MouseButtons.Left) return;
            _dragging = false;
            Cursor = Cursors.Hand;
            if (_fit)
            {
                float target = Math.Max(FitScale() * 2f, 1.5f);
                ZoomAt(e.Location, target / Math.Max(0.05f, FitScale()));
            }
            else
            {
                FitToWindow();
            }
        }

        protected override void OnPaint(PaintEventArgs e)
        {
            Graphics g = e.Graphics;
            using (var bg = new SolidBrush(BackColor))
                g.FillRectangle(bg, ClientRectangle);
            if (_image == null) return;

            g.InterpolationMode = _scale >= 2.5f ? InterpolationMode.NearestNeighbor : InterpolationMode.HighQualityBicubic;
            g.PixelOffsetMode = PixelOffsetMode.Half;
            g.SmoothingMode = SmoothingMode.HighQuality;
            var dest = new RectangleF(_offsetX, _offsetY, _image.Width * _scale, _image.Height * _scale);
            g.DrawImage(_image, dest);
        }
    }

    internal sealed class ImageViewerWindow : Form
    {
        private readonly ImageCanvas _canvas;
        private readonly Label _label = DesktopUi.Label("", 9);
        private readonly string _path;
        private readonly Image _original;

        internal static void Open(string path)
        {
            try
            {
                var window = new ImageViewerWindow(path);
                window.Show();
                window.Activate();
            }
            catch (Exception ex)
            {
                MessageBox.Show("图片无法打开：" + ex.Message, "随记");
            }
        }

        internal ImageViewerWindow(string path)
        {
            Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
            _path = path;
            Text = "查看图片 · 随记";
            Size = new Size(920, 740);
            MinimumSize = new Size(600, 460);
            Font = TypeFace.Ui(10);
            BackColor = Palette.Bg;
            KeyPreview = true;
            StartPosition = FormStartPosition.CenterScreen;

            using (var stream = new MemoryStream(File.ReadAllBytes(path)))
            using (var image = Image.FromStream(stream))
                _original = new Bitmap(image);

            var root = new TableLayoutPanel { Dock = DockStyle.Fill, Padding = new Padding(12), ColumnCount = 1, RowCount = 2 };
            root.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
            root.RowStyles.Add(new RowStyle(SizeType.Absolute, 50));
            root.RowStyles.Add(new RowStyle(SizeType.Percent, 100));

            _canvas = new ImageCanvas(_original) { Dock = DockStyle.Fill };
            _canvas.StatusChanged += text => { _label.Text = text; };

            var bar = new FlowLayoutPanel { Dock = DockStyle.Fill, WrapContents = false, Padding = new Padding(0, 2, 0, 2) };
            bar.Controls.Add(DesktopUi.Button("复制图片", 104, (o, e) =>
            {
                try { ImageClipboard.Copy(_original); _label.Text = "图片已复制"; }
                catch (Exception ex) { _label.Text = ex.Message; }
            }, true));
            bar.Controls.Add(DesktopUi.Button("适应窗口", 96, (o, e) => _canvas.FitToWindow()));
            bar.Controls.Add(DesktopUi.Button("原始大小", 96, (o, e) => _canvas.ResetActualSize()));
            bar.Controls.Add(DesktopUi.Button("另存为…", 92, (o, e) => SaveImage()));
            _label.ForeColor = Palette.TextSub;
            _label.Margin = new Padding(10, 10, 0, 0);
            bar.Controls.Add(_label);
            root.Controls.Add(bar, 0, 0);

            var frame = new SoftCard { Dock = DockStyle.Fill, Padding = new Padding(6) };
            frame.Controls.Add(_canvas);
            root.Controls.Add(frame, 0, 1);
            Controls.Add(root);

            KeyDown += (o, e) =>
            {
                if (e.KeyCode == Keys.Escape) { Close(); e.SuppressKeyPress = true; }
                else if (e.Control && e.KeyCode == Keys.C)
                {
                    try { ImageClipboard.Copy(_original); _label.Text = "图片已复制"; }
                    catch (Exception ex) { _label.Text = ex.Message; }
                    e.SuppressKeyPress = true;
                }
                else if (e.Control && e.KeyCode == Keys.D0) { _canvas.FitToWindow(); e.SuppressKeyPress = true; }
                else if (e.Control && e.KeyCode == Keys.D1) { _canvas.ResetActualSize(); e.SuppressKeyPress = true; }
                else if (e.KeyCode == Keys.Oemplus || e.KeyCode == Keys.Add) { _canvas.ZoomAt(new Point(_canvas.Width / 2, _canvas.Height / 2), 1.2f); e.SuppressKeyPress = true; }
                else if (e.KeyCode == Keys.OemMinus || e.KeyCode == Keys.Subtract) { _canvas.ZoomAt(new Point(_canvas.Width / 2, _canvas.Height / 2), 1f / 1.2f); e.SuppressKeyPress = true; }
            };
            Shown += (o, e) => _canvas.FitToWindow();
        }

        private void SaveImage()
        {
            using (var save = new SaveFileDialog
            {
                FileName = "NoteDrop_" + DateTime.Now.ToString("yyyyMMdd_HHmmss") + Path.GetExtension(_path),
                Filter = "原始图片|*" + Path.GetExtension(_path)
            })
            {
                if (save.ShowDialog(this) == DialogResult.OK)
                {
                    try { File.Copy(_path, save.FileName, true); _label.Text = "图片已保存"; }
                    catch (Exception ex) { _label.Text = "保存失败：" + ex.Message; }
                }
            }
        }

        protected override void Dispose(bool disposing)
        {
            if (disposing) _original.Dispose();
            base.Dispose(disposing);
        }
    }
}
