package com.yuka.notes.core

/**
 * 私有网段判定 —— 「只往自己家里发」这条约束的**代码化**，不是注释里的口号。
 *
 * 手机端在 [com.yuka.notes.data.Settings] 保存地址时、以及每次发送前都会调用这里；
 * 判定不通过的地址直接拒绝，绝不发送。这样即使有人在设置里手输了一个公网域名，
 * 也不会把笔记内容送出去。
 *
 * 允许：10/8、172.16/12、192.168/16、169.254/16（链路本地）、127/8、100.64/10（CGNAT/Tailscale）、
 *      localhost、*.local、*.lan（mDNS/局域网域名）、*.ts.net（Tailscale MagicDNS）。
 * 拒绝：其余一切（含公网 IP、公网域名）。
 *
 * 关于 *.ts.net：它是 Tailscale 的 MagicDNS 后缀，只在加入同一 tailnet 的设备上解析，
 * 解析结果必是 100.64/10 的私有地址，全程由 WireGuard 加密。所以放行它并不会让内容
 * 跑到公网去 —— 名字能解析成什么，取决于手机当前接入了哪个虚拟内网。
 */
object PrivateNet {

    fun isPrivateHost(host: String?): Boolean {
        val h = host?.trim()?.lowercase()?.removePrefix("[")?.removeSuffix("]") ?: return false
        if (h.isEmpty()) return false
        if (h == "localhost" || h.endsWith(".local") || h.endsWith(".lan") || h.endsWith(".ts.net")) return true

        val parts = h.split('.')
        if (parts.size != 4) return false
        val nums = parts.map { it.toIntOrNull() ?: return false }
        if (nums.any { it < 0 || it > 255 }) return false
        val (a, b) = nums[0] to nums[1]
        return when {
            a == 10 -> true
            a == 172 && b in 16..31 -> true
            a == 192 && b == 168 -> true
            a == 169 && b == 254 -> true
            a == 127 -> true
            a == 100 && b in 64..127 -> true
            else -> false
        }
    }

    /** 完整 URL 校验：协议必须是 http，主机必须是私有网段，端口必须有效。 */
    fun isPrivateUrl(url: String?): Boolean {
        val parsed = parseBase(url) ?: return false
        return isPrivateHost(parsed.first)
    }

    /**
     * 解析 `http://host:port` → (host, port)。
     * 只接受 http（局域网自建服务没有证书，强上 https 只会自找麻烦）。
     */
    fun parseBase(url: String?): Pair<String, Int>? {
        val raw = url?.trim() ?: return null
        if (raw.isEmpty()) return null
        val withoutScheme = when {
            raw.startsWith("http://", ignoreCase = true) -> raw.substring(7)
            raw.startsWith("https://", ignoreCase = true) -> return null // 明确不支持 https
            else -> raw
        }
        val hostPort = withoutScheme.substringBefore('/').substringBefore('?')
        if (hostPort.isEmpty()) return null

        // 支持 IPv6 字面量 [::1]:8788 的写法
        val (host, portStr) = if (hostPort.startsWith("[")) {
            val end = hostPort.indexOf(']')
            if (end < 0) return null
            hostPort.substring(1, end) to hostPort.substring(end + 1).removePrefix(":")
        } else {
            val idx = hostPort.lastIndexOf(':')
            if (idx < 0) hostPort to "" else hostPort.substring(0, idx) to hostPort.substring(idx + 1)
        }
        if (host.isEmpty()) return null
        val port = if (portStr.isEmpty()) 80 else portStr.toIntOrNull() ?: return null
        if (port <= 0 || port > 65535) return null
        return host to port
    }

    /**
     * 解析配对串：`NOTE1 http://192.168.1.115:8788 <TOKEN>`。
     * 手机端设置页粘贴这一整行即可完成配对。
     */
    fun parsePairingString(text: String?): Pair<String, String>? {
        val t = text?.trim() ?: return null
        if (t.isEmpty()) return null
        // 严格形式
        val strict = Regex("^NOTE1\\s+(https?://\\S+)\\s+([A-Za-z0-9]{16,})$", RegexOption.IGNORE_CASE)
            .find(t)
        if (strict != null) {
            val url = strict.groupValues[1]
            val token = strict.groupValues[2]
            if (isPrivateUrl(url)) return url.trimEnd('/') to token
            return null
        }
        // 宽松形式：只有 URL 没有令牌（用户可能只黏了地址）→ 返回 null，让界面提示缺令牌
        return null
    }
}
