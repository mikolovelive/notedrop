package com.yuka.notes.check

import com.yuka.notes.core.AtomicFile
import com.yuka.notes.core.Ids
import com.yuka.notes.core.ImageMath
import com.yuka.notes.core.Json
import com.yuka.notes.core.PrivateNet
import com.yuka.notes.core.TimeFmt
import com.yuka.notes.data.CategoryStore
import com.yuka.notes.data.ImageRef
import com.yuka.notes.data.Note
import com.yuka.notes.data.NoteStore
import com.yuka.notes.data.QueueStore
import com.yuka.notes.data.Settings
import java.io.File

/**
 * 纯 JVM 逻辑校验 —— 不需要模拟器、不需要设备。
 *
 * 为什么值得单独写这一套：手机侧的存储、队列、搜索、协议序列化都是「看不见的地方」，
 * 出问题的时候表现为「东西没了」，而那是最难补救的类别。把这几块压进 JVM 测试，
 * 就能在改动后几秒内知道有没有破坏它们。
 *
 * 运行： scripts\build-apk.cmd check
 */
private var passed = 0
private val failures = ArrayList<String>()
private val report = StringBuilder()

private fun emit(line: String) {
    // 控制台按当前代码页渲染 UTF-8 时可能乱码；同时落一份 UTF-8 报告，
    // 保证证据在任何代码页下都能读（见 build/logic-check-report.txt）。
    println(line)
    report.append(line).append('\n')
}

private fun check(name: String, body: () -> Unit) {
    try {
        body()
        passed++
        emit("  PASS  $name")
    } catch (e: Throwable) {
        failures.add("$name :: ${e.message}")
        emit("  FAIL  $name")
        emit("        ${e.message}")
    }
}

private fun expect(condition: Boolean, message: String) {
    if (!condition) throw AssertionError(message)
}

private fun expectEquals(expected: Any?, actual: Any?, what: String) {
    if (expected != actual) throw AssertionError("$what：期望 <$expected>，实际 <$actual>")
}

private fun tempRoot(name: String): File {
    return java.nio.file.Files.createTempDirectory(
        File(System.getProperty("java.io.tmpdir") ?: ".tmp").toPath(), "notedrop-check-$name-",
    ).toFile()
}

fun main() {
    check("RemotePairing：仅 NOTE2 接受 HTTPS 公网地址") {
        val token = "a".repeat(48)
        val parsed = com.yuka.notes.core.RemotePairing.parse("NOTE2 https://notes.example.com $token")
        expectEquals("https://notes.example.com" to token, parsed, "远程配对")
        listOf("http://notes.example.com", "http://192.168.1.2", "https://user@notes.example.com",
            "https://notes.example.com/path", "https://notes.example.com?token=x", "https://notes.example.com#x",
            "https://notes.example.com:0", "https://notes.example.com:65536").forEach {
            expectEquals(null, com.yuka.notes.core.RemotePairing.origin(it), "拒绝 $it")
        }
        expectEquals(null, com.yuka.notes.core.RemotePairing.parse("NOTE1 https://notes.example.com $token"), "不能混用模式")
        expectEquals(null, com.yuka.notes.core.RemotePairing.parse("NOTE2 https://notes.example.com short"), "拒绝短令牌")
    }
    check("Settings：远程配对持久化与更换端点重置游标") {
        val file = File(tempRoot("remote-settings"), "settings.json")
        val settings = Settings(file).load()
        settings.setPullCursor(900L)
        settings.setPushAckSeq(999L)
        val token = "b".repeat(48)
        expect(settings.savePairingString("NOTE2 https://notes.example.com $token"), "接受远程配对")
        expect(settings.relayMode, "远程模式")
        expectEquals(0L, settings.pullCursor, "新端点重置游标")
        val loaded = Settings(file).load()
        expect(loaded.relayMode, "重开仍是远程模式")
        expectEquals("https://notes.example.com", loaded.baseUrl, "地址持久化")
        loaded.setPullCursor(5L)
        expect(loaded.savePairingString("NOTE2 https://notes.example.com $token"), "相同配对")
        expectEquals(5L, loaded.pullCursor, "相同配对保留游标")
        expect(loaded.savePairingString("NOTE1 http://192.168.1.2:8788 $token"), "切回直连")
        expect(!loaded.relayMode, "直连模式")
        expectEquals(0L, loaded.pullCursor, "切换模式重置游标")
    }
    emit("随记 · 纯 JVM 逻辑校验（不需要模拟器/真机）")
    emit("时间：${TimeFmt.fullTime(System.currentTimeMillis())}")
    emit("")

    /* ---------------- JSON ---------------- */

    check("Json：对象/数组/转义/Unicode 往返一致") {
        val payload = linkedMapOf<String, Any?>(
            "text" to "第一行\n第二行\t带\"引号\"和反斜杠\\以及 emoji 🙂",
            "n" to 42L,
            "d" to 3.5,
            "b" to true,
            "nil" to null,
            "arr" to listOf(1L, 2L, 3L),
            "nested" to linkedMapOf<String, Any?>("k" to "v"),
        )
        val round = Json.obj(Json.parse(Json.write(payload)))
        expectEquals(payload["text"], Json.str(round["text"]), "文本往返")
        expectEquals(42L, Json.long(round["n"]), "整数往返")
        expectEquals(true, Json.bool(round["b"]), "布尔往返")
        expectEquals(null, round["nil"], "null 往返")
        expectEquals(3, Json.arr(round["arr"]).size, "数组长度")
        expectEquals("v", Json.str(Json.obj(round["nested"])["k"]), "嵌套对象")
    }

    check("Json：坏输入不会抛到调用方之外（宽松读取给出默认值）") {
        // 解析失败要能捕获（调用方靠它跳过坏行）
        var threw = false
        try {
            Json.parse("{ this is not json ")
        } catch (e: Exception) {
            threw = true
        }
        expect(threw, "坏 JSON 应当抛异常，由调用方决定跳过")
        // 但取值助手绝不抛
        expectEquals("", Json.str(null), "str(null)")
        expectEquals(0L, Json.long("abc", 0L), "long(坏值)")
        expectEquals(false, Json.bool("not-a-bool"), "bool(坏值)")
        expectEquals(emptyList<String>(), Json.stringList("nope"), "stringList(非数组)")
    }

    check("Json：超深嵌套被拒绝，而不是把栈打爆") {
        val deep = "{".repeat(200) + "}".repeat(200)
        var threw = false
        try {
            Json.parse(deep)
        } catch (e: Exception) {
            threw = true
        }
        expect(threw, "超深 JSON 应当被拒绝")
    }

    /* ---------------- id ---------------- */

    check("Ids：id 合法（与服务端同一套字符约束）且时间有序") {
        val a = Ids.newMessageId(1_700_000_000_000)
        val b = Ids.newMessageId(1_700_000_001_000)
        expect(Note.isValidId(a), "生成的 id 必须通过合法性校验：$a")
        expect(Note.isValidId(b), "生成的 id 必须通过合法性校验：$b")
        expect(a < b, "后生成的时间更晚，字典序应当更大（$a vs $b）")
        expectEquals(1_700_000_000_000L, Ids.timestampOf(a), "从 id 还原时间戳")
    }

    check("Ids：同一毫秒内连续生成不重复") {
        val set = HashSet<String>()
        repeat(2000) { set.add(Ids.newMessageId(1_700_000_000_000)) }
        expect(set.size > 1990, "2000 次生成至少应几乎全不重复，实际去重后 ${set.size}")
    }

    check("Note.isValidId：拒绝路径注入与超长 id") {
        expect(!Note.isValidId("../../etc/passwd"), "不得接受路径字符")
        expect(!Note.isValidId("a/b"), "不得接受斜杠")
        expect(!Note.isValidId("带中文"), "不得接受非 ASCII")
        expect(!Note.isValidId("x".repeat(200)), "不得接受超长 id")
        expect(Note.isValidId("m_01j8z_0001_abc123"), "正常 id 应当接受")
    }

    /* ---------------- 私有网段 ---------------- */

    check("PrivateNet：只放行私有网段，公网一律拒绝") {
        listOf(
            "192.168.1.115" to true,
            "10.0.0.5" to true,
            "172.16.3.4" to true,
            "172.31.255.254" to true,
            "172.32.0.1" to false,
            "169.254.1.1" to true,
            "127.0.0.1" to true,
            "100.64.0.9" to true,
            "8.8.8.8" to false,
            "1.1.1.1" to false,
            "example.com" to false,
            "notes.local" to true,
        ).forEach { (host, expected) ->
            expectEquals(expected, PrivateNet.isPrivateHost(host), "isPrivateHost($host)")
        }
    }

    check("PrivateNet：虚拟内网（Tailscale 等）地址可用于 NOTE1") {
        // 100.64/10 是 CGNAT 段，Tailscale 分给设备的地址就在这里；
        // 这条路让"不在家也能发"不需要域名、不需要公网服务器，且全程加密。
        for (ip in listOf("100.64.0.1", "100.101.102.103", "100.127.255.254")) {
            expect(PrivateNet.isPrivateHost(ip), "应接受虚拟内网地址 $ip")
            expect(PrivateNet.isPrivateUrl("http://$ip:18788"), "应接受虚拟内网 URL $ip")
        }
        // 相邻段不是 CGNAT，不能放行（100.63/100.128 属于公网）
        for (ip in listOf("100.63.255.255", "100.128.0.1")) {
            expect(!PrivateNet.isPrivateHost(ip), "不应接受公网地址 $ip")
        }
        // MagicDNS 名字
        expect(PrivateNet.isPrivateHost("my-pc.tail1234.ts.net"), "应接受 Tailscale MagicDNS 名字")
        expect(PrivateNet.isPrivateUrl("http://my-pc.tail1234.ts.net:18788"), "应接受 MagicDNS URL")
        // 但公网域名依然拒绝
        expect(!PrivateNet.isPrivateHost("example.com"), "公网域名仍应拒绝")
        expect(!PrivateNet.isPrivateHost("evil.ts.net.example.com"), "后缀伪装仍应拒绝")
    }
    check("PrivateNet：URL 解析与 https 拒绝") {
        expectEquals("192.168.1.115" to 8788, PrivateNet.parseBase("http://192.168.1.115:8788"), "带端口")
        expectEquals("192.168.1.115" to 80, PrivateNet.parseBase("http://192.168.1.115"), "默认端口")
        expectEquals(null, PrivateNet.parseBase("https://192.168.1.115:8788"), "https 不支持（局域网自签没意义）")
        expectEquals(null, PrivateNet.parseBase(""), "空串")
        expect(PrivateNet.isPrivateUrl("http://192.168.1.115:8788"), "私有 URL 应通过")
        expect(!PrivateNet.isPrivateUrl("http://8.8.8.8:8788"), "公网 URL 必须被拒")
        expect(!PrivateNet.isPrivateUrl("http://example.com:8788"), "公网域名必须被拒")
    }

    check("PrivateNet：配对串解析（含拒绝公网配对串）") {
        val ok = PrivateNet.parsePairingString("NOTE1 http://192.168.1.115:8788 TESTTOKENabcdefghijklmnopqrstuvwxyz")
        expect(ok != null, "正常配对串应能解析")
        expectEquals("http://192.168.1.115:8788", ok!!.first, "解析出的地址")
        expectEquals("TESTTOKENabcdefghijklmnopqrstuvwxyz", ok.second, "解析出的令牌")

        expectEquals(null, PrivateNet.parsePairingString("NOTE1 http://8.8.8.8:8788 TESTTOKENabcdefghijklmnopqrstuvwxyz"), "公网配对串必须拒绝")
        expectEquals(null, PrivateNet.parsePairingString("NOTE1 http://192.168.1.115:8788 short"), "令牌过短必须拒绝")
        expectEquals(null, PrivateNet.parsePairingString("乱码"), "垃圾输入必须拒绝")
    }

    /* ---------------- 时间 ---------------- */

    check("TimeFmt：固定偏移渲染与 PC 端格式一致") {
        // 用 java.time 独立算出 epoch（与被测代码走的不是同一条路径）：
        // 2026-10-16 21:04:11 +0800 == 2026-10-16T13:04:11Z
        val ms = java.time.Instant.parse("2026-10-16T13:04:11Z").toEpochMilli()
        expectEquals("2026-10-16 21:04:11 +0800", TimeFmt.formatWithOffset(ms, 480), "东八区渲染")
        val west = TimeFmt.formatWithOffset(ms, -300)
        expect(west.endsWith(" -0500"), "西五区后缀应正确：$west")
        // 半个时区的偏移（印度 +05:30）也要对
        val half = TimeFmt.formatWithOffset(ms, 330)
        expect(half.endsWith(" +0530"), "半小时时区后缀应正确：$half")
        // 同一时刻在不同偏移下渲染出的本地时间必须不同
        expect(TimeFmt.formatWithOffset(ms, 480) != TimeFmt.formatWithOffset(ms, 0), "偏移必须真的影响渲染")
    }

    /* ---------------- note 序列化 ---------------- */

    check("Note：落盘 → 读回字段不丢（含图片与标签）") {
        val now = 1_760_000_000_000L
        val note = Note(
            id = Ids.newMessageId(now),
            createdAt = now,
            updatedAt = now + 50,
            tzOffsetMin = 480,
            lane = Note.LANE_NOTE,
            source = Note.SOURCE_PHONE,
            text = "带换行的\n内容 with ASCII #tag",
            tags = listOf("灵感", "工作"),
            images = listOf(ImageRef("1-disp.jpg", 1536, 2048, 412_233, "abc123")),
            deviceId = "phone-test",
            seq = 7,
        )
        val back = Note.fromJson(Json.parse(Json.write(note.toJson())))
        expect(back != null, "应当能解析回来")
        expectEquals(note, back, "往返后应完全相等")
    }

    check("Note：字段缺失/非法时宽容降级，但绝不放行坏 id") {
        expectEquals(null, Note.fromJson(Json.parse("""{"text":"没有 id"}""")), "无 id → null")
        expectEquals(null, Note.fromJson(Json.parse("""{"id":"../x","createdAt":1}""")), "坏 id → null")
        expectEquals(null, Note.fromJson(Json.parse("""{"id":"m_a","createdAt":0}""")), "缺时间 → null")

        // 未知 lane/source 归一到默认值，而不是丢掉整条
        val weird = Note.fromJson(Json.parse("""{"id":"m_ok_1","createdAt":5,"updatedAt":9,"lane":"???","source":"???"}"""))
        expect(weird != null, "异常枚举值不该让整条记录消失")
        expectEquals(Note.LANE_CHAT, weird!!.lane, "未知 lane 归一为 chat")
        expectEquals(Note.SOURCE_PHONE, weird.source, "未知 source 归一为 phone")
    }

    check("Note.mergedWith：更新的远端覆盖，更旧的远端只补 seq") {
        val base = Note.newDraft("本地内容")
        val newer = base.copy(text = "远端更新", updatedAt = base.updatedAt + 1000, seq = 9)
        val merged = base.mergedWith(newer)
        expectEquals("远端更新", merged.text, "更新的远端应覆盖")
        expectEquals(9L, merged.seq, "序号应更新")

        val older = base.copy(text = "更旧的远端", updatedAt = base.updatedAt - 1000, seq = 3)
        val merged2 = base.mergedWith(older)
        expectEquals("本地内容", merged2.text, "更旧的远端不该覆盖本地")
        expectEquals(3L, merged2.seq, "但序号要记下来（否则增量游标会一直重复拉）")
    }

    /* ---------------- 存储 ---------------- */

    check("NoteStore：写入 → 重新加载 → 内容一致") {
        val root = tempRoot("store")
        val store = NoteStore(root)
        store.load()
        val n1 = Note.newDraft("第一条").copy(id = "m_0001", createdAt = 1_700_000_000_000, updatedAt = 1_700_000_000_000)
        val n2 = Note.newDraft("第二条").copy(id = "m_0002", createdAt = 1_700_000_100_000, updatedAt = 1_700_000_100_000)
        store.upsert(n1)
        store.upsert(n2)

        val reloaded = NoteStore(root)
        val count = reloaded.load()
        expectEquals(2, count, "重新加载条数")
        expectEquals("第一条", reloaded.get("m_0001")?.text, "第一条内容")
        expectEquals(0, reloaded.badLineCount, "不该有坏行")
    }

    check("NoteStore：坏行只丢那一行，不牵连整个文件、也不改写文件") {
        val root = tempRoot("store-bad")
        val store = NoteStore(root)
        store.load()
        store.upsert(Note.newDraft("好的一行").copy(id = "m_good", updatedAt = 1_700_000_000_000))
        val file = File(root, "notes/general/${TimeFmt.monthKey(1_700_000_000_000)}.ndjson")
        expect(file.isFile, "分片文件应当存在")
        val before = file.readText()
        file.appendText("{ 这不是合法 json\n")

        val reloaded = NoteStore(root)
        val count = reloaded.load()
        expectEquals(1, count, "坏行不影响好行")
        expectEquals(1, reloaded.badLineCount, "坏行应被计数")
        expectEquals(before + "{ 这不是合法 json\n", file.readText(), "读操作绝不能改写文件")
    }

    check("NoteStore：按月分片，跨月编辑不会把内容写错文件") {
        val root = tempRoot("store-months")
        val store = NoteStore(root)
        store.load()
        val sept = 1_756_000_000_000L // 2025-08 附近
        val oct = 1_760_000_000_000L  // 2025-10 附近
        store.upsert(Note.newDraft("九月").copy(id = "m_sep", createdAt = sept, updatedAt = sept))
        store.upsert(Note.newDraft("十月").copy(id = "m_oct", createdAt = oct, updatedAt = oct))
        val files = File(root, "notes/general").listFiles()!!.map { it.name }.sorted()
        expectEquals(2, files.size, "应当有两个分片文件，实际 $files")
        // 再编辑九月那条，只应重写九月文件
        val octFile = File(root, "notes/general/${TimeFmt.monthKey(oct)}.ndjson")
        val octBefore = octFile.readText()
        store.upsert(store.get("m_sep")!!.withText("九月改过", sept + 1000))
        expectEquals(octBefore, octFile.readText(), "编辑九月不该碰十月文件")
        expectEquals("九月改过", NoteStore(root).also { it.load() }.get("m_sep")?.text, "改动应已落盘")
    }

    check("Mode histories: migrate legacy, independent search, persist deletion and private marker") {
        val root = tempRoot("mode-history")
        val month = TimeFmt.monthKey(1_700_000_000_000)
        val public = Note.newDraft("general searchable").copy(id="mode_public", updatedAt=1_700_000_000_000)
        val private = public.copy(id="mode_private", text="private searchable", localOnly=true)
        val legacy = File(root, "notes/$month.ndjson").also { it.parentFile!!.mkdirs() }
        legacy.writeText(listOf(public, private).joinToString("\n") { Json.write(it.toJson()) } + "\n")
        val original = legacy.readText()
        val store = NoteStore(root).also { it.load() }
        expect(store.migrateModeStorage(), "migration committed")
        expectEquals(original, legacy.readText(), "legacy recovery copy unchanged")
        expect(File(root, "notes/private/$month.ndjson").readText().contains("mode_private"), "separate private file")
        expect(!File(root, "notes/general/$month.ndjson").readText().contains("mode_private"), "no private content in general shard")
        expectEquals(listOf("mode_private"), store.search("searchable", localOnly=true).map { it.id }, "private search isolated")
        expectEquals(listOf("mode_public"), store.visibleNotes(localOnly=false).map { it.id }, "general history isolated")
        store.softDelete(private.id)
        val restored = NoteStore(root).also { it.load() }
        expect(restored.get(private.id)!!.isDeleted, "legacy backup cannot resurrect deleted history")
        expectEquals(0, restored.visibleNotes(localOnly=true).size, "private deletion kept")
        expectEquals(1, restored.stats(localOnly=false).total, "general stats isolated")
    }

    check("NoteStore：墓碑默认不可见，但记录仍在（可审计）") {
        val root = tempRoot("store-tombstone")
        val store = NoteStore(root)
        store.load()
        val n = Note.newDraft("要被删的").copy(id = "m_del", updatedAt = 1_700_000_000_000)
        store.upsert(n)
        store.softDelete("m_del")
        expectEquals(0, store.visibleNotes().size, "删除后列表应为空")
        expect(store.get("m_del")!!.isDeleted, "记录本身应保留为墓碑")
        expectEquals(1, store.stats().deleted, "统计里应计为墓碑")
    }

    check("NoteStore：搜索命中中文/ASCII/多词，且能按 lane 过滤") {
        val root = tempRoot("store-search")
        val store = NoteStore(root)
        store.load()
        store.upsert(
            Note.newDraft("今天开会讨论了 NoteDrop 的同步策略").copy(id = "m_s1", updatedAt = 3),
        )
        store.upsert(
            Note.newDraft("Cola 的配方").copy(id = "m_s2", lane = Note.LANE_NOTE, updatedAt = 2),
        )
        store.upsert(
            Note.newDraft("无关内容").copy(id = "m_s3", updatedAt = 1),
        )

        expectEquals(1, store.search("开会").size, "中文子串搜索")
        expectEquals(1, store.search("notedrop").size, "英文大小写不敏感")
        expectEquals(1, store.search("cola 配方").size, "多词 AND")
        expectEquals(0, store.search("不存在的词").size, "无命中")
        expectEquals(1, store.search("配方", Note.LANE_NOTE).size, "按 lane 过滤")
        expectEquals(0, store.search("配方", Note.LANE_CHAT).size, "lane 过滤应排除")
    }

    check("NoteStore：maxSeq 反映服务端水位（增量游标依据）") {
        val root = tempRoot("store-seq")
        val store = NoteStore(root)
        store.load()
        store.upsert(Note.newDraft("a").copy(id = "m_a", seq = 3, updatedAt = 1))
        store.upsert(Note.newDraft("b").copy(id = "m_b", seq = 11, updatedAt = 2))
        expectEquals(11L, store.maxSeq(), "应取最大值")
    }

    /* ---------------- 队列 ---------------- */

    check("QueueStore：入队 → 落盘 → 重载（状态与计数保持）") {
        val root = tempRoot("queue")
        val q = QueueStore(File(root, "queue.json"), root)
        q.load()
        q.enqueue("m_1")
        q.enqueue("m_2")
        expectEquals(2, q.pendingCount(), "两条待发")
        val item = q.get("m_1")!!
        q.markFailed(item.id, "连不上", now = 1000)
        q.markSent("m_2")

        val q2 = QueueStore(File(root, "queue.json"), root).also { it.load() }
        expectEquals(1, q2.pendingCount(), "剩一条")
        expectEquals(1, q2.failedCount(), "一条失败中")
        expectEquals(1, q2.get("m_1")!!.attempts, "重试次数应保留")
    }

    check("QueueStore：卡在 SENDING 的条目重启后退回 PENDING（否则永远发不出去）") {
        val root = tempRoot("queue-sending")
        val q = QueueStore(File(root, "queue.json"), root)
        q.load()
        q.enqueue("m_x")
        q.markSending("m_x")
        expectEquals(QueueStore.Status.SENDING, q.get("m_x")!!.status, "标记为发送中")
        val reloaded = QueueStore(File(root, "queue.json"), root).also { it.load() }
        expectEquals(QueueStore.Status.PENDING, reloaded.get("m_x")!!.status, "重启后必须回到待发")
    }

    check("QueueStore：退避时间递增且有上限，due() 只给出到点的条目") {
        expectEquals(30_000L, QueueStore.backoffMillis(1), "第 1 次退避")
        expectEquals(60_000L, QueueStore.backoffMillis(2), "第 2 次退避")
        expectEquals(5 * 60_000L, QueueStore.backoffMillis(3), "第 3 次退避")
        expectEquals(15 * 60_000L, QueueStore.backoffMillis(4), "第 4 次退避")
        expectEquals(60 * 60_000L, QueueStore.backoffMillis(99), "退避上限")

        val root = tempRoot("queue-due")
        val q = QueueStore(File(root, "queue.json"), root)
        q.load()
        q.enqueue("m_due", now = 1000)
        q.markFailed("m_due", "网络错误", now = 1000)
        expectEquals(0, q.due(now = 2000).size, "退避未到不该重试")
        expectEquals(1, q.due(now = 1000 + 30_000).size, "到点后应可重试")
        q.retryNow("m_due")
        expectEquals(1, q.due(now = 0).size, "手动重发应立刻可发")
    }

    check("QueueStore：发送成功即搬进月度归档，活动队列不留残渣") {
        val root = tempRoot("queue-archive")
        val q = QueueStore(File(root, "queue.json"), root)
        q.load()
        q.enqueue("m_keep1")
        q.enqueue("m_sent1")
        q.enqueue("m_keep2")
        q.markSent("m_sent1", now = 1_760_000_000_000)

        // 1) 活动队列：只剩未发送的两条，且重载后依然如此
        val after = QueueStore(File(root, "queue.json"), root).also { it.load() }
        expectEquals(2, after.pendingCount(), "未发送的必须原样保留")
        expectEquals(null, after.get("m_sent1"), "已发送的不应再留在活动队列")
        expectEquals(true, after.get("m_keep1") != null && after.get("m_keep2") != null, "其余两条都还在")

        // 2) 归档：按月份落在一个 append-only 的文本文件里，可 grep、可审计
        val archived = after.archivedItems()
        expectEquals(1, archived.size, "归档里应有一条")
        expectEquals("m_sent1", archived.first().id, "归档的应当是刚发出去的那条")
        expectEquals(QueueStore.Status.SENT, archived.first().status, "归档状态应为 SENT")
        expectEquals(1_760_000_000_000L, archived.first().sentAt, "归档应记录发送时刻")
        val files = root.listFiles { f -> f.name.startsWith("queue-archive-") }!!.map { it.name }
        expectEquals(1, files.size, "只应生成一个归档文件：$files")
        expect(
            files.first() == "queue-archive-${com.yuka.notes.core.TimeFmt.monthKey(1_760_000_000_000)}.ndjson",
            "归档文件名应按月份分片：$files",
        )
    }

    check("QueueStore：归档写入失败时不丢记录（宁可留在队列里）") {
        val root = tempRoot("queue-archive-fail")
        val q = QueueStore(File(root, "queue.json"), root)
        q.load()
        q.enqueue("m_x")
        // 把归档路径占成一个目录 → appendText 必定失败
        val month = com.yuka.notes.core.TimeFmt.monthKey(System.currentTimeMillis())
        File(root, "queue-archive-$month.ndjson").mkdirs()
        q.markSent("m_x")
        // 记录不能消失：要么还在活动队列里（状态 SENT，不会被重复发送），要么已归档
        val stillThere = q.get("m_x")
        expect(
            stillThere != null || q.archivedItems().any { it.id == "m_x" },
            "归档写失败时记录不能凭空消失",
        )
    }

    /* ---------------- 设置与配对 ---------------- */

    check("Settings：配对只接受私有地址与足长令牌，并持久化") {
        val root = tempRoot("settings")
        val file = File(root, "settings.json")
        val s = Settings(file).load()
        expectEquals(false, s.isPaired, "初始未配对")

        expectEquals(false, s.savePairing("http://8.8.8.8:8788", "TESTTOKENabcdefghijklmnopqrstuvwxyz"), "公网地址必须拒绝")
        expectEquals(false, s.savePairingString("NOTE1 http://8.8.8.8:8788 TESTTOKENabcdefghijklmnopqrstuvwxyz"), "公网配对串必须拒绝")
        expectEquals(false, s.savePairing("http://192.168.1.115:8788", "short"), "令牌过短必须拒绝")

        expectEquals(true, s.savePairingString("NOTE1 http://192.168.1.115:8788 TESTTOKENabcdefghijklmnopqrstuvwxyz"), "正常配对串应当接受")
        val reloaded = Settings(file).load()
        expectEquals(true, reloaded.isPaired, "应当已配对")
        expectEquals("http://192.168.1.115:8788", reloaded.baseUrl, "地址应持久化")
        expectEquals("TESTTOKENabcdefghijklmnopqrstuvwxyz", reloaded.token, "令牌应持久化")
        expectEquals(reloaded.deviceId, reloaded.deviceId, "deviceId 稳定")
    }

    check("Settings：deviceId 首次生成后保持稳定（否则电脑端会把它当成新手机）") {
        val root = tempRoot("settings-device")
        val file = File(root, "settings.json")
        val first = Settings(file).load().deviceId
        val second = Settings(file).load().deviceId
        expectEquals(first, second, "两次加载的 deviceId 必须一致")
        expect(first.startsWith("phone-"), "deviceId 应当带可读前缀")
    }

    check("Settings：两个游标单调，不会被倒推") {
        val root = tempRoot("settings-cursors")
        val s = Settings(File(root, "settings.json")).load()
        s.setPullCursor(5)
        s.setPullCursor(3)
        expectEquals(5L, s.pullCursor, "拉取游标不得被倒推")
        s.setPushAckSeq(9)
        s.setPushAckSeq(2)
        expectEquals(9L, s.pushAckSeq, "确认游标不得被倒推")
    }

    /* ---------------- 原子写 ---------------- */

    check("AtomicFile：写入成功、临时文件不残留、覆盖不预删原档") {
        val root = tempRoot("atomic")
        val target = File(root, "a.txt")
        expect(AtomicFile.writeText(target, "第一版") != null, "首次写入应成功")
        expectEquals("第一版", target.readText(), "内容正确")
        expect(AtomicFile.writeText(target, "第二版") != null, "覆盖写入应成功")
        expectEquals("第二版", target.readText(), "覆盖后内容正确")
        expect(!File(root, "a.txt.tmp").exists(), "临时文件不应残留")
    }

    check("AtomicFile：读不存在的文件返回 null，且不会把文件创建出来") {
        val root = tempRoot("atomic-missing")
        val target = File(root, "nope.json")
        expectEquals(null, AtomicFile.readTextOrNull(target), "缺失文件应返回 null")
        expect(!target.exists(), "读操作绝不能创建文件")
    }

    check("AtomicFile：容忍坏行的读取会把坏行计数而不是抛异常") {
        val root = tempRoot("atomic-lines")
        val f = File(root, "x.ndjson")
        f.writeText("{\"a\":1}\n坏行\n{\"a\":2}\n")
        val (good, bad) = AtomicFile.readLinesTolerant(f) { line -> Json.long(Json.obj(Json.parse(line))["a"], -1) }
        expectEquals(2, good.size, "应读到两行好的")
        expectEquals(1, bad, "应记一行坏的")
        expect(f.readText().contains("坏行"), "坏行必须留在文件里（供人工抢救）")
    }

    /* ---------------- 图片尺寸算术 ---------------- */

    check("ImageMath：长边恰好缩到上限（这条曾是真实 bug：3000px 的图原样上传了）") {
        // 相机/截图常见的 3:2、4:3、竖屏，以及超长截图
        expectEquals(2048 to 1365, ImageMath.scaledSize(3000, 2000, 2048), "3000x2000 → 长边 2048")
        expectEquals(2048 to 1536, ImageMath.scaledSize(4000, 3000, 2048), "4000x3000 → 长边 2048")
        expectEquals(1024 to 2048, ImageMath.scaledSize(1500, 3000, 2048), "竖屏图 → 长边（高）2048")
        expectEquals(2048 to 512, ImageMath.scaledSize(8000, 2000, 2048), "超宽长截图 → 长边 2048")

        // 小图不放大：900x1600 的长边还没到 2048，就该原样保留
        expectEquals(900 to 1600, ImageMath.scaledSize(900, 1600, 2048), "小于上限的竖屏图不放大")
        expectEquals(1000 to 800, ImageMath.scaledSize(1000, 800, 2048), "小图保持原尺寸")
        expectEquals(2048 to 2048, ImageMath.scaledSize(2048, 2048, 2048), "正好等于上限时不动")

        // 结果的长边必须真的 <= 上限（缩放后不可能超出）
        val (w, h) = ImageMath.scaledSize(3000, 2000, 2048)
        expect(maxOf(w, h) <= 2048, "缩放后长边必须 <= 2048，实际 ${maxOf(w, h)}")
        // 短边至少 1px（极端长条图不能缩成 0，否则 createScaledBitmap 会抛异常）
        expectEquals(1, ImageMath.scaledSize(20000, 3, 2048).second, "极窄图短边不得为 0")
        // 宽高比要保持（等比缩放不能把图压变形）
        val (sw, sh) = ImageMath.scaledSize(3000, 2000, 2048)
        expect(kotlin.math.abs(sw.toDouble() / sh - 3000.0 / 2000) < 0.01, "宽高比应保持不变：$sw x $sh")
    }

    check("ImageMath：inSampleSize 只是粗降采样，不能当成已缩到目标") {
        expectEquals(1, ImageMath.sampleSizeFor(3000, 2048), "3000px 的图取样仍是 1（所以才必须精确缩放）")
        expectEquals(2, ImageMath.sampleSizeFor(8000, 2048), "8000 → 2")
        expectEquals(2, ImageMath.sampleSizeFor(4096, 2048), "4096 → 2")
        expectEquals(1, ImageMath.sampleSizeFor(2048, 2048), "2048 → 1")
        expectEquals(8, ImageMath.sampleSizeFor(16384, 2048), "16384 → 8")
        // 取样后仍**可能**大于目标：这正是「必须再缩放一次」的原因
        expect(
            ImageMath.maxSideAfterSampling(3000, ImageMath.sampleSizeFor(3000, 2048)) > 2048,
            "3000px 取样后仍是 3000，超过 2048",
        )
        // 取样后也不该掉到目标以下太多（否则等于白白丢分辨率）
        val after = ImageMath.maxSideAfterSampling(16384, ImageMath.sampleSizeFor(16384, 2048))
        expect(after >= 2048, "取样后不该低于目标，实际 $after")
    }

    check("配对预设：切换和重启分别保留每组游标") {
        val file = File(tempRoot("presets"), "settings.json")
        val s = Settings(file).load()
        val token = "p".repeat(48)
        expect(s.savePairingString("NOTE2 https://203.0.113.10 $token"), "公网 IP 配对")
        val cloud = s.activePresetId!!
        s.setPullCursor(123); s.setPushAckSeq(124)
        expect(s.saveCurrentPreset("我的云中转"), "命名")
        expect(s.savePairingString("NOTE1 http://192.168.1.115:18788 $token"), "局域网配对")
        val local = s.activePresetId!!
        s.setPullCursor(7); s.setPushAckSeq(8)
        expect(s.switchPreset(cloud), "切回云中转")
        expectEquals(123L, s.pullCursor, "云端游标")
        expectEquals(124L, s.pushAckSeq, "云端确认游标")
        val loaded = Settings(file).load()
        expectEquals(2, loaded.pairingPresets.size, "重启保留两组预设")
        expectEquals("我的云中转", loaded.pairingPresets.first { it.id == cloud }.name, "名称持久化")
        expect(loaded.switchPreset(local), "切回局域网")
        expectEquals(7L, loaded.pullCursor, "局域网游标独立")
        loaded.clearPairing()
        expectEquals(2, loaded.pairingPresets.size, "解除配对不移除预设")
        expect(loaded.switchPreset(cloud), "解除后仍可切换")
        expectEquals(123L, loaded.pullCursor, "恢复历史进度")
        expect(!loaded.switchPreset("missing"), "未知预设不修改连接")
        expectEquals(cloud, loaded.activePresetId, "仍是原连接")
        loaded.removePreset(cloud)
        expect(loaded.isPaired, "删除预设不强制断开")
        expectEquals(1, Settings(file).load().pairingPresets.size, "重启不复活已移除预设")
    }
    check("配对预设：旧设置无损迁移，坏配对不覆盖原连接") {
        val file = File(tempRoot("preset-migration"), "settings.json")
        file.writeText(Json.write(mapOf("baseUrl" to "https://203.0.113.10", "token" to "m".repeat(48),
            "relayMode" to true, "pullCursor" to 91L, "pushAckSeq" to 92L, "deviceId" to "keep-device", "historyModeVersion" to 1)))
        val s = Settings(file).load()
        expectEquals(1, s.pairingPresets.size, "已有连接迁移为预设")
        expectEquals(91L, s.pairingPresets.single().pullCursor, "旧游标保留")
        expectEquals("keep-device", s.deviceId, "设备身份保留")
        expect(!s.savePairingString("NOTE2 http://203.0.113.10 bad"), "不接受公网明文")
        expectEquals(91L, s.pullCursor, "无效输入不重置游标")
        expect(s.savePairingString("NOTE2 https://203.0.113.10 ${"n".repeat(48)}"), "新凭据")
        expectEquals(0L, s.pullCursor, "令牌不同不共用游标")
    }

    check("History upgrade resets each receive cursor once and preserves send receipts") {
        val f = File(tempRoot("history-upgrade"), "settings.json")
        f.writeText(Json.write(mapOf("baseUrl" to "https://notes.example.com", "token" to "s".repeat(48),
            "relayMode" to true, "pullCursor" to 91L, "pushAckSeq" to 92L)))
        val upgraded = Settings(f).load()
        expectEquals(0L, upgraded.pullCursor, "re-read history to recover privacy markers")
        expectEquals(0L, upgraded.pairingPresets.single().pullCursor, "preset receive cursor reset")
        expectEquals(92L, upgraded.pushAckSeq, "send receipt preserved")
        upgraded.setPullCursor(110L)
        expectEquals(110L, Settings(f).load().pullCursor, "reopening does not reset again")
    }

    check("Image deletion: one picture, local persistence, undo and re-sync cannot resurrect it") {
        val root = tempRoot("photo-hide")
        val file = File(root, "image-visibility.json")
        val visibility = com.yuka.notes.data.ImageVisibility(file).also { it.load() }
        val note = Note.newDraft("caption").copy(id="desktop_batch", source=Note.SOURCE_DESKTOP,
            images=listOf(ImageRef("01.png"), ImageRef("02.png"), ImageRef("03.png")))
        visibility.setHidden(note.id, "02.png", true)
        expectEquals(listOf("01.png", "03.png"), visibility.visible(note)!!.images.map { it.name }, "only selected picture removed")
        expectEquals(3, note.images.size, "sender metadata untouched")
        val restored = com.yuka.notes.data.ImageVisibility(file).also { it.load() }
        val remote = note.copy(updatedAt=note.updatedAt + 100)
        expectEquals(2, restored.visible(note.mergedWith(remote))!!.images.size, "resync does not resurrect deleted image")
        expectEquals("caption", restored.visible(note)!!.text, "caption retained")
        restored.setHidden(note.id, "02.png", false)
        expectEquals(3, restored.visible(note)!!.images.size, "undo restores just this picture")
        note.images.forEach { restored.setHidden(note.id, it.name, true) }
        expectEquals(null, restored.visible(note.copy(text="")), "empty image-only message disappears")
        expectEquals("caption", restored.visible(note)!!.text, "caption remains after last image removal")
        expectEquals(3, restored.visible(note.copy(id="other_batch"))!!.images.size, "other batches unaffected")
    }
    check("Image deletion: remove one file and preserve siblings; reject path traversal") {
        val root = tempRoot("one-photo-file")
        val store = com.yuka.notes.data.AttachmentStore(root)
        val first = store.fileFor("batch_test", "01.png").also { it.parentFile!!.mkdirs(); it.writeBytes(byteArrayOf(1)) }
        val second = store.fileFor("batch_test", "02.png").also { it.writeBytes(byteArrayOf(2)) }
        expect(store.deleteImage("batch_test", "01.png"), "single attachment deleted")
        expect(!first.exists() && second.isFile, "other pictures remain")
        expect(runCatching { store.deleteImage("batch_test", "../02.png") }.isFailure, "reject filename traversal")
        expect(runCatching { store.deleteImage("../batch_test", "02.png") }.isFailure, "reject batch traversal")
    }
    check("Image deletion: corrupt local state is preserved and cannot be overwritten") {
        val file = File(tempRoot("photo-hide-broken"), "image-visibility.json")
        file.writeText("{broken")
        val store = com.yuka.notes.data.ImageVisibility(file)
        expect(runCatching { store.load() }.isFailure, "corruption reported")
        expect(runCatching { store.setHidden("m_test", "01.png", true) }.isFailure, "editing disabled until state recovered")
        expectEquals("{broken", file.readText(), "original recovery data preserved")
    }
    check("Gallery names: stable, unique across batches, single extension, no repeated suffixes") {
        val names = com.yuka.notes.core.GalleryNames
        val first = names.fileName("batch_one", 1_700_000_000_000, "01.png.jpg", "png")
        expectEquals(first, names.fileName("batch_one", 1_700_000_000_000, "01.png.jpg", "png"), "repeat save has the same identity")
        expect(first.endsWith(".png") && first.count { it == '.' } == 1, "one actual extension")
        expect(!first.contains("(1)"), "no accumulating suffix")
        expect(first != names.fileName("batch_two", 1_700_000_000_000, "01.png.jpg", "png"), "same received name in different batch is unique")
        expect(first != names.fileName("batch_one", 1_700_000_000_000, "02.png.jpg", "png"), "pictures in one batch are unique")
        expectEquals(names.key("batch_one", "01.png"), names.key("batch_one", "01.png"), "persisted save registry identity stable")
        expect(names.fileName("batch_one", 1_700_000_000_000, "01.png", "jpeg").endsWith(".jpg"), "normalizes JPEG extension")
    }

    check("电脑图片接收：完整性校验、原子落盘与损坏缓存修复") {
        val bytes = byteArrayOf(0, 1, 2, 3, -1)
        val hash = java.security.MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }
        val ref = ImageRef(name = "01.png", bytes = bytes.size.toLong(), sha256 = hash)
        val file = File(tempRoot("incoming-images"), "attachments/01.png")
        expect(!com.yuka.notes.data.IncomingImages.valid(file, ref), "缺图需要下载")
        expect(com.yuka.notes.data.IncomingImages.save(file, bytes, ref), "有效字节落盘")
        expect(com.yuka.notes.data.IncomingImages.valid(file, ref), "有效缓存可离线读")
        expect(!com.yuka.notes.data.IncomingImages.save(file, byteArrayOf(5), ref), "拒绝长度错误")
        expect(!com.yuka.notes.data.IncomingImages.save(file, ByteArray(5), ref), "拒绝摘要错误")
        expect(file.readBytes().contentEquals(bytes), "失败不覆盖已有图片")
        file.writeBytes(ByteArray(5))
        expect(!com.yuka.notes.data.IncomingImages.valid(file, ref), "识别同长度的损坏缓存")
        expect(com.yuka.notes.data.IncomingImages.save(file, bytes, ref), "重新下载修复缓存")
    }

    check("图片下载协议：携带配对令牌，保留二进制，拒绝跳转和损坏内容") {
        val bytes = byteArrayOf(0, -1, -128, 5)
        val hash = java.security.MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }
        val ref = ImageRef(name = "01.png", bytes = bytes.size.toLong(), sha256 = hash)
        val target = File(tempRoot("image-client"), "01.png")
        val server = java.net.ServerSocket(0, 3, java.net.InetAddress.getByName("127.0.0.1"))
        server.soTimeout = 5000
        val requests = java.util.Collections.synchronizedList(ArrayList<String>())
        val worker = Thread {
            repeat(3) { index -> server.accept().use { socket ->
                val reader = socket.getInputStream().bufferedReader()
                val headers = StringBuilder()
                while (true) { val line = reader.readLine() ?: break; if (line.isEmpty()) break; headers.append(line).append('\n') }
                requests.add(headers.toString())
                val body = if (index == 2) ByteArray(4) else bytes
                val status = if (index == 1) "302 Found\r\nLocation: http://invalid.example/" else "200 OK"
                socket.getOutputStream().apply {
                    write("HTTP/1.1 $status\r\nConnection: close\r\nContent-Length: ${body.size}\r\n\r\n".toByteArray())
                    write(body); flush()
                }
            } }
        }.apply { isDaemon = true; start() }
        try {
            val client = com.yuka.notes.net.NoteClient({ "http://127.0.0.1:${server.localPort}" }, { "t".repeat(32) })
            expect(client.receiveAttachment("m_download", ref, target) is com.yuka.notes.net.NoteClient.Result.Ok, "下载并落盘")
            expect(target.readBytes().contentEquals(bytes), "二进制不按文本解码")
            expect(client.receiveAttachment("m_download", ref, target) is com.yuka.notes.net.NoteClient.Result.Retryable, "不跟随重定向")
            expect(client.receiveAttachment("m_download", ref, target) is com.yuka.notes.net.NoteClient.Result.Retryable, "拒绝错误摘要")
            expect(target.readBytes().contentEquals(bytes), "失败保留已有完整图片")
            worker.join(5000)
            expectEquals(3, requests.size, "请求次数")
            expect(requests.all { it.contains("/file/m_download/01.png") && it.lowercase().contains("x-note-token: " + "t".repeat(32)) }, "路径和令牌正确")
        } finally { server.close(); worker.join(1000) }
    }

    check("隐私消息：标记持久化与合并保留，云端发送在联网前拒绝") {
        val note = Note.newDraft("private", Note.LANE_CHAT, "phone").copy(localOnly = true)
        expect(Note.fromJson(note.toJson())!!.localOnly, "重载保留隐私标记")
        expect(note.mergedWith(note.copy(localOnly = false, updatedAt = note.updatedAt + 1)).localOnly, "旧客户端不能去掉隐私标记")
        expect(!note.copy(localOnly = false).localOnly, "普通消息保持可云传输")
        val client = com.yuka.notes.net.NoteClient({ "https://127.0.0.1:1" }, { "t".repeat(48) }, { true })
        expect(client.sendMessage(note) is com.yuka.notes.net.NoteClient.Result.BadAddress, "隐私消息不会联网发送到云端")
    }

    check("自动模式：签名与电脑兼容，通知不含笔记内容，序号持久递增") {
        val signed = com.yuka.notes.core.ModeSignal.create("test-phone", 1000L, "cloud", "k".repeat(32))
        expectEquals("b23f1426d4e4df15030a095eebcf2d236ad160454dff325b50f3295c853e763f", signed.signature, "与 Node HMAC 向量一致")
        val file = File(tempRoot("auto-mode"), "settings.json")
        val settings = Settings(file).load()
        settings.savePairingString("NOTE1 http://100.80.1.2:18788 ${"p".repeat(26)}")
        val direct = settings.modeSignal()!!
        settings.savePairingString("NOTE2 https://203.0.113.10 ${"r".repeat(48)}")
        val general = settings.modeSignal()!!
        expect(general.counter > direct.counter, "切换会生成新序号")
        expectEquals(com.yuka.notes.core.ModeSignal.create(settings.deviceId,general.counter,"cloud","p".repeat(26)).signature,general.signature,"云通知使用本机直连密钥")
        val restored = Settings(file).load()
        restored.refreshModeSequence()
        expect(restored.modeSequence > general.counter, "重启不重用序号")
        val wire=general.toMessage()
        expect(Json.arr(wire["images"]).isEmpty(),"模式消息没有图片")
        expectEquals("phone",wire["source"],"沿用手机控制权限")
        expect(Json.str(wire["text"]).contains("signature"),"控制内容带签名")
        restored.removePreset(restored.pairingPresets.first { !it.relayMode }.id)
        expect(restored.modeSignal()==null,"缺少直连密钥不伪造控制通知")
    }

    check("Settings：开关先通知界面，延迟落盘不覆盖连续操作") {
        val file = File(tempRoot("reactive-flags"), "settings.json")
        var changed = 0
        val settings = Settings(file) { changed++ }.load()
        val before = changed
        settings.setFlags(sendOriginal = true, persistNow = false)
        expect(changed > before, "开关无需等待磁盘就通知界面")
        settings.setFlags(keepOriginal = true, persistNow = false)
        settings.setFlags(autoSaveIncoming = false, persistNow = false)
        expect(settings.sendOriginal && settings.keepOriginal, "快速连续点击不会覆盖上一个开关")
        settings.savePendingFlags()
        val loaded = Settings(file).load()
        expect(loaded.sendOriginal && loaded.keepOriginal && !loaded.autoSaveIncoming, "最新组合落盘")
    }
    check("Settings：收到图片默认自动存相册，关闭后重启保持") {
        val file = File(tempRoot("auto-gallery"), "settings.json")
        val settings = Settings(file).load()
        expect(settings.autoSaveIncoming, "两种模式默认自动保存")
        settings.setFlags(autoSaveIncoming = false)
        expect(!Settings(file).load().autoSaveIncoming, "开关持久化")
    }
    check("图片单份存储：仅在相册字节完整且校验通过后移除私有副本") {
        val dir = tempRoot("gallery-handoff")
        val data = "verified original image".toByteArray()
        val file = File(dir, "incoming.png").apply { writeBytes(data) }
        val hash = java.security.MessageDigest.getInstance("SHA-256").digest(data).joinToString("") { "%02x".format(it) }
        val ref = ImageRef("incoming.png", bytes = data.size.toLong(), sha256 = hash)
        expect(!com.yuka.notes.data.ImageHandoff.releasePrivateCopy(file, ref) { null }, "相册打不开不得清理原件")
        expect(!com.yuka.notes.data.ImageHandoff.releasePrivateCopy(file, ref) { "wrong".byteInputStream() }, "损坏副本不得清理原件")
        expect(file.readBytes().contentEquals(data), "失败保留原件")
        expect(com.yuka.notes.data.ImageHandoff.releasePrivateCopy(file, ref) { data.inputStream() }, "有效相册副本完成交接")
        expect(!file.exists(), "完成后只有相册保留原图")
        expect(com.yuka.notes.data.ImageHandoff.releasePrivateCopy(file, ref) { data.inputStream() }, "重复保存幂等")
    }
    check("图片单份存储：同长度篡改、读取异常和空文件均不清理原件") {
        val data = "abcd".toByteArray()
        val hash = java.security.MessageDigest.getInstance("SHA-256").digest(data).joinToString("") { "%02x".format(it) }
        val ref = ImageRef("image.png", bytes = 4, sha256 = hash)
        val file = File(tempRoot("bad-gallery"), "original.png").apply { writeBytes(data) }
        expect(!com.yuka.notes.data.ImageHandoff.releasePrivateCopy(file, ref) { "abce".byteInputStream() }, "同长度不同哈希不得通过")
        expect(!com.yuka.notes.data.ImageHandoff.releasePrivateCopy(file, ref) { throw java.io.IOException("permission") }, "相册权限变化保留原件")
        expect(!com.yuka.notes.data.ImageHandoff.releasePrivateCopy(file, ref) { byteArrayOf().inputStream() }, "空副本拒绝")
        expect(file.readBytes().contentEquals(data), "所有失败均不影响私有原件")
    }

    check("切换预设重复拉取：相同记录接收成功，不重写磁盘也不产生重复历史") {
        val dir = tempRoot("preset-replay")
        val store = NoteStore(dir)
        store.load()
        val note = Note.newDraft("same PC through Tailscale and LAN").copy(id = "m_replay", localOnly = true)
        expect(store.upsert(note), "首次接收落盘成功")
        val file = File(dir, "notes/private/${TimeFmt.monthKey(note.updatedAt)}.ndjson")
        val before = file.readBytes()
        val modified = file.lastModified()
        repeat(50) { expect(store.upsert(note), "重复回放也是保存成功") }
        expectEquals(1, store.size(), "不能重复生成记录")
        expectEquals(modified, file.lastModified(), "相同记录不重写文件")
        expect(file.readBytes().contentEquals(before), "原始归档保持一致")
        val reloaded = NoteStore(dir).apply { load() }
        expect(reloaded.upsert(note), "进程重启后回放仍成功")
    }
    check("落盘失败重试：内存中相同记录不能掩盖尚未成功写入的文件") {
        val dir = tempRoot("dirty-replay")
        val note = Note.newDraft("must survive a failed write").copy(id = "m_dirty", localOnly = true)
        val blocker = File(dir, "notes/private/${TimeFmt.monthKey(note.updatedAt)}.ndjson")
        expect(blocker.mkdirs(), "创建只针对当前临时目录的写入障碍")
        val store = NoteStore(dir).apply { load() }
        expect(!store.upsert(note), "真实写入失败必须返回失败")
        expect(!store.upsert(note), "重复的内存记录仍须重试落盘")
        expect(blocker.isDirectory && blocker.listFiles().orEmpty().isEmpty() && blocker.delete(), "只移除本测试创建的空障碍目录")
        expect(store.upsert(note), "解除障碍后同一记录落盘成功")
        expectEquals(note, NoteStore(dir).apply { load() }.get(note.id), "重启后能够读到已重试保存的记录")
    }

    /* ---------------- 分类目录与记录归类 ---------------- */

    check("CategoryStore：首次默认 4 预设，删空后不再回填，隐私与通用严格隔离") {
        val dir = tempRoot("cat-store")
        val cs = CategoryStore(dir).apply { load() }
        expectEquals(CategoryStore.DEFAULT_CATEGORIES, cs.list(true), "隐私默认 4 预设")
        expectEquals(CategoryStore.DEFAULT_CATEGORIES, cs.list(false), "通用默认 4 预设")
        expectEquals("私密手账", cs.add(true, "  私密手账 "), "新增隐私分类应去除首尾空白")
        expect(!cs.list(false).contains("私密手账"), "隐私分类不得污染通用分类")
        for (name in cs.list(false).toList()) cs.delete(false, name)
        val reloaded = CategoryStore(dir).apply { load() }
        expectEquals(emptyList<String>(), reloaded.list(false), "删空后重启仍保持空列表")
        expect(reloaded.list(true).contains("私密手账"), "隐私分类持久化保留")
    }

    check("CategoryStore：负例守卫，private 分类目录严禁构造公网中转控制帧") {
        val dir = tempRoot("cat-priv-guard")
        val cs = CategoryStore(dir).apply { load() }
        var threw = false
        try {
            CategoryStore.buildGeneralControlNote(cs.catalog(true), "phone-test")
        } catch (_: IllegalArgumentException) {
            threw = true
        }
        expect(threw, "private 分类目录必须拒绝生成公网控制帧")
        val genNote = CategoryStore.buildGeneralControlNote(cs.catalog(false), "phone-test")
        val parsed = CategoryStore.parseGeneralControl(genNote)
        expect(parsed != null && parsed.items == CategoryStore.DEFAULT_CATEGORIES, "general 控制帧可往返解析")
    }

    check("Note & NoteStore：category 字段序列化、合并、重命名与删除归回未分类") {
        val dir = tempRoot("cat-notes")
        val store = NoteStore(dir).apply { load() }
        val n1 = Note.newDraft("带分类消息", Note.LANE_NOTE, "phone-1", category = "灵感").copy(id = "m_cat1", localOnly = true)
        val n2 = Note.newDraft("未分类消息", Note.LANE_CHAT, "phone-1").copy(id = "m_cat2", localOnly = true)
        expect(store.upsert(n1) && store.upsert(n2), "落盘成功")
        val reloaded = NoteStore(dir).apply { load() }
        expectEquals("灵感", reloaded.get("m_cat1")?.category, "重启后分类保留")
        expectEquals(1, reloaded.visibleNotes(localOnly = true, categoryFilter = "灵感").size, "按具体分类筛选")
        expectEquals(1, reloaded.visibleNotes(localOnly = true, categoryFilter = "").size, "按未分类筛选")

        val renamed = reloaded.renameCategory(true, "灵感", "奇思妙想")
        expectEquals(listOf("m_cat1"), renamed, "重命名联动更新记录")
        expectEquals("奇思妙想", reloaded.get("m_cat1")?.category, "记录分类已改为新名")

        val cleared = reloaded.clearCategory(true, "奇思妙想")
        expectEquals(listOf("m_cat1"), cleared, "删除分类联动归回未分类")
        expectEquals("", reloaded.get("m_cat1")?.category, "记录归回未分类")
        expectEquals("带分类消息", reloaded.get("m_cat1")?.text, "删除分类绝不删除消息正文")
    }

    /* ---------------- 汇总 ---------------- */

    emit("")
    val ok = failures.isEmpty()
    if (ok) {
        emit("  $passed/${passed} 通过")
        emit("LOGIC CHECK OK")
    } else {
        emit("  $passed/${passed + failures.size} 通过")
        emit("")
        failures.forEach { emit("  ── $it") }
        emit("")
        emit("LOGIC CHECK FAILED")
    }

    // 落一份 UTF-8 报告：终端代码页是什么都不影响这份证据
    try {
        val out = System.getProperty("notedrop.report")
        if (out != null) {
            val f = File(out)
            f.parentFile?.mkdirs()
            f.writeText(report.toString(), Charsets.UTF_8)
            println("report: ${f.absolutePath}")
        }
    } catch (e: Exception) {
        println("report write failed: ${e.message}")
    }

    if (!ok) kotlin.system.exitProcess(1)
}
