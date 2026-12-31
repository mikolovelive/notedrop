// NoteDrop 接收端 — 落盘与查询
//
// 磁盘布局（归档根默认 <项目根>/data）：
//   config.json                      配置（端口/令牌，见 config.mjs）
//   state/seen.json                  id → updatedAt，幂等去重
//   state/pcOutbox.ndjson            电脑发出的消息（权威副本）
//   state/archive-cache.json         元数据缓存（可重建，坏了不影响正确性）
//   outbox/<id>/payload.json         原始上传元数据，永不改写（除同 id 且更新的那次）
//   outbox/<id>/<附件文件名>          原始上传字节，永不改写
//   archive/<id>/note.md             导出信封 note.export.v1（派生视图）
//   archive/<id>/attachments/…       附件副本（派生视图）
//
// 铁律（与 Android 端 HubPrefs / GameSaveFile 同一套）：
//   - 落盘一律 tmp → rename，绝不预先删除原档；
//   - 读坏文件静默降级，绝不覆盖、不动原文件；
//   - 以 outbox 为最后防线：outbox 写成功才算收到，archive 只是可重建的视图。

import { createHash, randomUUID } from 'node:crypto';
import {
  appendFileSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { protectLocalMessage } from './transfer-policy.mjs';
import { isCategoryControl, normalizeCategoryName } from './categories.mjs';
import { isModeControl } from './mode-control.mjs';

export const STORE_SCHEMA = 'note.store.v1';
export const WIRE_SCHEMA = 'note.wire.v1';
export const EXPORT_SCHEMA = 'note.export.v1';

const ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
const LANES = new Set(['chat', 'note']);

/* ------------------------------------------------------------------ 基础工具 */

/** 原子写：tmp → rename，rename 失败退化为 copy + 删 tmp。绝不预删目标。 */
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
      /* 残留不影响正确性 */
    }
    return { ok: true, mode: 'copy' };
  }
}

function readJsonOr(path, fallback) {
  try {
    const text = readFileSync(path, 'utf8');
    const parsed = JSON.parse(text);
    return parsed === null ? fallback : parsed;
  } catch {
    return fallback;
  }
}

/** 同一时间戳里尽量保留原有时区语义（不做时区推断，交由格式化层处理）。 */
export function normalizeTimestamp(value) {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) return Math.trunc(value);
  if (typeof value === 'string') {
    const n = Number(value);
    if (Number.isFinite(n) && n > 0) return Math.trunc(n);
    const t = Date.parse(value);
    if (Number.isFinite(t)) return t;
  }
  return null;
}

function clampText(value, max) {
  if (typeof value !== 'string') return '';
  const v = value.replace(/^\uFEFF/, '');
  return v.length > max ? v.slice(0, max) : v;
}

/** 线上 payload → 规范化记录。返回 { ok, error, message }。 */
export function normalizePayload(payload, { maxText = 32 * 1024 * 1024 } = {}) {
  if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) {
    return { ok: false, error: 'payload-not-object' };
  }
  const id = typeof payload.id === 'string' ? payload.id : '';
  if (!ID_RE.test(id)) return { ok: false, error: 'bad-id' };

  const createdAt = normalizeTimestamp(payload.createdAt);
  if (createdAt === null) return { ok: false, error: 'bad-createdAt' };
  const updatedAt = normalizeTimestamp(payload.updatedAt) ?? createdAt;

  const laneRaw = typeof payload.lane === 'string' ? payload.lane.toLowerCase() : 'chat';
  const lane = LANES.has(laneRaw) ? laneRaw : 'chat';

  const sourceRaw = typeof payload.source === 'string' ? payload.source.toLowerCase() : 'phone';
  const source = sourceRaw === 'desktop' ? 'desktop' : 'phone';

  const text = clampText(payload.text, maxText);
  const category = normalizeCategoryName(payload.category);
  const tags = Array.isArray(payload.tags)
    ? payload.tags
        .filter((t) => typeof t === 'string')
        .map((t) => t.trim())
        .filter((t) => t.length > 0 && t.length <= 40)
        .slice(0, 20)
    : [];

  const deviceId = typeof payload.deviceId === 'string' ? payload.deviceId.slice(0, 64) : '';

  const images = Array.isArray(payload.images) ? payload.images : [];
  const attachmentNames = [];
  for (const img of images) {
    if (img === null || typeof img !== 'object') continue;
    const name = typeof img.name === 'string' ? img.name : '';
    if (!name || !isSafeFileName(name)) return { ok: false, error: 'bad-attachment-name' };
    attachmentNames.push({
      name,
      w: Number.isInteger(img.w) ? img.w : null,
      h: Number.isInteger(img.h) ? img.h : null,
      bytes: Number.isInteger(img.bytes) ? img.bytes : null,
      sha256: typeof img.sha256 === 'string' ? img.sha256.toLowerCase() : null,
    });
  }

  const deletedAt = normalizeTimestamp(payload.deletedAt);
  if (payload.deletedAt !== null && payload.deletedAt !== undefined && deletedAt === null) {
    return { ok: false, error: 'bad-deletedAt' };
  }

  return {
    ok: true,
    message: {
      schema: STORE_SCHEMA,
      id,
      createdAt,
      updatedAt,
      deletedAt: deletedAt ?? null,
      tzOffsetMin: Number.isFinite(payload.tzOffsetMin) ? Math.trunc(payload.tzOffsetMin) : null,
      lane,
      source,
      localOnly: payload.localOnly === true || payload.extra?.localOnly === true,
      text,
      category,
      tags,
      pinned: payload.pinned === true,
      images: attachmentNames,
      deviceId,
      v: Number.isInteger(payload.v) ? payload.v : 1,
      extra: collectExtra(payload),
    },
  };
}

const KNOWN_FIELDS = new Set([
  'schema',
  'id',
  // seq 是**服务端分配**的：客户端可能带着自己的旧值上报（手机端确实会），
  // 这里把它当已知字段吃掉 —— 值由 ingest() 重新分配 —— 而不是当成扩展字段塞进 extra。
  'seq',
  'createdAt',
  'updatedAt',
  'deletedAt',
  'tzOffsetMin',
  'lane',
  'source',
  'text',
  'category',
  'tags',
  'pinned',
  'images',
  'deviceId',
  'v',
]);

/** 未知字段不丢：留档在 payload.json，便于将来扩展字段时回收。 */
function collectExtra(payload) {
  const extra = {};
  for (const [k, val] of Object.entries(payload)) {
    if (!KNOWN_FIELDS.has(k)) extra[k] = val;
  }
  return Object.keys(extra).length > 0 ? extra : null;
}

export function isSafeFileName(name) {
  if (typeof name !== 'string' || name.length === 0 || name.length > 128) return false;
  if (name.includes('/') || name.includes('\\') || name.includes('\0')) return false;
  if (name === '.' || name === '..') return false;
  return /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name);
}

/* ------------------------------------------------------------------ 主类 */

export class Store {
  /**
   * @param {object} cfg loadConfig() 的返回值
   */
  constructor(cfg) {
    this.cfg = cfg;
    this.root = cfg.archiveRoot;
    this.paths = {
      state: join(this.root, 'state'),
      archive: join(this.root, 'archive'),
      outbox: join(this.root, 'outbox'),
      exports: join(this.root, 'exports'),
      logs: join(this.root, 'logs'),
      seen: join(this.root, 'state', 'seen.json'),
      pcOutbox: join(this.root, 'state', 'pcOutbox.ndjson'),
      cache: join(this.root, 'state', 'archive-cache.json'),
    };
    for (const p of Object.values(this.paths)) {
      if (!p.endsWith('.json') && !p.endsWith('.ndjson')) mkdirSync(p, { recursive: true });
    }
    this.seen = readJsonOr(this.paths.seen, { schema: 'note.seen.v1', ids: {}, seq: 0 });
    if (!this.seen.ids || typeof this.seen.ids !== 'object') {
      this.seen = { schema: 'note.seen.v1', ids: {}, seq: 0 };
    }
    if (!Number.isInteger(this.seen.seq) || this.seen.seq < 0) this.seen.seq = 0;
    this.cache = this.#loadCache();
    this.#seenDirty = false;
  }

  #seenDirty = false;

  /**
   * 下一个服务器序号。
   *
   * 为什么需要它：客户端时钟可能比服务器快（也可能慢），拿客户端提供的 updatedAt 当同步
   * 游标会导致「漏拉」或「重复拉取」。服务器自己发的单调序号才是可用于增量的锚点。
   * 序号必须持久化：重启后从头开始会让已拉取过的客户端永久漏掉新内容。
   */
  nextSeq() {
    this.seen.seq = (Number.isInteger(this.seen.seq) ? this.seen.seq : 0) + 1;
    return this.seen.seq;
  }

  #loadCache() {
    const raw = readJsonOr(this.paths.cache, null);
    if (
      raw &&
      raw.schema === 'note.archive-cache.v1' &&
      Array.isArray(raw.entries) &&
      raw.root === this.root &&
      raw.seq === this.cursor() &&
      raw.entries.every(
        (e) =>
          typeof e.localOnly === 'boolean' &&
          typeof e.category === 'string' &&
          Array.isArray(e.inlineTags) &&
          typeof e.pinned === 'boolean',
      )
    ) {
      return raw.entries.filter(isCacheEntry);
    }
    return null; // null = 需要重建（版本不符 / 换了归档根 / seq 对不上）
  }

  /* ---------------- 幂等 ---------------- */

  /** 已收？（同 id 且 updatedAt 不比已记录的更新 → 视为重复） */
  isDuplicate(id, updatedAt) {
    const prev = this.seen.ids[id];
    return Number.isInteger(prev) && updatedAt <= prev;
  }

  /* ---------------- 写入 ---------------- */

  /**
   * 接收一条消息。
   *
   * @param {object} message normalizePayload() 的结果
   * @param {Array<{name:string, tempPath:string, sha256?:string, bytes:number}>} files 本次随请求带来的附件
   * @param {{filesMayFollow?:boolean}} [opts]
   *   filesMayFollow=true 时，payload 里声明但本次没带来的附件**不算错误**
   *   （手机端是先传图、后传文本，也可能反过来，两种情况都会出现）。
   *   false（multipart 路径）时缺附件就是错，直接拒绝。
   * @returns {{status:'created'|'updated'|'duplicate'|'deleted', id:string, seq?:number}}
   */
  ingest(message, files = [], opts = {}) {
    if (!this.cfg.relayMode) protectLocalMessage(this.root, message);
    else if (message.localOnly || message.extra?.localOnly) throw new Error('private-message-cannot-use-relay');
    const { filesMayFollow = false } = opts;
    const { id } = message;
    if (this.isDuplicate(id, message.updatedAt)) {
      return { status: 'duplicate', id, seq: this.cursor() };
    }

    const outDir = join(this.paths.outbox, id);
    mkdirSync(outDir, { recursive: true });

    // 1) 原始上传字节 → 先落 outbox（最后防线）。附件名已在 normalizePayload 里校验过安全性。
    const writtenFiles = [];
    for (const f of files) {
      if (!isSafeFileName(f.name)) continue;
      const target = join(outDir, f.name);
      const bytes = readFileSync(f.tempPath);
      const sha256 = f.sha256 ?? createHash('sha256').update(bytes).digest('hex');
      if (f.bytes !== undefined && f.bytes !== bytes.length) {
        throw new Error(`attachment-bytes-mismatch:${f.name}`);
      }
      writeFileAtomic(target, bytes);
      writtenFiles.push({ name: f.name, bytes: bytes.length, sha256 });
    }

    // 缺附件：multipart 路径下是错误；JSON 路径下允许（图片随后单独上传）
    if (!filesMayFollow) {
      const missing = (message.images ?? [])
        .map((i) => i.name)
        .filter((name) => !existsSync(join(outDir, name)));
      if (missing.length > 0) {
        throw Object.assign(new Error(`missing-files:${missing.join(',')}`), {
          code: 'missing-files',
          missing,
        });
      }
    }

    // 2) 原始元数据（payload.json）：永不改写，唯一例外是同 id 且更新的一次
    message.seq = this.nextSeq();
    const payloadPath = join(outDir, 'payload.json');
    const payload = serializeMessage(message, writtenFiles, outDir);
    writeFileAtomic(payloadPath, `${JSON.stringify(payload, null, 2)}\n`);

    // 3) 记账
    const previous = this.seen.ids[id];
    this.seen.ids[id] = message.updatedAt;
    this.#persistSeen();

    // 4) 派生视图：墓碑只摘掉 archive，outbox 保留原档
    let status = Number.isInteger(previous) ? 'updated' : 'created';
    if (message.deletedAt !== null) {
      this.#removeArchive(id);
      status = 'deleted';
    } else {
      this.#writeArchive(id, payload);
    }

    this.#updateCache(payload);
    return { status, id, seq: payload.seq, files: writtenFiles };
  }

  /**
   * 用 outbox 里**已存在**的附件重写归档视图。
   * 用于「文本先到、图片后到」：图片落盘后调一次，电脑上立刻就能看到图。
   */
  rewriteArchive(id) {
    const payload = this.get(id);
    if (!payload) return false;
    this.#writeArchive(id, payload);
    this.#updateCache(payload);
    return true;
  }

  /** 电脑发出的消息：写进权威副本 pcOutbox.ndjson，并立即派生 archive 视图。 */
  recordOutgoing(partial, { tzOffsetMin = null, images = [], sendMode = null } = {}) {
    const now = Date.now();
    const message = {
      schema: STORE_SCHEMA,
      id: `m_pc_${now.toString(36)}_${randomUUID().slice(0, 8)}`,
      createdAt: now,
      updatedAt: now,
      deletedAt: null,
      tzOffsetMin,
      lane: partial.lane === 'note' ? 'note' : 'chat',
      source: 'desktop',
      text: clampText(partial.text, 2 * 1024 * 1024),
      category: normalizeCategoryName(partial.category),
      tags: Array.isArray(partial.tags) ? partial.tags.slice(0, 20) : [],
      images: [],
      deviceId: 'desktop',
      v: 1,
      extra: null,
    };
    message.localOnly = partial.localOnly === true || sendMode === 'direct';
    protectLocalMessage(this.root, message, {explicitCloud: sendMode === 'cloud'});
    // Persist bytes before publishing metadata to the channel/bridge.
    if (images.length) {
      const outDir = join(this.paths.outbox, message.id);
      mkdirSync(outDir, { recursive: true });
      message.images = images.map((image, index) => {
        const name = String(index + 1).padStart(2, '0') + '.' + image.extension;
        writeFileAtomic(join(outDir, name), image.data);
        return { name, bytes: image.data.length, sha256: createHash('sha256').update(image.data).digest('hex') };
      });
    }
    const payload = serializeMessage({ ...message, seq: this.nextSeq() }, []);
    appendFileSync(this.paths.pcOutbox, `${JSON.stringify(payload)}\n`, 'utf8');
    this.seen.ids[message.id] = message.updatedAt;
    this.#persistSeen();
    this.#writeArchive(message.id, payload);
    this.#updateCache(payload);
    return payload;
  }

  /** 修改单条消息的分类，并重新分配 seq 以便增量同步到手机端。 */
  updateCategory(id, rawCategory) {
    if (!ID_RE.test(id)) return null;
    const current = this.get(id);
    if (!current || current.deletedAt !== null) return null;
    const category = normalizeCategoryName(rawCategory);
    if ((current.category ?? '') === category) return current;
    return this.#persistMutation(id, current, { category });
  }

  promote(id) {
    const current = this.get(id);
    if (!current || current.deletedAt !== null || isCategoryControl(current) || isModeControl(current)) return null;
    return current.lane === 'note' ? current : this.#persistMutation(id, current, { lane: 'note' });
  }

  /** 置顶 / 取消置顶单条消息。 */
  updatePin(id, pinned) {
    if (!ID_RE.test(id)) return null;
    const current = this.get(id);
    if (!current || current.deletedAt !== null) return null;
    const nextPinned = Boolean(pinned);
    if ((current.pinned === true) === nextPinned) return current;
    return this.#persistMutation(id, current, { pinned: nextPinned });
  }

  /** 切换正文中指定行（0-based）的 Markdown 待办勾选状态（- [ ] <-> - [x]）。 */
  toggleChecklist(id, lineIndex) {
    if (!ID_RE.test(id) || !Number.isInteger(lineIndex) || lineIndex < 0) return null;
    const current = this.get(id);
    if (!current || current.deletedAt !== null) return null;
    const raw = typeof current.text === 'string' ? current.text : '';
    const eol = raw.includes('\r\n') ? '\r\n' : '\n';
    const lines = raw.split(/\r?\n/);
    if (lineIndex >= lines.length) return null;
    const line = lines[lineIndex];
    const m = /^(\s*[-*]\s+\[)([ xX])(\]\s+.*)$/.exec(line);
    if (!m) return null;
    const nextMark = m[2] === ' ' ? 'x' : ' ';
    lines[lineIndex] = `${m[1]}${nextMark}${m[3]}`;
    const text = lines.join(eol);
    return this.#persistMutation(id, current, { text });
  }

  #persistMutation(id, current, patch) {
    const now = Math.max(Date.now(), (current.updatedAt ?? 0) + 1);
    const updated = {
      ...current,
      ...patch,
      updatedAt: now,
      seq: this.nextSeq(),
    };
    const outDir = join(this.paths.outbox, id);
    const payloadPath = join(outDir, 'payload.json');
    if (existsSync(payloadPath)) {
      writeFileAtomic(payloadPath, `${JSON.stringify(updated, null, 2)}\n`);
    } else {
      appendFileSync(this.paths.pcOutbox, `${JSON.stringify(updated)}\n`, 'utf8');
    }
    this.seen.ids[id] = updated.updatedAt;
    this.#persistSeen();
    this.#writeArchive(id, updated);
    this.#updateCache(updated);
    return updated;
  }

  /** 批量重命名某模式下的记录分类（只改未删除记录）。 */
  renameCategoryRecords(localOnly, oldName, newName) {
    const from = normalizeCategoryName(oldName);
    const to = normalizeCategoryName(newName);
    if (!from || !to || from === to) return [];
    if (this.cache === null) this.rebuildCache();
    const targets = this.cache.filter(
      (e) => e.deletedAt === null && e.localOnly === (localOnly === true) && e.category === from,
    );
    const updated = [];
    for (const entry of targets) {
      const next = this.updateCategory(entry.id, to);
      if (next) updated.push(next);
    }
    return updated;
  }

  /** 删除分类时，将该模式下对应记录归回「未分类」（绝不删消息）。 */
  clearCategoryRecords(localOnly, name) {
    const target = normalizeCategoryName(name);
    if (!target) return [];
    if (this.cache === null) this.rebuildCache();
    const targets = this.cache.filter(
      (e) => e.deletedAt === null && e.localOnly === (localOnly === true) && e.category === target,
    );
    const updated = [];
    for (const entry of targets) {
      const next = this.updateCategory(entry.id, '');
      if (next) updated.push(next);
    }
    return updated;
  }

  /* ---------------- 读取 ---------------- */

  /**
   * 全部消息元数据（含文本，不含附件字节），按时间倒序。
   *
   * @param {{lane?:string|null, sinceSeq?:number|null, query?:string, category?:string|null, limit?:number, includeDeleted?:boolean, includeControl?:boolean}} opts
   *   sinceSeq 走**服务器序号**，不是时间戳 —— 见 nextSeq() 的说明。
   */
  list({ lane = null, sinceSeq = null, query = '', ocr = null, category = null, tag = null, pinnedFirst = false, limit = 200, includeDeleted = false, includeControl = false } = {}) {
    if (this.cache === null) this.rebuildCache();
    const q = query.trim().toLowerCase();
    const tagLower = typeof tag === 'string' ? tag.trim().replace(/^#/, '').toLowerCase() : '';
    const out = [];
    for (const entry of this.cache) {
      if (!includeDeleted && entry.deletedAt !== null) continue;
      if (!includeControl && (isCategoryControl(entry) || isModeControl(entry))) continue;
      if (lane && entry.lane !== lane) continue;
      if (category !== null && category !== undefined) {
        if (category === '' || category === '__uncategorized__') {
          if (entry.category !== '') continue;
        } else if (entry.category !== category) {
          continue;
        }
      }
      if (tagLower && !hasTag(entry, tagLower)) continue;
      if (sinceSeq !== null && !(entry.seq > sinceSeq)) continue;
      if (q && !matchesQuery(entry, q)) {
        const item = ocr?.[entry.id];
        if (item?.seq !== entry.seq || typeof item.text !== 'string' || !item.text.toLowerCase().includes(q)) continue;
      }
      out.push(entry);
    }
    out.sort((a, b) => {
      if (pinnedFirst && Boolean(a.pinned) !== Boolean(b.pinned)) return a.pinned ? -1 : 1;
      return b.updatedAt - a.updatedAt || b.seq - a.seq;
    });
    return limit > 0 ? out.slice(0, limit) : out;
  }

  /** 统计最近 N 天每天的记录数（本地日期 YYYY-MM-DD），供热力图展示。 */
  heatmap(days = 84) {
    if (this.cache === null) this.rebuildCache();
    const span = Math.max(7, Math.min(365, Math.trunc(days) || 84));
    const counts = new Map();
    const now = new Date();
    const todayLocal = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const startMs = todayLocal.getTime() - (span - 1) * 86_400_000;
    const toKey = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    for (const e of this.cache) {
      if (e.deletedAt !== null) continue;
      if (isCategoryControl(e) || isModeControl(e)) continue;
      if (e.createdAt < startMs) continue;
      const key = toKey(new Date(e.createdAt));
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    const cells = [];
    let max = 0;
    for (let i = 0; i < span; i++) {
      const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - (span - 1) + i);
      const date = toKey(d);
      const count = counts.get(date) ?? 0;
      if (count > max) max = count;
      cells.push({ date, count, weekday: d.getDay() });
    }
    return { days: span, max, cells };
  }

  /** 汇总全部可见记录的 #标签（含正文行内解析），按出现次数降序。 */
  allTags(limit = 40) {
    if (this.cache === null) this.rebuildCache();
    const counts = new Map();
    for (const e of this.cache) {
      if (e.deletedAt !== null) continue;
      if (isCategoryControl(e) || isModeControl(e)) continue;
      const seen = new Set();
      for (const raw of [...(e.tags ?? []), ...(e.inlineTags ?? [])]) {
        if (!raw || raw.startsWith('_')) continue;
        const key = raw.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        const cur = counts.get(key);
        if (cur) cur.count++;
        else counts.set(key, { name: raw, count: 1 });
      }
    }
    return [...counts.values()]
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'zh-CN'))
      .slice(0, limit);
  }

  // 批量导出只扫描一次 PC 发送日志，避免每条记录都重复解析整个文件。
  exportRecords(entries) {
    const desktop = new Map(this.#readPcOutbox().map(p => [p.id,p]));
    return entries.map(({id}) => {
      if (!ID_RE.test(id)) throw new Error('invalid-record-id');
      const payload = readJsonOr(join(this.paths.outbox, id, 'payload.json'), null) ?? desktop.get(id);
      if (!payload || payload.id !== id || payload.deletedAt != null)
        throw Object.assign(new Error('missing-record'), {code:'missing-files',missing:[id]});
      return payload;
    });
  }

  get(id) {
    if (!ID_RE.test(id)) return null;
    const payload = readJsonOr(join(this.paths.outbox, id, 'payload.json'), null);
    if (payload && typeof payload === 'object') return payload;
    // 电脑发出的内容保存在 pcOutbox，而非手机上传目录；详情与导出也要读到它。
    const outgoing = this.#readPcOutbox();
    for (let i = outgoing.length - 1; i >= 0; i--) {
      if (outgoing[i]?.id === id) return outgoing[i];
    }
    return null;
  }

  /** 增量游标 = 已分配的最大服务器序号（单调，与客户端时钟无关）。 */
  cursor() {
    return Number.isInteger(this.seen.seq) ? this.seen.seq : 0;
  }

  stats() {
    if (this.cache === null) this.rebuildCache();
    const todayStart = new Date();
    todayStart.setHours(0, 0, 0, 0);
    let total = 0;
    let today = 0;
    let deleted = 0;
    let attachments = 0;
    for (const e of this.cache) {
      if (e.deletedAt !== null) {
        deleted++;
        continue;
      }
      total++;
      if (e.createdAt >= todayStart.getTime()) today++;
      attachments += e.imageCount ?? 0;
    }
    return { total, today, deleted, attachments };
  }

  /** 缓存坏了就重建（从 outbox 派生，慢但正确）。 */
  rebuildCache() {
    const entries = [];
    const outboxRoot = this.paths.outbox;
    let names = [];
    try {
      names = readdirSync(outboxRoot);
    } catch {
      names = [];
    }
    for (const name of names) {
      if (!ID_RE.test(name)) continue;
      const payload = readJsonOr(join(outboxRoot, name, 'payload.json'), null);
      if (!payload) continue;
      const entry = toCacheEntry(payload);
      if (entry) entries.push(entry);
    }
    // 电脑自己发出的消息（同 id 取最后一条更新记录）
    const pcMap = new Map();
    for (const payload of this.#readPcOutbox()) {
      const entry = toCacheEntry(payload);
      if (entry) pcMap.set(entry.id, entry);
    }
    for (const entry of pcMap.values()) entries.push(entry);
    this.cache = entries;
    this.#persistCache();
    return entries;
  }

  #readPcOutbox() {
    try {
      const text = readFileSync(this.paths.pcOutbox, 'utf8');
      const out = [];
      for (const line of text.split('\n')) {
        const t = line.trim();
        if (!t) continue;
        try {
          out.push(JSON.parse(t));
        } catch {
          /* 坏行跳过，不影响其它条目 */
        }
      }
      return out;
    } catch {
      return [];
    }
  }

  #updateCache(payload) {
    const entry = toCacheEntry(payload);
    if (!entry) return;
    if (this.cache === null) {
      this.rebuildCache();
      return;
    }
    const i = this.cache.findIndex((e) => e.id === entry.id);
    if (i >= 0) this.cache[i] = entry;
    else this.cache.push(entry);
    this.#persistCache();
  }

  /* ---------------- 归档视图（导出信封） ---------------- */

  #writeArchive(id, payload) {
    const dir = join(this.paths.archive, id);
    const attDir = join(dir, 'attachments');
    mkdirSync(attDir, { recursive: true });

    for (const img of payload.images ?? []) {
      const from = join(this.paths.outbox, id, img.name);
      const to = join(attDir, img.name);
      if (existsSync(from)) copyFileSync(from, to);
    }

    const md = renderMarkdown(payload);
    writeFileAtomic(join(dir, 'note.md'), md);
  }

  #removeArchive(id) {
    const dir = resolve(this.paths.archive, id);
    // 防御：任何情况下都不允许越出 archive/ 根目录
    const rootWithSep = resolve(this.paths.archive) + sep;
    if (!dir.startsWith(rootWithSep)) return false;
    mkdirSync(this.paths.archive, { recursive: true });
    try {
      rmSync(dir, { recursive: true, force: true });
      return true;
    } catch {
      return false;
    }
  }

  /* ---------------- 持久化 ---------------- */

  #persistSeen() {
    if (this.#seenDirty) return false;
    this.#seenDirty = true;
    // 合并同一 tick 内的多次写入
    setImmediate(() => {
      this.#seenDirty = false;
      try {
        writeFileAtomic(this.paths.seen, `${JSON.stringify(this.seen)}\n`);
      } catch {
        /* 记账失败不影响已落盘内容；下次写入会重试 */
      }
    });
    return true;
  }

  #persistCache() {
    if (this.cache === null) return;
    try {
      writeFileAtomic(
        this.paths.cache,
        `${JSON.stringify({
          schema: 'note.archive-cache.v1',
          root: this.root,
          seq: this.cursor(),
          entries: this.cache,
        })}\n`,
      );
    } catch {
      /* 缓存写失败可接受：下次重建 */
    }
  }
}

/* ------------------------------------------------------------------ 辅助 */

/** 从正文中提取行内 #标签（支持中英文与 / 嵌套，排除 URL 锚点与纯十六进制色值）。 */
export function extractInlineTags(text) {
  if (typeof text !== 'string' || !text.includes('#')) return [];
  const out = [];
  const seen = new Set();
  const re = /(^|[\s,，。；;：:(\[（【])#([\p{L}\p{N}_][\p{L}\p{N}_/\-]{0,31})/gu;
  let m;
  while ((m = re.exec(text)) !== null) {
    const tag = m[2].replace(/\/+$/, '');
    if (!tag || /^\d+$/.test(tag) || (/\d/.test(tag) && /^(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.test(tag))) continue;
    const low = tag.toLowerCase();
    if (seen.has(low)) continue;
    seen.add(low);
    out.push(tag);
    if (out.length >= 20) break;
  }
  return out;
}

function hasTag(entry, tagLower) {
  for (const t of entry.tags ?? []) {
    if (t.toLowerCase() === tagLower) return true;
  }
  for (const t of entry.inlineTags ?? extractInlineTags(entry.text)) {
    if (t.toLowerCase() === tagLower) return true;
  }
  return false;
}

function matchesQuery(entry, q) {
  if (entry.textLower.includes(q)) return true;
  if (entry.id.toLowerCase().includes(q)) return true;
  if (entry.category && entry.category.toLowerCase().includes(q)) return true;
  for (const tag of entry.tags ?? []) {
    if (tag.toLowerCase().includes(q)) return true;
  }
  for (const tag of entry.inlineTags ?? []) {
    if (tag.toLowerCase().includes(q)) return true;
  }
  return false;
}

function isCacheEntry(e) {
  return e && typeof e === 'object' && typeof e.id === 'string' && Number.isInteger(e.updatedAt);
}

export function toCacheEntry(payload) {
  if (!payload || typeof payload !== 'object') return null;
  if (typeof payload.id !== 'string' || !Number.isInteger(payload.updatedAt)) return null;
  const text = typeof payload.text === 'string' ? payload.text : '';
  return {
    id: payload.id,
    seq: Number.isInteger(payload.seq) ? payload.seq : 0,
    createdAt: payload.createdAt ?? payload.updatedAt,
    updatedAt: payload.updatedAt,
    deletedAt: payload.deletedAt ?? null,
    lane: payload.lane === 'note' ? 'note' : 'chat',
    source: payload.source === 'desktop' ? 'desktop' : 'phone',
    text,
    textLower: text.toLowerCase(),
    excerpt: text.length > 200 ? `${text.slice(0, 200)}…` : text,
    category: normalizeCategoryName(payload.category),
    tags: Array.isArray(payload.tags) ? payload.tags.filter((t) => typeof t === 'string') : [],
    inlineTags: extractInlineTags(text),
    pinned: payload.pinned === true,
    imageCount: Array.isArray(payload.images) ? payload.images.length : 0,
    images: Array.isArray(payload.images) ? payload.images : [],
    deviceId: typeof payload.deviceId === 'string' ? payload.deviceId : '',
    localOnly: payload.localOnly === true || payload.extra?.localOnly === true,
  };
}

/** 规范化记录 → 磁盘 payload（字段顺序固定，便于人眼 diff）。 */
export function serializeMessage(message, files = [], outboxDir = null) {
  const images = (message.images ?? []).map((img) => {
    const written = files.find((f) => f.name === img.name);
    let bytes = written?.bytes ?? img.bytes ?? null;
    let sha256 = written?.sha256 ?? img.sha256 ?? null;

    // 两阶段上传时（图片先到、文本后到），file 元数据只能从 outbox 里已落盘的字节补出来。
    // 这两个字段是**完整性凭据**：写进 payload 就要是真的，宁可现算，不要留 null。
    if ((bytes === null || sha256 === null) && outboxDir) {
      const path = join(outboxDir, img.name);
      try {
        if (existsSync(path)) {
          const data = readFileSync(path);
          bytes = data.length;
          sha256 ??= createHash('sha256').update(data).digest('hex');
        }
      } catch {
        /* 读不到就保持原样（宁可缺字段，不要谎报） */
      }
    }

    return {
      name: img.name,
      w: img.w ?? null,
      h: img.h ?? null,
      bytes,
      sha256,
    };
  });
  const out = {
    schema: STORE_SCHEMA,
    id: message.id,
    seq: Number.isInteger(message.seq) ? message.seq : 0,
    createdAt: message.createdAt,
    updatedAt: message.updatedAt,
    deletedAt: message.deletedAt ?? null,
    tzOffsetMin: message.tzOffsetMin ?? null,
    lane: message.lane,
    source: message.source,
    localOnly: message.localOnly === true,
    text: message.text,
    category: normalizeCategoryName(message.category),
    tags: message.tags ?? [],
    ...(message.pinned === true ? { pinned: true } : {}),
    images,
    deviceId: message.deviceId ?? '',
    v: message.v ?? 1,
  };
  if (message.extra) out.extra = message.extra;
  return out;
}

/** 导出信封 note.export.v1：只增不改。 */
export function renderMarkdown(payload, { tzOffsetMin = null } = {}) {
  const offset = Number.isFinite(payload.tzOffsetMin) ? payload.tzOffsetMin : tzOffsetMin;
  const lines = [
    '---',
    `id: ${payload.id}`,
    `created: ${formatLocal(payload.createdAt, offset)}`,
    `updated: ${formatLocal(payload.updatedAt, offset)}`,
    `lane: ${payload.lane}`,
    `source: ${payload.source}`,
  ];
  if (payload.deletedAt !== null && payload.deletedAt !== undefined) {
    lines.push(`deleted: ${formatLocal(payload.deletedAt, offset)}`);
  }
  if (payload.category) lines.push(`category: ${payload.category}`);
  if (payload.pinned === true) lines.push('pinned: true');
  if (payload.tags?.length) lines.push(`tags: [${payload.tags.join(', ')}]`);
  const images = payload.images ?? [];
  if (images.length > 0) {
    lines.push('images:');
    for (const img of images) lines.push(`  - attachments/${img.name}`);
  }
  lines.push(`schema: ${EXPORT_SCHEMA}`);
  lines.push('---');
  lines.push('');

  // 正文原样保留：不做 Markdown 转义、不折叠换行、不 trim 首尾之外的任何字符
  lines.push(payload.text ?? '');

  if (images.length > 0) {
    lines.push('');
    for (const img of images) lines.push(`![](attachments/${img.name})`);
  }
  lines.push('');
  return lines.join('\n');
}

/**
 * 本地时间格式化：给定 tzOffsetMin（东八区 = 480）就用该固定偏移渲染，
 * 否则用服务器本地时区。
 */
export function formatLocal(ms, tzOffsetMin = null) {
  const offset = Number.isFinite(tzOffsetMin) ? tzOffsetMin : -new Date(ms).getTimezoneOffset();
  const d = new Date(ms + offset * 60_000);
  const p = (n, w = 2) => String(n).padStart(w, '0');
  const sign = offset >= 0 ? '+' : '-';
  const abs = Math.abs(offset);
  return (
    `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())} ` +
    `${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())} ` +
    `${sign}${p(Math.floor(abs / 60))}${p(abs % 60)}`
  );
}

/** 供索引页/网页使用的本地时间（不带时区后缀）。 */
export function formatShort(ms, tzOffsetMin = null) {
  return formatLocal(ms, tzOffsetMin).slice(0, 19);
}

export function isPrivateHost(host) {
  const h = String(host ?? '')
    .replace(/^\[|\]$/g, '')
    .toLowerCase();
  if (!h) return false;
  if (h === 'localhost' || h.endsWith('.local') || h.endsWith('.lan')) return true;
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  if (!m) return false;
  const [a, b] = [Number(m[1]), Number(m[2])];
  if ([a, b, Number(m[3]), Number(m[4])].some((n) => n > 255)) return false;
  if (a === 10) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 169 && b === 254) return true;
  if (a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT / Tailscale 段
  return false;
}

/** 统计目录占用（用于首页显示归档体积）。 */
export function dirSize(path) {
  let total = 0;
  try {
    for (const name of readdirSync(path)) {
      const p = join(path, name);
      const st = statSync(p);
      total += st.isDirectory() ? dirSize(p) : st.size;
    }
  } catch {
    /* 忽略 */
  }
  return total;
}

export function relativeTo(root, path) {
  return relative(root, path).split(sep).join('/');
}
