// NoteDrop 接收端 — 服务本体（可被 CLI 与测试直接调用）
//
//   const app = await startReceiver({ cfg, consoleLog:false });
//   await app.close();
//
// 职责：
//   1. 接收手机上传（multipart，文本 + 图片），幂等落盘
//   2. 本地网页：归档索引 / 速传复制页 / 单条详情 / 导出
//   3. 长轮询 /api/v1/channel，让「电脑 → 手机」实时成为可能
//   4. 把「新内容到达」推给托盘应用（loopback；托盘不在线也照常接收）
//
// 安全模型（写清楚，避免以后误开）：
//   - 监听 0.0.0.0，但非私有网段来源一律 403；
//   - 局域网接口一律要求 X-Note-Token，常量时间比较；
//   - 只有 127.0.0.1 / ::1 被视为「本机」，可免令牌访问页面与写接口；
//   - 不做 TLS、不做公网端口映射；要跨公网请自行上 WireGuard/Tailscale。

import { execFileSync } from 'node:child_process';
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { EventEmitter } from 'node:events';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readFileSync as readF,
  createReadStream,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { createServer, request as httpRequest } from 'node:http';
import { networkInterfaces, tmpdir } from 'node:os';
import { basename, join } from 'node:path';

import { TRAY_PORT, shouldNotify } from './config.mjs';
import {
  EXPORT_SCHEMA,
  Store,
  dirSize,
  isPrivateHost,
  normalizePayload,
  writeFileAtomic,
} from './store.mjs';
import { boundaryOf, fileFields, parseMultipart, payloadField } from './multipart.mjs';
import { Logger, shortText } from './log.mjs';
import { decodeDesktopImages } from './desktop-images.mjs';
import { readTransferPolicy, setTransferPolicy, markPrivateMessage } from './transfer-policy.mjs';
import {applyPhoneMode} from './mode-control.mjs';
import {
  CATEGORY_CONTROL_TAG,
  addCategory,
  buildGeneralCategoryControlPayload,
  deleteCategory,
  mergeRemoteCategories,
  normalizeCategoryMode,
  normalizeCategoryName,
  readCategories,
  renameCategory,
  reorderCategories,
} from './categories.mjs';
import { readIndex } from './ocr.mjs';
import { encodeQrMatrix } from './qrcode.mjs';
import { archiveView } from './archive-view.mjs';
import { errorPage, indexPage, messagePage, pairPage, peekPage } from './web.mjs';
import { exportAll, renderMergedMarkdown, renderSingleHtml } from './exporter.mjs';

const JSON_HEADERS = {
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'no-store',
};

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1']);

function extractHostname(hostHeader) {
  const raw = String(hostHeader ?? '').trim().toLowerCase();
  if (!raw) return '';
  if (raw.startsWith('[')) {
    const end = raw.indexOf(']');
    return end > 1 ? raw.slice(1, end) : '';
  }
  const colon = raw.indexOf(':');
  return colon >= 0 ? raw.slice(0, colon) : raw;
}

/**
 * 防 DNS Rebinding 与跨站 CSRF：
 *  - Host 头若存在必须指向本机回环名（127.0.0.1 / localhost / [::1]）；
 *  - Origin 头若存在必须为本机回环来源（拒绝外部域名与 sandboxed null origin）；
 *  - Sec-Fetch-Site 头拒绝 cross-site；
 *  - 写接口强制要求 Content-Type 为 application/json，阻断 text/plain / form 简单跨站 POST。
 */
function checkLoopbackGuard(req, { requireJson = false } = {}) {
  const hostHeader = req.headers.host;
  if (hostHeader !== undefined) {
    const host = extractHostname(hostHeader);
    if (!LOOPBACK_HOSTS.has(host)) {
      return { status: 403, error: 'forbidden-host' };
    }
  }
  const originHeader = req.headers.origin;
  if (originHeader !== undefined) {
    let originHost = '';
    try {
      const parsed = new URL(String(originHeader));
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        originHost = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
      }
    } catch {
      originHost = '';
    }
    if (!LOOPBACK_HOSTS.has(originHost)) {
      return { status: 403, error: 'forbidden-origin' };
    }
  }
  const fetchSite = String(req.headers['sec-fetch-site'] ?? '').trim().toLowerCase();
  if (fetchSite && !['same-origin', 'same-site', 'none'].includes(fetchSite)) {
    return { status: 403, error: 'forbidden-cross-site' };
  }
  if (requireJson) {
    const mediaType = String(req.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
    if (mediaType !== 'application/json') {
      return { status: 415, error: 'json-content-type-required' };
    }
  }
  return null;
}

/**
 * 启动接收端。
 * @param {{cfg:object, consoleLog?:boolean, port?:number}} opts
 * @returns {Promise<{port:number, lanIp:string, addresses:Array<{name:string,address:string,kind:string}>, url:string, store:object, logger:object, close:()=>Promise<void>}>}
 */
export async function startReceiver({ cfg, consoleLog = true, port }) {
  if (Number.isInteger(port) && port > 0 && port < 65536) cfg.port = port;

  const store = new Store(cfg);
  let volume = 0, measuredAt = 0;
  function archiveVolume() {
    if (Date.now() - measuredAt > 60000) {
      volume = dirSize(cfg.archiveRoot);
      measuredAt = Date.now();
    }
    return volume;
  }
  const archiveVersion = () => [startedAt, store.cursor(), Math.floor(Date.now()/60000)].join('-');
  const logger = new Logger({ dir: store.paths.logs, console: consoleLog });
  const events = new EventEmitter();
  events.setMaxListeners(64);

  const ADDRESSES = detectAddresses();
  const LAN_IP = detectLanIp(ADDRESSES);
  const startedAt = Date.now();
  const deliveryPath = join(store.paths.state, 'relay-delivery.json');
  let relayDelivery = cfg.relayMode && existsSync(deliveryPath)
    ? JSON.parse(readFileSync(deliveryPath, 'utf8')) : { phone: 0, desktop: 0 };

  function incrementalPage(lane, sinceSeq, limit, { pinnedFirst = false } = {}) {
    if (sinceSeq === null) return { cursor: store.cursor(), messages: store.list({ lane, limit, pinnedFirst }) };
    const messages = store.list({ lane, sinceSeq, limit: 0, includeDeleted: true, includeControl: true })
      .sort((a, b) => a.seq - b.seq).slice(0, limit);
    return { messages, cursor: messages.at(-1)?.seq ?? sinceSeq };
  }

  function publishGeneralCategoryControl(catalog) {
    if (cfg.relayMode || !catalog || catalog.mode !== 'general') return;
    const text = buildGeneralCategoryControlPayload(catalog);
    const control = store.recordOutgoing(
      { text, lane: 'chat', localOnly: false, tags: [CATEGORY_CONTROL_TAG] },
      { tzOffsetMin: -new Date().getTimezoneOffset(), sendMode: 'cloud' },
    );
    events.emit('message', control);
  }

  async function handleCategoriesGet(res, url) {
    const modeParam = url.searchParams.get('mode') ?? 'direct';
    const mode = normalizeCategoryMode(modeParam);
    if (!mode) {
      sendJson(res, 400, { ok: false, error: 'invalid-category-mode' });
      return;
    }
    if (cfg.relayMode && mode === 'private') {
      sendJson(res, 403, { ok: false, error: 'private-categories-forbidden-on-relay' });
      return;
    }
    const catalog = readCategories(cfg.archiveRoot, mode);
    sendJson(res, 200, { ok: true, ...catalog });
  }

  async function handleCategoriesPost(req, res) {
    let body;
    try {
      body = JSON.parse((await readBody(req, 64 * 1024)).toString('utf8'));
    } catch {
      sendJson(res, 400, { ok: false, error: 'bad-json' });
      return;
    }
    const mode = normalizeCategoryMode(body?.mode ?? 'direct');
    if (!mode) {
      sendJson(res, 400, { ok: false, error: 'invalid-category-mode' });
      return;
    }
    if (cfg.relayMode && mode === 'private') {
      sendJson(res, 403, { ok: false, error: 'private-categories-forbidden-on-relay' });
      return;
    }
    const localOnly = mode === 'private';
    const action = typeof body?.action === 'string' ? body.action : '';
    let result;
    let affected = 0;
    if (action === 'add') {
      result = addCategory(cfg.archiveRoot, mode, body?.name);
    } else if (action === 'rename') {
      result = renameCategory(cfg.archiveRoot, mode, body?.oldName, body?.newName);
      if (result.ok && result.changed) {
        const updated = store.renameCategoryRecords(localOnly, result.oldName, result.newName);
        affected = updated.length;
        for (const msg of updated) events.emit('message', msg);
        if (affected > 0) scheduleIndexRebuild();
      }
    } else if (action === 'delete') {
      result = deleteCategory(cfg.archiveRoot, mode, body?.name);
      if (result.ok && result.changed) {
        const updated = store.clearCategoryRecords(localOnly, result.name);
        affected = updated.length;
        for (const msg of updated) events.emit('message', msg);
        if (affected > 0) scheduleIndexRebuild();
      }
    } else if (action === 'reorder') {
      result = reorderCategories(cfg.archiveRoot, mode, body?.items);
    } else if (action === 'sync') {
      result = mergeRemoteCategories(cfg.archiveRoot, mode, body);
      if (!result.ok) {
        sendJson(res, 400, { ok: false, error: result.error });
        return;
      }
      sendJson(res, 200, { ok: true, updated: result.updated, ...result.catalog });
      return;
    } else {
      sendJson(res, 400, { ok: false, error: 'invalid-category-action' });
      return;
    }
    if (!result.ok) {
      sendJson(res, 400, { ok: false, error: result.error });
      return;
    }
    if (result.changed && mode === 'general') {
      publishGeneralCategoryControl(result.catalog);
    }
    sendJson(res, 200, { ok: true, changed: result.changed === true, affected, ...result.catalog });
  }

  /* ---------------- 小工具 ---------------- */

  /**
   * 列出所有手机可能连得上的地址。
   *
   * 为什么不再只挑一个：手机连上来的路径不止"同一个 Wi-Fi"一种。
   * 装了 Tailscale / ZeroTier 这类虚拟内网之后，电脑会多出一个 100.64/10 之类地址，
   * 那条路在外网也能用。只打印一个地址，会让用户以为"不在家就没法用"。
   *
   * 每条都标注 kind，让用户自己挑对的那一行，而不是靠猜。
   */
  function detectAddresses() {
    const out = [];
    for (const [name, addrs] of Object.entries(networkInterfaces() ?? {})) {
      for (const addr of addrs ?? []) {
        if (addr.family !== 'IPv4' || addr.internal) continue;
        if (!isPrivateHost(addr.address)) continue;
        if (/^169\.254\./.test(addr.address)) continue; // 链路本地，连不通
        // 100.64/10 是 CGNAT 段，Tailscale 之类虚拟内网的默认地址就在里面
        const isVirtualNet = /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(addr.address);
        const looksLikeVm = /vmware|virtualbox|vethernet|hyper-v|wsl|loopback|docker|virtual/i.test(name);
        out.push({ name, address: addr.address, kind: isVirtualNet ? 'virtual' : looksLikeVm ? 'vm' : 'lan' });
      }
    }
    const rank = { virtual: 0, lan: 1, vm: 2 };
    out.sort((a, b) => rank[a.kind] - rank[b.kind] || a.address.localeCompare(b.address));
    return out;
  }

  /** 兼容旧调用：挑一个"最像正常局域网"的地址。 */
  function detectLanIp(addresses) {
    const preferred =
      addresses.find((c) => c.kind === 'lan' && /^192\.168\./.test(c.address)) ??
      addresses.find((c) => c.kind === 'lan') ??
      addresses.find((c) => c.kind === 'virtual') ??
      addresses[0];
    return preferred?.address ?? '127.0.0.1';
  }

  function listLanAddresses() {
    const all = detectAddresses();
    const usable = all.filter((a) => a.kind !== 'vm');
    const chosen = usable.length ? usable : all;
    return chosen.map((a) => ({
      ip: a.address,
      name: a.name,
      kind: a.kind === 'virtual' ? 'tailscale' : a.kind,
    }));
  }

  function checkWindowsFirewall(port) {
    if (process.platform !== 'win32') {
      return { ok: null, detail: '非 Windows 平台（跳过防火墙检测）' };
    }
    try {
      const out = execFileSync(
        'netsh',
        ['advfirewall', 'firewall', 'show', 'rule', 'name=all', 'dir=in'],
        { encoding: 'utf8', timeout: 3000, windowsHide: true, maxBuffer: 4 * 1024 * 1024 },
      );
      const hasPort = new RegExp(`\\b${port}\\b`).test(out) || /NoteDrop/i.test(out);
      return hasPort
        ? { ok: true, detail: `已检测到端口 ${port} / NoteDrop 入站放行规则` }
        : { ok: false, detail: `未检测到端口 ${port} 的入站放行规则（局域网手机若连不上，请执行下方放行命令）` };
    } catch {
      return { ok: null, detail: `无法自动读取防火墙规则（可按需运行下方端口 ${port} 放行命令）` };
    }
  }

  function collectDiagnostics({ cfg: currentCfg, port, addresses }) {
    const major = Number(String(process.versions.node).split('.')[0]) || 0;
    let relay = { configured: false, detail: '未启用云中转（仅局域网 / Tailscale 隐私直连）' };
    try {
      const statusFile = join(currentCfg.archiveRoot, 'state', 'relay-status.json');
      if (existsSync(statusFile)) {
        const st = JSON.parse(readFileSync(statusFile, 'utf8'));
        relay = {
          configured: true,
          online: Boolean(st?.connected || st?.ok || st?.status === 'online'),
          detail: st?.message || st?.status || '已配置云中转桥接',
        };
      }
    } catch {
      relay = { configured: true, detail: '已检测到云中转状态文件（待下次同步刷新）' };
    }
    return {
      ok: true,
      node: { version: `v${process.versions.node}`, major, recommended: major >= 22 },
      port,
      addresses,
      firewall: checkWindowsFirewall(port),
      relay,
    };
  }

  function readBody(req, maxBytes) {
    return new Promise((resolve, reject) => {
      const chunks = [];
      let size = 0;
      req.on('data', (chunk) => {
        size += chunk.length;
        if (size > maxBytes) {
          reject(Object.assign(new Error('payload-too-large'), { code: 'too-large' }));
          req.destroy();
          return;
        }
        chunks.push(chunk);
      });
      req.on('end', () => resolve(Buffer.concat(chunks)));
      req.on('error', reject);
    });
  }

  function isLoopback(req) {
    const addr = req.socket.remoteAddress ?? '';
    return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';
  }

  function tokenMatches(provided, expected) {
    if (typeof provided !== 'string' || provided.length === 0) return false;
    const a = Buffer.from(provided);
    const b = Buffer.from(expected);
    if (a.length !== b.length) return false;
    return timingSafeEqual(a, b);
  }

  function headerToken(req) {
    const h = req.headers['x-note-token'];
    if (typeof h === 'string' && h.length > 0) return h;
    try {
      return new URL(req.url ?? '/', 'http://x').searchParams.get('token') ?? '';
    } catch {
      return '';
    }
  }

  function sendJson(res, status, value) {
    const body = Buffer.from(JSON.stringify(value), 'utf8');
    res.writeHead(status, { ...JSON_HEADERS, 'Content-Length': body.length });
    res.end(body);
  }

  function sendHtml(res, status, html) {
    const body = Buffer.from(html, 'utf8');
    res.writeHead(status, {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Length': body.length,
      'Cache-Control': 'no-store',
    });
    res.end(body);
  }

  /** 原子替换：tmp → rename，失败则 copy（与 store 内同一铁律） */
  function replaceFile(from, to) {
    try {
      renameSync(from, to);
    } catch {
      copyFileSync(from, to);
      try {
        unlinkSync(from);
      } catch {
        /* ignore */
      }
    }
  }

  function tempFileFor(name) {
    const dir = join(tmpdir(), 'notedrop-incoming');
    mkdirSync(dir, { recursive: true });
    const tag = createHash('sha1').update(name).digest('hex').slice(0, 8);
    return join(dir, `${Date.now().toString(36)}-${tag}.bin`);
  }

  function sha256Of(buf) {
    return createHash('sha256').update(buf).digest('hex');
  }

  /* ---------------- 通知托盘 ----------------
   * 托盘是「体验增益」不是依赖：连不上就静默跳过，接收功能不受影响。
   */
  function notifyTray(message, label) {
    // 该不该打扰由 config.shouldNotify 决定（只弹手机的「速传」），
    // 规则写在那边并单独测，避免"通知策略"散落在接收流程里。
    if (!shouldNotify(message, cfg)) return;
    const rawText = typeof message.text === 'string' ? message.text : '';
    const fullText = rawText.length > 32768 ? rawText.slice(0, 32768) : rawText;
    const body = Buffer.from(
      JSON.stringify({
        title: label ? `NoteDrop · ${label}` : 'NoteDrop',
        text: shortText(rawText, 120),
        fullText,
        lane: message.lane,
        id: message.id,
        hasImages: (message.images?.length ?? 0) > 0,
      }),
      'utf8',
    );
    const req = httpRequest(
      {
        host: '127.0.0.1',
        port: TRAY_PORT,
        path: '/notify',
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Content-Length': body.length },
        timeout: 700,
      },
      (res) => res.resume(),
    );
    req.on('error', () => {});
    req.on('timeout', () => req.destroy());
    req.end(body);
  }

  /* ---------------- 索引页（派生视图，坏了能重建） ---------------- */

  let indexTimer = null;

  function scheduleIndexRebuild() {
    if (cfg.relayMode) return;
    if (indexTimer) return;
    indexTimer = setTimeout(() => {
      indexTimer = null;
      try {
        rebuildIndexFile();
      } catch (e) {
        logger.warn(`index rebuild failed: ${e?.message}`);
      }
    }, 2000);
    indexTimer.unref?.();
  }

  function allKnownCategories() {
    const seen = new Set();
    const out = [];
    for (const m of ['private', 'general']) {
      for (const name of readCategories(cfg.archiveRoot, m).items) {
        if (!seen.has(name)) { seen.add(name); out.push(name); }
      }
    }
    return out;
  }

  function rebuildIndexFile(refreshSeconds = 5) {
    const html = indexPage({
      entries: store.list({ pinnedFirst: true, limit: 500 }),
      stats: store.stats(),
      heatmap: store.heatmap(84),
      allTags: store.allTags(30),
      tag: '',
      lane: '',
      query: '',
      category: '',
      categories: allKnownCategories(),
      laneNames: cfg.laneNames,
      volumeBytes: archiveVolume(),
      baseUrl: `http://${LAN_IP}:${cfg.port}`,
      refreshSeconds,
    });
    const target = join(cfg.archiveRoot, 'index.html');
    writeFileSync(`${target}.tmp`, html, 'utf8');
    replaceFile(`${target}.tmp`, target);
  }

  /* ---------------- 上传 ---------------- */

  /**
   * 手机端发文本：请求体就是一条 note 记录的 JSON（不用 multipart）。
   *
   * 为什么不用 multipart：手机端把图片单独按二进制 POST 上来（见下），文本单独一份 JSON，
   * 两边代码都简单，重试粒度也更细（重传一张图不用把整条记录再编一遍）。
   * 代价是「文本可能先于图片到达」——所以这里允许缺附件，归档视图等图片到齐后由
   * rewriteArchive 补写一次，而 outbox 里的原始字节始终是最后防线。
   */
  async function handleJsonMessage(req, res, relayRole = null) {
    const body = await readBody(req, cfg.maxRequestBytes);
    let parsed = null;
    try {
      parsed = JSON.parse(body.toString('utf8'));
    } catch {
      sendJson(res, 400, { ok: false, error: 'payload-not-json' });
      return;
    }

    const normalized = normalizePayload(parsed);
    if (!normalized.ok) {
      logger.warn(`reject payload: ${normalized.error}`);
      sendJson(res, 400, { ok: false, error: normalized.error });
      return;
    }
    const message = normalized.message;
    if (!cfg.relayMode && /^100\.(6[4-9]|[7-9][0-9]|1[01][0-9]|12[0-7])\./.test(req.socket.remoteAddress?.replace('::ffff:', '') ?? '')) {
      message.localOnly = true; markPrivateMessage(cfg.archiveRoot, message.id);
    }
    if (cfg.relayMode && message.localOnly) { sendJson(res,403,{ok:false,error:'private-message-cannot-use-relay'});return; }
    if (relayRole && message.source !== relayRole) {
      sendJson(res, 403, { ok: false, error: 'wrong-device-role' });
      return;
    }
    if (relayRole) {
      const previous = store.get(message.id);
      if (previous && previous.source !== relayRole) {
        sendJson(res, 403, { ok: false, error: 'message-owned-by-other-device' });
        return;
      }
    }

    if (store.isDuplicate(message.id, message.updatedAt)) {
      sendJson(res, 200, { ok: true, duplicate: true, id: message.id, seq: store.get(message.id)?.seq, cursor: store.cursor() });
      return;
    }
    if (cfg.maxStoreBytes && dirSize(cfg.archiveRoot) + body.length * 4 > cfg.maxStoreBytes) {
      sendJson(res, 507, { ok: false, error: 'relay-storage-full' }); return;
    }

    const result = store.ingest(message, [], { filesMayFollow: true });
    logger.info(
      `recv id=${message.id} status=${result.status} lane=${message.lane} chars=${message.text.length} images=${message.images.length} from=${req.socket.remoteAddress}`,
    );
    events.emit('message', message);
    scheduleIndexRebuild();
    notifyTray(message, result.status === 'deleted' ? '删除' : '');
    sendJson(res, 200, {
      ok: true,
      id: message.id,
      status: result.status,
      cursor: store.cursor(),
      seq: result.seq,
    });
  }

  /** 手机端发一张图片：请求体就是原始字节，不套任何容器格式。 */
  async function handleAttachmentUpload(req, res, noteId, fileName, relayRole = null) {
    const startedAt = Date.now(); // 区分「传得慢」和「根本没连上」
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(noteId)) {
      sendJson(res, 400, { ok: false, error: 'bad-id' });
      return;
    }
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(fileName) ||
        !/\.(jpe?g|png|webp|gif|heic|heif)$/i.test(fileName)) {
      sendJson(res, 400, { ok: false, error: 'bad-attachment-name' });
      return;
    }
    const declared = Number(req.headers['content-length'] ?? 0);
    if (Number.isFinite(declared) && declared > cfg.maxAttachmentBytes) {
      sendJson(res, 413, { ok: false, error: 'too-large', limit: cfg.maxAttachmentBytes });
      return;
    }

    const bytes = await readBody(req, cfg.maxAttachmentBytes);
    // 诊断开关：模拟慢链路（Tailscale 走中继时就是这种情形），用来复现客户端超时行为。
    const slowMs = Number(process.env.NOTEDROP_SLOW_UPLOAD_MS ?? 0);
    if (slowMs > 0) await new Promise((r) => setTimeout(r, slowMs));
    if (relayRole) {
      const message = store.get(noteId);
      if (!message || message.source !== relayRole || !message.images?.some(i => i.name === fileName)) {
        sendJson(res, 409, { ok: false, error: 'send-metadata-first' }); return;
      }
      const declaredImage = message.images.find(i => i.name === fileName);
      if ((declaredImage.bytes && declaredImage.bytes !== bytes.length) ||
          (declaredImage.sha256 && declaredImage.sha256 !== sha256Of(bytes))) {
        sendJson(res, 400, { ok: false, error: 'attachment-integrity-failed' }); return;
      }
    }
    if (cfg.maxStoreBytes && dirSize(cfg.archiveRoot) + bytes.length * 3 > cfg.maxStoreBytes) {
      sendJson(res, 507, { ok: false, error: 'relay-storage-full' }); return;
    }
    const dir = join(store.paths.outbox, noteId);
    mkdirSync(dir, { recursive: true });
    writeFileAtomic(join(dir, fileName), bytes);
    logger.info(`attachment id=${noteId} name=${fileName} bytes=${bytes.length} ms=${Date.now() - startedAt}`);

    // 元数据可能已经先到了：补写一次归档视图，让图片立刻能在电脑上看到
    if (store.get(noteId)) store.rewriteArchive(noteId);
    sendJson(res, 200, { ok: true, id: noteId, name: fileName, bytes: bytes.length });
  }

  /** 兼容路径：multipart（文本与文件一次性提交）。手机端现在不用，保留给脚本与调试。 */
  async function handleMultipartUpload(req, res) {
    const contentLength = Number(req.headers['content-length'] ?? 0);
    if (Number.isFinite(contentLength) && contentLength > cfg.maxRequestBytes) {
      sendJson(res, 413, { ok: false, error: 'too-large' });
      return;
    }
    const boundary = boundaryOf(req.headers['content-type']);
    if (!boundary) {
      sendJson(res, 400, { ok: false, error: 'not-multipart' });
      return;
    }

    const body = await readBody(req, cfg.maxRequestBytes);
    const parts = parseMultipart(body, boundary);
    const payloadResult = payloadField(parts);
    if (!payloadResult.ok) {
      sendJson(res, 400, { ok: false, error: payloadResult.error });
      return;
    }

    const normalized = normalizePayload(payloadResult.value);
    if (!normalized.ok) {
      logger.warn(`reject payload: ${normalized.error}`);
      sendJson(res, 400, { ok: false, error: normalized.error });
      return;
    }
    const message = normalized.message;

    if (store.isDuplicate(message.id, message.updatedAt)) {
      sendJson(res, 200, { ok: true, duplicate: true, id: message.id, seq: store.get(message.id)?.seq, cursor: store.cursor() });
      return;
    }

    const expected = new Set((message.images ?? []).map((i) => i.name));
    const staged = [];
    try {
      for (const f of fileFields(parts)) {
        const name = f.filename ?? '';
        if (!expected.has(name)) {
          logger.warn(`ignore unexpected file filename=${name}`);
          continue;
        }
        const tempPath = tempFileFor(name);
        writeFileSync(tempPath, f.data);
        staged.push({ name, tempPath, bytes: f.data.length, sha256: sha256Of(f.data) });
      }

      const missing = [...expected].filter((name) => !staged.some((s) => s.name === name));
      if (missing.length > 0) {
        sendJson(res, 400, { ok: false, error: 'missing-files', missing });
        return;
      }

      const result = store.ingest(message, staged);
      if (result.status !== 'duplicate') {
        logger.info(
          `recv id=${message.id} status=${result.status} lane=${message.lane} chars=${message.text.length} files=${staged.length} from=${req.socket.remoteAddress}`,
        );
        events.emit('message', message);
        scheduleIndexRebuild();
        notifyTray(message, result.status === 'deleted' ? '删除' : '');
      }
      sendJson(res, 200, {
        ok: true,
        id: message.id,
        status: result.status,
        cursor: store.cursor(),
      });
    } finally {
      for (const s of staged) {
        try {
          rmSync(s.tempPath, { force: true });
        } catch {
          /* ignore */
        }
      }
    }
  }

  /* ---------------- 文件与导出 ---------------- */

  function serveFile(res, id, name) {
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(id) || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(name)) {
      sendJson(res, 400, { ok: false, error: 'bad-path' });
      return;
    }
    const path = join(store.paths.outbox, id, name);
    if (!existsSync(path)) {
      sendJson(res, 404, { ok: false, error: 'file-not-found' });
      return;
    }
    const st = statSync(path);
    res.writeHead(200, {
      'Content-Type': contentTypeOf(name),
      'Content-Length': st.size,
      'Cache-Control': 'private, max-age=60',
    });
    res.end(readF(path));
  }

  function contentTypeOf(name) {
    const low = name.toLowerCase();
    if (low.endsWith('.png')) return 'image/png';
    if (low.endsWith('.jpg') || low.endsWith('.jpeg')) return 'image/jpeg';
    if (low.endsWith('.webp')) return 'image/webp';
    if (low.endsWith('.gif')) return 'image/gif';
    if (low.endsWith('.heic') || low.endsWith('.heif')) return 'image/heic';
    return 'application/octet-stream';
  }

  async function handleExport(res, url) {
    const format = (url.searchParams.get('format') ?? 'md').toLowerCase();
    const id = url.searchParams.get('id');
    const allowed = id ? ['md', 'html', 'pdf'] : ['md', 'html', 'single-html', 'zip'];
    if (!allowed.includes(format)) {
      sendJson(res, 400, { ok: false, error: 'unsupported-format' });
      return;
    }
    function finishExport(result) {
      if (url.searchParams.get('download') !== '1') {
        sendJson(res, 200, { ok: true, ...result });
        return;
      }
      const content = createReadStream(result.file);
      const types = { md: 'text/markdown; charset=utf-8', html: 'text/html; charset=utf-8',
        'single-html': 'text/html; charset=utf-8', pdf: 'application/pdf', zip: 'application/zip' };
      res.writeHead(200, {
        'Content-Type': types[format],
        'Content-Disposition': `attachment; filename="${basename(result.file)}"`,
        'Content-Length': result.bytes,
        'X-Records': result.count ?? 1,
        'X-Attachments': result.attachments ?? 0,
        'Cache-Control': 'no-store',
      });
      content.on('error', error => res.destroy(error));
      res.on('close', () => content.destroy());
      content.pipe(res);
    }
    const stamp = new Date().toISOString().replace(/[:.]/g, '-') + '-' + randomUUID().slice(0, 8);
    const outDir = join(store.paths.exports, stamp);
    mkdirSync(outDir, { recursive: true });

    if (id) {
      const payload = store.get(id);
      if (!payload) {
        sendJson(res, 404, { ok: false, error: 'not-found' });
        return;
      }
      if (format === 'html') {
        const file = join(outDir, `note-${id}.html`);
        writeFileSync(file, await renderSingleHtml(payload, store), 'utf8');
        finishExport({ file, bytes: statSync(file).size });
        return;
      }
      if (format === 'pdf') {
        const { renderPdf } = await import('./pdf.mjs');
        const html = await renderSingleHtml(payload, store);
        const htmlFile = join(outDir, `note-${id}.html`);
        writeFileSync(htmlFile, html, 'utf8');
        try {
          const result = await renderPdf(htmlFile, join(outDir, `note-${id}.pdf`));
          finishExport({
            file: result.pdf,
            bytes: result.bytes,
            browser: result.browser,
          });
        } catch (e) {
          // PDF 失败不是「内部错误」——是这台机器上没有可用浏览器，如实告诉调用方
          logger.error(`pdf export failed: ${e?.message}`);
          sendJson(res, 500, { ok: false, error: `pdf-failed: ${e?.message}` });
        }
        return;
      }
      const file = join(outDir, `note-${id}.md`);
      writeFileSync(file, renderMergedMarkdown([payload]), 'utf8');
      finishExport({ file, bytes: statSync(file).size });
      return;
    }

    const result = await exportAll({
      format,
      store,
      outDir,
      logger,
      laneNames: cfg.laneNames,
      baseUrl: `http://${LAN_IP}:${cfg.port}`,
    });
    finishExport(result);
  }

  /* ---------------- 路由 ---------------- */

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://placeholder');
    const path = url.pathname;
    const loopback = isLoopback(req);
    const privateSource = loopback || isPrivateHost(req.socket.remoteAddress ?? '');

    try {
      if (!cfg.relayMode && !privateSource) {
        logger.warn(`403 non-private source ${req.socket.remoteAddress} ${req.method} ${path}`);
        sendJson(res, 403, { ok: false, error: 'non-private-source' });
        return;
      }

      /* ---- 本机专用：页面与写接口 ---- */
      if (loopback && !cfg.relayMode) {
        const isLocalWrite = req.method === 'POST' && (
          path === '/api/v1/categories' ||
          path === '/api/v1/transfer-policy' ||
          path === '/api/v1/desktop-message' ||
          path === '/api/v1/shutdown' ||
          /^\/api\/v1\/messages\/[^/]+\/category$/.test(path) ||
          /^\/api\/v1\/messages\/[^/]+\/(pin|promote)$/.test(path) ||
          /^\/api\/v1\/messages\/[^/]+\/checklist$/.test(path)
        );
        const isLocalSensitiveRead = path === '/api/v1/archive-version' || path === '/api/v1/pair' || path === '/api/v1/diagnostics' || path === '/api/v1/qr-matrix' || path === '/api/v1/desktop-history' ||
          path === '/api/v1/categories' || path === '/api/v1/transfer-policy' || path === '/api/v1/heatmap';
        if (isLocalWrite || isLocalSensitiveRead) {
          const blocked = checkLoopbackGuard(req, { requireJson: isLocalWrite });
          if (blocked) {
            logger.warn(`${blocked.status} loopback guard blocked ${req.method} ${path} reason=${blocked.error} host=${req.headers.host ?? '-'} origin=${req.headers.origin ?? '-'}`);
            sendJson(res, blocked.status, { ok: false, error: blocked.error });
            return;
          }
        }
        if (path === '/api/v1/archive-version' && req.method === 'GET') {
          sendJson(res, 200, {version: archiveVersion()});
          return;
        }
        if (path === '/' || path === '/index.html') {
          const q = url.searchParams.get('q') ?? '';
          const laneParam = url.searchParams.get('lane') ?? '';
          const lane = laneParam === 'chat' || laneParam === 'note' ? laneParam : '';
          const catParam = url.searchParams.get('category') ?? '';
          const categoryFilter = catParam === '' ? null : catParam;
          const tagParam = (url.searchParams.get('tag') ?? '').trim().replace(/^#/, '');
          const ocr = readIndex(cfg.archiveRoot);
          sendHtml(
            res,
            200,
            indexPage({
              ...archiveView(store.list({
                lane: lane || null, query: q, ocr, category: categoryFilter,
                tag: tagParam || null, pinnedFirst: true, limit: 0,
              }), url.searchParams),
              version: archiveVersion(), ocr,
              stats: store.stats(),
              heatmap: store.heatmap(84),
              allTags: store.allTags(30),
              tag: tagParam,
              lane,
              query: q,
              category: catParam,
              categories: allKnownCategories(),
              laneNames: cfg.laneNames,
              volumeBytes: archiveVolume(),
              baseUrl: `http://${LAN_IP}:${cfg.port}`,
              refreshSeconds: 5,
            }),
          );
          return;
        }
        if (path === '/peek') {
          sendHtml(res, 200, peekPage({ laneNames: cfg.laneNames, serverTime: startedAt, localWrite: true }));
          return;
        }
        if (path === '/api/v1/heatmap' && req.method === 'GET') {
          const days = Math.max(7, Math.min(Number(url.searchParams.get('days')) || 84, 365)) | 0;
          sendJson(res, 200, {
            ok: true,
            ...store.heatmap(days),
            stats: store.stats(),
            tags: store.allTags(30),
          });
          return;
        }
        if (path === '/api/v1/desktop-history' && req.method === 'GET') {
          const mode = url.searchParams.get('mode');
          const source = url.searchParams.get('source');
          const lane = url.searchParams.get('lane');
          const categoryParam = url.searchParams.get('category');
          const categoryFilter = categoryParam === null || categoryParam === '__all__' ? null : categoryParam;
          const tagParam = (url.searchParams.get('tag') ?? '').trim().replace(/^#/, '');
          const q = (url.searchParams.get('q') ?? '').slice(0, 300);
          const offset = Math.max(0, Math.min(Number(url.searchParams.get('offset')) || 0, 1000000)) | 0;
          const limit = Math.max(1, Math.min(Number(url.searchParams.get('limit')) || 100, 100)) | 0;
          const matches = store.list({ query: q, lane: ['chat','note'].includes(lane) ? lane : null, category: categoryFilter, tag: tagParam || null, pinnedFirst: true, limit: 0 })
            .filter(m => mode === 'direct' ? m.localOnly === true : mode === 'cloud' ? m.localOnly !== true : true)
            .filter(m => ['phone','desktop'].includes(source) ? m.source === source : true)
            .filter(m => url.searchParams.get('images') === 'true' ? m.imageCount > 0 : true);
          sendJson(res, 200, { ok:true, total:matches.length, messages:matches.slice(offset,offset+limit),
            nextOffset:offset+Math.min(limit,Math.max(0,matches.length-offset)), hasMore:offset+limit<matches.length });
          return;
        }
        if (path === '/api/v1/categories' && req.method === 'GET') {
          await handleCategoriesGet(res, url);
          return;
        }
        if (path === '/api/v1/categories' && req.method === 'POST') {
          await handleCategoriesPost(req, res);
          return;
        }
        const localCatMatch = /^\/api\/v1\/messages\/([^/]+)\/category$/.exec(path);
        if (localCatMatch && req.method === 'POST') {
          const id = decodeURIComponent(localCatMatch[1]);
          let body;
          try { body = JSON.parse((await readBody(req, 8192)).toString('utf8')); }
          catch { sendJson(res, 400, { ok: false, error: 'bad-json' }); return; }
          const updated = store.updateCategory(id, body?.category ?? '');
          if (!updated) { sendJson(res, 404, { ok: false, error: 'not-found' }); return; }
          events.emit('message', updated);
          scheduleIndexRebuild();
          sendJson(res, 200, { ok: true, id: updated.id, category: updated.category, cursor: store.cursor() });
          return;
        }
        const promote = /^\/api\/v1\/messages\/([-\w]+)\/promote$/.exec(path);
        if (promote && req.method === 'POST') {
          const updated = store.promote(promote[1]);
          if (!updated) { sendJson(res, 404, {ok:false}); return; }
          events.emit('message', updated);
          scheduleIndexRebuild();
          sendJson(res, 200, {ok:true, id: updated.id});
          return;
        }
        const localPinMatch = /^\/api\/v1\/messages\/([^/]+)\/pin$/.exec(path);
        if (localPinMatch && req.method === 'POST') {
          const id = decodeURIComponent(localPinMatch[1]);
          let body;
          try { body = JSON.parse((await readBody(req, 4096)).toString('utf8')); }
          catch { sendJson(res, 400, { ok: false, error: 'bad-json' }); return; }
          if (typeof body?.pinned !== 'boolean') { sendJson(res, 400, { ok: false, error: 'bad-pinned' }); return; }
          const updated = store.updatePin(id, body.pinned);
          if (!updated) { sendJson(res, 404, { ok: false, error: 'not-found' }); return; }
          events.emit('message', updated);
          scheduleIndexRebuild();
          sendJson(res, 200, { ok: true, id: updated.id, pinned: updated.pinned === true, cursor: store.cursor() });
          return;
        }
        const localChecklistMatch = /^\/api\/v1\/messages\/([^/]+)\/checklist$/.exec(path);
        if (localChecklistMatch && req.method === 'POST') {
          const id = decodeURIComponent(localChecklistMatch[1]);
          let body;
          try { body = JSON.parse((await readBody(req, 4096)).toString('utf8')); }
          catch { sendJson(res, 400, { ok: false, error: 'bad-json' }); return; }
          if (typeof body?.line !== 'number' || !Number.isInteger(body.line) || body.line < 0) {
            sendJson(res, 400, { ok: false, error: 'bad-line' });
            return;
          }
          const updated = store.toggleChecklist(id, body.line);
          if (!updated) { sendJson(res, 404, { ok: false, error: 'not-found-or-not-checklist' }); return; }
          events.emit('message', updated);
          scheduleIndexRebuild();
          sendJson(res, 200, { ok: true, id: updated.id, text: updated.text, cursor: store.cursor() });
          return;
        }
        if (path === '/pair' && req.method === 'GET') {
          const addresses = listLanAddresses();
          sendHtml(
            res,
            200,
            pairPage({
              addresses,
              port: cfg.port,
              token: cfg.token,
              archiveRoot: cfg.archiveRoot,
            }),
          );
          return;
        }
        if (path === '/api/v1/diagnostics' && req.method === 'GET') {
          sendJson(res, 200, collectDiagnostics({ cfg, port: cfg.port, addresses: listLanAddresses() }));
          return;
        }
        if (path === '/api/v1/qr-matrix' && req.method === 'GET') {
          const text = url.searchParams.get('text') ?? '';
          if (!text || text.length > 213) {
            sendJson(res, 400, { ok: false, error: 'invalid-qr-text' });
            return;
          }
          try {
            const qr = encodeQrMatrix(text);
            sendJson(res, 200, {
              ok: true,
              version: qr.version,
              size: qr.size,
              rows: qr.modules.map((row) => Array.from(row).join('')),
            });
          } catch (error) {
            sendJson(res, 400, { ok: false, error: error.message });
          }
          return;
        }
        if (path === '/api/v1/pair') {
          const addresses = listLanAddresses();
          sendJson(res, 200, {
            ok: true,
            baseUrl: `http://${LAN_IP}:${cfg.port}`,
            token: cfg.token,
            pairing: `NOTE1 http://${LAN_IP}:${cfg.port} ${cfg.token}`,
            addresses,
            archiveRoot: cfg.archiveRoot,
          });
          return;
        }
        if (path === '/api/v1/transfer-policy' && req.method === 'GET') {
          sendJson(res,200,{ok:true,...readTransferPolicy(cfg.archiveRoot)}); return;
        }
        if (path === '/api/v1/transfer-policy' && req.method === 'POST') {
          let value;
          try { value=JSON.parse((await readBody(req,4096)).toString('utf8')); }
          catch { sendJson(res,400,{ok:false,error:'bad-json'}); return; }
          if (!['direct','cloud','auto'].includes(value?.mode)) { sendJson(res,400,{ok:false,error:'invalid-transfer-policy'}); return; }
          if (value.receiveAll !== undefined && typeof value.receiveAll !== 'boolean') { sendJson(res,400,{ok:false,error:'invalid-receive-policy'}); return; }
          sendJson(res,200,{ok:true,...setTransferPolicy(cfg.archiveRoot,value.mode,{receiveAll:value.receiveAll})}); return;
        }
        if (path === '/api/v1/desktop-message' && req.method === 'POST') {
          const body = await readBody(req, 32 * 1024 * 1024);
          let parsed = null;
          try {
            parsed = JSON.parse(body.toString('utf8'));
          } catch {
            sendJson(res, 400, { ok: false, error: 'bad-json' });
            return;
          }
          if (parsed?.sendMode !== undefined && !['direct','cloud'].includes(parsed.sendMode)) { sendJson(res,400,{ok:false,error:'invalid-send-mode'}); return; }
          if (parsed?.sendMode === 'cloud' && parsed?.localOnly === true) { sendJson(res,400,{ok:false,error:'conflicting-send-mode'}); return; }
          const text = typeof parsed?.text === 'string' ? parsed.text : '';
          let images;
          try { images = decodeDesktopImages(parsed?.images); }
          catch (error) { sendJson(res, 400, { ok: false, error: error.message }); return; }
          if (!text.trim() && !images.length) {
            sendJson(res, 400, { ok: false, error: 'empty-text' });
            return;
          }
          const category = normalizeCategoryName(parsed?.category);
          const message = store.recordOutgoing(
            { text, lane: parsed?.lane === 'note' ? 'note' : 'chat', localOnly: parsed?.localOnly === true, category },
            { tzOffsetMin: -new Date().getTimezoneOffset(), images, sendMode: parsed?.sendMode ?? null },
          );
          logger.info(`desktop→phone id=${message.id} chars=${message.text.length} category=${message.category || '-'}`);
          events.emit('message', message);
          scheduleIndexRebuild();
          sendJson(res, 200, { ok: true, id: message.id, category: message.category, cursor: store.cursor(), localOnly: message.localOnly === true });
          return;
        }
        if (path === '/api/v1/shutdown' && req.method === 'POST') {
          sendJson(res, 200, { ok: true });
          setTimeout(() => close(), 120).unref?.();
          return;
        }
      }

      /* ---- 手机端接口（含局域网浏览器）：一律要求令牌 ---- */
      // 本机网页的只读请求免令牌；上传等手机协议仍要求令牌。
      const localBrowserRead = !cfg.relayMode && loopback && req.method === 'GET' && (
        path === '/api/v1/messages' || path === '/api/v1/export' ||
        path.startsWith('/message/') || path.startsWith('/file/')
      );
      const providedToken = cfg.relayMode ? req.headers['x-note-token'] : headerToken(req);
      const relayRole = cfg.relayMode
        ? (tokenMatches(providedToken, cfg.phoneToken) ? 'phone' :
          tokenMatches(providedToken, cfg.desktopToken) ? 'desktop' : null)
        : null;
      if (!localBrowserRead && (cfg.relayMode ? !relayRole : !tokenMatches(providedToken, cfg.token))) {
        logger.warn(`401 ${req.method} ${path} from ${req.socket.remoteAddress}`);
        sendJson(res, 401, { ok: false, error: 'bad-token' });
        return;
      }

      if (!cfg.relayMode && path === '/api/v1/privacy-mode' && req.method === 'POST') {
        let value;try{value=JSON.parse((await readBody(req,4096)).toString('utf8'));}catch{sendJson(res,400,{ok:false,error:'bad-json'});return;}
        if(value?.schema==='note.mode.v1') {
          if(value.mode!=='direct'){sendJson(res,400,{ok:false,error:'invalid-private-mode'});return;}
          const result=applyPhoneMode(cfg.archiveRoot,value,cfg.token);
          if(!result.accepted&&!(result.reason==='replay'&&result.mode==='direct')) {sendJson(res,409,{ok:false,error:result.reason});return;}
          if (!readTransferPolicy(cfg.archiveRoot).receiveAll) setTransferPolicy(cfg.archiveRoot,'auto');
          sendJson(res,200,{ok:true,...readTransferPolicy(cfg.archiveRoot)});return;
        }
        // Legacy clients retain their explicit privacy lock until upgraded.
        if (!readTransferPolicy(cfg.archiveRoot).receiveAll) setTransferPolicy(cfg.archiveRoot,'direct');
        sendJson(res,200,{ok:true,...readTransferPolicy(cfg.archiveRoot)}); return;
      }

      // 公网转发服务只有协议接口，任何来源（包括反向代理的回环地址）都无本机特权。
      if (cfg.relayMode) {
        const allowed = (req.method === 'GET' && (
          ['/api/v1/ping', '/api/v1/messages', '/api/v1/channel'].includes(path) ||
          /^\/file\/[^/]+\/[^/]+$/.test(path))) ||
          (req.method === 'POST' && (path === '/api/v1/messages' || path === '/api/v1/relay-ack' ||
            /^\/api\/v1\/messages\/[^/]+\/attachments\/[^/]+$/.test(path) ||
            // 墓碑也必须放行：手机删掉一条内容时要把删除同步上来，否则那条删除会永远
            // 卡在手机的发送队列里反复 404（每个 Retryable 都会让整批发送停手）。
            /^\/api\/v1\/messages\/[^/]+\/delete$/.test(path)));
        if (!allowed) { sendJson(res, 404, { ok: false, error: 'not-found' }); return; }
        if (req.method === 'POST' && path !== '/api/v1/messages' && path !== '/api/v1/relay-ack') {
          const id = decodeURIComponent(path.split('/')[4]);
          const previous = store.get(id);
          if (previous && previous.source !== relayRole) {
            sendJson(res, 403, { ok: false, error: 'message-owned-by-other-device' }); return;
          }
        }
        if (req.method === 'POST' && path === '/api/v1/messages' &&
            !(req.headers['content-type'] ?? '').startsWith('application/json')) {
          sendJson(res, 415, { ok: false, error: 'json-required' }); return;
        }
      }

      if (cfg.relayMode && path === '/api/v1/relay-ack' && req.method === 'POST') {
        const ack = JSON.parse((await readBody(req, 1024)).toString('utf8'));
        if (!Number.isSafeInteger(ack.cursor) || ack.cursor < 0 || ack.cursor > store.cursor()) {
          sendJson(res, 400, { ok: false, error: 'bad-cursor' }); return;
        }
        const next = { ...relayDelivery, [relayRole]: Math.max(relayDelivery[relayRole] ?? 0, ack.cursor) };
        writeFileAtomic(deliveryPath, JSON.stringify(next) + '\n');
        relayDelivery = next;
        sendJson(res, 200, { ok: true, cursor: next[relayRole] }); return;
      }

      if (path === '/peek' || path === '/' || path === '/index.html') {
        sendHtml(res, 200, peekPage({ laneNames: cfg.laneNames, serverTime: startedAt, localWrite: false }));
        return;
      }

      if (!cfg.relayMode && path === '/api/v1/categories' && req.method === 'GET') {
        await handleCategoriesGet(res, url);
        return;
      }
      if (!cfg.relayMode && path === '/api/v1/categories' && req.method === 'POST') {
        await handleCategoriesPost(req, res);
        return;
      }
      const lanCatMatch = !cfg.relayMode ? /^\/api\/v1\/messages\/([^/]+)\/category$/.exec(path) : null;
      if (lanCatMatch && req.method === 'POST') {
        const id = decodeURIComponent(lanCatMatch[1]);
        let body;
        try { body = JSON.parse((await readBody(req, 8192)).toString('utf8')); }
        catch { sendJson(res, 400, { ok: false, error: 'bad-json' }); return; }
        const updated = store.updateCategory(id, body?.category ?? '');
        if (!updated) { sendJson(res, 404, { ok: false, error: 'not-found' }); return; }
        events.emit('message', updated);
        scheduleIndexRebuild();
        sendJson(res, 200, { ok: true, id: updated.id, category: updated.category, cursor: store.cursor() });
        return;
      }
      if (path === '/api/v1/ping') {
        sendJson(res, 200, {
          ok: true,
          server: cfg.relayMode ? 'notedrop-relay' : 'notedrop-receiver',
          wire: 'note.wire.v1',
          store: 'note.store.v1',
          export: EXPORT_SCHEMA,
          serverTime: Date.now(),
          cursor: store.cursor(),
          ...(cfg.relayMode ? { delivered: relayDelivery, retention: 'persistent' } : {}),
        });
        return;
      }

      if (path === '/api/v1/messages' && req.method === 'GET') {
        // since 走**服务器序号**（cursor），不是时间戳：客户端时钟不可信，见 store.nextSeq()
        const sinceRaw = url.searchParams.get('since');
        const sinceNum = sinceRaw === null ? null : Number(sinceRaw);
        const sinceSeq = Number.isFinite(sinceNum) && sinceNum >= 0 ? sinceNum : null;
        const limit = Math.max(1, Math.min(Number(url.searchParams.get('limit') ?? 200) || 200, 500));
        const laneParam = url.searchParams.get('lane');
        const lane = laneParam === 'chat' || laneParam === 'note' ? laneParam : null;
        const pinnedFirst = sinceSeq === null && url.searchParams.get('pinnedFirst') === '1';
        const page = incrementalPage(lane, sinceSeq, limit, { pinnedFirst });
        sendJson(res, 200, {
          ok: true,
          serverTime: Date.now(),
          cursor: page.cursor,
          ...(cfg.relayMode ? {desktopAck: relayDelivery.desktop} : {}),
          messages: page.messages,
          stats: store.stats(),
        });
        return;
      }

      // 桌面端用：扁平返回「最新一条」，省得客户端为了读一个字段去解析整个消息数组。
      if (path === '/api/v1/latest' && req.method === 'GET') {
        // 按**服务器序号**取最新，不能按 updatedAt：
        // 手机时钟超前时 updatedAt 会是未来时间，那条会永久霸占"最新一条"，真实的新内容反而看不到。
        // seq 是服务端分配的单调计数（见 store.nextSeq），才是真正的到达顺序。
        const latest = store
          .list({ limit: 0 })
          .filter(m => ['phone','desktop'].includes(url.searchParams.get('source')) ? m.source === url.searchParams.get('source') : true)
          .filter(m => url.searchParams.get('mode') === 'direct' ? m.localOnly === true : url.searchParams.get('mode') === 'cloud' ? m.localOnly !== true : true)
          .reduce((best, m) => (best === null || m.seq > best.seq ? m : best), null);
        sendJson(res, 200, latest === null
          ? { ok: true, has: false }
          : {
              ok: true,
              has: true,
              id: latest.id,
              text: latest.text ?? '',
              lane: latest.lane ?? '',
              category: latest.category ?? '',
              source: latest.source ?? '',
              localOnly: latest.localOnly === true,
              pinned: latest.pinned === true,
              createdAt: latest.createdAt ?? 0,
              updatedAt: latest.updatedAt ?? 0,
              images: Array.isArray(latest.images) ? latest.images.length : 0,
            });
        return;
      }
      if (path === '/api/v1/channel' && req.method === 'GET') {
        const waitSec = Math.min(Math.max(Number(url.searchParams.get('wait') ?? 25) || 25, 1), 60);
        const laneParam = url.searchParams.get('lane');
        const lane = laneParam === 'chat' || laneParam === 'note' ? laneParam : null;
        const sinceNum = Number(url.searchParams.get('since') ?? 0);
        const sinceSeq = Number.isFinite(sinceNum) && sinceNum >= 0 ? sinceNum : 0;

        const pending = incrementalPage(lane, sinceSeq, 200).messages;
        if (pending.length > 0) {
          sendJson(res, 200, { ok: true, serverTime: Date.now(), ...(cfg.relayMode ? {desktopAck: relayDelivery.desktop} : {}), cursor: pending.at(-1)?.seq ?? sinceSeq, messages: pending });
          return;
        }

        let done = false;
        const finish = (messages) => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          events.off('message', onMessage);
          sendJson(res, 200, { ok: true, serverTime: Date.now(), ...(cfg.relayMode ? {desktopAck: relayDelivery.desktop} : {}), cursor: messages.at(-1)?.seq ?? sinceSeq, messages });
        };
        const onMessage = () => finish(incrementalPage(lane, sinceSeq, 200).messages);
        const timer = setTimeout(() => finish([]), waitSec * 1000);
        events.on('message', onMessage);
        req.on('close', () => {
          done = true;
          clearTimeout(timer);
          events.off('message', onMessage);
        });
        return;
      }

      if (path === '/api/v1/messages' && req.method === 'POST') {
        const ctype = String(req.headers['content-type'] ?? '');
        if (ctype.includes('multipart/form-data')) await handleMultipartUpload(req, res);
        else await handleJsonMessage(req, res, relayRole);
        return;
      }

      const attachMatch = /^\/api\/v1\/messages\/([^/]+)\/attachments\/([^/]+)$/.exec(path);
      if (attachMatch && req.method === 'POST') {
        await handleAttachmentUpload(
          req,
          res,
          decodeURIComponent(attachMatch[1]),
          decodeURIComponent(attachMatch[2]),
          relayRole,
        );
        return;
      }

      const deleteMatch = /^\/api\/v1\/messages\/([^/]+)\/delete$/.exec(path);
      if (deleteMatch && req.method === 'POST') {
        const id = decodeURIComponent(deleteMatch[1]);
        const existing = store.get(id);
        if (!existing) {
          sendJson(res, 404, { ok: false, error: 'not-found' });
          return;
        }
        const normalized = normalizePayload(existing);
        if (!normalized.ok) {
          sendJson(res, 500, { ok: false, error: 'stored-payload-invalid' });
          return;
        }
        const now = Date.now();
        const result = store.ingest({ ...normalized.message, updatedAt: now, deletedAt: now }, []);
        logger.info(`delete id=${id} status=${result.status}`);
        events.emit('message', { ...normalized.message, updatedAt: now, deletedAt: now });
        scheduleIndexRebuild();
        sendJson(res, 200, { ok: true, id, cursor: store.cursor() });
        return;
      }

      const fileMatch = /^\/file\/([^/]+)\/([^/]+)$/.exec(path);
      if (fileMatch && req.method === 'GET') {
        serveFile(res, decodeURIComponent(fileMatch[1]), decodeURIComponent(fileMatch[2]));
        return;
      }

      const messageMatch = /^\/message\/([^/]+)$/.exec(path);
      if (messageMatch && req.method === 'GET') {
        const payload = store.get(decodeURIComponent(messageMatch[1]));
        if (!payload) {
          sendHtml(res, 404, errorPage(404, '找不到这条内容'));
          return;
        }
        sendHtml(
          res,
          200,
          messagePage({
            payload,
            laneNames: cfg.laneNames,
            pathInfo: { archiveMarkdown: join(store.paths.archive, payload.id, 'note.md') },
            accessToken: loopback ? '' : headerToken(req),
          }),
        );
        return;
      }

      if (path.startsWith('/api/v1/export') && req.method === 'GET') {
        await handleExport(res, url);
        return;
      }

      sendJson(res, 404, { ok: false, error: 'not-found' });
    } catch (e) {
      if (e?.message === 'zip64-required') {
        sendJson(res, 413, { ok: false, error: 'zip64-required' });
        return;
      }
      if (e?.code === 'missing-files') {
        sendJson(res, 400, { ok: false, error: 'missing-files', missing: e.missing });
        return;
      }
      if (e?.code === 'too-large') {
        logger.warn(`413 ${req.method} ${path} exceeded maxRequestBytes`);
        sendJson(res, 413, { ok: false, error: 'too-large' });
        return;
      }
      logger.error(`500 ${req.method} ${path}: ${e?.stack ?? e}`);
      if (!res.headersSent) sendJson(res, 500, { ok: false, error: 'internal' });
      else res.end();
    }
  });

  /* ---------------- 生命周期 ---------------- */

  let closed = false;
  const sockets = new Set();
  server.maxConnections = cfg.relayMode ? 64 : 256;
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });

  function close() {
    if (closed) return Promise.resolve();
    closed = true;
    if (indexTimer) {
      clearTimeout(indexTimer);
      indexTimer = null;
    }
    return new Promise((resolve) => {
      server.close(() => resolve());
      // 长轮询连接不会自己断开，主动收掉，否则关服务要等到超时
      for (const socket of sockets) socket.destroy();
      setTimeout(resolve, 800).unref?.();
    });
  }

  await new Promise((resolve, reject) => {
    server.once('error', (e) => {
      if (e?.code === 'EADDRINUSE') {
        reject(new Error(`端口 ${cfg.port} 已被占用：换一个端口，或先停掉占用它的进程。`));
        return;
      }
      if (e?.code === 'EACCES') {
        reject(new Error(`端口 ${cfg.port} 被系统拒绝监听。Windows 可能保留了这个端口；用 netsh interface ipv4 show excludedportrange protocol=tcp 检查，或用 --port 指定可用端口（例如 18788），再按新地址配对。`));
        return;
      }
      reject(e);
    });
    server.listen(cfg.port, cfg.listenHost ?? '0.0.0.0', resolve);
  });
  cfg.port = server.address().port;

  logger.info(
    `listening 0.0.0.0:${cfg.port} lan=${LAN_IP} archive=${cfg.archiveRoot}`,
  );
  try {
    if (!cfg.relayMode) rebuildIndexFile(5);
  } catch (e) {
    logger.warn(`initial index build failed: ${e?.message}`);
  }

  return {
    port: cfg.port,
    lanIp: LAN_IP,
    addresses: ADDRESSES,
    url: `http://127.0.0.1:${cfg.port}`,
    store,
    logger,
    close,
  };
}
