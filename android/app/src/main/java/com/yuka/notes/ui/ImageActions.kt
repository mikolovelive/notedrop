package com.yuka.notes.ui

import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectTransformGestures
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.MoreVert
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import com.yuka.notes.data.ImageRef
import com.yuka.notes.data.ImageSource
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.ui.draw.alpha

@Composable
fun ImageAttachment(source: ImageSource, ref: ImageRef, index: Int, count: Int,
    onSave: (() -> Unit)?, onRemove: (() -> Unit)?, onReload: (() -> Unit)? = null) {
    var viewing by remember(ref.name) { mutableStateOf(false) }
    var menu by remember(ref.name) { mutableStateOf(false) }
    var confirming by remember(ref.name) { mutableStateOf(false) }
    val loaded = rememberImageState(source, 900)
    val image = loaded.image
    val imageAlpha by animateFloatAsState(if (image != null) 1f else 0f, tween(180), label = "imageArrival")
    Box(Modifier.fillMaxWidth().height(if (count > 1) 160.dp else 238.dp)
        .clip(RoundedCornerShape(14.dp)).background(MaterialTheme.colorScheme.surfaceVariant)
        .clickable { viewing = true }) {
        if (image != null) Image(image, ref.name, Modifier.fillMaxSize().alpha(imageAlpha), contentScale = ContentScale.Fit)
        else Column(Modifier.align(Alignment.Center), horizontalAlignment = Alignment.CenterHorizontally) {
            if (loaded.loading || source.pending) CircularProgressIndicator(Modifier.size(24.dp), strokeWidth = 2.dp)
            Text(if (source.pending) "正在接收图片" else if (loaded.loading) "正在加载" else "图片暂不可用", fontSize = 12.sp)
            if (!loaded.loading && !source.pending && onReload != null) TextButton(onClick = onReload) { Text("重新下载") }
        }
        Surface(Modifier.align(Alignment.BottomStart).padding(6.dp), color = Color.Black.copy(alpha = .6f), shape = RoundedCornerShape(8.dp)) {
            Text("${index + 1} / $count", Modifier.padding(horizontal = 7.dp, vertical = 3.dp), color = Color.White, fontSize = 11.sp)
        }
        Box(Modifier.align(Alignment.TopEnd)) {
            Surface(color = Color.Black.copy(alpha = .5f), shape = RoundedCornerShape(bottomStart = 14.dp)) {
                IconButton(onClick = { menu = true }) { Icon(Icons.Filled.MoreVert, "图片 ${index + 1} 的操作", tint = Color.White) }
            }
            DropdownMenu(expanded = menu, onDismissRequest = { menu = false }) {
                DropdownMenuItem(text = { Text("查看大图") }, onClick = { menu = false; viewing = true })
                if (onSave != null) DropdownMenuItem(text = { Text(if (source.uri != null) "已存相册 · 检查保存" else "保存到相册") }, onClick = { menu = false; onSave() })
                if (onRemove != null) DropdownMenuItem(text = { Text("删除这张图片", color = MaterialTheme.colorScheme.error) }, onClick = { menu = false; confirming = true })
            }
        }
    }
    if (viewing) Dialog(onDismissRequest = { viewing = false }, properties = DialogProperties(usePlatformDefaultWidth = false)) {
        var zoom by remember { mutableStateOf(1f) }
        var offset by remember { mutableStateOf(Offset.Zero) }
        val largeState = rememberImageState(source, 2048)
        val large = largeState.image
        Column(Modifier.fillMaxSize().background(Color(0xff10141c)).statusBarsPadding().navigationBarsPadding()) {
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                IconButton(onClick = { viewing = false }) { Icon(Icons.Filled.Close, "关闭大图", tint = Color.White) }
                Text("图片 ${index + 1} / $count", color = Color.White, modifier = Modifier.weight(1f))
                if (onSave != null) TextButton(onClick = onSave) { Text("保存", color = Color.White) }
                if (onRemove != null) TextButton(onClick = { confirming = true }) { Text("删除", color = Color(0xffffb4ab)) }
            }
            Box(Modifier.weight(1f).fillMaxWidth().clipToBounds().pointerInput(ref.name) {
                detectTransformGestures { _, pan, scale, _ ->
                    zoom = (zoom * scale).coerceIn(1f, 5f)
                    offset = if (zoom == 1f) Offset.Zero else Offset(
                        (offset.x + pan.x).coerceIn(-size.width * zoom / 2, size.width * zoom / 2),
                        (offset.y + pan.y).coerceIn(-size.height * zoom / 2, size.height * zoom / 2))
                }
            }, contentAlignment = Alignment.Center) {
                if (large != null) Image(large, ref.name, Modifier.fillMaxSize().graphicsLayer {
                    scaleX = zoom; scaleY = zoom; translationX = offset.x; translationY = offset.y
                }, contentScale = ContentScale.Fit)
                else Column(horizontalAlignment = Alignment.CenterHorizontally) {
                    if (largeState.loading) CircularProgressIndicator()
                    Text(if (largeState.loading) "正在加载原图…" else "相册原图已移除或尚未下载", color = Color.White)
                    if (!largeState.loading && onReload != null) TextButton(onClick = onReload) { Text("重新下载") }
                }
            }
            Text("双指缩放 · 拖动查看", color = Color(0xffb2bdcf), modifier = Modifier.align(Alignment.CenterHorizontally).padding(16.dp), fontSize = 12.sp)
        }
    }
    if (confirming) AlertDialog(onDismissRequest = { confirming = false },
        title = { Text("删除这一张图片？") }, text = { Text("仅从 App 历史中移除这张图片，已存相册的图片和电脑原件保留。操作后可以撤销。") },
        confirmButton = { TextButton(onClick = { confirming = false; viewing = false; onRemove?.invoke() }) { Text("删除这张") } },
        dismissButton = { TextButton(onClick = { confirming = false }) { Text("取消") } })
}
