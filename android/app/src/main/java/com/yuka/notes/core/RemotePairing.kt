package com.yuka.notes.core

import java.net.URI

/** Public endpoints are accepted only through the explicit NOTE2 remote pairing flow. */
object RemotePairing {
    fun origin(value: String?): String? {
        val uri = runCatching { URI(value?.trim() ?: return null) }.getOrNull() ?: return null
        if (!uri.scheme.equals("https", ignoreCase = true) || uri.host.isNullOrBlank() ||
            uri.rawUserInfo != null || uri.rawQuery != null || uri.rawFragment != null ||
            (uri.rawPath != "" && uri.rawPath != "/") || uri.port !in -1..65535 || uri.port == 0) return null
        return "https://" + uri.rawAuthority.lowercase()
    }

    fun parse(text: String?): Pair<String, String>? {
        val parts = text?.trim()?.split(Regex("\\s+")) ?: return null
        if (parts.size != 3 || parts[0] != "NOTE2" || !Regex("[A-Za-z0-9]{32,128}").matches(parts[2])) return null
        return (origin(parts[1]) ?: return null) to parts[2]
    }
}
