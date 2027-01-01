<div align="center">

# 🌸 随记 · NoteDrop

**手机上随手记一句、拍一张，电脑上立刻能粘贴；<br>顺手也在自己电脑上留一份可读十年的纯文本归档。**

<sub>A personal, local-first PC ↔ Android quick-transfer & fleeting-note tool — dual-mode privacy routing, Sakura Cream × Material You UI, zero-dependency Node.js receiver.</sub>

<br>

[![Release](https://img.shields.io/github/v/release/mikolovelive/notedrop?style=flat-square&color=F4A7B9&label=release)](../../releases/latest)
[![Build](https://img.shields.io/github/actions/workflow/status/mikolovelive/notedrop/build.yml?branch=main&style=flat-square&label=build)](../../actions)
[![Platform](https://img.shields.io/badge/platform-Windows%20%C2%B7%20Android-FBE3D4?style=flat-square)](#快速开始)
[![License](https://img.shields.io/badge/license-MIT-B8A9D9?style=flat-square)](LICENSE)

[**下载最新版**](../../releases/latest) &nbsp;·&nbsp; [升级与恢复指南](docs/升级与恢复.md) &nbsp;·&nbsp; [构建与测试](../../actions) &nbsp;·&nbsp; [发布版本](../../releases)

<br>

<a href="docs/NoteDrop-16x9.mp4"><img src="docs/notedrop-preview.gif" alt="NoteDrop 随记宣传片动态预览" width="720"></a>

<!-- 宣传片原生播放：把 docs/NoteDrop-16x9.mp4 拖进任意 Issue 评论框，复制生成的 https://github.com/user-attachments/assets/... 链接，
     替换下一行中的 docs/NoteDrop-16x9.mp4 即可（上方封面的 href 也可一并替换）。 -->
<sub>▶ 点击封面或 <a href="docs/NoteDrop-16x9.mp4">观看完整宣传片</a>（24 秒 · 1080p）</sub>

</div>

<br>

## 为什么做 NoteDrop

市面上把「跨端快传」做到极致的开源项目很多（如 LocalSend / WindSend），把「自托管随记」做到极致的也很多（如 Memos / Blinko），但个人日常最常用的其实是**把两件事合二为一**。

| 特性 | NoteDrop 的做法 |
| :--- | :--- |
| **双通道合一** | 同一输入框切换 **速传（chat）** 与 **随记（note）**——速传弹气泡并可选自动写入电脑剪贴板，随记静默归档不打扰。 |
| **隐私与通用硬分流** | 隐私内容强制走局域网 / Tailscale 直连（`NOTE1`），绝不碰公网；通用内容可选走自建 HTTPS 中转（`NOTE2`），草稿、分类、历史分区管理。 |
| **PC 本地权威归档** | 所有记录以纯文本 `NDJSON` + `Markdown` + 原图文件落盘在自己电脑，无黑盒数据库、无账号绑定；手机重装重新配对即可恢复。 |
| **零依赖轻量架构** | 电脑接收端仅依赖原生 **Node.js**（零 npm 依赖）；Windows 托盘与桌面工作台用系统自带 `.NET Framework (csc.exe)` 现编，单 exe 启动秒开。 |
| **樱花奶油 × Material You** | 统一柔润的樱花奶油配色，支持 **12 周记录热力图**、**置顶（Pin）**、**正文 `#标签` 自动解析**、**行内 `- [ ]` 待办勾选**、**自定义全局热键** 与 **指哪放哪的双缓冲看图器**。 |
| **AI Agent 友好** | 内置本机回环 CLI（`pc/src/agent-cli.mjs`），支持脚本或 AI 助手直控发送图文、查询历史、归类。 |

## 架构总览

<p align="center">
  <img src="docs/architecture.svg" alt="NoteDrop 架构总览" width="100%">
</p>

---

## 快速开始

### 直接下载成品（推荐）

前往 [**Releases**](../../releases) 下载最新版，手机 APK 与 Windows 便携包开箱即用，无需自行编译。

| 平台 | 文件 | 上手方式 |
| :--- | :--- | :--- |
| **Android** | [`app-release.apk`](../../releases/latest/download/app-release.apk) | 安装后按下方「完成配对」操作 |
| **Windows** | [`NoteDrop-Windows.zip`](../../releases/latest/download/NoteDrop-Windows.zip) | 解压后双击 `Start-NoteDrop.cmd`（需已安装 Node.js 22 或 24） |

### 环境要求

- **PC 端**：Windows 10 / 11 + [Node.js](https://nodejs.org/) 22 或 24（托盘编译使用 Windows 自带 `csc.exe`，无需额外安装 SDK）
- **Android 端**：直接安装 Release APK；自行编译需 JDK 17 + Android SDK
- **公网中转（可选）**：任意支持 Docker 的 Linux 服务器（详见 [relay/README.md](relay/README.md)）

### 启动 PC 端

推荐直接启动托盘工作台：双击根目录的 `Start-NoteDrop.cmd`，或使用命令：

```powershell
# 首次运行会自动编译 pc\scripts\bin\NoteDropTray.exe 并托管启动 Node 接收端
powershell -ExecutionPolicy Bypass -File pc\scripts\start-tray.ps1
```

只需命令行启动 Node 接收端（不带桌面托盘）：

```bat
pc\scripts\start-receiver.cmd
```

启动后：

| 入口 | 地址 | 说明 |
| :--- | :--- | :--- |
| 归档工作台 | `http://127.0.0.1:18788/` | 浏览、筛选、回顾与备份 |
| 扫码配对与诊断 | `http://127.0.0.1:18788/pair` | 生成配对二维码与一键连接诊断 |
| 速传复制页 | `http://127.0.0.1:18788/peek` | 键盘 `1`–`9` 一键复制对应条目 |

首次运行会在 `./data/config.json` 自动生成随机配对令牌。

> [!TIP]
> **局域网访问放行（Windows 防火墙，一次性）**
>
> ```bat
> netsh advfirewall firewall add rule name="NoteDrop" dir=in action=allow protocol=TCP localport=18788 profile=private
> ```

### 完成配对

打开电脑工作台右上角 **「扫码配对」**（`http://127.0.0.1:18788/pair`），在手机 App → **设置** 中点击 **「拍照扫码配对」**（或「相册扫码」/ 复制粘贴配对串）即可一步完成配对与连接测试，全程无需额外相机或存储权限。

<details>
<summary><b>自行编译 Android 端</b>（开发者可选）</summary>

<br>

```bat
:: 生成本地自签名 keystore（仅首次需要，不会提交到 git）
android\scripts\make-keystore.cmd

:: 编译 Release APK
android\scripts\build-apk.cmd release

:: 通过 ADB 安装到手机
adb install -r android\app\build\outputs\apk\release\app-release.apk
```

</details>

---

## 0.9.5 试用重点

<p align="center">
  <img src="docs/archive.png" alt="随记网页归档工作台，展示示例数据、热力图、回顾筛选与备份入口" width="760">
  <br>
  <sub>网页归档工作台 · 示例数据、热力图、回顾筛选与备份入口</sub>
</p>

- **桌面配对**：在 Windows 工作台的「连接与配对」页直接查看二维码，切换直连或中转预设，也可点击「一键诊断」排查连接问题。
- **零权限扫码配对**：电脑工作台新增 `/pair` 页面，零依赖生成局域网 / Tailscale 二维码；手机端支持系统相机拍照扫码或相册选图扫码，一步完成配对且不申请任何危险权限。
- **一键连接诊断**：PC 端自动检测 Node.js 版本、私网地址、端口监听、Windows 防火墙 18788 规则与云中转状态；手机端提供针对性连接排查建议。
- **快捷入口**：长按 Android 图标、添加桌面小组件或在同步通知中选择「写随记」「速传」。系统分享仍直接速传。
- **归档浏览**：网页归档支持滚动加载、热力图按日查看、按月跳转、待办和重复内容筛选、随机回顾。速传过期默认关闭，开启后仅影响当前浏览器视图。
- **备份恢复**：备份会检查图片完整性。把新版 ZIP 拖到 `pc/scripts/restore-backup.cmd` 可恢复到独立目录。请保留原数据和手机签名密钥。
- **图片文字搜索**：可选 Tesseract 本地图片文字搜索。详见[使用说明](docs/升级与恢复.md)。

## 桌面端效率功能

- **速传自动进剪贴板**：托盘右键勾选「速传自动进剪贴板」（默认开启），手机发来的速传文字自动写入剪贴板，切回任意窗口直接 `Ctrl+V`。
- **自定义全局热键**：默认 `Ctrl+Alt+N` 呼出「发到手机」窗、`Ctrl+Alt+V` 从剪贴板填入文字/截图速发；右键托盘 → **「快捷键设置…」** 可录制任意组合键或一键禁用，支持实时冲突检测。
- **置顶、标签与待办**：支持正文随手写 `#标签`（含 `#项目/子标签`）、`- [ ]` 行内待办直接勾选、卡片置顶与 12 周记录热力图。
- **本机 Agent / 脚本 CLI**：

```powershell
node pc\src\agent-cli.mjs send --text "记一条灵感 #灵感" --category "灵感" --lane note --mode direct
node pc\src\agent-cli.mjs recent --limit 10
node pc\src\agent-cli.mjs categories
```

---

## 安全设计

| 机制 | 说明 |
| :--- | :--- |
| **严格网段与令牌校验** | `NOTE1` 仅允许私有网段（RFC 1918 / Tailscale CGNAT），所有跨设备请求均需常量时间校验 `X-Note-Token`。 |
| **回环写接口防 CSRF / DNS Rebinding** | 所有本机写接口强制校验 `Host`、`Origin`、`Sec-Fetch-Site` 与 `Content-Type: application/json`。 |
| **隐私硬隔离** | 标记为 `direct / localOnly` 的隐私消息与隐私分类绝不发往公网中转服务。 |
| **原子落盘** | 所有关键写入采用 `tmp → rename` 原子替换，绝不预删原档；详见 [docs/数据格式.md](docs/数据格式.md)。 |

## 运行测试

```powershell
Get-ChildItem pc/tests/*-test.mjs, relay/tests/*-test.mjs | ForEach-Object {
  node $_.FullName
  if ($LASTEXITCODE) { exit $LASTEXITCODE }
}
```

## 目录结构

```text
notedrop/
├── pc/               # Node.js 零依赖接收端 + 樱花奶油 Web 工作台 + C# Windows 托盘应用
├── android/          # Android 原生客户端 (Kotlin + Jetpack Compose)
├── relay/            # 可选公网 HTTPS 中转服务 (Docker + Caddy)
├── docs/             # 数据格式、升级恢复指南与宣传素材
└── scripts/          # 打包与回归验证脚本
```

---

<div align="center">

[MIT License](LICENSE) · Made with 🌸 for local-first notes

</div>
