# 随记（NoteDrop）手机端 — R8 规则
#
# 本项目刻意保持「零反射」：所有 JSON 解析都是手写的显式读写，没有 Gson/Moshi 之类的
# 反射映射，所以不需要 keep 规则。这里只留真正必要的几条，避免将来误以为需要一大坨。

# 前台服务的类名会出现在通知与清单里，保一下自己的入口类名
-keep class com.yuka.notes.service.SenderService { *; }
-keep class com.yuka.notes.MainActivity { *; }

# 行号保留，便于线上/真机抓异常时定位
-keepattributes SourceFile,LineNumberTable
