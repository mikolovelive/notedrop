package com.yuka.notes.ui

import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.ChatBubbleOutline
import androidx.compose.material.icons.filled.Search
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material.icons.automirrored.filled.StickyNote2
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.yuka.notes.data.*
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

@Composable fun NoteAppRoot(repo: NoteRepository, shortcut: String?, consumeShortcut: () -> Unit) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val snackbar = remember { SnackbarHostState() }
    var tab by rememberSaveable { mutableStateOf(0) }
    val relayMode = repo.pairingRevision.let { repo.settings.relayMode }
    // Drafts belong to a mode, so switching to general never exposes an unfinished private draft.
    var privateText by rememberSaveable { mutableStateOf("") }
    var generalText by rememberSaveable { mutableStateOf("") }
    var privateImages by rememberSaveable { mutableStateOf(listOf<String>()) }
    var generalImages by rememberSaveable { mutableStateOf(listOf<String>()) }
    var privateNote by rememberSaveable { mutableStateOf(false) }
    var generalNote by rememberSaveable { mutableStateOf(false) }
    var privateCategory by rememberSaveable { mutableStateOf("") }
    var generalCategory by rememberSaveable { mutableStateOf("") }
    var chatFilter by rememberSaveable(relayMode) { mutableStateOf<String?>(null) }
    var noteFilter by rememberSaveable(relayMode) { mutableStateOf<String?>(null) }
    var noteTagFilter by rememberSaveable(relayMode) { mutableStateOf<String?>(null) }
    var showManageCategories by remember { mutableStateOf(false) }
    var showComposeCategoryPicker by remember { mutableStateOf(false) }
    var editingCategoryNote by remember { mutableStateOf<Note?>(null) }
    var pickerMode by rememberSaveable { mutableStateOf(false) }
    var submitting by remember { mutableStateOf(false) }
    var query by rememberSaveable(relayMode) { mutableStateOf("") }
    val text = if (relayMode) generalText else privateText
    val selected = if (relayMode) generalImages else privateImages
    LaunchedEffect(shortcut) {
        if (shortcut != null) {
            tab = 0
            if (relayMode) generalNote = shortcut == "note" else privateNote = shortcut == "note"
            consumeShortcut()
        }
    }
    val asNote = if (relayMode) generalNote else privateNote
    val composeCategory = if (relayMode) generalCategory else privateCategory
    val setComposeCategory: (String) -> Unit = { v -> if (relayMode) generalCategory = v else privateCategory = v }
    val picker = rememberLauncherForActivityResult(ActivityResultContracts.PickMultipleVisualMedia(9)) { uris ->
        if (pickerMode) generalImages = (generalImages + uris.map { it.toString() }).distinct().take(9)
        else privateImages = (privateImages + uris.map { it.toString() }).distinct().take(9)
    }
    LaunchedEffect(repo.categories) {
        if (chatFilter != null && chatFilter!!.isNotEmpty() && chatFilter !in repo.categories) chatFilter = null
        if (noteFilter != null && noteFilter!!.isNotEmpty() && noteFilter !in repo.categories) noteFilter = null
        if (composeCategory.isNotEmpty() && composeCategory !in repo.categories) setComposeCategory("")
    }
    LaunchedEffect(repo.lastError) { if (repo.lastError.isNotBlank()) snackbar.showSnackbar(repo.lastError) }
    val saveImage: (Note, ImageRef) -> Unit = { note, ref ->
        repo.saveImage(note, ref) { message -> scope.launch {
            android.widget.Toast.makeText(context, message, android.widget.Toast.LENGTH_LONG).show()
        } }; Unit
    }
    val removeImage: (Note, ImageRef) -> Unit = { note, ref ->
        repo.setReceivedImageHidden(note.id, ref.name, true) { ok -> if (ok) scope.launch {
            if (snackbar.showSnackbar("已删除这张图片，其他内容保留", actionLabel = "撤销", duration = SnackbarDuration.Long) == SnackbarResult.ActionPerformed)
                repo.setReceivedImageHidden(note.id, ref.name, false)
            else repo.finalizeReceivedImageDeletion(note.id, ref.name)
        } }; Unit
    }
    val keyboardVisible = WindowInsets.ime.getBottom(LocalDensity.current) > 0
    Scaffold(snackbarHost = { SnackbarHost(snackbar) }, bottomBar = {
        if (!keyboardVisible) NavigationBar(containerColor = MaterialTheme.colorScheme.surface) {
            listOf("对话", "随记", "设置").forEachIndexed { index, label ->
                NavigationBarItem(selected = tab == index, onClick = { tab = index }, icon = {
                    Icon(when(index) { 0 -> Icons.Filled.ChatBubbleOutline; 1 -> Icons.AutoMirrored.Filled.StickyNote2; else -> Icons.Filled.Settings }, label)
                }, label = { Text(label) })
            }
        }
    }) { padding ->
        Column(Modifier.fillMaxSize().padding(padding).consumeWindowInsets(padding).imePadding()) {
            when (tab) {
                0 -> {
                    val chatItems = repo.notes.filter { !it.isNote && (chatFilter == null || it.category == chatFilter) }
                    ChatScreen(
                        repo = repo,
                        items = chatItems,
                        query = query,
                        onQuery = { query = it },
                        selectedCategory = chatFilter,
                        onSelectCategory = { next ->
                            chatFilter = next
                            setComposeCategory(if (next != null && next.isNotEmpty()) next else "")
                        },
                        onManageCategories = { showManageCategories = true },
                        onChangeNoteCategory = { editingCategoryNote = it },
                        onSave = saveImage,
                        onRemove = removeImage,
                        modifier = Modifier.weight(1f),
                    )
                    Composer(
                        text = text,
                        onTextChange = { if (relayMode) generalText = it else privateText = it },
                        asNote = asNote,
                        onAsNoteChange = { if (relayMode) generalNote = it else privateNote = it },
                        selectedCategory = composeCategory,
                        onPickCategory = { showComposeCategoryPicker = true },
                        pendingImages = selected.size,
                        onPickImages = { pickerMode = relayMode; picker.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly)) },
                        onSend = {
                            if (!submitting && (text.isNotBlank() || selected.isNotEmpty())) {
                                submitting = true
                                val sentMode = relayMode
                                val capturedText = text
                                val capturedImages = selected
                                val capturedCategory = composeCategory
                                val activeFilter = chatFilter
                                repo.sendText(
                                    capturedText,
                                    if (asNote) Note.LANE_NOTE else Note.LANE_CHAT,
                                    capturedImages.map(Uri::parse),
                                    draftLocalOnly = !sentMode,
                                    category = capturedCategory,
                                ) { saved -> scope.launch {
                                    submitting = false
                                    if (saved) {
                                        val nextCategory = if (activeFilter != null && activeFilter.isNotEmpty()) activeFilter else ""
                                        if (sentMode) {
                                            if (generalText == capturedText) generalText = ""
                                            generalImages = generalImages - capturedImages.toSet()
                                            generalNote = false
                                            generalCategory = nextCategory
                                        } else {
                                            if (privateText == capturedText) privateText = ""
                                            privateImages = privateImages - capturedImages.toSet()
                                            privateNote = false
                                            privateCategory = nextCategory
                                        }
                                    }
                                } }
                            }
                        },
                        paired = repo.settings.isPaired,
                        selectedImages = selected.map(Uri::parse),
                        onRemoveSelectedImage = { uri -> if (relayMode) generalImages = generalImages - uri.toString() else privateImages = privateImages - uri.toString() },
                        submitting = submitting,
                    )
                }
                1 -> {
                    val allNotes = repo.notes.filter { it.isNote }
                    val noteItems = allNotes
                        .filter { noteFilter == null || it.category == noteFilter }
                        .filter { n -> noteTagFilter == null || n.allDisplayTags.any { it.equals(noteTagFilter, ignoreCase = true) } }
                        .sortedWith(compareByDescending<Note> { it.pinned }.thenByDescending { it.updatedAt })
                    NoteListScreen(
                        repo = repo,
                        allNotes = allNotes,
                        items = noteItems,
                        selectedCategory = noteFilter,
                        onSelectCategory = { noteFilter = it },
                        selectedTag = noteTagFilter,
                        onSelectTag = { noteTagFilter = it },
                        onManageCategories = { showManageCategories = true },
                        onChangeNoteCategory = { editingCategoryNote = it },
                        onSave = saveImage,
                        onRemove = removeImage,
                        modifier = Modifier.weight(1f),
                    )
                }
                else -> SettingsScreen(repo, Modifier.weight(1f))
            }
        }
    }

    if (showComposeCategoryPicker) {
        CategoryPickerDialog(
            title = "选择发送分类",
            categories = repo.categories,
            current = composeCategory,
            onDismiss = { showComposeCategoryPicker = false },
            onSelect = { setComposeCategory(it); showComposeCategoryPicker = false },
            onQuickAdd = { repo.addCategory(it) },
        )
    }

    editingCategoryNote?.let { target ->
        CategoryPickerDialog(
            title = "修改分类",
            categories = repo.categories,
            current = target.category,
            onDismiss = { editingCategoryNote = null },
            onSelect = { repo.updateCategory(target.id, it); editingCategoryNote = null },
            onQuickAdd = { repo.addCategory(it) },
        )
    }

    if (showManageCategories) {
        CategoryManagerDialog(
            relayMode = relayMode,
            categories = repo.categories,
            onDismiss = { showManageCategories = false },
            onAdd = { repo.addCategory(it) },
            onRename = { oldName, newName ->
                if (chatFilter == oldName) chatFilter = newName
                if (noteFilter == oldName) noteFilter = newName
                if (composeCategory == oldName) setComposeCategory(newName)
                repo.renameCategory(oldName, newName)
            },
            onDelete = { name ->
                if (chatFilter == name) chatFilter = null
                if (noteFilter == name) noteFilter = null
                if (composeCategory == name) setComposeCategory("")
                repo.deleteCategory(name)
            },
            onReorder = { repo.reorderCategories(it) },
        )
    }
}

@Composable private fun ChatScreen(
    repo: NoteRepository,
    items: List<Note>,
    query: String,
    onQuery: (String) -> Unit,
    selectedCategory: String?,
    onSelectCategory: (String?) -> Unit,
    onManageCategories: () -> Unit,
    onChangeNoteCategory: (Note) -> Unit,
    onSave: (Note, ImageRef) -> Unit,
    onRemove: (Note, ImageRef) -> Unit,
    modifier: Modifier,
) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var copied by remember { mutableStateOf("") }
    var results by remember { mutableStateOf<List<Note>?>(null) }
    LaunchedEffect(query, items, selectedCategory, repo.pairingRevision) {
        results = if (query.isBlank()) null else withContext(Dispatchers.IO) { repo.search(query, Note.LANE_CHAT, selectedCategory) }
    }
    // Normal conversation order: old above, latest next to the composer.
    val shown = (results ?: items).asReversed()
    val listState = androidx.compose.runtime.key(repo.settings.relayMode, selectedCategory) { rememberLazyListState() }
    var firstLoad by remember(repo.settings.relayMode, query, selectedCategory) { mutableStateOf(true) }
    var previousLast by remember(repo.settings.relayMode, selectedCategory) { mutableStateOf<String?>(null) }
    LaunchedEffect(shown.lastOrNull()?.id, query, selectedCategory, repo.pairingRevision) {
        val nearEnd = listState.layoutInfo.visibleItemsInfo.lastOrNull()?.index?.let { it >= listState.layoutInfo.totalItemsCount - 3 } ?: true
        val last = shown.lastOrNull()
        if (shown.isNotEmpty() && (firstLoad || nearEnd || (last?.id != previousLast && last?.source == Note.SOURCE_PHONE)))
            if (firstLoad) listState.scrollToItem(shown.lastIndex) else listState.animateScrollToItem(shown.lastIndex)
        firstLoad = false; previousLast = last?.id
    }
    Column(modifier) {
        ModeHeader(repo)
        CategoryBar(
            categories = repo.categories,
            selected = selectedCategory,
            onSelect = onSelectCategory,
            onManage = onManageCategories,
        )
        OutlinedTextField(query, onQuery, Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 6.dp),
            placeholder = { Text(if (repo.settings.relayMode) "搜索通用历史" else "搜索隐私历史", fontSize = 14.sp) },
            leadingIcon = { Icon(Icons.Filled.Search, null) }, singleLine = true, shape = androidx.compose.foundation.shape.RoundedCornerShape(18.dp),
            trailingIcon = { if (query.isNotEmpty()) TextButton(onClick = { onQuery("") }) { Text("清空") } })
        if (shown.isEmpty()) EmptyHint(if (query.isNotBlank()) "没有找到相关内容" else if (selectedCategory != null) "这个分类下还没有内容" else "随手记，随时传\n粘贴文字，或添加第一张图片。", Modifier.weight(1f))
        else Box(Modifier.weight(1f)) {
            LazyColumn(state = listState, contentPadding = PaddingValues(top = 2.dp, bottom = 12.dp), modifier = Modifier.fillMaxSize()) {
                items(shown, key = { it.id }) { note ->
                    MessageBubble(
                        note = note,
                        desktopAck = repo.desktopAck, queueItem = repo.pending[note.id],
                        imageFile = { repo.imageSource(note.id, it.name) },
                        copied = copied == note.id,
                        onCopy = { if (copyToClipboard(context, note.text)) copied = note.id },
                        onRetry = { repo.retry(note.id) },
                        onDelete = { repo.delete(note.id) },
                        onPromote = { repo.promoteToNote(note.id) },
                        onChangeCategory = { onChangeNoteCategory(note) },
                        onTogglePin = { repo.togglePin(note.id) },
                        onToggleChecklist = { line -> repo.toggleChecklist(note.id, line) },
                        onTagClick = { tag -> onQuery("#$tag") },
                        onSaveImage = { onSave(note, it) },
                        onRemoveImage = { onRemove(note, it) },
                        relayMode = repo.settings.relayMode,
                        onReloadImages = { repo.retryReceivedImages() },
                    )
                }
            }
            val canReturn by remember(shown) { derivedStateOf { listState.layoutInfo.visibleItemsInfo.lastOrNull()?.index?.let { it < shown.lastIndex - 1 } == true } }
            if (canReturn && query.isBlank()) FilledTonalButton(onClick = { scope.launch { listState.animateScrollToItem(shown.lastIndex) } }, modifier = Modifier.align(Alignment.BottomCenter).padding(8.dp)) { Text("回到最新") }
        }
    }
}

@Composable private fun NoteListScreen(
    repo: NoteRepository,
    allNotes: List<Note>,
    items: List<Note>,
    selectedCategory: String?,
    onSelectCategory: (String?) -> Unit,
    selectedTag: String?,
    onSelectTag: (String?) -> Unit,
    onManageCategories: () -> Unit,
    onChangeNoteCategory: (Note) -> Unit,
    onSave: (Note, ImageRef) -> Unit,
    onRemove: (Note, ImageRef) -> Unit,
    modifier: Modifier,
) {
    val context = LocalContext.current
    var copied by remember { mutableStateOf("") }
    Column(modifier) {
        ModeHeader(repo)
        SakuraHeatmapCard(notes = allNotes)
        CategoryBar(
            categories = repo.categories,
            selected = selectedCategory,
            onSelect = onSelectCategory,
            onManage = onManageCategories,
        )
        TagFilterBar(
            notes = allNotes,
            selectedTag = selectedTag,
            onSelectTag = onSelectTag,
        )
        val label = buildString {
            append("随记")
            if (selectedCategory != null) append(if (selectedCategory.isEmpty()) " · 未分类" else " · $selectedCategory")
            if (selectedTag != null) append(" · #$selectedTag")
            append(" · ${items.size} 条")
        }
        Text(label, Modifier.padding(horizontal = 20.dp, vertical = 8.dp), fontWeight = FontWeight.SemiBold)
        if (items.isEmpty()) EmptyHint(
            if (selectedCategory != null || selectedTag != null) "当前筛选下还没有随记" else "把想留住的内容设为「随记」\n它们会保存在这里，也会同步到电脑。",
            Modifier.weight(1f),
        )
        else LazyColumn(Modifier.weight(1f), contentPadding = PaddingValues(bottom = 12.dp)) {
            items(items, key = { it.id }) { note ->
                MessageBubble(
                    note = note,
                    desktopAck = repo.desktopAck, queueItem = repo.pending[note.id],
                    imageFile = { repo.imageSource(note.id, it.name) },
                    copied = copied == note.id,
                    onCopy = { if (copyToClipboard(context, note.text)) copied = note.id },
                    onRetry = { repo.retry(note.id) },
                    onDelete = { repo.delete(note.id) },
                    onPromote = {},
                    onChangeCategory = { onChangeNoteCategory(note) },
                    onTogglePin = { repo.togglePin(note.id) },
                    onToggleChecklist = { line -> repo.toggleChecklist(note.id, line) },
                    onTagClick = { tag -> onSelectTag(tag) },
                    onSaveImage = { onSave(note, it) },
                    onRemoveImage = { onRemove(note, it) },
                    relayMode = repo.settings.relayMode,
                    onReloadImages = { repo.retryReceivedImages() },
                )
            }
        }
    }
}

@Composable private fun EmptyHint(text: String, modifier: Modifier = Modifier) {
    Box(modifier.fillMaxWidth(), contentAlignment = Alignment.Center) {
        Text(text, Modifier.padding(28.dp), color = MaterialTheme.colorScheme.onSurfaceVariant, lineHeight = 25.sp,
            textAlign = androidx.compose.ui.text.style.TextAlign.Center)
    }
}
