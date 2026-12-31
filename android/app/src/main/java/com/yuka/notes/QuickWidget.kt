package com.yuka.notes

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.Context
import android.content.Intent
import android.widget.RemoteViews

class QuickWidget : AppWidgetProvider() {
    override fun onUpdate(context: Context, manager: AppWidgetManager, ids: IntArray) {
        val views = RemoteViews(context.packageName, R.layout.quick_widget)
        views.setOnClickPendingIntent(R.id.quick_note, composeIntent(context, true))
        views.setOnClickPendingIntent(R.id.quick_chat, composeIntent(context, false))
        manager.updateAppWidget(ids, views)
    }

    companion object {
        fun composeIntent(context: Context, note: Boolean): PendingIntent {
            val intent = Intent(context, MainActivity::class.java).apply {
                action = if (note) "com.yuka.notes.NOTE" else "com.yuka.notes.CHAT"
                flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP
            }
            return PendingIntent.getActivity(context, 12, intent, PendingIntent.FLAG_IMMUTABLE)
        }
    }
}
