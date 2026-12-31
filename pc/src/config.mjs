// NoteDrop 接收端 — 配置与令牌
//
// 零依赖：只用 node: 内置模块。
// 令牌与端口落盘在 <归档根>/config.json。令牌不写进日志、不回显完整值。

import { randomBytes } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export const DEFAULT_ARCHIVE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', 'data');
// 默认监听端口。
//
// 为什么不是 8788：Windows 会把成段端口保留给 Hyper-V/WSL（本机实测保留了 8781–8880），
// 落在保留段里的端口 bind 会直接 EACCES。18788 在保留段之外，也避开了常见的 8080/8888 冲突。
// 老配置（config.json 里已写了 port）不受影响，仍按配置走。
export const DEFAULT_PORT = 18788;
// 托盘通知端口。
//
// 为什么不是 8789：Windows 会把成段端口保留给 Hyper-V/WSL（本机实测保留了 8781–8880），
// 落在保留段里的端口 bind 会直接 EACCES，而且报错很难懂。18789 在保留段之外。
// 接收端与托盘必须用同一个值，改这里就要同步改 NoteDropTray.cs 并重新编译。
export const TRAY_PORT = 18789;

/** n 字节随机数 → base32 字符串（无填充）。用于令牌。 */
export function newToken(bytes = 16) {
  const buf = randomBytes(bytes);
  let acc = 0;
  let bits = 0;
  let out = '';
  for (const b of buf) {
    acc = (acc << 8) | b;
    bits += 8;
    while (bits >= 5) {
      out += BASE32[(acc >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += BASE32[(acc << (5 - bits)) & 31];
  return out;
}

/** 原子写文件：tmp → rename；rename 失败才 copy + 删临时文件。绝不预删目标。 */
export function writeFileAtomic(path, data) {
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, data);
  try {
    renameSync(tmp, path);
    return { ok: true, mode: 'rename' };
  } catch {
    copyFileSync(tmp, path);
    try {
      unlinkSync(tmp);
    } catch {
      /* 临时文件残留不影响正确性，下次写入会覆盖 */
    }
    return { ok: true, mode: 'copy' };
  }
}

export function loadConfig(root = DEFAULT_ARCHIVE_ROOT) {
  const archiveRoot = resolve(root);
  mkdirSync(archiveRoot, { recursive: true });
  const configPath = join(archiveRoot, 'config.json');

  let raw = null;
  if (existsSync(configPath)) {
    const text = readFileSync(configPath, 'utf8');
    try {
      const parsed = JSON.parse(text);
      if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) raw = parsed;
    } catch {
      // 配置坏了不能连累接收：先留证据，再用默认值重建
      try {
        writeFileSync(`${configPath}.broken-${Date.now()}`, text, 'utf8');
      } catch {
        /* 备份失败也要继续 */
      }
    }
  }
  raw = raw ?? {};

  const laneNames = raw.laneNames && typeof raw.laneNames === 'object' ? raw.laneNames : {};
  const cfg = {
    schema: 'note.config.v1',
    port: Number.isInteger(raw.port) ? raw.port : DEFAULT_PORT,
    token:
      typeof raw.token === 'string' && raw.token.length >= 16 ? raw.token : newToken(),
    laneNames: {
      chat: typeof laneNames.chat === 'string' ? laneNames.chat : '速传',
      note: typeof laneNames.note === 'string' ? laneNames.note : '随记',
    },
    notify: raw.notify !== false,
    // 哪些 lane 到了要弹气泡。默认只有「速传」。
    //
    // 理由：气泡是**打断**，只该留给"你现在就要用"的内容。速传的意思正是
    // "我马上要在电脑上粘它"，弹一下是确认也是提醒；随记是"留着以后看"，
    // 为它打断你一次是纯噪音 —— 归档照做，只是不打扰。
    notifyLanes: sanitizeLanes(raw.notifyLanes),
    autoCopyLatest: raw.autoCopyLatest !== false,
    maxRequestBytes: Number.isInteger(raw.maxRequestBytes)
      ? raw.maxRequestBytes
      : 32 * 1024 * 1024,
    // 单张图片上限：手机端压缩后一般 300KB~2MB，24MB 足够容纳「发送原图」的长截图
    maxAttachmentBytes: Number.isInteger(raw.maxAttachmentBytes)
      ? raw.maxAttachmentBytes
      : 24 * 1024 * 1024,
    archiveRoot,
    configPath,
  };
  saveConfig(cfg, raw);
  return cfg;
}

/** lane 集合的规整：只认已知 lane，去重，顺序稳定；非法输入退回默认值。 */
export function sanitizeLanes(value, fallback = ['chat']) {
  if (value === undefined) return [...fallback];
  if (!Array.isArray(value)) return [...fallback];
  const known = ['chat', 'note'];
  const seen = new Set();
  for (const item of value) {
    if (typeof item === 'string' && known.includes(item)) seen.add(item);
  }
  // 显式传空数组 = "谁都不弹"，是合法意图，不能回退成默认
  return known.filter((l) => seen.has(l));
}

/**
 * 该不该为这条消息弹气泡？
 *
 * 两条规则：
 *   1. 只对**手机发来的**弹。电脑自己发的（source=desktop）再弹一次是自我回音，纯噪音。
 *   2. 只对 cfg.notifyLanes 里的 lane 弹（默认 chat）。
 *
 * 删除事件（墓碑）同样按上面两条走：手机上删了一条速传，电脑弹一下是有用的确认；
 * 手机删了一条随记，就不打扰了。
 */
export function shouldNotify(message, cfg) {
  if (!cfg || cfg.notify === false) return false;
  if (!message || message.source !== 'phone') return false;
  const lanes = sanitizeLanes(cfg.notifyLanes);
  return lanes.includes(message.lane);
}

/** 把当前配置写回（保留未知字段，便于将来扩展）。 */
export function saveConfig(cfg, previous = {}) {
  const out = {
    ...previous,
    schema: cfg.schema,
    port: cfg.port,
    token: cfg.token,
    laneNames: cfg.laneNames,
    notify: cfg.notify,
    notifyLanes: cfg.notifyLanes,
    autoCopyLatest: cfg.autoCopyLatest,
    maxRequestBytes: cfg.maxRequestBytes,
    maxAttachmentBytes: cfg.maxAttachmentBytes,
  };
  const result = writeFileAtomic(cfg.configPath, `${JSON.stringify(out, null, 2)}\n`);
  return { ...out, _writeMode: result.mode };
}

/** 只在界面上显示前 4 位，避免日志/截图泄露完整令牌。 */
export function maskToken(token) {
  return `${token.slice(0, 4)}…${token.slice(-2)}`;
}

/** 配对串：手机端粘贴这一行即可完成配对。 */
export function pairingString(host, cfg) {
  return `NOTE1 ${`http://${host}:${cfg.port}`} ${cfg.token}`;
}

export function parsePairingString(text) {
  const t = String(text ?? '').trim();
  const m = /^NOTE1\s+(https?:\/\/[^\s]+)\s+([A-Za-z0-9]{16,})$/i.exec(t);
  if (!m) return null;
  let url;
  try {
    url = new URL(m[1]);
  } catch {
    return null;
  }
  if (!url.hostname || !url.port) return null;
  return { baseUrl: `${url.protocol}//${url.host}`, token: m[2] };
}
