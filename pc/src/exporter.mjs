// NoteDrop — 导出（Markdown / 单文件 HTML / 整库 zip）
//
// 三种产物的定位各不相同，别混：
//   archive/<id>/note.md     长期归档格式（导出信封 note.export.v1）：纯文本、可 git、可被任何编辑器读
//   note-<id>.html           单文件：图片以 base64 内嵌，发给别人就能看（断网也能看）
//   notes.md                 全库合并：把所有 note.md 拼成一个文件，便于一次性全文检索/粘贴
//   library.zip              整库备份：archive/ 的 1:1 打包，直接解压即可用
//
// PDF 不在本模块：它是逐条导出的（见 pdf.mjs），因为“一条消息一个 PDF”才有意义。

import { createHash } from 'node:crypto';
import { openSync, closeSync, writeSync, renameSync, unlinkSync, existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { EXPORT_SCHEMA, formatLocal, renderMarkdown } from './store.mjs';
import { ZipBuilder } from './zip.mjs';

const MIME = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.heic': 'image/heic',
  '.heif': 'image/heic',
};

const PAGE_CSS = `
:root{color-scheme:light dark}
body{margin:0;padding:32px 20px;background:#fbfaf8;color:#1d1f24;
  font-family:-apple-system,"Segoe UI","Microsoft YaHei UI","Microsoft YaHei",system-ui,sans-serif;line-height:1.7}
main{max-width:760px;margin:0 auto}
h1{font-size:15px;font-weight:600;letter-spacing:.02em;color:#8b909c;margin:0 0 4px}
.meta{font-family:ui-monospace,Consolas,monospace;font-size:12px;color:#8b909c;margin-bottom:22px}
.body{white-space:pre-wrap;word-break:break-word;font-size:16px}
figure{margin:22px 0}
img{max-width:100%;border-radius:10px;border:1px solid #e3e1dc}
figcaption{font-family:ui-monospace,Consolas,monospace;font-size:11px;color:#8b909c;margin-top:6px}
@media print{body{background:#fff;padding:0}img{page-break-inside:avoid}}
@media (prefers-color-scheme:dark){
  body{background:#0f1115;color:#e8eaf0}
  img{border-color:#262c36}
  h1,.meta,figcaption{color:#8b909c}
}
`;

function esc(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function mimeOf(name) {
  const dot = name.lastIndexOf('.');
  return MIME[name.slice(dot).toLowerCase()] ?? 'application/octet-stream';
}

/** 从 outbox 里读原始附件字节（archive 只是它的副本）。 */
function readAttachment(store, id, name) {
  const path = join(store.paths.outbox, id, name);
  if (!existsSync(path)) return null;
  try {
    return readFileSync(path);
  } catch {
    return null;
  }
}

/**
 * 单条消息 → 自包含 HTML（图片全部内嵌 base64）。
 * @returns {Promise<string>}
 */
export async function renderSingleHtml(payload, store) {
  const images = payload.images ?? [];
  const figures = images
    .map((img) => {
      const bytes = readAttachment(store, payload.id, img.name);
      if (!bytes) return `<figure><figcaption>（附件缺失：${esc(img.name)}）</figcaption></figure>`;
      const b64 = bytes.toString('base64');
      const dims = img.w && img.h ? `${img.w}×${img.h}` : '';
      return `<figure><img alt="${esc(img.name)}" src="data:${mimeOf(img.name)};base64,${b64}">
<figcaption>${esc(img.name)}${dims ? ` · ${dims}` : ''}</figcaption></figure>`;
    })
    .join('\n');

  const tags = (payload.tags ?? []).map((t) => `#${esc(t)}`).join(' ');
  const meta = [
    formatLocal(payload.createdAt, payload.tzOffsetMin),
    payload.lane === 'note' ? '随记' : '速传',
    payload.source === 'desktop' ? '电脑发出' : '手机发出',
    tags,
  ]
    .filter(Boolean)
    .join(' · ');

  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc((payload.text ?? '').slice(0, 40) || payload.id)}</title>
<style>${PAGE_CSS}</style></head><body><main>
<h1>NoteDrop · ${esc(payload.id)}</h1>
<div class="meta">${esc(meta)}</div>
<div class="body">${esc(payload.text ?? '')}</div>
${figures}
<script type="application/json" id="notedrop-meta">${JSON.stringify({
    schema: EXPORT_SCHEMA,
    id: payload.id,
    createdAt: payload.createdAt,
    updatedAt: payload.updatedAt,
    lane: payload.lane,
    source: payload.source,
    tags: payload.tags ?? [],
    images: images.map((i) => i.name),
  }).replace(/</g, '\\u003c')}</script>
</main></body></html>`;
}

/**
 * 单条消息 → Markdown（带 YAML front matter，与 archive/<id>/note.md 完全一致）。
 * 图片不内嵌：保持相对路径，这样 md 文件可以连同 attachments/ 一起搬走。
 */
export function renderSingleMarkdown(payload) {
  return renderMarkdown(payload);
}

/** 多条消息 → 合并 Markdown（每条之间用分隔线，便于跳转）。 */
export function renderMergedMarkdown(payloads) {
  const parts = [
    `# NoteDrop 导出`,
    '',
    `> 共 ${payloads.length} 条 · 导出时间 ${formatLocal(Date.now())} · 契约 ${EXPORT_SCHEMA}`,
    '',
  ];
  payloads.forEach((p, i) => {
    if (i > 0) parts.push('', '---', '');
    parts.push(renderMarkdown(p).replace(/\n$/, ''));
  });
  parts.push('');
  return parts.join('\n');
}

/**
 * 全库导出。
 *
 * @param {object} opts
 * @param {'md'|'html'|'zip'} opts.format
 * @param {import('./store.mjs').Store} opts.store
 * @param {string} opts.outDir
 * @param {{info:(m:string)=>void, warn:(m:string)=>void}} opts.logger
 * @returns {Promise<{file:string, bytes:number, count:number}>}
 */
export async function exportAll({ format, store, outDir, logger, laneNames, baseUrl }) {
  const entries = store.list({ limit: 0, includeDeleted: false });
  const count = entries.length;

  if (format === 'md') {
    const payloads = store.exportRecords(entries);
    const text = renderMergedMarkdown(payloads);
    const file = join(outDir, 'notes.md');
    writeFileSync(file, text, 'utf8');
    logger?.info(`export md → ${file} (${count} 条)`);
    return { file, bytes: statSync(file).size, count, format: 'md' };
  }

  if (format === 'html' || format === 'single-html') {
    const payloads = store.exportRecords(entries);
    const body = [];
    for (const p of payloads) {
      const single = await renderSingleHtml(p, store);
      // 抽 <main> 内部内容，拼成一个长文档
      const inner = /<main>([\s\S]*)<\/main>/.exec(single)?.[1] ?? '';
      body.push(`<section class="entry" id="${esc(p.id)}">${inner}</section>`);
    }
    const toc = payloads
      .map((p) => {
        const label = (p.text ?? '').split('\n')[0].slice(0, 50) || '(无文字)';
        return `<li><a href="#${esc(p.id)}">${esc(label)}</a></li>`;
      })
      .join('');
    const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>NoteDrop 导出 · ${count} 条</title>
<style>${PAGE_CSS}
nav.entry-nav{font-size:13px;margin-bottom:26px}
nav.entry-nav ul{margin:8px 0 0;padding-left:18px}
section.entry{border-top:1px solid #e3e1dc;padding-top:26px;margin-top:26px}
@media (prefers-color-scheme:dark){section.entry{border-color:#262c36}}
</style></head><body><main>
<h1>NoteDrop 导出</h1>
<div class="meta">${count} 条 · ${baseUrl ?? ''} · ${EXPORT_SCHEMA}</div>
<nav class="entry-nav"><a href="#top">目录</a><ul>${toc}</ul></nav>
${body.join('\n')}
</main></body></html>`;
    const file = join(outDir, 'notes.html');
    writeFileSync(file, html, 'utf8');
    logger?.info(`export html → ${file} (${count} 条)`);
    return { file, bytes: statSync(file).size, count, format: 'html' };
  }

  if (format === 'zip') {
    const file = join(outDir, 'library.zip');
    const tmp = file + '.tmp';
    const fd = openSync(tmp, 'wx');
    const manifest = { schema: 'notedrop.backup.v1', count, attachments: 0, files: [] };
    const hash = data => createHash('sha256').update(data).digest('hex');
    const zip = new ZipBuilder(chunk => {
      for (let pos = 0; pos < chunk.length;) pos += writeSync(fd, chunk, pos, chunk.length - pos);
    });
    function add(path, data, compress = true) {
      manifest.files.push({ path, bytes: Buffer.byteLength(data), sha256: hash(data) });
      zip.add(path, data, { compress });
    }
    try {
      try {
        const payloads = store.exportRecords(entries);
        add('notes.md', renderMergedMarkdown(payloads));
        const missing = [];
        for (const payload of payloads) {
          const base = `archive/${payload.id}/`;
          add(base + 'note.md', renderMarkdown(payload));
          add(base + 'payload.json', JSON.stringify(payload));
          for (const img of payload.images ?? []) {
            const data = readAttachment(store, payload.id, img.name);
            const path = base + 'attachments/' + img.name;
            if (!data || (img.bytes && img.bytes !== data.length) || (img.sha256 && img.sha256 !== hash(data))) {
              missing.push(path);
              continue;
            }
            add(path, data, false);
            manifest.attachments++;
          }
        }
        if (missing.length) throw Object.assign(new Error('incomplete-backup'), { code: 'missing-files', missing });
        zip.add('manifest.json', JSON.stringify(manifest, null, 2));
        zip.finish();
      } finally {
        closeSync(fd);
      }
      renameSync(tmp, file);
    } catch (error) {
      if (existsSync(tmp)) unlinkSync(tmp);
      throw error;
    }
    return { file, bytes: statSync(file).size, count, format, attachments: manifest.attachments };
  }

  throw new Error(`unsupported-format:${format}`);
}
