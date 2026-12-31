# NoteDrop 远程转发

针对已确认的服务器 **Alibaba Cloud Linux 3.2104 LTS 64 位**准备。手机、电脑分别主动访问 HTTPS 转发服务，不依赖家庭路由器端口映射。

## 本轮已实现

- 转发服务：手机与电脑使用不同的随机设备令牌，所有来源都必须鉴权。即使请求来自 HTTPS 反向代理的 127.0.0.1，也不能获取配对凭据、调用本机写接口、关机或导出服务端数据。
- 电脑桥接：保持原电脑接收端运行，额外启动桥接进程。远程收到的内容通过本机接收端落盘，现有网页、归档和导出继续使用；电脑回复会上传到服务器。
- 断点重试：电脑按独立的本地/远程游标同步，持久化后才推进接收游标。图片缺失、哈希不匹配时不会确认送达。重试依靠消息 ID 与版本去重。
- 分页：增量消息按服务器 seq 升序返回，分页游标只推进到实际返回的最后一条；手机也不再用发送水位推进接收水位，避免漏掉并发消息。
- 手机：保留 `NOTE1` 局域网直连，新增 `NOTE2 https://域名 手机令牌`。更换端点重置接收游标，保留本地笔记。
- 手机在远程模式下删除电脑发来的记录，只影响手机本地；手机只能同步修改自己发送的记录。
- 回执：电脑归档及手机本地保存后向服务器发送回执；目前尚未在手机消息气泡区分「服务器接收」和「电脑已归档」。

**存储边界**：首版是个人单设备对的持久转发实例。服务器默认容量上限 1 GiB，包含原始数据、归档副本与状态；达到上限拒绝新内容，客户端保留待发送队列。回执不会触发自动删除，已删笔记的原始副本也保留。服务器运营者可以读取内容，当前不是端到端加密。后续可增加确认送达后的保留期与清理策略。

## 准备事项

1. 确认服务器公网 IP；域名 A 记录解析到该 IP。
2. 服务器安全组与主机防火墙允许 TCP 80、443；**不用开放 18790**。
3. 安装 Docker Engine 与 Compose 插件。使用 [阿里云针对 Alibaba Cloud Linux 3 的安装说明](https://help.aliyun.com/en/ecs/user-guide/install-and-use-docker)，先检查现状，不照抄其中卸载旧组件的可选步骤。
4. 上传项目的 `pc/src`、`relay/src`、`relay/deploy`，保持目录结构。本机没有尝试连接或修改你的云服务器。

域名方案用 Caddy 自动签发与续期证书，参考 [Caddy HTTPS 官方说明](https://caddyserver.com/docs/quick-starts/https)。如果不想准备域名，可选两端私有组网并继续使用 NOTE1；该方式需要手机与电脑额外运行组网客户端。

## 启动云端

在服务器上进入项目的 `relay/deploy`，复制 `.env.example` 为 `.env`，把 `NOTEDROP_DOMAIN` 改成实际域名，再执行：

```sh
docker compose config
docker compose up -d --build
docker compose logs --tail=60 relay https
```

服务端 Node 后端只监听容器共享网络内的 127.0.0.1:18790。Caddy 与后端共享网络命名空间，只发布 80/443。数据、配对令牌和证书保存在持久卷中，正常重启不丢失。

第一次启动会生成两份不同令牌。执行下面命令**仅在你自己的终端查看**，把域名替换成实际域名：

```sh
docker compose exec relay node relay/src/server.mjs --root /data --pairing --url https://notes.example.com
```

输出包括手机 `NOTE2` 配对串，以及电脑用的 JSON 配置。不要把电脑令牌粘到手机；不要把任何令牌发到公开聊天或工单。服务端运行日志不打印令牌。

## 连接电脑

把电脑 JSON 配置保存到私有本地文件，例如 `.\data\relay-client.json`。内容格式：

```json
{
  "schema": "note.relay-client.v1",
  "baseUrl": "https://notes.example.com",
  "token": "从服务器输出复制电脑令牌"
}
```

先启动原电脑接收端（本机 8788 被 Windows 保留时指定 18788），再启动桥接：

```bat
pc\scripts\start-receiver.cmd ./data 18788
node pc\src\relay-client.mjs --root ./data --config .\data\relay-client.json --local-port 18788
```

桥接也可用 `pc\scripts\start-bridge.cmd .\data\relay-client.json 18788` 启动。

桥接每 3 秒尝试同步；断网时保留原文与游标。初次启动会把电脑已有的回复记录补传到这台个人服务器，手机上传的旧本地记录不会由桥接重复发回服务器。换转发地址或电脑令牌会使用新的游标文件，重新核对历史，消息 ID 防止重复归档。不要同时对同一个归档目录运行两个桥接进程。

## 连接手机与验收

安装本轮 release APK，在设置粘贴服务器输出的手机 `NOTE2` 配对串。HTTPS 使用系统证书验证，不接受自签证书或明文公网地址。

实际公网验收需要：手机关闭 Wi-Fi 使用流量 → 发送文字和图片 → 电脑归档 → 电脑回复 → 手机收到；然后暂停桥接，手机发送，恢复桥接确认补收。还需验证手机锁屏、Android 15 后台限制、证书续期、容量告警。

## 本地验证

```bat
scripts\verify-relay.cmd
scripts\verify-web.cmd
android\scripts\build-apk.cmd verify
```

转发自测使用两个独立本地服务和工作区内的全新数据目录，不删除旧数据。测试限定 HTTP 回环例外只存在于模块调用选项；电脑 CLI 与手机 NOTE2 均要求 HTTPS。

Docker/Caddy 配置尚未在云服务器运行；本地协议测试不代表实际公网和证书已验收。

2026-10-17 验证结果：转发 12/12、电脑网页 11/11、Android 纯 JVM 逻辑 34/34。Android 构建修正了 `gradle.properties` 首行 BOM 导致堆内存参数失效的问题，并在构建脚本中使用本机 SDK 内已实测可运行的 AAPT2，绕过无法启动的旧 Maven 缓存副本；没有替换共享缓存的可执行文件。

按用户要求，DNS、HTTPS 实际签发、服务器安装均留到下一阶段。现有 `.cn` 域名可选一个子域名供本服务使用，不需要另买域名。
