package com.yuka.notes.ui

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.material.icons.filled.MoreVert
import androidx.compose.material3.Checkbox
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.TextButton
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.AddPhotoAlternate
import androidx.compose.material.icons.filled.Send
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.foundation.Image
import com.yuka.notes.core.TimeFmt
import com.yuka.notes.data.ImageRef
import com.yuka.notes.data.Note
import com.yuka.notes.data.QueueStore
import com.yuka.notes.data.displayTime
import java.io.File
import java.util.Calendar

/**
 * 对话气泡。
 *
 * 视觉上刻意分成两栏：自己发的靠右、电脑发来的靠左 —— 一眼就能看出方向，
 * 不需要读文字判断「这条是谁发的」。
 */
@Composable
fun MessageBubble(
    note: Note, desktopAck: Long, queueItem: QueueStore.Item?, imageFile: (ImageRef) -> com.yuka.notes.data.ImageSource,
    copied: Boolean, onCopy: () -> Unit, onRetry: () -> Unit, onDelete: () -> Unit,
    onPromote: () -> Unit, onChangeCategory: (() -> Unit)? = null,
    onTogglePin: (() -> Unit)? = null, onToggleChecklist: ((Int) -> Unit)? = null,
    onTagClick: ((String) -> Unit)? = null,
    onSaveImage: ((ImageRef) -> Unit)? = null,
    onRemoveImage: ((ImageRef) -> Unit)? = null, relayMode: Boolean = false, onReloadImages: (() -> Unit)? = null,
) {
    val fromMe = !note.isFromDesktop
    val scheme = MaterialTheme.colorScheme
    var menu by remember { mutableStateOf(false) }
    var confirmDelete by remember { mutableStateOf(false) }
    val displayTags = remember(note.id, note.text, note.tags) { note.allDisplayTags }
    Box(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 6.dp),
        contentAlignment = if (fromMe) Alignment.CenterEnd else Alignment.CenterStart) {
        Column(Modifier.widthIn(max = 560.dp).fillMaxWidth(.9f)) {
            Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth()) {
                Text(if (fromMe) "我" else "电脑", fontSize = 11.sp, fontWeight = FontWeight.Medium, color = scheme.onSurfaceVariant)
                Text(" · " + note.displayTime(), fontSize = 11.sp, color = scheme.onSurfaceVariant)
                if (note.pinned) {
                    Spacer(Modifier.width(6.dp))
                    Surface(color = scheme.primaryContainer, shape = RoundedCornerShape(999.dp)) {
                        Text("📌 置顶", fontSize = 10.sp, color = scheme.onPrimaryContainer, modifier = Modifier.padding(horizontal = 7.dp, vertical = 1.dp))
                    }
                }
                if (note.category.isNotEmpty()) {
                    Spacer(Modifier.width(6.dp))
                    Surface(color = scheme.secondaryContainer, shape = RoundedCornerShape(999.dp)) {
                        Text(note.category, fontSize = 10.sp, color = scheme.onSecondaryContainer, modifier = Modifier.padding(horizontal = 7.dp, vertical = 1.dp))
                    }
                }
                Spacer(Modifier.weight(1f))
                if (note.localOnly) Text("🔒 隐私", fontSize = 10.sp, color = scheme.secondary)
            }
            Spacer(Modifier.height(4.dp))
            Surface(
                color = if (fromMe) scheme.primaryContainer else scheme.surface,
                shape = RoundedCornerShape(20.dp),
                border = BorderStroke(if (note.pinned) 1.3.dp else 0.8.dp, if (note.pinned) scheme.primary else scheme.outline),
                modifier = Modifier.fillMaxWidth(),
            ) {
                Column(Modifier.padding(14.dp)) {
                    if (note.isNote) Text("随记", fontSize = 11.sp, color = scheme.primary, fontWeight = FontWeight.Medium, modifier = Modifier.padding(bottom = 5.dp))
                    if (note.text.isNotBlank()) {
                        NoteBodyText(text = note.text, onToggleChecklist = onToggleChecklist)
                    }
                    if (note.hasImages) {
                        if (note.text.isNotBlank()) Spacer(Modifier.height(10.dp))
                        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            note.images.chunked(if (note.images.size > 1) 2 else 1).forEach { row ->
                                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                    row.forEach { ref ->
                                        Box(Modifier.weight(1f)) {
                                            ImageAttachment(imageFile(ref), ref, note.images.indexOf(ref), note.images.size, onReload = onReloadImages,
                                                onSave = onSaveImage?.let { action -> { action(ref) } },
                                                onRemove = if (!fromMe) onRemoveImage?.let { action -> { action(ref) } } else null)
                                        }
                                    }
                                    if (row.size == 1 && note.images.size > 1) Spacer(Modifier.weight(1f))
                                }
                            }
                        }
                    }
                    if (displayTags.isNotEmpty()) {
                        Row(
                            modifier = Modifier.padding(top = 8.dp).horizontalScroll(rememberScrollState()),
                            horizontalArrangement = Arrangement.spacedBy(6.dp),
                        ) {
                            displayTags.forEach { tag ->
                                Surface(
                                    color = scheme.secondaryContainer,
                                    shape = RoundedCornerShape(999.dp),
                                    modifier = if (onTagClick != null) Modifier.clip(RoundedCornerShape(999.dp)).clickable { onTagClick(tag) } else Modifier,
                                ) {
                                    Text("#$tag", fontSize = 11.sp, color = scheme.onSecondaryContainer, modifier = Modifier.padding(horizontal = 8.dp, vertical = 2.dp))
                                }
                            }
                        }
                    }
                }
            }
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                if (fromMe) StatusChip(note, queueItem, relayMode, desktopAck)
                if (note.text.isNotBlank()) TinyAction(if (copied) "已复制" else "复制文字", onCopy)
                if (queueItem?.status == QueueStore.Status.FAILED) TinyAction("重试", onRetry)
                Spacer(Modifier.weight(1f))
                Box {
                    IconButton(onClick = { menu = true }, modifier = Modifier.size(48.dp)) {
                        Icon(Icons.Filled.MoreVert, "这条消息的更多操作", tint = scheme.onSurfaceVariant, modifier = Modifier.size(19.dp))
                    }
                    DropdownMenu(expanded = menu, onDismissRequest = { menu = false }) {
                        if (onTogglePin != null) DropdownMenuItem(
                            text = { Text(if (note.pinned) "取消置顶" else "📌 置顶") },
                            onClick = { menu = false; onTogglePin() },
                        )
                        if (onChangeCategory != null) DropdownMenuItem(text = { Text("修改分类") }, onClick = { menu = false; onChangeCategory() })
                        if (fromMe && !note.isNote && note.seq == 0L) DropdownMenuItem(text = { Text("转为随记") }, onClick = { menu = false; onPromote() })
                        DropdownMenuItem(text = { Text("删除整条消息", color = scheme.error) }, onClick = { menu = false; confirmDelete = true })
                    }
                }
            }
        }
    }
    if (confirmDelete) AlertDialog(onDismissRequest = { confirmDelete = false },
        title = { Text("删除整条消息？") }, text = { Text(if (note.hasImages) "将移除这条消息及其 App 内附件；已保存到系统相册的图片保留。只移除一张，请使用图片菜单。" else "这条消息将从当前历史中移除。") },
        confirmButton = { TextButton(onClick = { confirmDelete = false; onDelete() }) { Text("删除整条") } },
        dismissButton = { TextButton(onClick = { confirmDelete = false }) { Text("取消") } })
}

@Composable
private fun StatusChip(note: Note, item: QueueStore.Item?, relayMode: Boolean, desktopAck: Long) {
    val scheme = MaterialTheme.colorScheme
    val sentLabel = when {
        !relayMode -> "电脑已接收"
        note.seq > 0 && note.seq <= desktopAck -> "电脑已确认"
        else -> "中转已接收"
    }
    val (label, color) = when {
        relayMode && note.localOnly && item != null -> "等待隐私直连" to scheme.onSurfaceVariant
        item == null -> if (note.seq > 0) sentLabel to scheme.primary else "待发送" to scheme.onSurfaceVariant
        item.status == QueueStore.Status.SENT -> sentLabel to scheme.primary
        item.status == QueueStore.Status.FAILED -> "发送失败" to scheme.error
        item.status == QueueStore.Status.SENDING -> "发送中…" to scheme.onSurfaceVariant
        else -> "排队中" to scheme.onSurfaceVariant
    }
    Text(text = label, fontSize = 11.sp, color = color)
}

@Composable
private fun TinyAction(label: String, onClick: () -> Unit) {
    androidx.compose.material3.TextButton(
        onClick = onClick,
        contentPadding = androidx.compose.foundation.layout.PaddingValues(horizontal = 6.dp, vertical = 0.dp),
    ) {
        Text(label, fontSize = 11.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

@Composable
fun AttachmentPreview(file: File, ref: ImageRef, maxSide: Int = 900) {
    val image = rememberLocalImage(file, maxSide)
    if (image != null) {
        Image(
            bitmap = image,
            contentDescription = ref.name,
            contentScale = ContentScale.Fit,
            modifier = Modifier
                .fillMaxWidth(0.72f)
                .clip(RoundedCornerShape(10.dp)),
        )
    } else {
        Box(
            modifier = Modifier
                .fillMaxWidth(0.72f)
                .height(120.dp)
                .clip(RoundedCornerShape(10.dp))
                .background(MaterialTheme.colorScheme.surfaceVariant),
            contentAlignment = Alignment.Center,
        ) {
            Text(if (file.isFile) "图片无法解码，请从电脑重新发送" else "图片尚未下载，联网后会自动重试", fontSize = 12.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
    }
}

/** 输入区：对话式，粘上就能发。 */
@Composable
fun Composer(
    text: String,
    onTextChange: (String) -> Unit,
    asNote: Boolean,
    onAsNoteChange: (Boolean) -> Unit,
    selectedCategory: String = "",
    onPickCategory: () -> Unit = {},
    pendingImages: Int,
    onPickImages: () -> Unit,
    onSend: () -> Unit,
    paired: Boolean,
    submitting: Boolean = false,
    selectedImages: List<android.net.Uri> = emptyList(),
    onRemoveSelectedImage: (android.net.Uri) -> Unit = {},
    modifier: Modifier = Modifier,
) {
    val scheme = MaterialTheme.colorScheme
    Surface(color = scheme.surface, tonalElevation = 3.dp, modifier = modifier) {
        Column(modifier = Modifier.padding(horizontal = 14.dp, vertical = 10.dp)) {
            if (selectedImages.isNotEmpty()) PickedImageStrip(selectedImages, onRemoveSelectedImage)
            Row(verticalAlignment = Alignment.Bottom) {
                OutlinedTextField(
                    value = text,
                    onValueChange = onTextChange,
                    modifier = Modifier.weight(1f),
                    placeholder = {
                        Text(
                            if (asNote) "记下此刻的想法…" else if (paired) "粘贴文字，或添加图片…" else "先记下来，连接后再发送…",
                            fontSize = 14.sp,
                        )
                    },
                    maxLines = 6,
                    shape = RoundedCornerShape(14.dp),
                )
                Spacer(Modifier.width(6.dp))
                IconButton(onClick = onPickImages) {
                    Icon(Icons.Filled.AddPhotoAlternate, contentDescription = "添加图片")
                }
                androidx.compose.material3.FilledIconButton(
                    onClick = onSend,
                    enabled = !submitting && (text.isNotBlank() || pendingImages > 0),
                ) {
                    Icon(
                        Icons.Filled.Send,
                        contentDescription = "发送",
                        tint = if (text.isNotBlank() || pendingImages > 0) scheme.onPrimary else scheme.onSurfaceVariant,
                    )
                }
            }
            Row(verticalAlignment = Alignment.CenterVertically) {
                ModeToggle(asNote = asNote, onChange = onAsNoteChange)
                Spacer(Modifier.width(4.dp))
                androidx.compose.material3.TextButton(
                    onClick = onPickCategory,
                    contentPadding = androidx.compose.foundation.layout.PaddingValues(horizontal = 8.dp, vertical = 0.dp),
                ) {
                    Text(
                        text = if (selectedCategory.isNotEmpty()) "分类：$selectedCategory ▾" else "分类：未分类 ▾",
                        fontSize = 12.sp,
                        color = if (selectedCategory.isNotEmpty()) scheme.primary else scheme.onSurfaceVariant,
                    )
                }
                if (pendingImages > 0) {
                    Spacer(Modifier.width(6.dp))
                    Text("已选 $pendingImages 张图", fontSize = 11.sp, color = scheme.primary)
                }
                Spacer(Modifier.weight(1f))
                Text(
                    text = if (asNote) "保存并同步" else "传给电脑",
                    fontSize = 11.sp,
                    color = scheme.onSurfaceVariant,
                )
            }
        }
    }
}

/**
 * 速传 / 随记 二选一。
 *
 * 之前用一个按钮显示「当前模式」当动作标签（写着"作为速传发送"），语义含糊：
 * 到底是「现在是速传」还是「点了变速传」？改成两个并排的选项、选中项高亮，
 * 一眼就能看出现在在哪一档。
 */
@Composable
private fun ModeToggle(asNote: Boolean, onChange: (Boolean) -> Unit) {
    Row(verticalAlignment = Alignment.CenterVertically) {
        ModeChip("速传", selected = !asNote) { onChange(false) }
        Spacer(Modifier.width(2.dp))
        ModeChip("随记", selected = asNote) { onChange(true) }
    }
}

@Composable
private fun ModeChip(label: String, selected: Boolean, onClick: () -> Unit) {
    androidx.compose.material3.TextButton(
        onClick = onClick,
        contentPadding = androidx.compose.foundation.layout.PaddingValues(horizontal = 8.dp, vertical = 0.dp),
        colors = androidx.compose.material3.ButtonDefaults.textButtonColors(
            contentColor = if (selected) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurfaceVariant,
        ),
    ) {
        Text(
            text = if (selected) "● $label" else "○ $label",
            fontSize = 12.sp,
            fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal,
        )
    }
}

/** 复制到系统剪贴板，返回是否成功。 */
fun copyToClipboard(context: Context, text: String): Boolean = try {
    val cm = context.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
    cm.setPrimaryClip(ClipData.newPlainText("NoteDrop", text))
    true
} catch (e: Exception) {
    false
}

/** 顶部状态条文案：把「连不连得上」讲清楚，避免用户对着一个不动的界面猜。 */
fun connectionLabel(online: Boolean, paired: Boolean, pendingCount: Int): String = when {
    !paired -> "未配对"
    !online && pendingCount > 0 -> "电脑端离线 · $pendingCount 条排队"
    !online -> "电脑端离线"
    pendingCount > 0 -> "发送中 · $pendingCount 条"
    else -> "已连接"
}

/** 供界面复用的「当前时间」文案（避免多处各写一遍格式）。 */
fun nowLabel(): String = TimeFmt.fullTime(System.currentTimeMillis())

private val TODO_LINE_RE = Regex("^(\\s*)[-*]\\s+\\[([ xX])\\]\\s+(.*)$")

/** 正文渲染：普通文本支持长按自由复制，含 `- [ ]` 待办行时支持直接勾选。 */
@Composable
fun NoteBodyText(text: String, onToggleChecklist: ((Int) -> Unit)?) {
    val scheme = MaterialTheme.colorScheme
    val lines = remember(text) { text.replace("\r\n", "\n").split("\n") }
    val hasTodo = remember(lines) { lines.any { TODO_LINE_RE.matches(it) } }
    if (!hasTodo) {
        androidx.compose.foundation.text.selection.SelectionContainer {
            Text(text, style = MaterialTheme.typography.bodyMedium, color = scheme.onSurface)
        }
        return
    }
    Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
        lines.forEachIndexed { idx, line ->
            val m = TODO_LINE_RE.matchEntire(line)
            if (m == null) {
                if (line.isNotEmpty()) {
                    Text(line, style = MaterialTheme.typography.bodyMedium, color = scheme.onSurface)
                }
            } else {
                val checked = m.groupValues[2] != " "
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(10.dp))
                        .clickable(enabled = onToggleChecklist != null) { onToggleChecklist?.invoke(idx) }
                        .padding(vertical = 2.dp),
                ) {
                    Checkbox(
                        checked = checked,
                        onCheckedChange = if (onToggleChecklist != null) { { onToggleChecklist(idx) } } else null,
                        modifier = Modifier.size(28.dp),
                    )
                    Spacer(Modifier.width(6.dp))
                    Text(
                        text = m.groupValues[3],
                        style = MaterialTheme.typography.bodyMedium,
                        color = if (checked) scheme.onSurfaceVariant else scheme.onSurface,
                        textDecoration = if (checked) TextDecoration.LineThrough else TextDecoration.None,
                    )
                }
            }
        }
    }
}

/** 12 周樱花粉记录热力图卡片（随记页顶部展示，可一键折叠）。 */
@Composable
fun SakuraHeatmapCard(notes: List<Note>, modifier: Modifier = Modifier) {
    val scheme = MaterialTheme.colorScheme
    var expanded by remember { mutableStateOf(true) }
    val summary = remember(notes) {
        val cal = Calendar.getInstance().apply {
            set(Calendar.HOUR_OF_DAY, 0)
            set(Calendar.MINUTE, 0)
            set(Calendar.SECOND, 0)
            set(Calendar.MILLISECOND, 0)
        }
        val todayStart = cal.timeInMillis
        val counts = HashMap<Long, Int>()
        var todayCount = 0
        for (n in notes) {
            if (n.isDeleted) continue
            if (n.createdAt >= todayStart) todayCount++
            val c = Calendar.getInstance().apply {
                timeInMillis = n.createdAt
                set(Calendar.HOUR_OF_DAY, 0)
                set(Calendar.MINUTE, 0)
                set(Calendar.SECOND, 0)
                set(Calendar.MILLISECOND, 0)
            }
            val dayKey = c.timeInMillis
            counts[dayKey] = (counts[dayKey] ?: 0) + 1
        }
        val cells = IntArray(84)
        var max = 1
        for (i in 0 until 84) {
            val d = Calendar.getInstance().apply {
                timeInMillis = todayStart
                add(Calendar.DAY_OF_YEAR, -(83 - i))
            }
            val v = counts[d.timeInMillis] ?: 0
            cells[i] = v
            if (v > max) max = v
        }
        Triple(todayCount, max, cells)
    }
    val (todayCount, maxCount, cells) = summary
    Surface(
        color = scheme.surface,
        shape = RoundedCornerShape(20.dp),
        border = BorderStroke(0.8.dp, scheme.outline),
        modifier = modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 6.dp),
    ) {
        Column(Modifier.padding(horizontal = 14.dp, vertical = 10.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth()) {
                Text("近 12 周随记", fontSize = 13.sp, fontWeight = FontWeight.SemiBold, color = scheme.onSurface)
                Spacer(Modifier.width(8.dp))
                Surface(color = scheme.primaryContainer, shape = RoundedCornerShape(999.dp)) {
                    Text(
                        "今日 $todayCount · 共 ${notes.size}",
                        fontSize = 11.sp,
                        color = scheme.onPrimaryContainer,
                        modifier = Modifier.padding(horizontal = 8.dp, vertical = 2.dp),
                    )
                }
                Spacer(Modifier.weight(1f))
                Text(
                    if (expanded) "收起" else "展开",
                    fontSize = 11.sp,
                    color = scheme.primary,
                    modifier = Modifier.clip(RoundedCornerShape(8.dp)).clickable { expanded = !expanded }.padding(horizontal = 6.dp, vertical = 2.dp),
                )
            }
            if (expanded) {
                Spacer(Modifier.height(10.dp))
                Row(
                    modifier = Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()),
                    horizontalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    for (col in 0 until 12) {
                        Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                            for (row in 0 until 7) {
                                val count = cells[col * 7 + row]
                                val alpha = when {
                                    count <= 0 -> 0f
                                    count.toFloat() / maxCount >= 0.75f -> 1f
                                    count.toFloat() / maxCount >= 0.50f -> 0.75f
                                    count.toFloat() / maxCount >= 0.25f -> 0.50f
                                    else -> 0.28f
                                }
                                val cellColor = if (alpha == 0f) scheme.surfaceVariant else scheme.primary.copy(alpha = alpha)
                                Box(
                                    Modifier
                                        .size(12.dp)
                                        .clip(RoundedCornerShape(3.5.dp))
                                        .background(cellColor),
                                )
                            }
                        }
                    }
                }
            }
        }
    }
}

/** 横向 #标签 胶囊筛选条（有标签时自动显示）。 */
@Composable
fun TagFilterBar(
    notes: List<Note>,
    selectedTag: String?,
    onSelectTag: (String?) -> Unit,
    modifier: Modifier = Modifier,
) {
    val tags = remember(notes) {
        val counts = LinkedHashMap<String, Pair<String, Int>>()
        for (n in notes) {
            if (n.isDeleted) continue
            for (t in n.allDisplayTags) {
                val key = t.lowercase()
                val cur = counts[key]
                counts[key] = if (cur == null) (t to 1) else (cur.first to (cur.second + 1))
            }
        }
        counts.values.sortedWith(compareByDescending<Pair<String, Int>> { it.second }.thenBy { it.first }).take(24)
    }
    if (tags.isEmpty()) return
    val scheme = MaterialTheme.colorScheme
    Row(
        modifier = modifier
            .fillMaxWidth()
            .horizontalScroll(rememberScrollState())
            .padding(horizontal = 16.dp, vertical = 4.dp),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Surface(
            color = if (selectedTag == null) scheme.secondaryContainer else scheme.surface,
            shape = RoundedCornerShape(999.dp),
            border = BorderStroke(0.8.dp, if (selectedTag == null) scheme.secondary else scheme.outline),
            modifier = Modifier.clip(RoundedCornerShape(999.dp)).clickable { onSelectTag(null) },
        ) {
            Text(
                "#全部",
                fontSize = 12.sp,
                color = if (selectedTag == null) scheme.onSecondaryContainer else scheme.onSurfaceVariant,
                modifier = Modifier.padding(horizontal = 10.dp, vertical = 4.dp),
            )
        }
        tags.forEach { (name, count) ->
            val active = selectedTag != null && selectedTag.equals(name, ignoreCase = true)
            Surface(
                color = if (active) scheme.secondaryContainer else scheme.surface,
                shape = RoundedCornerShape(999.dp),
                border = BorderStroke(0.8.dp, if (active) scheme.secondary else scheme.outline),
                modifier = Modifier.clip(RoundedCornerShape(999.dp)).clickable { onSelectTag(if (active) null else name) },
            ) {
                Text(
                    "#$name $count",
                    fontSize = 12.sp,
                    color = if (active) scheme.onSecondaryContainer else scheme.onSurfaceVariant,
                    modifier = Modifier.padding(horizontal = 10.dp, vertical = 4.dp),
                )
            }
        }
    }
}
