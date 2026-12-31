# NoteDrop 托盘 — 启动器（必要时用系统自带的 csc.exe 编译）
#
# 用法：
#   .\start-tray.ps1                 # 编译（如需要）并启动托盘
#   .\start-tray.ps1 -Force          # 强制重新编译
#   .\start-tray.ps1 -Port 18788 -Root '.\data'
#
# 为什么用 Windows 自带的 csc.exe：本机 npm 不通，不能装任何东西；而 .NET Framework
# 的 C# 编译器是 Windows 自带的，编译 WinForms 托盘不需要任何额外依赖。

[CmdletBinding()]
param(
    [int]$Port = 18788,
    [string]$Root = '',
    [switch]$Force,
    [switch]$CompileOnly,
    [string]$OutputDirectory
)

$ErrorActionPreference = 'Stop'

$here = Split-Path -Parent $MyInvocation.MyCommand.Path
if (-not $Root) { $Root = [IO.Path]::GetFullPath((Join-Path $here '..\..\data')) }
# 源码在 pc\src\tray\；同时兼容「源码就摆在脚本旁边」的摆放
$srcCandidates = @(
    (Join-Path (Split-Path -Parent $here) 'src\tray\NoteDropTray.cs'),
    (Join-Path $here 'NoteDropTray.cs')
)
$src = $srcCandidates | Where-Object { Test-Path $_ } | Select-Object -First 1
$binDir = if ($OutputDirectory) { [IO.Path]::GetFullPath($OutputDirectory) } else { Join-Path $here 'bin' }
$exe = Join-Path $binDir 'NoteDropTray.exe'

$cscCandidates = @(
    "$env:WINDIR\Microsoft.NET\Framework64\v4.0.30319\csc.exe",
    "$env:WINDIR\Microsoft.NET\Framework\v4.0.30319\csc.exe"
)
$csc = $cscCandidates | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $csc) {
    throw "找不到 csc.exe（.NET Framework 自带编译器）。请确认系统是 Windows 10/11 标准安装。"
}

if (-not $src) { throw "找不到源码。已查找：`n  $($srcCandidates -join "`n  ")" }
New-Item -ItemType Directory -Force -Path $binDir | Out-Null
$trayIcon = Join-Path (Split-Path -Parent $here) 'src\tray\notedrop.ico'
$trayIconBuilder = Join-Path $here 'build-tray-icon.ps1'
if ((-not (Test-Path $trayIcon)) -or ((Get-Item $trayIconBuilder).LastWriteTimeUtc -gt (Get-Item $trayIcon -ErrorAction SilentlyContinue).LastWriteTimeUtc)) {
    & $trayIconBuilder
}

$needBuild = $Force.IsPresent -or (-not (Test-Path $exe)) -or
    ((Get-ChildItem -LiteralPath (Split-Path -Parent $src) -Filter '*.cs' -File | Sort-Object LastWriteTimeUtc -Descending | Select-Object -First 1).LastWriteTimeUtc -gt (Get-Item $exe -ErrorAction SilentlyContinue).LastWriteTimeUtc) -or
    ((Get-Item $trayIcon).LastWriteTimeUtc -gt (Get-Item $exe -ErrorAction SilentlyContinue).LastWriteTimeUtc)

if ($needBuild) {
    Write-Host "[tray] 编译 NoteDropTray.exe ..."
    $srcDir = Split-Path -Parent $src
$sources = @(Get-ChildItem -Path $srcDir -Filter '*.cs' -File | Sort-Object Name | ForEach-Object { $_.FullName })
if ($sources.Count -eq 0) { throw "源码目录里没有 .cs：$srcDir" }
$refs = @('/r:System.Windows.Forms.dll', '/r:System.Drawing.dll', '/r:System.dll')
    if (Test-Path -LiteralPath $exe) {
        $trayBackup = "$exe.backup-$(Get-Date -Format 'yyyyMMdd-HHmmss')"
        Copy-Item -LiteralPath $exe -Destination $trayBackup
        # 每次编译都备份，bin 里会堆几十个 .backup-*（实测堆到 47 个）。
        # 只保留最近 3 个，够回滚即可。
        Get-ChildItem -LiteralPath (Split-Path -Parent $exe) -Filter 'NoteDropTray.exe.backup-*' -File -ErrorAction SilentlyContinue |
            Sort-Object LastWriteTime -Descending |
            Select-Object -Skip 3 |
            ForEach-Object { Remove-Item -LiteralPath $_.FullName -Force -ErrorAction SilentlyContinue }
    }

    # 关键：部分受限目录带"低完整性"强制标签（Low Mandatory Level, No-Write-Up），
    # 从这里启动的 exe 会被 Windows 强制降为低完整性 —— 即使从中等权限的 Explorer 双击也一样。
    # 低完整性进程无法向任务栏注册托盘图标（UIPI，Shell_NotifyIcon 返回 0x80004005）。
    # 所以每次编译完都把产物标签提到 Medium；文件自身的显式标签会覆盖目录的继承标签。
    if (Test-Path -LiteralPath $exe) {
        & icacls $exe /setintegritylevel Medium 2>&1 | Out-Null
    }
    $compilerArgs = @(
        '/nologo', '/target:winexe', '/optimize+', '/platform:anycpu',
        '/codepage:65001',
        "/win32icon:$trayIcon",
        "/out:$exe"
    ) + $refs + $sources
    # 用数组传参避免引号/空格被 shell 重新切分
    & $csc @compilerArgs
    if ($LASTEXITCODE -ne 0) { throw "编译失败（exit $LASTEXITCODE）" }
    if (-not (Test-Path $exe)) { throw "编译命令成功但没有产物：$exe" }
    Write-Host "[tray] 编译完成：$exe ($((Get-Item $exe).Length) 字节)"
} else {
    Write-Host "[tray] 已是最新：$exe"
}

# Standalone asset gives desktop shortcuts their own icon cache identity.
Copy-Item -LiteralPath $trayIcon -Destination (Join-Path $binDir 'notedrop-sakura.ico') -Force

$trayBuildId = (Get-FileHash -Algorithm SHA256 -LiteralPath $exe).Hash.Substring(0, 12).ToLowerInvariant()
Set-Content -LiteralPath (Join-Path $binDir 'tray-build.txt') -Value $trayBuildId -Encoding ASCII

if ($CompileOnly) { return }

Write-Host "[tray] 启动托盘（端口 $Port，归档根 $Root）"
$trayInstaller = Join-Path $here 'install-tray.vbs'
Start-Process -FilePath 'wscript.exe' -ArgumentList @(('"' + $trayInstaller + '"'), $Port, ('"' + $Root + '"')) -WindowStyle Hidden | Out-Null
