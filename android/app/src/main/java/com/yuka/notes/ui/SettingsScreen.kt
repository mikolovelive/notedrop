package com.yuka.notes.ui

import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.Divider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.content.FileProvider
import com.yuka.notes.core.QrDecoder
import com.yuka.notes.core.TimeFmt
import com.yuka.notes.core.formatBytes
import com.yuka.notes.data.NoteRepository
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.File

/**
 * 设置页。
 *
 * 这里承担一个很实际的职责：**把「为什么发不出去」讲清楚**。
 * 所以页面上常驻三样东西 —— 当前连接状态、上次握手结果、队列里还有几条。
 */
@Composable
fun SettingsScreen(repo: NoteRepository, modifier: Modifier = Modifier) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val settings = repo.settings
    var pairingInput by remember { mutableStateOf("") }
    var manualUrl by remember { mutableStateOf(settings.baseUrl) }
    var manualToken by remember { mutableStateOf("") }
    var message by remember { mutableStateOf("") }
    var scanningQr by remember { mutableStateOf(false) }
    var showManual by remember { mutableStateOf(false) }
    val presets = repo.pairingPresets
    var presetName by remember { mutableStateOf("") }
    var showConnectionDetails by remember { mutableStateOf(false) }
    var deletePresetId by remember { mutableStateOf<String?>(null) }
    var pendingCaptureFile by remember { mutableStateOf<File?>(null) }
    var pendingCaptureUri by remember { mutableStateOf<Uri?>(null) }
    fun switchConnection(action: () -> Unit) { action() }

    fun handleQrUri(uri: Uri, tempFile: File? = null) {
        scanningQr = true
        message = "正在识别二维码…"
        scope.launch {
            val decoded = withContext(Dispatchers.IO) {
                try {
                    QrDecoder.decodeUri(context.contentResolver, uri)
                } finally {
                    tempFile?.delete()
                }
            }
            scanningQr = false
            if (decoded.isNullOrBlank()) {
                message = "未识别到二维码，请对准电脑工作台「扫码配对」页面的二维码重试。"
                return@launch
            }
            val err = repo.savePairingString(decoded)
            if (err == null) {
                pairingInput = ""
                message = "扫码配对成功，正在测试连接…"
                repo.testConnection()
            } else {
                pairingInput = decoded
                message = err
            }
        }
    }

    val takeQrLauncher = rememberLauncherForActivityResult(ActivityResultContracts.TakePicture()) { ok ->
        val file = pendingCaptureFile
        val uri = pendingCaptureUri
        pendingCaptureFile = null
        pendingCaptureUri = null
        if (ok && uri != null) {
            handleQrUri(uri, file)
        } else {
            file?.delete()
        }
    }

    val pickQrLauncher = rememberLauncherForActivityResult(ActivityResultContracts.PickVisualMedia()) { uri ->
        if (uri != null) handleQrUri(uri)
    }

    fun launchCameraQrScan() {
        try {
            val dir = File(context.cacheDir, "qr_scan").apply { mkdirs() }
            val file = File(dir, "scan_${System.currentTimeMillis()}.jpg")
            val uri = FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", file)
            pendingCaptureFile = file
            pendingCaptureUri = uri
            takeQrLauncher.launch(uri)
        } catch (e: Exception) {
            message = "无法打开系统相机：${e.message ?: "请改用相册扫码或粘贴配对串"}"
        }
    }

    if (deletePresetId != null) AlertDialog(
        onDismissRequest = { deletePresetId = null },
        title = { Text("移除这个预设？") },
        text = { Text("仅移除保存的连接信息，不删除笔记，也不会断开当前连接。") },
        confirmButton = { TextButton(onClick = { deletePresetId?.let(repo::removePairingPreset); deletePresetId = null }) { Text("移除") } },
        dismissButton = { TextButton(onClick = { deletePresetId = null }) { Text("取消") } },
    )

    Column(
        modifier = modifier
            .verticalScroll(rememberScrollState())
            .padding(14.dp),
    ) {
        Text("设置", fontWeight = FontWeight.SemiBold, fontSize = 24.sp)
        Spacer(Modifier.height(6.dp))
        Surface(
            shape = RoundedCornerShape(12.dp),
            color = MaterialTheme.colorScheme.surfaceVariant,
            modifier = Modifier.fillMaxWidth(),
        ) {
            Column(Modifier.padding(12.dp)) {
                InfoRow("状态", if (repo.online) "已连接" else "未连接")
                InfoRow("模式", if (settings.relayMode) "通用模式 · 公网 HTTPS" else "隐私模式 · Tailscale / 局域网直连")
                TextButton(onClick = { showConnectionDetails = !showConnectionDetails }) { Text(if (showConnectionDetails) "收起连接详情" else "连接详情与诊断") }
                if (showConnectionDetails) {
                InfoRow("地址", settings.baseUrl.ifBlank { "（未配对）" })
                InfoRow(
                    "上次成功握手",
                    if (settings.lastPingOkAt > 0) TimeFmt.fullTime(settings.lastPingOkAt) else "（还没有过）",
                )
                if (settings.lastPingError.isNotBlank()) {
                    InfoRow("上次错误", settings.lastPingError, error = true)
                    val hint = when {
                        settings.lastPingError.contains("401") || settings.lastPingError.contains("令牌") ->
                            "排查建议：配对令牌已变更，请重新扫描电脑「扫码配对」页面的最新二维码。"
                        settings.relayMode ->
                            "排查建议：请确认手机网络正常且中继 HTTPS 服务在线。"
                        else ->
                            "排查建议：请确认电脑已打开随记、手机与电脑在同一 Wi-Fi（或均已开启 Tailscale），并在电脑工作台「扫码配对」页运行一键诊断放行 18788 端口。"
                    }
                    Text(hint, fontSize = 11.sp, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(top = 4.dp))
                }
                Spacer(Modifier.height(6.dp))
                OutlinedButton(onClick = { repo.testConnection() }, enabled = settings.isPaired) {
                    Text("立即诊断连接")
                }
                }
                InfoRow("待发送", "${repo.pending.size} 条 · 保留在当前模式")
            }
        }

        Spacer(Modifier.height(10.dp))
        Text("传输模式", fontWeight = FontWeight.SemiBold, fontSize = 15.sp)
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            OutlinedButton(onClick = {
                val choices = presets.filter { !it.relayMode }
                val tail = choices.firstOrNull { it.baseUrl.contains("://100.") || it.baseUrl.contains(".ts.net") } ?: choices.firstOrNull()
                if (tail == null) message = "先打开两端 Tailscale，复制电脑的隐私配对串到下方保存。"
                else switchConnection { repo.switchPairingPreset(tail.id) }
            }, enabled = settings.relayMode || !settings.isPaired) { Text(if (!settings.relayMode && settings.isPaired) "隐私模式 · 当前" else "隐私模式") }
            OutlinedButton(onClick = {
                val remote = presets.firstOrNull { it.relayMode }
                if (remote == null) message = "请先保存 NOTE2 公网配对串。"
                else switchConnection { repo.switchPairingPreset(remote.id) }
            }, enabled = !settings.relayMode || !settings.isPaired) { Text(if (settings.relayMode && settings.isPaired) "通用模式 · 当前" else "通用模式") }
        }
        Text("电脑自动跟随手机。隐私内容仅直连，断线等待；通用内容走云中转。云端只同步模式通知，隐私消息永不补传。首次请保存同一电脑的两种预设。",
            fontSize = 11.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
        if (repo.modeSyncStatus.isNotBlank()) Text(repo.modeSyncStatus, fontSize = 11.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
        Spacer(Modifier.height(10.dp))
        Text("配对预设", fontWeight = FontWeight.SemiBold, fontSize = 15.sp)
        Text("配对后自动保存，可在云中转、局域网等连接之间切换。", fontSize = 11.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
        presets.forEach { preset ->
            Surface(modifier = Modifier.fillMaxWidth().padding(top = 6.dp), shape = RoundedCornerShape(10.dp),
                color = if (preset.id == settings.activePresetId) MaterialTheme.colorScheme.secondaryContainer else MaterialTheme.colorScheme.surfaceVariant) {
                Column(Modifier.padding(10.dp)) {
                    Text(preset.name + if (preset.id == settings.activePresetId) " · 当前" else "", fontWeight = FontWeight.Medium)
                    Text((if (preset.relayMode) "云中转 · " else "直连 · ") + preset.baseUrl, fontSize = 11.sp)
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        TextButton(onClick = { switchConnection { repo.switchPairingPreset(preset.id) } }, enabled = preset.id != settings.activePresetId) { Text("切换") }
                        TextButton(onClick = { presetName = preset.name }, enabled = preset.id == settings.activePresetId) { Text("改名") }
                        TextButton(onClick = { deletePresetId = preset.id }) { Text("移除") }
                    }
                }
            }
        }
        Row(modifier = Modifier.fillMaxWidth().padding(top = 8.dp), verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            OutlinedTextField(value = presetName, onValueChange = { presetName = it.take(40) },
                label = { Text("当前连接的预设名称", fontSize = 12.sp) }, singleLine = true, modifier = Modifier.weight(1f))
            OutlinedButton(onClick = { repo.saveCurrentPreset(presetName) }, enabled = settings.isPaired && presetName.isNotBlank()) { Text("保存") }
        }
        if (repo.pairingMessage.isNotBlank()) Text(repo.pairingMessage, fontSize = 12.sp, modifier = Modifier.padding(top = 6.dp))
        Spacer(Modifier.height(14.dp))
        Text("快速扫码配对（推荐）", fontWeight = FontWeight.SemiBold, fontSize = 15.sp)
        Text(
            "打开电脑归档页右上角「扫码配对」，直接拍照或选图识别二维码即可完成配对（无需额外权限）。",
            fontSize = 11.sp,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        Spacer(Modifier.height(6.dp))
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Button(
                onClick = { launchCameraQrScan() },
                enabled = !scanningQr,
            ) { Text(if (scanningQr) "识别中…" else "拍照扫码配对") }
            OutlinedButton(
                onClick = {
                    pickQrLauncher.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly))
                },
                enabled = !scanningQr,
            ) { Text("相册扫码") }
        }
        Spacer(Modifier.height(10.dp))
        OutlinedTextField(
            value = pairingInput,
            onValueChange = { pairingInput = it },
            label = { Text("粘贴配对串（NOTE1 直连 / NOTE2 远程）", fontSize = 12.sp) },
            placeholder = { Text("NOTE2 https://服务器IP 令牌", fontSize = 12.sp) },
            modifier = Modifier.fillMaxWidth(),
            maxLines = 3,
        )
        Spacer(Modifier.height(6.dp))
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Button(
                onClick = {
                    val input = pairingInput
                    switchConnection {
                        val err = repo.savePairingString(input)
                        message = err.orEmpty()
                        if (err == null) pairingInput = ""
                    }
                },
                enabled = pairingInput.isNotBlank(),
            ) { Text("配对") }
            OutlinedButton(onClick = { repo.testConnection() }) { Text("测试连接") }
            OutlinedButton(
                onClick = { showManual = !showManual },
                contentPadding = PaddingValues(horizontal = 12.dp, vertical = 8.dp),
            ) { Text(if (showManual) "收起手填" else "手动填写") }
        }

        if (showManual) {
            Spacer(Modifier.height(8.dp))
            OutlinedTextField(
                value = manualUrl,
                onValueChange = { manualUrl = it },
                label = { Text("连接地址（云中转填 HTTPS）", fontSize = 12.sp) },
                placeholder = { Text("http://192.168.1.115:18788", fontSize = 12.sp) },
                modifier = Modifier.fillMaxWidth(),
                singleLine = true,
            )
            Spacer(Modifier.height(6.dp))
            OutlinedTextField(
                value = manualToken,
                onValueChange = { manualToken = it },
                label = { Text("令牌", fontSize = 12.sp) },
                visualTransformation = PasswordVisualTransformation(),
                modifier = Modifier.fillMaxWidth(),
                singleLine = true,
            )
            Spacer(Modifier.height(6.dp))
            Button(onClick = {
                val url = manualUrl
                val secret = manualToken
                switchConnection {
                    val err = repo.savePairingManual(url, secret)
                    message = err.orEmpty()
                    if (err == null) {
                        manualToken = ""
                        showManual = false
                    }
                }
            }) { Text("保存") }
        }

        if (message.isNotBlank()) {
            Spacer(Modifier.height(8.dp))
            Text(
                message,
                fontSize = 12.sp,
                color = if (message.contains("成功")) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.error,
            )
        }

        Spacer(Modifier.height(8.dp))
        OutlinedButton(onClick = { repo.clearPairing() }, enabled = settings.isPaired) {
            Text("解除配对")
        }

        Spacer(Modifier.height(20.dp))
        Divider(color = MaterialTheme.colorScheme.outlineVariant)
        Spacer(Modifier.height(14.dp))

        Text("行为", fontWeight = FontWeight.SemiBold, fontSize = 15.sp)
        Spacer(Modifier.height(6.dp))
        ToggleRow(
            title = "收到图片自动存相册",
            subtitle = "两种模式均保存到 Pictures/NoteDrop，历史直接读取相册原件，不保留双份；关闭后仅保存在 App 内",
            checked = settings.autoSaveIncoming,
            onCheckedChange = { repo.updateFlags(autoSaveIncoming = it) },
        )
        ToggleRow(
            title = "发送原图",
            subtitle = "关掉就发压缩图（长边 2048 / 质量 85），省流量；开着发原始文件",
            checked = settings.sendOriginal,
            onCheckedChange = { repo.updateFlags(sendOriginal = it) },
        )
        ToggleRow(
            title = "手机上保留原图",
            subtitle = "会明显占空间（你手机剩余空间不多，默认关）",
            checked = settings.keepOriginal,
            onCheckedChange = { repo.updateFlags(keepOriginal = it) },
        )
        ToggleRow(
            title = "实时接收电脑发来的内容",
            subtitle = "开着：保持连接，有新内容立即接收并逐张显示；关掉省电，回到 App 时同步",
            checked = settings.realtimeSync,
            onCheckedChange = { repo.updateFlags(realtimeSync = it) },
        )
        ToggleRow(
            title = "电脑发来的文字自动进剪贴板",
            subtitle = "收到即可直接粘贴；通知里也能一键复制",
            checked = settings.autoCopyIncoming,
            onCheckedChange = { repo.updateFlags(autoCopyIncoming = it) },
        )

        Spacer(Modifier.height(20.dp))
        Divider(color = MaterialTheme.colorScheme.outlineVariant)
        Spacer(Modifier.height(14.dp))

        Text("数据", fontWeight = FontWeight.SemiBold, fontSize = 15.sp)
        Spacer(Modifier.height(6.dp))
        Surface(
            shape = RoundedCornerShape(12.dp),
            color = MaterialTheme.colorScheme.surfaceVariant,
            modifier = Modifier.fillMaxWidth(),
        ) {
            Column(Modifier.padding(12.dp)) {
                InfoRow("本地条目", "${repo.noteCount()} 条")
                InfoRow("App 图片占用", formatBytes(repo.attachmentsBytes()))
                Text("收到的图片自动存入相册后，App 直接读取同一份文件；相册空间不重复计入 App。移除 App 历史不会删除相册原图。", fontSize = 11.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
                InfoRow("坏数据行", if (repo.storeBadLines > 0) "${repo.storeBadLines} 行（已跳过，未删除）" else "无")
                InfoRow("设备标识", settings.deviceId)
                InfoRow("拉取游标", settings.pullCursor.toString())
            }
        }

        Spacer(Modifier.height(12.dp))
        Text(
            "说明：NOTE1 在局域网直连电脑；NOTE2 经 HTTPS 云服务器转发，会在服务器保留副本。" +
                "服务器接收不等于电脑已收到。删除只写墓碑，原始副本不会被抹掉。",
            fontSize = 11.sp,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        Spacer(Modifier.height(40.dp))
    }
}

@Composable
private fun InfoRow(label: String, value: String, error: Boolean = false) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(vertical = 3.dp),
        verticalAlignment = Alignment.Top,
    ) {
        Text(
            label,
            fontSize = 12.sp,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.width(96.dp),
        )
        Text(
            value,
            fontSize = 12.sp,
            fontFamily = FontFamily.Monospace,
            color = if (error) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurface,
        )
    }
}

@Composable
private fun ToggleRow(
    title: String,
    subtitle: String,
    checked: Boolean,
    onCheckedChange: (Boolean) -> Unit,
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(vertical = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(Modifier.weight(1f)) {
            Text(title, fontSize = 14.sp)
            Text(subtitle, fontSize = 11.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        Switch(checked = checked, onCheckedChange = onCheckedChange)
    }
}
