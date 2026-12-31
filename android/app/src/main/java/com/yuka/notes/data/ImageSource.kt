package com.yuka.notes.data

import android.content.Context
import android.net.Uri
import java.io.File
import java.io.InputStream

/** One authoritative image: either the private file or its published MediaStore URI. */
data class ImageSource(val file: File, val uri: Uri? = null, val revision: Int = 0, val pending: Boolean = false) {
    val identity: String get() = uri?.toString() ?: "${file.absolutePath}:${file.lastModified()}:${file.length()}"
    fun open(context: Context): InputStream? = if (uri != null) context.contentResolver.openInputStream(uri) else file.takeIf { it.isFile }?.inputStream()
}
