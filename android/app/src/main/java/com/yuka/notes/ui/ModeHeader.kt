package com.yuka.notes.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Cloud
import androidx.compose.material.icons.filled.Lock
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.yuka.notes.data.NoteRepository

@Composable fun ModeHeader(repo: NoteRepository) {
    val relay = repo.pairingRevision.let { repo.settings.relayMode }
    val presets = repo.pairingPresets
    var choosing by remember { mutableStateOf(false) }
    val accent = if (relay) MaterialTheme.colorScheme.tertiary else MaterialTheme.colorScheme.secondary
    Column(Modifier.fillMaxWidth().padding(start = 20.dp, end = 16.dp, top = 16.dp, bottom = 4.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Icon(if (relay) Icons.Filled.Cloud else Icons.Filled.Lock, null, tint = accent, modifier = Modifier.size(23.dp))
            Spacer(Modifier.width(9.dp))
            Text(if (relay) "通用空间" else "隐私空间", fontSize = 22.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.weight(1f))
            IconButton(onClick = { repo.retryReceivedImages() }, enabled = !repo.syncing && !repo.receivingImages) {
                if (repo.syncing || repo.receivingImages) CircularProgressIndicator(Modifier.size(20.dp), strokeWidth = 2.dp)
                else Icon(Icons.Filled.Refresh, "立即刷新", tint = accent)
            }
            TextButton(onClick = { choosing = true }) { Text("切换模式") }
        }
        Row(verticalAlignment = Alignment.CenterVertically) {
            Box(Modifier.size(7.dp).clip(CircleShape).background(if (repo.online) MaterialTheme.colorScheme.tertiary else MaterialTheme.colorScheme.outline))
            Spacer(Modifier.width(7.dp))
            val status = when {
                repo.receivingImages -> "正在接收图片 · 完成一张显示一张"
                repo.syncing -> "正在同步…"
                !repo.settings.isPaired -> "尚未配对 · 设置中添加连接"
                !repo.online -> "等待连接 · 内容先保存在手机"
                relay -> "中转已连接 · 内容通过云端传输"
                else -> "电脑已连接 · 内容仅通过直连传输"
            }
            Text(status, fontSize = 11.sp, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.weight(1f))
        }
        AnimatedVisibility(repo.syncing || repo.receivingImages) { LinearProgressIndicator(Modifier.fillMaxWidth().padding(top = 6.dp).height(2.dp)) }
        if (repo.pending.isNotEmpty()) Row(verticalAlignment = Alignment.CenterVertically) {
            Text("${repo.pending.size} 条待发送 · 留在当前模式", fontSize = 11.sp, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.weight(1f))
            TextButton(onClick = { repo.retryAll() }) { Text("重试") }
        }
    }
    if (choosing) AlertDialog(onDismissRequest = { choosing = false }, title = { Text("选择传输空间") },
        text = { Column(Modifier.heightIn(max = 440.dp).verticalScroll(rememberScrollState())) {
            Text("两种空间分别保留历史、草稿和待发内容。", fontSize = 13.sp)
            if (presets.isEmpty()) Text("尚未保存连接，请在设置中添加配对预设。", Modifier.padding(top = 16.dp))
            listOf(false, true).forEach { mode ->
                Text(if (mode) "通用 · 云端中转" else "隐私 · Tailscale / 局域网", fontWeight = FontWeight.SemiBold, modifier = Modifier.padding(top = 16.dp, bottom = 4.dp))
                val choices = presets.filter { it.relayMode == mode }
                if (choices.isEmpty()) Text("尚未添加，请到设置配对", color = MaterialTheme.colorScheme.onSurfaceVariant, fontSize = 12.sp)
                choices.forEach { preset ->
                    TextButton(onClick = { choosing = false; repo.switchPairingPreset(preset.id) }, modifier = Modifier.fillMaxWidth(), enabled = preset.id != repo.settings.activePresetId) {
                        Text(preset.name + if (preset.id == repo.settings.activePresetId) " · 当前" else "", modifier = Modifier.fillMaxWidth())
                    }
                }
            }
        } }, confirmButton = { TextButton(onClick = { choosing = false }) { Text("完成") } })
}
