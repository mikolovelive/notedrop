package com.yuka.notes.ui

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.Delete
import androidx.compose.material.icons.filled.Edit
import androidx.compose.material.icons.filled.KeyboardArrowDown
import androidx.compose.material.icons.filled.KeyboardArrowUp
import androidx.compose.material.icons.filled.Tune
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.yuka.notes.data.CategoryStore

/** 顶部分类筛选条：全部 / 未分类 / 自定义分类列表 + 管理入口。 */
@Composable
fun CategoryBar(
    categories: List<String>,
    selected: String?,
    onSelect: (String?) -> Unit,
    onManage: () -> Unit,
    modifier: Modifier = Modifier,
) {
    LazyRow(
        modifier = modifier.fillMaxWidth(),
        contentPadding = PaddingValues(horizontal = 16.dp, vertical = 4.dp),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        item(key = "__all__") {
            FilterChip(
                selected = selected == null,
                onClick = { onSelect(null) },
                label = { Text("全部", fontSize = 12.sp) },
            )
        }
        item(key = "__uncat__") {
            FilterChip(
                selected = selected == "",
                onClick = { onSelect("") },
                label = { Text("未分类", fontSize = 12.sp) },
            )
        }
        items(categories, key = { it }) { name ->
            FilterChip(
                selected = selected == name,
                onClick = { onSelect(name) },
                label = { Text(name, fontSize = 12.sp) },
            )
        }
        item(key = "__manage__") {
            AssistChip(
                onClick = onManage,
                label = { Text("管理", fontSize = 12.sp) },
                leadingIcon = { Icon(Icons.Filled.Tune, null, Modifier.size(16.dp)) },
            )
        }
    }
}

/** 单选分类弹窗：用于发送前选分类或给已有消息改分类（支持即时新建）。 */
@Composable
fun CategoryPickerDialog(
    title: String,
    categories: List<String>,
    current: String,
    onDismiss: () -> Unit,
    onSelect: (String) -> Unit,
    onQuickAdd: (String) -> Unit,
) {
    var adding by remember { mutableStateOf(false) }
    var draft by remember { mutableStateOf("") }
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(title) },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState())) {
                CategoryOptionRow("未分类", selected = current.isEmpty()) { onSelect("") }
                categories.forEach { name ->
                    CategoryOptionRow(name, selected = current == name) { onSelect(name) }
                }
                Spacer(Modifier.height(8.dp))
                if (adding) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        OutlinedTextField(
                            value = draft,
                            onValueChange = { draft = it.take(CategoryStore.MAX_LENGTH) },
                            placeholder = { Text("新分类名称", fontSize = 13.sp) },
                            singleLine = true,
                            modifier = Modifier.weight(1f),
                        )
                        Spacer(Modifier.width(6.dp))
                        TextButton(onClick = {
                            val clean = CategoryStore.normalizeName(draft)
                            if (clean.isNotEmpty()) {
                                onQuickAdd(clean)
                                onSelect(clean)
                            }
                        }) { Text("确定") }
                    }
                } else {
                    TextButton(onClick = { adding = true }) {
                        Icon(Icons.Filled.Add, null, Modifier.size(16.dp))
                        Spacer(Modifier.width(4.dp))
                        Text("新建分类")
                    }
                }
            }
        },
        confirmButton = { TextButton(onClick = onDismiss) { Text("关闭") } },
    )
}

@Composable
private fun CategoryOptionRow(label: String, selected: Boolean, onClick: () -> Unit) {
    Row(
        Modifier
            .fillMaxWidth()
            .clickable(onClick = onClick)
            .padding(vertical = 8.dp, horizontal = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        RadioButton(selected = selected, onClick = onClick)
        Spacer(Modifier.width(8.dp))
        Text(
            text = label,
            fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal,
            color = if (selected) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurface,
        )
    }
}

/** 分类管理弹窗：支持当前模式的分类新建、重命名、排序、删除（不删消息）。 */
@Composable
fun CategoryManagerDialog(
    relayMode: Boolean,
    categories: List<String>,
    onDismiss: () -> Unit,
    onAdd: (String) -> Unit,
    onRename: (String, String) -> Unit,
    onDelete: (String) -> Unit,
    onReorder: (List<String>) -> Unit,
) {
    var newName by remember { mutableStateOf("") }
    var renaming by remember { mutableStateOf<String?>(null) }
    var renameText by remember { mutableStateOf("") }
    var deleting by remember { mutableStateOf<String?>(null) }

    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(if (relayMode) "管理通用分类" else "管理隐私分类") },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState())) {
                Text(
                    text = if (relayMode) "通用分类仅用于通用中转模式，与隐私分类相互独立。" else "隐私分类仅在局域网/直连同步，绝不上传公网中转。",
                    fontSize = 12.sp,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.padding(bottom = 10.dp),
                )
                Row(verticalAlignment = Alignment.CenterVertically) {
                    OutlinedTextField(
                        value = newName,
                        onValueChange = { newName = it.take(CategoryStore.MAX_LENGTH) },
                        placeholder = { Text("输入新分类名", fontSize = 13.sp) },
                        singleLine = true,
                        shape = RoundedCornerShape(12.dp),
                        modifier = Modifier.weight(1f),
                    )
                    Spacer(Modifier.width(6.dp))
                    FilledTonalButton(
                        onClick = {
                            val clean = CategoryStore.normalizeName(newName)
                            if (clean.isNotEmpty()) {
                                onAdd(clean)
                                newName = ""
                            }
                        },
                        enabled = CategoryStore.normalizeName(newName).isNotEmpty(),
                    ) { Text("添加") }
                }
                Spacer(Modifier.height(10.dp))
                if (categories.isEmpty()) {
                    Text("当前模式暂无自定义分类，所有内容均在「未分类」。", fontSize = 12.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
                } else {
                    categories.forEachIndexed { index, name ->
                        Row(
                            Modifier.fillMaxWidth().padding(vertical = 2.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Text(name, Modifier.weight(1f), fontSize = 14.sp)
                            IconButton(
                                onClick = {
                                    val copy = categories.toMutableList()
                                    copy[index] = copy[index - 1].also { copy[index - 1] = copy[index] }
                                    onReorder(copy)
                                },
                                enabled = index > 0,
                                modifier = Modifier.size(34.dp),
                            ) { Icon(Icons.Filled.KeyboardArrowUp, "上移", Modifier.size(18.dp)) }
                            IconButton(
                                onClick = {
                                    val copy = categories.toMutableList()
                                    copy[index] = copy[index + 1].also { copy[index + 1] = copy[index] }
                                    onReorder(copy)
                                },
                                enabled = index < categories.lastIndex,
                                modifier = Modifier.size(34.dp),
                            ) { Icon(Icons.Filled.KeyboardArrowDown, "下移", Modifier.size(18.dp)) }
                            IconButton(
                                onClick = { renaming = name; renameText = name },
                                modifier = Modifier.size(34.dp),
                            ) { Icon(Icons.Filled.Edit, "重命名", Modifier.size(17.dp)) }
                            IconButton(
                                onClick = { deleting = name },
                                modifier = Modifier.size(34.dp),
                            ) { Icon(Icons.Filled.Delete, "删除", tint = MaterialTheme.colorScheme.error, modifier = Modifier.size(17.dp)) }
                        }
                    }
                }
            }
        },
        confirmButton = { TextButton(onClick = onDismiss) { Text("完成") } },
    )

    renaming?.let { oldName ->
        AlertDialog(
            onDismissRequest = { renaming = null },
            title = { Text("重命名分类") },
            text = {
                OutlinedTextField(
                    value = renameText,
                    onValueChange = { renameText = it.take(CategoryStore.MAX_LENGTH) },
                    singleLine = true,
                    label = { Text("新名称") },
                )
            },
            confirmButton = {
                TextButton(onClick = {
                    val clean = CategoryStore.normalizeName(renameText)
                    if (clean.isNotEmpty() && clean != oldName) onRename(oldName, clean)
                    renaming = null
                }) { Text("保存") }
            },
            dismissButton = { TextButton(onClick = { renaming = null }) { Text("取消") } },
        )
    }

    deleting?.let { target ->
        AlertDialog(
            onDismissRequest = { deleting = null },
            title = { Text("删除分类「$target」？") },
            text = { Text("删除后，该分类下的已有记录会自动归回「未分类」，不会删除任何消息或图片。") },
            confirmButton = {
                TextButton(onClick = {
                    onDelete(target)
                    deleting = null
                }) { Text("确认删除", color = MaterialTheme.colorScheme.error) }
            },
            dismissButton = { TextButton(onClick = { deleting = null }) { Text("取消") } },
        )
    }
}
