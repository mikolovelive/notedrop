# ============================================================
#  随记 / NoteDrop —— 一键安装「开机随 Windows 启动」（不需要管理员）
#
#  做法：在「启动」文件夹里放一个指向已安装桌面程序的快捷方式。
#  为什么不用计划任务 / 服务：
#    · 计划任务要管理员或至少多一层配置，出错时很难自查
#    · Windows 服务需要管理员，而且收不了「用户登录后才有桌面」的场景
#    · 启动文件夹是纯用户级、可随时手动删除、出问题一眼能看明白
#
#  用法：
#    powershell -ExecutionPolicy Bypass -File install-startup.ps1            # 安装
#    powershell -ExecutionPolicy Bypass -File install-startup.ps1 -Remove    # 卸载
#    powershell -ExecutionPolicy Bypass -File install-startup.ps1 -Status    # 查看现状
# ============================================================

param(
    [switch]$Remove,
    [switch]$Status,
    [string]$ArchiveRoot = '',
    # 接收端端口。默认 18788：旧默认 8788 落在 Windows 保留段（本机 8781–8880）里，绑不上。
    [int]$Port = 18788,
    # 默认是当前用户的「启动」文件夹；允许覆盖，是为了能在受限环境里真实验证这套逻辑
    [string]$StartupDir = ''
)

$ErrorActionPreference = 'Stop'
if (-not $ArchiveRoot) { $ArchiveRoot = [IO.Path]::GetFullPath((Join-Path (Split-Path -Parent $MyInvocation.MyCommand.Path) '..\..\data')) }

$scriptRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
$pcRoot = Split-Path -Parent $scriptRoot
$vbs = Join-Path $scriptRoot 'start-receiver.vbs'
$buildId = (Get-Content -LiteralPath (Join-Path $scriptRoot 'bin\tray-build.txt') -TotalCount 1).Trim()
if ($buildId -notmatch '^[a-f0-9]{12}$') { throw '无效的托盘构建标识' }
$trayExe = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) ('NoteDrop\NoteDropTray-{0}.exe' -f $buildId)

if ([string]::IsNullOrWhiteSpace($StartupDir)) {
    $StartupDir = [Environment]::GetFolderPath('Startup')
}
$shortcutPath = Join-Path $StartupDir 'NoteDrop 随记接收.lnk'   # 仅用于识别/清理旧版
$trayShortcut = Join-Path $StartupDir 'NoteDrop 托盘.lnk'

function Save-Shortcut {
    param([object]$Shortcut, [string]$Path)
    try {
        $Shortcut.Save()
    } catch {
        Write-Host "[NoteDrop] 无法写入启动项：$Path" -ForegroundColor Red
        Write-Host "          原因：$($_.Exception.Message)" -ForegroundColor Red
        Write-Host "          可在随记托盘菜单中启用登录自启，或手动启动桌面随记。" -ForegroundColor Yellow
        Write-Host "          （Win+R 输入 shell:startup 打开它）。" -ForegroundColor Yellow
        exit 1
    }
}

function Show-Status {
    Write-Host '=== NoteDrop 启动项状态 ===' -ForegroundColor Cyan
    Write-Host ("启动文件夹      : {0}" -f $StartupDir)
    Write-Host ("快捷方式        : {0}" -f $trayShortcut)
    Write-Host ("  存在          : {0}" -f (Test-Path $trayShortcut))
    Write-Host ("托盘程序        : {0}" -f $trayExe)
    Write-Host ("  存在          : {0}" -f (Test-Path $trayExe))
    Write-Host ("归档目录        : {0}" -f $ArchiveRoot)
    Write-Host ("接收端口        : {0}" -f $Port)
    Write-Host ("  存在          : {0}" -f (Test-Path $ArchiveRoot))
    if (Test-Path $trayShortcut) {
        $sh = New-Object -ComObject WScript.Shell
        $lnk = $sh.CreateShortcut($trayShortcut)
        Write-Host ("  指向          : {0} {1}" -f $lnk.TargetPath, $lnk.Arguments)
    }
}

function Backup-StartupLink {
    param([string]$LinkPath)
    if (-not (Test-Path -LiteralPath $LinkPath)) { return }
    $linkBackupDir = Join-Path $ArchiveRoot 'state\startup-backups'
    New-Item -ItemType Directory -Path $linkBackupDir -Force | Out-Null
    $linkBackupPath = Join-Path $linkBackupDir ((Split-Path -Leaf $LinkPath) + '.' + [Guid]::NewGuid().ToString('N') + '.backup')
    Move-Item -LiteralPath $LinkPath -Destination $linkBackupPath
    Write-Host "[NoteDrop] 已备份启动项：$linkBackupPath"
}

if ($Status) {
    Show-Status
    exit 0
}

if ($Remove) {
    Backup-StartupLink -LinkPath $shortcutPath
    Backup-StartupLink -LinkPath $trayShortcut
    Show-Status
    exit 0
}

# ---------------- 安装 ----------------
#
# 只装**一个**快捷方式：桌面端程序自己会把 Node 接收端作为子进程拉起。
# 旧版曾经装两个（VBS 起接收端 + exe 起托盘），现在两者会抢 18788 端口，所以要清掉旧的。

if (-not (Test-Path $StartupDir)) { throw "找不到启动文件夹：$StartupDir" }

if (-not (Test-Path $ArchiveRoot)) {
    New-Item -ItemType Directory -Force -Path $ArchiveRoot | Out-Null
    Write-Host "[NoteDrop] 已创建归档目录：$ArchiveRoot"
}

# 清掉历史遗留的「接收端」快捷方式（它会把接收端重复拉起）
$legacy = Join-Path $StartupDir 'NoteDrop 随记接收.lnk'
if (Test-Path -LiteralPath $legacy) {
    Backup-StartupLink -LinkPath $legacy
    Write-Host "[NoteDrop] 已移除旧的独立接收端启动项（接收端已由桌面端托管）" -ForegroundColor Yellow
}

if (-not (Test-Path $trayExe)) {
    throw "找不到已安装的桌面端程序：$trayExe（先双击 pc\scripts\打开随记托盘.vbs）"
}

$shell = New-Object -ComObject WScript.Shell
$t2 = $shell.CreateShortcut($trayShortcut)
$t2.TargetPath = $trayExe
$t2.Arguments = '--port {0} --root "{1}" --scripts "{2}" --silent' -f $Port, $ArchiveRoot, $scriptRoot
$t2.WorkingDirectory = $scriptRoot
$t2.Description = '随记 NoteDrop 桌面端（自动拉起接收服务 / 气泡通知 / 发回手机）'
Save-Shortcut -Shortcut $t2 -Path $trayShortcut

Write-Host "[NoteDrop] 已安装开机启动：$trayShortcut" -ForegroundColor Green
Show-Status

Write-Host '公网中转由桌面程序自动连接；仅使用局域网直连时才需要另行检查本地防火墙。'
