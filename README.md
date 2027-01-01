# 🌸 随记 · NoteDrop

> **手机上随手记一句、拍一张，电脑上立刻能粘贴；顺手也在自己电脑上留一份可读十年的纯文本归档。**
>
> A personal, local-first PC ↔ Android quick-transfer & fleeting-note tool with **dual-mode privacy routing** (LAN/Tailscale direct vs. optional HTTPS relay), **Sakura Cream × Material You** desktop/web UI, and a PC receiver with no third-party Node.js runtime dependencies.

---

[升级与恢复指南](docs/升级与恢复.md) · [构建与测试](../../actions) · [发布版本](../../releases)

[![NoteDrop 随记宣传片动态预览](docs/notedrop-preview.gif)](docs/NoteDrop-16x9.mp4)

[观看完整宣传片（24 秒・1080p）](docs/NoteDrop-16x9.mp4)

![随记网页归档工作台，展示示例数据、热力图、回顾筛选与备份入口](docs/archive.png)

## ✨ 为什么做 NoteDrop？

市面上把「跨端快传」做到极致的开源项目很多（如 LocalSend / WindSend），把「自托管随记」做到极致的也很多（如 Memos / Blinko），但个人日常最常用的其实是**把两件事合二为一**：

| 特性 | NoteDrop 的做法 |
| :--- | :--- |
| **双通道合一** | 同一输入框切换 **速传（chat）** 与 **随记（note）**——速传弹气泡并可选自动写入电脑剪贴板，随记静默归档不打扰。 |
| **隐私与通用硬分流** | 隐私内容强制走局域网 / Tailscale 直连（`NOTE1`），绝不碰公网；通用内容可选走自建 HTTPS 中转（`NOTE2`），草稿、分类、历史分区管理。 |
| **PC 本地权威归档** | 所有记录以纯文本 `NDJSON` + `Markdown` + 原图文件落盘在自己电脑，无黑盒数据库、无账号绑定；手机重装重新配对即可恢复。 |
| **零依赖轻量架构** | 电脑接收端仅依赖原生 **Node.js**（零 npm 依赖）；Windows 托盘与桌面工作台用系统自带 `.NET Framework (csc.exe)` 现编，单 exe 启动秒开。 |
| **樱花奶油 × Material You** | 统一柔润的樱花奶油配色，支持 **12 周记录热力图**、**置顶（Pin）**、**正文 `#标签` 自动解析**、**行内 `- [ ]` 待办勾选**、**自定义全局热键** 与 **指哪放哪的双缓冲看图器**。 |
| **AI Agent 友好** | 内置本机回环 CLI（`pc/src/agent-cli.mjs`），支持脚本或 AI 助手直控发送图文、查询历史、归类。 |

---

## 🏗️ 架构总览

<p align="center">
  <img src="docs/architecture.svg" alt="NoteDrop 架构总览" width="100%">
</p>

---

## 🚀 快速开始

### 1. 环境要求
- **PC 端**：Windows 10 / 11 + [Node.js](https://nodejs.org/) 22 或 24（托盘编译使用 Windows 自带 `csc.exe`，无需额外安装 SDK）
- **Android 端**：JDK 17 + Android SDK（用于自行编译 APK）
- **公网中转（可选）**：任意支持 Docker 的 Linux 服务器（详见 [relay/README.md](relay/README.md)）

### 2. 启动 PC 端（推荐直接启动托盘工作台）

双击项目根目录的 `Start-NoteDrop.cmd`，也可用下列命令启动。

```powershell
# 首次运行会自动编译 pc\scripts\bin\NoteDropTray.exe 并托管启动 Node 接收端
powershell -ExecutionPolicy Bypass -File pc\scripts\start-tray.ps1
```

如果只需要命令行启动 Node 接收端（不带桌面托盘）：

```bat
pc\scripts\start-receiver.cmd
```

启动后：
- 浏览器访问 **归档工作台**：`http://127.0.0.1:18788/`
- 浏览器访问 **速传复制页**：`http://127.0.0.1:18788/peek`（支持键盘 `1`–`9` 一键复制对应条目）
- 首次运行会在 `./data/config.json` 自动生成随机配对令牌。

> **局域网访问放行（Windows 防火墙，一次性）**：
> ```bat
> netsh advfirewall firewall add rule name="NoteDrop" dir=in action=allow protocol=TCP localport=18788 profile=private
> ```

### 3. 编译并安装 Android 端

```bat
:: 生成本地自签名 keystore（仅首次需要，不会提交到 git）
android\scripts\make-keystore.cmd

:: 编译 Release APK
android\scripts\build-apk.cmd release

:: 通过 ADB 安装到手机
adb install -r android\app\build\outputs\apk\release\app-release.apk
```

打开手机 App → **设置** → 复制电脑工作台「连接与配对」页里的配对串并粘贴保存即可完成配对。

---

## 🌸 0.9.3 试用重点

- 长按 Android 图标、添加桌面小组件或在同步通知中选择「写随记」「速传」。系统分享仍直接速传。
- 网页归档支持滚动加载、热力图按日查看、按月跳转、待办和重复内容筛选、随机回顾。速传过期默认关闭，开启后仅影响当前浏览器视图。
- 备份会检查图片完整性。把新版 ZIP 拖到 `pc/scripts/restore-backup.cmd` 可恢复到独立目录。请保留原数据和手机签名密钥。
- 可选 Tesseract 本地图片文字搜索。详见[使用说明](docs/升级与恢复.md)。

## ⌨️ 桌面端效率功能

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

## 🔒 安全设计

- **严格网段与令牌校验**：`NOTE1` 仅允许私有网段（RFC 1918 / Tailscale CGNAT），所有跨设备请求均需常量时间校验 `X-Note-Token`。
- **回环写接口防 CSRF / DNS Rebinding**：所有本机写接口强制校验 `Host`、`Origin`、`Sec-Fetch-Site` 与 `Content-Type: application/json`。
- **隐私硬隔离**：标记为 `direct / localOnly` 的隐私消息与隐私分类绝不发往公网中转服务。
- **原子落盘**：所有关键写入采用 `tmp → rename` 原子替换，绝不预删原档；详见 [docs/数据格式.md](docs/数据格式.md)。

---

## 🧪 运行测试

```powershell
node pc\tests\archive-test.mjs
node pc\tests\self-test.mjs
node pc\tests\web-test.mjs
node pc\tests\security-csrf-test.mjs
node pc\tests\categories-test.mjs
node pc\tests\desktop-history-test.mjs
```

---

## 📂 目录结构

```text
notedrop/
├── pc/               # Node.js 零依赖接收端 + 樱花奶油 Web 工作台 + C# Windows 托盘应用
├── android/          # Android 原生客户端 (Kotlin + Jetpack Compose)
├── relay/            # 可选公网 HTTPS 中转服务 (Docker + Caddy)
├── docs/             # 数据格式与存储规范
└── scripts/          # 打包与回归验证脚本
```

## 📄 License

[MIT](LICENSE)
