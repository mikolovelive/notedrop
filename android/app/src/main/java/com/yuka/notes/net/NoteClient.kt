package com.yuka.notes.net

import com.yuka.notes.core.Json
import java.io.BufferedInputStream
import java.io.ByteArrayOutputStream
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.util.UUID

/**
 * 与电脑端接收服务的全部网络交互（零依赖：JDK 的 HttpURLConnection）。
 *
 * 契约（docs/数据格式.md 的 note.wire.v1）：
 *   GET  /api/v1/ping                          握手
 *   POST /api/v1/messages                      发文本（JSON）
 *   POST /api/v1/messages/{id}/attachments/{n} 发图片（二进制，逐张）
 *   POST /api/v1/messages/{id}/delete          墓碑
 *   GET  /api/v1/messages?since=<seq>&limit=   增量拉取
 *   GET  /api/v1/channel?since=<seq>&wait=25   长轮询
 *
 * 三条硬约束：
 *  1. NOTE1 限定私网 HTTP；显式 NOTE2 远程配对限定 HTTPS，保留系统证书验证。
 *  2. 所有请求都带令牌；令牌错误要能和网络错误分开报告（否则用户根本不知道为什么发不出去）。
 *  3. 超时都要显式设置：长轮询单独用长超时，其余接口用短超时，避免「发送时卡住几十秒」。
 */
class NoteClient(
    private val baseUrlProvider: () -> String,
    private val tokenProvider: () -> String,
    private val relayModeProvider: () -> Boolean = { false },
    private val modeSignalProvider: () -> com.yuka.notes.core.ModeSignal? = { null },
) {

    /** 短超时：发送/拉取/握手都不该等太久，等久了就该报错让用户看到。 */
    private val connectTimeoutMs = 4_000
    private val readTimeoutMs = 15_000
    /**
     * 附件上传的读超时，比普通请求宽得多。
     *
     * 走 Tailscale 中继时，300KB 图片可能要十几秒甚至更久。用 15 秒的小请求超时会把
     * 「其实已经传成功」误判成失败 —— 那条内容就会永远卡在发送队列里反复重传，
     * 手机上也一直显示发送中/失败。
     */
    private val uploadTimeoutMs = 180_000

    sealed class Result<out T> {
        data class Ok<T>(val value: T) : Result<T>()
        /** 令牌不对：这是**配置问题**，重试一万次也没用，必须让用户看到。 */
        data class Unauthorized(val message: String) : Result<Nothing>()
        /** 地址不合法（公网/格式错）：配置问题，重试无用。 */
        data class BadAddress(val message: String) : Result<Nothing>()
        /** 网络/服务端临时问题：值得重试。 */
        data class Retryable(val message: String, val httpStatus: Int = 0) : Result<Nothing>()
    }

    /* ------------------------------------------------------------------ 握手 */

    data class PingInfo(val server: String, val cursor: Long, val serverTime: Long, val archiveRoot: String)

    fun ping(): Result<PingInfo> {
        if (!relayModeProvider()) {
            val signal = modeSignalProvider()
            val body = if (signal != null) Json.write(signal.toJson()) else "{}"
            when (val privacy = request("POST", "/api/v1/privacy-mode", body.toByteArray(Charsets.UTF_8), "application/json")) {
                is Result.Ok -> Unit
                is Result.Unauthorized -> return privacy
                is Result.BadAddress -> return privacy
                is Result.Retryable -> return privacy
            }
        }
        val res = request("GET", "/api/v1/ping", null, null)
        return when (res) {
            is Result.Ok -> {
                val root = runCatching { Json.obj(Json.parse(res.value)!!) }.getOrNull()
                    ?: return Result.Retryable("服务器返回了无法解析的内容")
                Result.Ok(
                    PingInfo(
                        server = Json.str(root["server"]),
                        cursor = Json.long(root["cursor"], 0L),
                        serverTime = Json.long(root["serverTime"], 0L),
                        archiveRoot = Json.str(root["archiveRoot"]),
                    ),
                )
            }
            is Result.Unauthorized -> res
            is Result.BadAddress -> res
            is Result.Retryable -> res
        }
    }

    /* ------------------------------------------------------------------ 发送 */

    fun publishModeSignal(signal: com.yuka.notes.core.ModeSignal): Result<Unit> {
        if (!relayModeProvider()) return Result.BadAddress("模式状态需要 HTTPS 控制通道")
        return when (val res=request("POST","/api/v1/messages",Json.write(signal.toMessage()).toByteArray(Charsets.UTF_8),"application/json")) {
            is Result.Ok -> Result.Ok(Unit)
            is Result.Unauthorized -> res
            is Result.BadAddress -> res
            is Result.Retryable -> res
        }
    }

    /** 直连模式双向同步分类目录（Relay 模式下绝不调用）。 */
    fun syncCategories(localOnly: Boolean, catalog: com.yuka.notes.data.CategoryStore.Catalog): Result<com.yuka.notes.data.CategoryStore.Catalog> {
        if (relayModeProvider()) return Result.BadAddress("中转模式不直接调用分类目录接口")
        val payload = linkedMapOf<String, Any?>(
            "action" to "sync",
            "mode" to if (localOnly) "direct" else "cloud",
            "updatedAt" to catalog.updatedAt,
            "items" to catalog.items,
        )
        val res = request("POST", "/api/v1/categories", Json.write(payload).toByteArray(Charsets.UTF_8), "application/json; charset=utf-8")
        return when (res) {
            is Result.Ok -> {
                val root = runCatching { Json.obj(Json.parse(res.value)!!) }.getOrNull()
                    ?: return Result.Retryable("分类目录返回无法解析")
                val mode = if (localOnly) com.yuka.notes.data.CategoryStore.MODE_PRIVATE else com.yuka.notes.data.CategoryStore.MODE_GENERAL
                Result.Ok(
                    com.yuka.notes.data.CategoryStore.Catalog(
                        mode = mode,
                        updatedAt = Json.long(root["updatedAt"], catalog.updatedAt).coerceAtLeast(0L),
                        items = com.yuka.notes.data.CategoryStore.normalizeList(Json.stringList(root["items"])),
                    ),
                )
            }
            is Result.Unauthorized -> res
            is Result.BadAddress -> res
            is Result.Retryable -> res
        }
    }

    /** 直连模式修改单条记录的分类（可改手机或电脑发出的消息）。 */
    fun updateMessageCategory(id: String, category: String): Result<Unit> {
        if (relayModeProvider()) return Result.BadAddress("中转模式不支持直接改远端分类接口")
        val body = Json.write(mapOf("category" to category)).toByteArray(Charsets.UTF_8)
        return when (val res = request("POST", "/api/v1/messages/${urlEncode(id)}/category", body, "application/json; charset=utf-8")) {
            is Result.Ok -> Result.Ok(Unit)
            is Result.Unauthorized -> res
            is Result.BadAddress -> res
            is Result.Retryable -> res
        }
    }

    fun receiveAttachment(noteId: String, ref: com.yuka.notes.data.ImageRef, target: File): Result<Unit> {
        if (!com.yuka.notes.data.Note.isValidId(noteId)) return Result.BadAddress("图片记录无效")
        val base = baseUrlProvider().trim().trimEnd('/')
        val token = tokenProvider()
        if (token.isBlank()) return Result.BadAddress("请先配对")
        if (if (relayModeProvider()) com.yuka.notes.core.RemotePairing.origin(base) == null
            else !com.yuka.notes.core.PrivateNet.isPrivateUrl(base)) return Result.BadAddress("图片地址无效")
        var conn: HttpURLConnection? = null
        return try {
            conn = (URL(base + "/file/" + urlEncode(noteId) + "/" + urlEncode(ref.name)).openConnection() as HttpURLConnection).apply {
                connectTimeout = connectTimeoutMs
                readTimeout = uploadTimeoutMs
                instanceFollowRedirects = false
                setRequestProperty("X-Note-Token", token)
            }
            val status = conn.responseCode
            if (status == 401) return Result.Unauthorized("图片令牌无效，请重新配对")
            if (status !in 200..299) return Result.Retryable("图片尚未就绪（HTTP $status），将自动重试", status)
            val output = ByteArrayOutputStream()
            conn.inputStream.use { input ->
                val buffer = ByteArray(64 * 1024)
                while (true) {
                    val n = input.read(buffer)
                    if (n < 0) break
                    if (output.size() + n > com.yuka.notes.data.IncomingImages.MAX_BYTES) return Result.Retryable("图片过大")
                    output.write(buffer, 0, n)
                }
            }
            if (com.yuka.notes.data.IncomingImages.save(target, output.toByteArray(), ref)) Result.Ok(Unit)
            else Result.Retryable("图片校验或保存失败，将自动重试")
        } catch (e: Exception) { Result.Retryable("下载图片失败：${e.message}") }
        finally { conn?.disconnect() }
    }

    data class SendAck(val id: String, val status: String, val duplicate: Boolean, val seq: Long)

    /** 发一条文本（或已有图片之后补发元数据）。 */
    fun sendMessage(note: com.yuka.notes.data.Note): Result<SendAck> {
        if (relayModeProvider() && note.localOnly) return Result.BadAddress("这条内容属于隐私模式，请切回 Tailscale 直连后发送")
        val body = Json.write(note.toWireJson()).toByteArray(Charsets.UTF_8)
        val res = request("POST", "/api/v1/messages", body, "application/json; charset=utf-8")
        return when (res) {
            is Result.Ok -> {
                val root = runCatching { Json.obj(Json.parse(res.value)!!) }.getOrNull()
                    ?: return Result.Retryable("服务器返回了无法解析的内容")
                Result.Ok(
                    SendAck(
                        id = Json.str(root["id"]).ifBlank { note.id },
                        status = Json.str(root["status"]),
                        duplicate = Json.bool(root["duplicate"], false),
                        seq = Json.long(root["seq"], 0L),
                    ),
                )
            }
            is Result.Unauthorized -> res
            is Result.BadAddress -> res
            is Result.Retryable -> res
        }
    }

    /** 发一张图片的字节（服务端按 noteId + fileName 落到 outbox）。 */
    fun sendAttachment(noteId: String, fileName: String, file: File): Result<Long> {
        val bytes = try {
            file.readBytes()
        } catch (e: Exception) {
            return Result.Retryable("读不到图片文件：${e.message}")
        }
        val path = "/api/v1/messages/$noteId/attachments/${urlEncode(fileName)}"
        // 图片用单独的、很长的读超时：慢链路（Tailscale 中继）下 15 秒会误判失败。
        val res = request("POST", path, bytes, "application/octet-stream", uploadTimeoutMs)
        return when (res) {
            is Result.Ok -> {
                val root = runCatching { Json.obj(Json.parse(res.value)!!) }.getOrNull()
                Result.Ok(Json.long(root?.get("bytes"), bytes.size.toLong()))
            }
            is Result.Unauthorized -> res
            is Result.BadAddress -> res
            is Result.Retryable -> res
        }
    }

    fun sendDelete(noteId: String): Result<Unit> = when (val res = request("POST", "/api/v1/messages/$noteId/delete", null, null)) {
        is Result.Ok -> Result.Ok(Unit)
        is Result.Unauthorized -> res
        is Result.BadAddress -> res
        is Result.Retryable -> res
    }

    /* ------------------------------------------------------------------ 拉取 */

    data class PullResult(val messages: List<com.yuka.notes.data.Note>, val cursor: Long, val desktopAck: Long = 0L)

    fun pullSince(sinceSeq: Long, limit: Int = 200): Result<PullResult> {
        val path = "/api/v1/messages?since=$sinceSeq&limit=$limit"
        return parseMessages(request("GET", path, null, null))
    }

    fun acknowledgeRelay(cursor: Long): Result<Unit> {
        if (!relayModeProvider()) return Result.Ok(Unit)
        return when (val result = request("POST", "/api/v1/relay-ack",
            Json.write(mapOf("cursor" to cursor)).toByteArray(Charsets.UTF_8), "application/json")) {
            is Result.Ok -> Result.Ok(Unit)
            is Result.Unauthorized -> result
            is Result.BadAddress -> result
            is Result.Retryable -> result
        }
    }

    /**
     * 长轮询：最多等 wait 秒，有新内容或超时都会返回。
     * 单独一路超时（服务端等 25 秒 + 网络余量），避免客户端等超时先断。
     */
    fun pollChannel(sinceSeq: Long, waitSeconds: Int = 25): Result<PullResult> {
        val path = "/api/v1/channel?since=$sinceSeq&wait=$waitSeconds"
        val res = request("GET", path, null, null, readTimeout = (waitSeconds + 10) * 1000)
        return parseMessages(res)
    }

    private fun parseMessages(res: Result<String>): Result<PullResult> = when (res) {
        is Result.Ok -> {
            val root = runCatching { Json.obj(Json.parse(res.value)!!) }.getOrNull()
                ?: return Result.Retryable("服务器返回了无法解析的内容")
            val msgs = Json.arr(root["messages"]).mapNotNull { com.yuka.notes.data.Note.fromJson(it) }
            Result.Ok(PullResult(msgs, Json.long(root["cursor"], 0L), Json.long(root["desktopAck"], 0L)))
        }
        is Result.Unauthorized -> res
        is Result.BadAddress -> res
        is Result.Retryable -> res
    }

    /* ------------------------------------------------------------------ 传输层 */

    private fun request(
        method: String,
        path: String,
        body: ByteArray?,
        contentType: String?,
        readTimeout: Int = readTimeoutMs,
    ): Result<String> {
        val base = baseUrlProvider().trim().trimEnd('/')
        val token = tokenProvider()
        if (base.isBlank() || token.isBlank()) return Result.BadAddress("还没配对：请到设置里粘贴配对串")

        if (relayModeProvider()) {
            if (com.yuka.notes.core.RemotePairing.origin(base) == null)
                return Result.BadAddress("远程转发必须使用有效的 HTTPS 地址，请重新粘贴 NOTE2 配对串")
        } else {
            if (!com.yuka.notes.core.PrivateNet.isPrivateUrl(base))
                return Result.BadAddress("局域网模式只允许私有地址；连接云服务器请使用 NOTE2 HTTPS 配对串")
        }

        var conn: HttpURLConnection? = null
        return try {
            conn = (URL(base + path).openConnection() as HttpURLConnection).apply {
                requestMethod = method
                connectTimeout = connectTimeoutMs
                this.readTimeout = readTimeout
                instanceFollowRedirects = false
                useCaches = false
                setRequestProperty("X-Note-Token", token)
                setRequestProperty("Accept", "application/json")
                setRequestProperty("User-Agent", "NoteDrop-Android/1")
                if (body != null) {
                    doOutput = true
                    setRequestProperty("Content-Type", contentType ?: "application/octet-stream")
                    setRequestProperty("Content-Length", body.size.toString())
                }
            }

            if (body != null) {
                conn.outputStream.use { it.write(body) }
            }

            val status = conn.responseCode
            val text = (if (status in 200..299) conn.inputStream else conn.errorStream)
                ?.let { readAll(it) } ?: ""

            when {
                status == 401 -> Result.Unauthorized("令牌不对，请重新粘贴配对串")
                status == 403 -> Result.BadAddress("服务端拒绝连接，请检查设备配对权限")
                status == 413 -> Result.Retryable("内容太大，服务端拒绝接收", status)
                status in 200..299 -> Result.Ok(text)
                status >= 500 -> Result.Retryable("服务端出错（HTTP $status）", status)
                else -> Result.Retryable("请求失败（HTTP $status）${shortReason(text)}", status)
            }
        } catch (e: java.net.SocketTimeoutException) {
            Result.Retryable("连接超时（电脑端没在监听？或不在同一 WiFi）")
        } catch (e: java.net.UnknownHostException) {
            Result.Retryable("找不到这个地址：${e.message}")
        } catch (e: java.net.ConnectException) {
            Result.Retryable("连不上电脑端（${e.message}）")
        } catch (e: Exception) {
            Result.Retryable("网络错误：${e.javaClass.simpleName} ${e.message ?: ""}".trim())
        } finally {
            try {
                conn?.disconnect()
            } catch (e: Exception) {
                // 收尾失败无所谓
            }
        }
    }

    private fun readAll(input: java.io.InputStream): String {
        val buf = ByteArrayOutputStream()
        BufferedInputStream(input).use { stream ->
            val chunk = ByteArray(16 * 1024)
            while (true) {
                val n = stream.read(chunk)
                if (n <= 0) break
                buf.write(chunk, 0, n)
            }
        }
        return buf.toString("UTF-8")
    }

    /** 把服务端的错误码翻译成一句人话，别让用户对着 `{"error":"bad-id"}` 发呆。 */
    private fun shortReason(body: String): String {
        val code = runCatching { Json.str(Json.obj(Json.parse(body)!!)["error"]) }.getOrDefault("")
        return when (code) {
            "bad-token" -> "令牌不对"
            "too-large" -> "内容太大"
            "bad-id" -> "内容 id 不合法"
            "non-private-source" -> "来源不是局域网"
            "" -> ""
            else -> code
        }
    }

    private fun urlEncode(s: String): String = java.net.URLEncoder.encode(s, "UTF-8").replace("+", "%20")

    companion object {
        /** 给「测试连接」用的随机串，避免被 CDN/代理缓存（这里是局域网，图个明确）。 */
        fun nonce(): String = UUID.randomUUID().toString().take(8)
    }
}
