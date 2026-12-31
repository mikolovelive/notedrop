[CmdletBinding()]
param()
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
$iconAssetDir = Join-Path (Split-Path -Parent $PSScriptRoot) 'src\tray'
$iconFrames = @()
foreach ($iconSize in @(16, 20, 24, 32, 48, 64, 128, 256)) {
    $iconBitmap = New-Object System.Drawing.Bitmap($iconSize, $iconSize)
    $iconGraphics = [Drawing.Graphics]::FromImage($iconBitmap)
    $iconGraphics.SmoothingMode = [Drawing.Drawing2D.SmoothingMode]::AntiAlias
    $iconGraphics.Clear([Drawing.Color]::Transparent)
    $iconGraphics.ScaleTransform(($iconSize / 32.0), ($iconSize / 32.0))
    $iconBackground = New-Object Drawing.Drawing2D.GraphicsPath
    $iconBackground.AddArc(1, 1, 12, 12, 180, 90)
    $iconBackground.AddArc(19, 1, 12, 12, 270, 90)
    $iconBackground.AddArc(19, 19, 12, 12, 0, 90)
    $iconBackground.AddArc(1, 19, 12, 12, 90, 90)
    $iconBackground.CloseFigure()
    $iconGradient = New-Object Drawing.Drawing2D.LinearGradientBrush([Drawing.Rectangle]::new(1, 1, 30, 30), [Drawing.Color]::FromArgb(255, 163, 192), [Drawing.Color]::FromArgb(226, 102, 148), 45)
    $iconGraphics.FillPath($iconGradient, $iconBackground)
    # A folded note becomes a speech bubble: capture a thought, send it onward.
    $iconNote = New-Object Drawing.Drawing2D.GraphicsPath
    $iconNote.AddLine(10, 6, 20, 6)
    $iconNote.AddLine(20, 6, 26, 12)
    $iconNote.AddLine(26, 12, 26, 20)
    $iconNote.AddBezier(26, 20, 26, 22.2, 24.2, 24, 22, 24)
    $iconNote.AddLine(22, 24, 13, 24)
    $iconNote.AddLine(13, 24, 7, 28)
    $iconNote.AddLine(7, 28, 8, 23)
    $iconNote.AddBezier(8, 23, 6.7, 22.3, 6, 21.3, 6, 20)
    $iconNote.AddLine(6, 20, 6, 10)
    $iconNote.AddBezier(6, 10, 6, 7.8, 7.8, 6, 10, 6)
    $iconNote.CloseFigure()
    $iconGraphics.FillPath([Drawing.Brushes]::White, $iconNote)
    $iconFold = [Drawing.PointF[]]@([Drawing.PointF]::new(20, 6), [Drawing.PointF]::new(20, 12), [Drawing.PointF]::new(26, 12))
    $iconFoldBrush = New-Object Drawing.SolidBrush([Drawing.Color]::FromArgb(217, 205, 255))
    $iconGraphics.FillPolygon($iconFoldBrush, $iconFold)
    $iconInk = New-Object Drawing.Pen([Drawing.Color]::FromArgb(214, 91, 136), 2)
    $iconInk.StartCap = [Drawing.Drawing2D.LineCap]::Round
    $iconInk.EndCap = [Drawing.Drawing2D.LineCap]::Round
    $iconGraphics.DrawLine($iconInk, 10, 14, 21, 14)
    $iconGraphics.DrawLine($iconInk, 10, 19, 17, 19)
    $iconBuffer = New-Object IO.MemoryStream
    $iconBitmap.Save($iconBuffer, [Drawing.Imaging.ImageFormat]::Png)
    $iconFrames += ,@($iconSize, $iconBuffer.ToArray())
    if ($iconSize -eq 256) { $iconBitmap.Save((Join-Path $iconAssetDir 'icon-preview.png'), [Drawing.Imaging.ImageFormat]::Png) }
    $iconBuffer.Dispose()
    $iconNote.Dispose(); $iconInk.Dispose(); $iconFoldBrush.Dispose()
    $iconGradient.Dispose(); $iconBackground.Dispose(); $iconGraphics.Dispose(); $iconBitmap.Dispose()
}
$iconOutput = [IO.File]::Create((Join-Path $iconAssetDir 'notedrop.ico'))
$iconWriter = New-Object IO.BinaryWriter($iconOutput)
try {
    $iconWriter.Write([uint16]0); $iconWriter.Write([uint16]1); $iconWriter.Write([uint16]$iconFrames.Count)
    $iconOffset = 6 + 16 * $iconFrames.Count
    foreach ($iconFrame in $iconFrames) {
        $iconDimension = if ($iconFrame[0] -eq 256) { 0 } else { $iconFrame[0] }
        $iconWriter.Write([byte]$iconDimension); $iconWriter.Write([byte]$iconDimension)
        $iconWriter.Write([byte]0); $iconWriter.Write([byte]0)
        $iconWriter.Write([uint16]1); $iconWriter.Write([uint16]32)
        $iconWriter.Write([uint32]$iconFrame[1].Length); $iconWriter.Write([uint32]$iconOffset)
        $iconOffset += $iconFrame[1].Length
    }
    foreach ($iconFrame in $iconFrames) { $iconWriter.Write([byte[]]$iconFrame[1]) }
} finally { $iconWriter.Dispose(); $iconOutput.Dispose() }
