using System;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Windows.Forms;

namespace NoteDrop {
    internal static class ImageClipboard {
        // Export both a bitmap for chat apps and PNG bytes to preserve transparency.
        internal static void Copy(Image image) {
            if (image == null) throw new InvalidOperationException("当前没有可复制的图片");
            using (var bitmap = new Bitmap(image))
            using (var png = new MemoryStream()) {
                bitmap.Save(png, ImageFormat.Png);
                png.Position = 0;
                var data = new DataObject();
                data.SetData(DataFormats.Bitmap, true, bitmap);
                data.SetData("PNG", false, png);
                Clipboard.SetDataObject(data, true, 5, 80);
            }
        }
        internal static void Attach(PictureBox picture, Action openFolder) {
            var menu = new ContextMenuStrip();
            var copy = menu.Items.Add("复制图片");
            copy.Click += (s, e) => {
                try { Copy(picture.Image); }
                catch (Exception ex) { MessageBox.Show("复制图片失败：" + ex.Message, "随记"); }
            };
            menu.Items.Add(new ToolStripSeparator());
            menu.Items.Add("打开所在目录", null, (s, e) => openFolder());
            menu.Opening += (s, e) => { copy.Enabled = picture.Image != null; };
            picture.ContextMenuStrip = menu;
            picture.Disposed += (s, e) => menu.Dispose();
        }
    }
}
