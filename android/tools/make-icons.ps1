# 生成桌面图标（自绘，零依赖：用 .NET 的 System.Drawing，不装任何东西）
#
# 设计：「纸上的一笔」—— 方角圆润的靛蓝底 + 白色折线（一张纸的下缘），
# 不用中文字，避免用户在抽屉里看到别人手机字体渲染出来的奇怪字形。
#
# 用法：powershell -ExecutionPolicy Bypass -File make-icons.ps1

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing

$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$root = Split-Path -Parent $here
$res = Join-Path $root 'app\src\main\res'

# mdpi 48, hdpi 72, xhdpi 96, xxhdpi 144, xxxhdpi 192
$densities = @{
    'mdpi'    = 48
    'hdpi'    = 72
    'xhdpi'   = 96
    'xxhdpi'  = 144
    'xxxhdpi' = 192
}

$bg = [System.Drawing.Color]::FromArgb(255, 58, 99, 208)   # Accent
$fg = [System.Drawing.Color]::FromArgb(255, 252, 252, 250) # 近白

foreach ($d in $densities.Keys) {
    $size = $densities[$d]
    $dir = Join-Path $res "mipmap-$d"
    New-Item -ItemType Directory -Force -Path $dir | Out-Null
    $bmp = New-Object System.Drawing.Bitmap($size, $size)
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
    $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic

    # 圆角底（半径 = 22% 边长）
    $radius = [int]($size * 0.22)
    $path = New-Object System.Drawing.Drawing2D.GraphicsPath
    $d2 = $radius * 2
    $path.AddArc(0, 0, $d2, $d2, 180, 90)
    $path.AddArc($size - $d2, 0, $d2, $d2, 270, 90)
    $path.AddArc($size - $d2, $size - $d2, $d2, $d2, 0, 90)
    $path.AddArc(0, $size - $d2, $d2, $d2, 90, 90)
    $path.CloseFigure()
    $bgBrush = New-Object System.Drawing.SolidBrush($bg)
    $g.FillPath($bgBrush, $path)

    # 白色「纸页」：**只描边、不填充** —— 一填充内容线就会被淹没（白底白线看不见）
    $fgPen = New-Object System.Drawing.Pen($fg, [float]($size * 0.055))
    $fgPen.LineJoin = [System.Drawing.Drawing2D.LineJoin]::Round
    $fgPen.StartCap = [System.Drawing.Drawing2D.LineCap]::Round
    $fgPen.EndCap = [System.Drawing.Drawing2D.LineCap]::Round

    $left = [float]($size * 0.30)
    $right = [float]($size * 0.70)
    $top = [float]($size * 0.24)
    $bottom = [float]($size * 0.76)
    $foldY = [float]($size * 0.60)
    $foldX = [float]($size * 0.60)

    # 纸页轮廓（右下留出折角）
    $paper = New-Object System.Drawing.Drawing2D.GraphicsPath
    $paper.AddLine($left, $top, $right, $top)
    $paper.AddLine($right, $top, $right, $foldY)
    $paper.AddLine($right, $foldY, $foldX, $bottom)
    $paper.AddLine($foldX, $bottom, $left, $bottom)
    $paper.CloseFigure()
    $g.DrawPath($fgPen, $paper)

    # 折角
    $g.DrawLine($fgPen, $foldX, $bottom, $foldX, $foldY)
    $g.DrawLine($fgPen, $foldX, $foldY, $right, $foldY)

    # 两条内容线：白色、画在描边内部
    $linePen = New-Object System.Drawing.Pen($fg, [float]($size * 0.048))
    $linePen.StartCap = [System.Drawing.Drawing2D.LineCap]::Round
    $linePen.EndCap = [System.Drawing.Drawing2D.LineCap]::Round
    $g.DrawLine($linePen, [float]($size * 0.38), [float]($size * 0.38), [float]($size * 0.62), [float]($size * 0.38))
    $g.DrawLine($linePen, [float]($size * 0.38), [float]($size * 0.49), [float]($size * 0.55), [float]($size * 0.49))

    $out = Join-Path $dir 'ic_launcher.png'
    $bmp.Save($out, [System.Drawing.Imaging.ImageFormat]::Png)
    # 圆形图标同图（Android 会自己裁；同源保证视觉一致）
    $bmp.Save((Join-Path $dir 'ic_launcher_round.png'), [System.Drawing.Imaging.ImageFormat]::Png)

    $g.Dispose(); $bmp.Dispose(); $path.Dispose(); $paper.Dispose(); $bgBrush.Dispose(); $fgPen.Dispose(); $linePen.Dispose()
    Write-Host "  $d ($size px) -> $out"
}

# 自适应图标需要一层前景矢量：用同一套画笔形状（viewBox 108，安全区 72）
$fgXml = @'
<?xml version="1.0" encoding="utf-8"?>
<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="108dp"
    android:height="108dp"
    android:viewportWidth="108"
    android:viewportHeight="108">
    <!-- 纸页轮廓 + 折角 + 两条内容线（与 PNG 图标同一造型） -->
    <path
        android:strokeColor="#FCFCFA"
        android:strokeWidth="5.2"
        android:strokeLineCap="round"
        android:strokeLineJoin="round"
        android:fillColor="#00000000"
        android:pathData="M35,30 L73,30 L73,64 L64,73 L35,73 Z" />
    <path
        android:strokeColor="#FCFCFA"
        android:strokeWidth="4.4"
        android:strokeLineCap="round"
        android:pathData="M42,46 L66,46" />
    <path
        android:strokeColor="#FCFCFA"
        android:strokeWidth="4.4"
        android:strokeLineCap="round"
        android:pathData="M42,56 L58,56" />
</vector>
'@
Set-Content -Path (Join-Path $res 'drawable\ic_launcher_foreground.xml') -Value $fgXml -Encoding UTF8

Write-Host '图标生成完成。'
