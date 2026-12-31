// 樱花奶油主题 —— 柔软的二次元风格
//
// 为什么单独一个文件：
//   DeskWindow.cs 是功能代码，改样式不应该动它；主题（配色 / 字体 / 圆角绘制 / 自绘控件）
//   集中在这里，以后换配色只改 Palette 一处。
//
// 约束：只用 .NET Framework 自带能力（GDI+ 自绘），不引任何第三方 UI 库。
//   WinForms 原生控件是方角 + 系统灰的，所以卡片和按钮都是自己画圆角。

using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Text;
using System.Windows.Forms;

namespace NoteDrop
{
    /// <summary>樱花奶油配色。换主题只改这里。</summary>
    internal static class Palette
    {
        /// <summary>窗体底色：奶油粉白</summary>
        public static readonly Color Bg = Color.FromArgb(0xFD, 0xF6, 0xF9);
        /// <summary>卡片底色</summary>
        public static readonly Color Card = Color.White;
        /// <summary>卡片描边（极淡粉）</summary>
        public static readonly Color CardBorder = Color.FromArgb(0xF3, 0xE4, 0xEC);
        /// <summary>主色：樱粉</summary>
        public static readonly Color Primary = Color.FromArgb(0xFF, 0x8F, 0xB1);
        public static readonly Color PrimaryHover = Color.FromArgb(0xFF, 0x9F, 0xBD);
        public static readonly Color PrimaryPress = Color.FromArgb(0xF2, 0x79, 0x9F);
        public static readonly Color PrimarySoft = Color.FromArgb(0xFF, 0xEA, 0xF1);
        public static readonly Color PrimaryDeep = Color.FromArgb(0xB0, 0x44, 0x69);
        /// <summary>强调色：薰衣草</summary>
        public static readonly Color Accent = Color.FromArgb(0xB9, 0xA7, 0xFF);
        public static readonly Color AccentSoft = Color.FromArgb(0xF2, 0xEE, 0xFF);
        public static readonly Color AccentDeep = Color.FromArgb(0x67, 0x52, 0xB8);
        /// <summary>正文颜色：柔紫灰，不用纯黑</summary>
        public static readonly Color TextMain = Color.FromArgb(0x4A, 0x44, 0x53);
        public static readonly Color TextSub = Color.FromArgb(0x8B, 0x82, 0x97);
        /// <summary>状态色</summary>
        public static readonly Color Ok = Color.FromArgb(0x6F, 0xC9, 0x9B);
        public static readonly Color Bad = Color.FromArgb(0xF2, 0x86, 0x86);
        public static readonly Color Idle = Color.FromArgb(0xC4, 0xBC, 0xCC);
        /// <summary>输入框 / 代码块底色</summary>
        public static readonly Color Field = Color.FromArgb(0xFF, 0xFA, 0xFC);
        public static readonly Color SurfaceAlt = Color.FromArgb(0xFA, 0xEE, 0xF4);
        public static readonly Color Divider = Color.FromArgb(0xF8, 0xE6, 0xEF);
    }

    /// <summary>字体选择：优先微软雅黑 UI，保持正文清晰。</summary>
    internal static class TypeFace
    {
        private static string _family;

        public static string Family
        {
            get
            {
                if (_family != null) return _family;
                _family = Pick(new string[] { "Microsoft YaHei UI", "Microsoft YaHei", "Segoe UI" });
                return _family;
            }
        }

        private static string Pick(string[] names)
        {
            foreach (string name in names)
            {
                try
                {
                    using (var probe = new FontFamily(name))
                    {
                        if (probe.Name.Length > 0) return probe.Name;
                    }
                }
                catch { }
            }
            return "Microsoft YaHei UI";
        }

        private static readonly Dictionary<string, Font> _cache = new Dictionary<string, Font>();

        public static Font Ui(float size) { return Ui(size, FontStyle.Regular); }
        public static Font Ui(float size, FontStyle style)
        {
            string key = size.ToString("0.##") + "|" + ((int)style);
            Font f;
            if (!_cache.TryGetValue(key, out f))
            {
                f = new Font(Family, size, style);
                _cache[key] = f;
            }
            return f;
        }
    }

    /// <summary>圆角路径与颜色混合的小工具。</summary>
    internal static class Round
    {
        public static GraphicsPath Path(Rectangle r, int radius)
        {
            var path = new GraphicsPath();
            if (radius <= 0) { path.AddRectangle(r); return path; }
            // 半径不能超过短边的一半，否则四个圆弧会互相吃掉（旧代码是直接退化成矩形，
            // 结果"药丸"画出来是方的）。这里改成夹取，圆角形状始终成立。
            int maxRadius = Math.Min(r.Width, r.Height) / 2;
            if (radius > maxRadius) radius = maxRadius;
            int d = radius * 2;
            if (d < 2) { path.AddRectangle(r); return path; }
            path.AddArc(r.X, r.Y, d, d, 180, 90);
            path.AddArc(r.Right - d - 1, r.Y, d, d, 270, 90);
            path.AddArc(r.Right - d - 1, r.Bottom - d - 1, d, d, 0, 90);
            path.AddArc(r.X, r.Bottom - d - 1, d, d, 90, 90);
            path.CloseFigure();
            return path;
        }

        /// <summary>
        /// 取最近一层非透明父容器的底色。
        /// 自绘控件只画圆角形状，圆角以外的四个角必须用父容器底色填掉，
        /// 否则那些像素从未被绘制，会露出黑色（就是按钮下方那圈黑边）。
        /// </summary>
        public static Color ParentBack(Control c)
        {
            Control p = c == null ? null : c.Parent;
            while (p != null)
            {
                Color back = p.BackColor;
                if (back.A != 0 && back != Color.Transparent) return back;
                p = p.Parent;
            }
            return Palette.Bg;
        }
        /// <summary>把 a 按比例 t 混向 b（t=0 全 a，t=1 全 b）。</summary>
        public static Color Mix(Color a, Color b, double t)
        {
            return Color.FromArgb(
                (int)Math.Round(a.R + (b.R - a.R) * t),
                (int)Math.Round(a.G + (b.G - a.G) * t),
                (int)Math.Round(a.B + (b.B - a.B) * t));
        }
    }

    /// <summary>圆角卡片：Material You 柔和圆角白底 + 极淡描边。</summary>
    internal class SoftCard : Panel
    {
        public int Radius = 20;
        public bool ShowBorder = true;
        public Color BorderColor = Palette.CardBorder;

        public SoftCard()
        {
            // Opaque：整块矩形都由我们自己画，不再依赖父容器补背景（透明+自绘父容器会露黑底）
            SetStyle(ControlStyles.Opaque | ControlStyles.AllPaintingInWmPaint | ControlStyles.UserPaint |
                     ControlStyles.OptimizedDoubleBuffer | ControlStyles.ResizeRedraw, true);
            BackColor = Palette.Card;
        }

        protected override void OnPaint(PaintEventArgs e)
        {
            Graphics g = e.Graphics;
            // 先把整块矩形刷成父容器底色，圆角以外的像素才不会残留黑底
            using (var back = new SolidBrush(Round.ParentBack(this)))
                g.FillRectangle(back, ClientRectangle);
            g.SmoothingMode = SmoothingMode.AntiAlias;
            var rect = new Rectangle(0, 0, Width - 1, Height - 1);
            using (GraphicsPath path = Round.Path(rect, Radius))
            {
                using (var brush = new SolidBrush(BackColor))
                    g.FillPath(brush, path);
                if (ShowBorder)
                {
                    using (var pen = new Pen(BorderColor))
                        g.DrawPath(pen, path);
                }
            }
        }
    }

    /// <summary>Material You 胶囊按钮。Primary=true 为樱粉主按钮，否则柔白/淡粉描边次按钮。</summary>
    internal sealed class SoftButton : Button
    {
        public bool Primary;
        public int Radius = 18;

        private bool _hover;
        private bool _press;

        public SoftButton()
        {
            // Opaque：整块矩形都由我们自己画，不再依赖父容器补背景（透明+自绘父容器会露黑底）
            SetStyle(ControlStyles.Opaque | ControlStyles.AllPaintingInWmPaint | ControlStyles.UserPaint |
                     ControlStyles.OptimizedDoubleBuffer | ControlStyles.ResizeRedraw, true);
            FlatStyle = FlatStyle.Flat;
            FlatAppearance.BorderSize = 0;
            BackColor = Color.Transparent;
            ForeColor = Palette.Primary;
            Font = TypeFace.Ui(9.5f);
            Cursor = Cursors.Hand;
            Height = 30;
        }

        protected override void OnMouseEnter(EventArgs e) { _hover = true; Invalidate(); base.OnMouseEnter(e); }
        protected override void OnMouseLeave(EventArgs e) { _hover = false; _press = false; Invalidate(); base.OnMouseLeave(e); }
        protected override void OnMouseDown(MouseEventArgs e) { _press = true; Invalidate(); base.OnMouseDown(e); }
        protected override void OnMouseUp(MouseEventArgs e) { _press = false; Invalidate(); base.OnMouseUp(e); }

        protected override void OnPaint(PaintEventArgs e)
        {
            Graphics g = e.Graphics;
            // 先把整块矩形刷成父容器底色，圆角以外的像素才不会残留黑底
            using (var back = new SolidBrush(Round.ParentBack(this)))
                g.FillRectangle(back, ClientRectangle);
            g.SmoothingMode = SmoothingMode.AntiAlias;

            Color fill;
            Color text;
            Color border;
            if (Primary)
            {
                fill = _press ? Palette.PrimaryPress : (_hover ? Palette.PrimaryHover : Palette.Primary);
                text = Color.FromArgb(0x66, 0x29, 0x40);
                border = fill;
            }
            else
            {
                fill = _press ? Color.FromArgb(0xFF, 0xEE, 0xF4) : (_hover ? Color.FromArgb(0xFF, 0xF6, 0xF9) : Color.White);
                text = Color.FromArgb(0xB0, 0x44, 0x69);
                border = Color.FromArgb(0xF6, 0xC8, 0xDA);
            }

            if (!Enabled) { fill=Palette.Field; text=Palette.Idle; border=Palette.CardBorder; }
            var rect = new Rectangle(0, 0, Width - 1, Height - 1);
            using (GraphicsPath path = Round.Path(rect, Radius))
            {
                using (var brush = new SolidBrush(fill))
                    g.FillPath(brush, path);
                using (var pen = new Pen(border))
                    g.DrawPath(pen, path);
            }

            TextRenderer.DrawText(g, Text, Font, rect, text,
                TextFormatFlags.HorizontalCenter | TextFormatFlags.VerticalCenter | TextFormatFlags.NoPadding);
        }
    }

    /// <summary>状态药丸：左边一个小圆点，右边是状态文字，整体是圆角淡色底。</summary>
    internal sealed class SoftPill : Control
    {
        private Color _dot = Palette.Idle;

        public SoftPill()
        {
            // Opaque：整块矩形都由我们自己画，不再依赖父容器补背景（透明+自绘父容器会露黑底）
            SetStyle(ControlStyles.Opaque | ControlStyles.AllPaintingInWmPaint | ControlStyles.UserPaint |
                     ControlStyles.OptimizedDoubleBuffer | ControlStyles.ResizeRedraw, true);
            Font = TypeFace.Ui(9.5f);
            Height = 26;
            Width = 180;
        }

        /// <summary>圆点颜色（运行/停止/失败）。</summary>
        public Color DotColor
        {
            get { return _dot; }
            set { _dot = value; Relayout(); Invalidate(); }
        }

        protected override void OnTextChanged(EventArgs e) { Relayout(); Invalidate(); base.OnTextChanged(e); }

        private void Relayout()
        {
            int textWidth = TextRenderer.MeasureText(Text ?? "", Font).Width;
            Width = Math.Max(80, textWidth + 40);
        }

        protected override void OnPaint(PaintEventArgs e)
        {
            Graphics g = e.Graphics;
            // 先把整块矩形刷成父容器底色，圆角以外的像素才不会残留黑底
            using (var back = new SolidBrush(Round.ParentBack(this)))
                g.FillRectangle(back, ClientRectangle);
            g.SmoothingMode = SmoothingMode.AntiAlias;

            var rect = new Rectangle(0, 0, Width - 1, Height - 1);
            using (GraphicsPath path = Round.Path(rect, Height / 2))
            {
                using (var brush = new SolidBrush(Round.Mix(_dot, Color.White, 0.86)))
                    g.FillPath(brush, path);
                using (var pen = new Pen(Round.Mix(_dot, Color.White, 0.55)))
                    g.DrawPath(pen, path);
            }

            using (var dotBrush = new SolidBrush(_dot))
                g.FillEllipse(dotBrush, new Rectangle(12, Height / 2 - 4, 8, 8));

            var textRect = new Rectangle(26, 0, Width - 34, Height);
            TextRenderer.DrawText(g, Text, Font, textRect, Palette.TextMain,
                TextFormatFlags.Left | TextFormatFlags.VerticalCenter | TextFormatFlags.NoPadding |
                TextFormatFlags.EndEllipsis);
        }
    }

    /// <summary>Material You 分段切换胶囊，替代原生灰边 TabControl 标签头。</summary>
    internal sealed class SoftSegment : Control
    {
        private string[] _items = new string[0];
        private int _selected;
        private int _hover = -1;
        public event EventHandler SelectedIndexChanged;

        public SoftSegment(params string[] items)
        {
            _items = items ?? new string[0];
            SetStyle(ControlStyles.Opaque | ControlStyles.AllPaintingInWmPaint | ControlStyles.UserPaint |
                     ControlStyles.OptimizedDoubleBuffer | ControlStyles.ResizeRedraw, true);
            Font = TypeFace.Ui(9.5f, FontStyle.Bold);
            Cursor = Cursors.Hand;
            Height = 36;
            Width = Math.Max(220, _items.Length * 116);
        }

        public int SelectedIndex
        {
            get { return _selected; }
            set
            {
                if (value < 0 || value >= _items.Length || value == _selected) return;
                _selected = value;
                Invalidate();
                var h = SelectedIndexChanged;
                if (h != null) h(this, EventArgs.Empty);
            }
        }

        private int HitIndex(int x)
        {
            if (_items.Length == 0 || Width <= 0) return -1;
            int idx = x * _items.Length / Width;
            if (idx < 0) idx = 0;
            if (idx >= _items.Length) idx = _items.Length - 1;
            return idx;
        }

        protected override void OnMouseMove(MouseEventArgs e) { int h = HitIndex(e.X); if (h != _hover) { _hover = h; Invalidate(); } base.OnMouseMove(e); }
        protected override void OnMouseLeave(EventArgs e) { if (_hover != -1) { _hover = -1; Invalidate(); } base.OnMouseLeave(e); }
        protected override void OnMouseDown(MouseEventArgs e) { if (e.Button == MouseButtons.Left) SelectedIndex = HitIndex(e.X); base.OnMouseDown(e); }

        protected override void OnPaint(PaintEventArgs e)
        {
            Graphics g = e.Graphics;
            using (var back = new SolidBrush(Round.ParentBack(this)))
                g.FillRectangle(back, ClientRectangle);
            g.SmoothingMode = SmoothingMode.AntiAlias;
            var outer = new Rectangle(0, 0, Width - 1, Height - 1);
            using (GraphicsPath p = Round.Path(outer, Height / 2))
            {
                using (var bg = new SolidBrush(Palette.SurfaceAlt)) g.FillPath(bg, p);
                using (var pen = new Pen(Palette.CardBorder)) g.DrawPath(pen, p);
            }
            if (_items.Length == 0) return;
            int pad = 3;
            int segW = (Width - pad * 2) / _items.Length;
            for (int i = 0; i < _items.Length; i++)
            {
                var r = new Rectangle(pad + i * segW, pad, i == _items.Length - 1 ? (Width - pad * 2 - i * segW) : segW, Height - pad * 2 - 1);
                if (i == _selected)
                {
                    using (GraphicsPath sp = Round.Path(r, r.Height / 2))
                    using (var sb = new SolidBrush(Palette.Card))
                    using (var pen = new Pen(Palette.CardBorder))
                    {
                        g.FillPath(sb, sp);
                        g.DrawPath(pen, sp);
                    }
                }
                else if (i == _hover)
                {
                    using (GraphicsPath sp = Round.Path(r, r.Height / 2))
                    using (var sb = new SolidBrush(Round.Mix(Palette.Card, Palette.SurfaceAlt, 0.55)))
                        g.FillPath(sb, sp);
                }
                Color fg = i == _selected ? Palette.PrimaryDeep : Palette.TextSub;
                TextRenderer.DrawText(g, _items[i], Font, r, fg,
                    TextFormatFlags.HorizontalCenter | TextFormatFlags.VerticalCenter | TextFormatFlags.NoPadding);
            }
        }
    }

    /// <summary>12 周樱花粉记录热力图（GDI+ 抗锯齿自绘，鼠标悬浮显示日期与条数）。</summary>
    internal sealed class SakuraHeatmap : Control
    {
        private readonly ToolTip _tip = new ToolTip();
        private string[] _dates = new string[0];
        private int[] _counts = new int[0];
        private int _max = 1;
        private int _lastHover = -1;

        public SakuraHeatmap()
        {
            SetStyle(ControlStyles.Opaque | ControlStyles.AllPaintingInWmPaint | ControlStyles.UserPaint |
                     ControlStyles.OptimizedDoubleBuffer | ControlStyles.ResizeRedraw, true);
            Height = 82;
            Width = 172;
        }

        public void SetData(string[] dates, int[] counts, int max)
        {
            _dates = dates ?? new string[0];
            _counts = counts ?? new int[0];
            _max = Math.Max(1, max);
            _lastHover = -1;
            Invalidate();
        }

        private Rectangle CellRect(int index)
        {
            int cols = Math.Max(1, (_dates.Length + 6) / 7);
            int cell = 9;
            int gap = 3;
            int totalW = cols * cell + (cols - 1) * gap;
            int totalH = 7 * cell + 6 * gap;
            int ox = Math.Max(4, (Width - totalW) / 2);
            int oy = Math.Max(2, (Height - totalH) / 2);
            int col = index / 7;
            int row = index % 7;
            return new Rectangle(ox + col * (cell + gap), oy + row * (cell + gap), cell, cell);
        }

        protected override void OnMouseMove(MouseEventArgs e)
        {
            int n = Math.Min(_dates.Length, _counts.Length);
            int hit = -1;
            for (int i = 0; i < n; i++)
            {
                if (CellRect(i).Contains(e.Location)) { hit = i; break; }
            }
            if (hit != _lastHover)
            {
                _lastHover = hit;
                if (hit >= 0) _tip.SetToolTip(this, _dates[hit] + " · " + _counts[hit] + " 条");
                else _tip.SetToolTip(this, "");
            }
            base.OnMouseMove(e);
        }

        protected override void OnMouseLeave(EventArgs e)
        {
            if (_lastHover != -1)
            {
                _lastHover = -1;
                _tip.SetToolTip(this, "");
            }
            base.OnMouseLeave(e);
        }

        protected override void OnPaint(PaintEventArgs e)
        {
            Graphics g = e.Graphics;
            using (var back = new SolidBrush(Round.ParentBack(this)))
                g.FillRectangle(back, ClientRectangle);
            g.SmoothingMode = SmoothingMode.AntiAlias;
            var outer = new Rectangle(0, 0, Width - 1, Height - 1);
            using (GraphicsPath p = Round.Path(outer, 14))
            using (var fill = new SolidBrush(Palette.Field))
            using (var pen = new Pen(Palette.CardBorder))
            {
                g.FillPath(fill, p);
                g.DrawPath(pen, p);
            }
            int n = Math.Min(_dates.Length, _counts.Length);
            for (int i = 0; i < n; i++)
            {
                int c = _counts[i];
                Color color = Palette.SurfaceAlt;
                if (c > 0)
                {
                    double ratio = (double)c / _max;
                    if (ratio >= 0.75) color = Palette.PrimaryDeep;
                    else if (ratio >= 0.5) color = Palette.Primary;
                    else if (ratio >= 0.25) color = Round.Mix(Palette.Primary, Palette.SurfaceAlt, 0.42);
                    else color = Round.Mix(Palette.Primary, Palette.SurfaceAlt, 0.68);
                }
                using (GraphicsPath cp = Round.Path(CellRect(i), 3))
                using (var sb = new SolidBrush(color))
                    g.FillPath(sb, cp);
            }
        }

        protected override void Dispose(bool disposing)
        {
            if (disposing) _tip.Dispose();
            base.Dispose(disposing);
        }
    }

    /// <summary>樱花奶油风弹出菜单渲染器：彻底告别系统亮蓝选中条。</summary>
    internal sealed class SakuraMenuRenderer : ToolStripProfessionalRenderer
    {
        protected override void OnRenderToolStripBackground(ToolStripRenderEventArgs e)
        {
            using (var b = new SolidBrush(Palette.Card)) e.Graphics.FillRectangle(b, e.AffectedBounds);
        }

        protected override void OnRenderToolStripBorder(ToolStripRenderEventArgs e)
        {
            var r = new Rectangle(0, 0, e.AffectedBounds.Width - 1, e.AffectedBounds.Height - 1);
            using (var p = new Pen(Palette.CardBorder)) e.Graphics.DrawRectangle(p, r);
        }

        protected override void OnRenderMenuItemBackground(ToolStripItemRenderEventArgs e)
        {
            var g = e.Graphics;
            g.SmoothingMode = SmoothingMode.AntiAlias;
            var r = new Rectangle(4, 2, e.Item.Width - 8, e.Item.Height - 4);
            if (e.Item.Selected)
            {
                using (var path = Round.Path(r, 10))
                using (var b = new SolidBrush(Palette.PrimarySoft))
                    g.FillPath(b, path);
            }
        }

        protected override void OnRenderItemText(ToolStripItemTextRenderEventArgs e)
        {
            e.TextColor = e.Item.Selected ? Palette.PrimaryDeep : Palette.TextMain;
            base.OnRenderItemText(e);
        }
    }

    /// <summary>Material You 圆角下拉选择器，替代原生 WinForms ComboBox。</summary>
    internal sealed class SoftSelect : Control
    {
        private readonly List<string> _items = new List<string>();
        private ContextMenuStrip _menu;
        private int _selectedIndex = -1;
        private bool _hover;
        private bool _open;
        public event EventHandler SelectedIndexChanged;
        public event EventHandler DropDown;

        public SoftSelect()
        {
            SetStyle(ControlStyles.Opaque | ControlStyles.AllPaintingInWmPaint | ControlStyles.UserPaint |
                     ControlStyles.OptimizedDoubleBuffer | ControlStyles.ResizeRedraw, true);
            Font = TypeFace.Ui(9.5f);
            Cursor = Cursors.Hand;
            Height = 32;
            Width = 120;
        }

        public List<string> Items { get { return _items; } }

        public int SelectedIndex
        {
            get { return _selectedIndex; }
            set
            {
                int next = value;
                if (next < -1) next = -1;
                if (next >= _items.Count) next = _items.Count - 1;
                if (next == _selectedIndex) { Invalidate(); return; }
                _selectedIndex = next;
                Invalidate();
                var h = SelectedIndexChanged;
                if (h != null) h(this, EventArgs.Empty);
            }
        }

        public string SelectedItem
        {
            get { return _selectedIndex >= 0 && _selectedIndex < _items.Count ? _items[_selectedIndex] : ""; }
        }

        public void SetItems(IEnumerable<string> items, int selectIndex)
        {
            _items.Clear();
            if (items != null) _items.AddRange(items);
            _selectedIndex = selectIndex >= 0 && selectIndex < _items.Count ? selectIndex : (_items.Count > 0 ? 0 : -1);
            Invalidate();
        }

        protected override void OnMouseEnter(EventArgs e) { _hover = true; Invalidate(); base.OnMouseEnter(e); }
        protected override void OnMouseLeave(EventArgs e) { _hover = false; Invalidate(); base.OnMouseLeave(e); }

        protected override void OnMouseDown(MouseEventArgs e)
        {
            if (e.Button == MouseButtons.Left && Enabled) OpenMenu();
            base.OnMouseDown(e);
        }

        private void OpenMenu()
        {
            var dd = DropDown;
            if (dd != null) dd(this, EventArgs.Empty);
            if (_items.Count == 0) return;

            if (_menu != null)
            {
                try { _menu.Dispose(); } catch { }
                _menu = null;
            }
            var menu = new ContextMenuStrip();
            _menu = menu;
            menu.Renderer = new SakuraMenuRenderer();
            menu.ShowImageMargin = false;
            menu.Font = Font;
            menu.AutoSize = true;
            menu.MinimumSize = new Size(Width, 0);
            menu.Padding = new Padding(2, 4, 2, 4);
            for (int i = 0; i < _items.Count; i++)
            {
                int idx = i;
                string label = _items[i];
                var item = new ToolStripMenuItem((idx == _selectedIndex ? "●  " : "    ") + label);
                item.Padding = new Padding(6, 5, 10, 5);
                if (idx == _selectedIndex) item.Font = TypeFace.Ui(Font.Size, FontStyle.Bold);
                item.Click += (s, ev) => { SelectedIndex = idx; };
                menu.Items.Add(item);
            }
            _open = true;
            Invalidate();
            menu.Closed += (s, ev) => { _open = false; if (!IsDisposed) Invalidate(); };
            menu.Show(this, new Point(0, Height + 3));
        }

        protected override void Dispose(bool disposing)
        {
            if (disposing && _menu != null)
            {
                try { _menu.Dispose(); } catch { }
                _menu = null;
            }
            base.Dispose(disposing);
        }

        protected override void OnPaint(PaintEventArgs e)
        {
            Graphics g = e.Graphics;
            using (var back = new SolidBrush(Round.ParentBack(this)))
                g.FillRectangle(back, ClientRectangle);
            g.SmoothingMode = SmoothingMode.AntiAlias;

            Color fill = !Enabled ? Palette.Field : (_open || _hover ? Palette.Field : Palette.Card);
            Color border = !Enabled ? Palette.CardBorder : (_open ? Palette.Primary : (_hover ? Palette.Primary : Palette.CardBorder));
            Color fg = !Enabled ? Palette.Idle : Palette.TextMain;

            var rect = new Rectangle(0, 0, Width - 1, Height - 1);
            using (var path = Round.Path(rect, Height / 2))
            {
                using (var b = new SolidBrush(fill)) g.FillPath(b, path);
                using (var p = new Pen(border, _open ? 1.4f : 1f)) g.DrawPath(p, path);
            }

            var textRect = new Rectangle(13, 0, Math.Max(10, Width - 34), Height);
            TextRenderer.DrawText(g, SelectedItem, Font, textRect, fg,
                TextFormatFlags.Left | TextFormatFlags.VerticalCenter | TextFormatFlags.EndEllipsis | TextFormatFlags.NoPadding);

            // 右侧小下箭头
            int cx = Width - 15;
            int cy = Height / 2 - 1;
            using (var pen = new Pen(Enabled ? Palette.PrimaryDeep : Palette.Idle, 1.6f))
            {
                pen.StartCap = LineCap.Round;
                pen.EndCap = LineCap.Round;
                g.DrawLine(pen, cx - 4, cy - 1, cx, cy + 3);
                g.DrawLine(pen, cx, cy + 3, cx + 4, cy - 1);
            }
        }
    }

    /// <summary>Material You 圆角胶囊输入框（内嵌无边框 TextBox）。</summary>
    internal sealed class SoftSearchBox : Panel
    {
        private readonly TextBox _inner = new TextBox();
        private bool _focused;

        public SoftSearchBox()
        {
            SetStyle(ControlStyles.Opaque | ControlStyles.AllPaintingInWmPaint | ControlStyles.UserPaint |
                     ControlStyles.OptimizedDoubleBuffer | ControlStyles.ResizeRedraw, true);
            Height = 32;
            Padding = new Padding(14, 6, 14, 5);
            BackColor = Palette.Card;
            _inner.BorderStyle = BorderStyle.None;
            _inner.Dock = DockStyle.Fill;
            _inner.BackColor = Palette.Card;
            _inner.ForeColor = Palette.TextMain;
            _inner.Font = TypeFace.Ui(9.5f);
            _inner.GotFocus += (s, e) => { _focused = true; Invalidate(); };
            _inner.LostFocus += (s, e) => { _focused = false; Invalidate(); };
            Controls.Add(_inner);
            Click += (s, e) => _inner.Focus();
        }

        public TextBox Inner { get { return _inner; } }
        public override string Text { get { return _inner.Text; } set { _inner.Text = value ?? ""; } }
        public new event EventHandler TextChanged { add { _inner.TextChanged += value; } remove { _inner.TextChanged -= value; } }
        public void FocusAndSelectAll() { _inner.Focus(); _inner.SelectAll(); }

        protected override void OnPaint(PaintEventArgs e)
        {
            Graphics g = e.Graphics;
            using (var back = new SolidBrush(Round.ParentBack(this)))
                g.FillRectangle(back, ClientRectangle);
            g.SmoothingMode = SmoothingMode.AntiAlias;
            var rect = new Rectangle(0, 0, Width - 1, Height - 1);
            using (var path = Round.Path(rect, Height / 2))
            {
                using (var b = new SolidBrush(Palette.Card)) g.FillPath(b, path);
                using (var p = new Pen(_focused ? Palette.Primary : Palette.CardBorder, _focused ? 1.5f : 1f))
                    g.DrawPath(p, path);
            }
        }
    }

    /// <summary>Material You 过滤药丸开关，替代传统方框 CheckBox。</summary>
    internal sealed class SoftChipToggle : Control
    {
        private bool _checked;
        private bool _hover;
        public event EventHandler CheckedChanged;

        public SoftChipToggle(string text)
        {
            Text = text;
            SetStyle(ControlStyles.Opaque | ControlStyles.AllPaintingInWmPaint | ControlStyles.UserPaint |
                     ControlStyles.OptimizedDoubleBuffer | ControlStyles.ResizeRedraw, true);
            Font = TypeFace.Ui(9f);
            Cursor = Cursors.Hand;
            Height = 32;
            Width = 82;
        }

        public bool Checked
        {
            get { return _checked; }
            set
            {
                if (_checked == value) return;
                _checked = value;
                Invalidate();
                var h = CheckedChanged;
                if (h != null) h(this, EventArgs.Empty);
            }
        }

        protected override void OnMouseEnter(EventArgs e) { _hover = true; Invalidate(); base.OnMouseEnter(e); }
        protected override void OnMouseLeave(EventArgs e) { _hover = false; Invalidate(); base.OnMouseLeave(e); }
        protected override void OnMouseDown(MouseEventArgs e) { if (e.Button == MouseButtons.Left) Checked = !Checked; base.OnMouseDown(e); }

        protected override void OnPaint(PaintEventArgs e)
        {
            Graphics g = e.Graphics;
            using (var back = new SolidBrush(Round.ParentBack(this)))
                g.FillRectangle(back, ClientRectangle);
            g.SmoothingMode = SmoothingMode.AntiAlias;
            Color fill = _checked ? Palette.PrimarySoft : (_hover ? Palette.Field : Palette.Card);
            Color border = _checked ? Palette.Primary : Palette.CardBorder;
            Color fg = _checked ? Palette.PrimaryDeep : Palette.TextSub;
            var rect = new Rectangle(0, 0, Width - 1, Height - 1);
            using (var path = Round.Path(rect, Height / 2))
            {
                using (var b = new SolidBrush(fill)) g.FillPath(b, path);
                using (var p = new Pen(border, _checked ? 1.3f : 1f)) g.DrawPath(p, path);
            }
            string label = (_checked ? "✓ " : "") + Text;
            TextRenderer.DrawText(g, label, Font, rect, fg,
                TextFormatFlags.HorizontalCenter | TextFormatFlags.VerticalCenter | TextFormatFlags.NoPadding);
        }
    }
}
