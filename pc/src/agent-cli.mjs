// NoteDrop — 本机直控 CLI（供琉璃 / 自动化脚本直接操控随记发送、查分类、改分类与看历史）
//
// 用法：
//   node pc/src/agent-cli.mjs send --text "你好" [--category "灵感"] [--lane chat|note] [--mode auto|direct|cloud] [--image a.png]
//   node pc/src/agent-cli.mjs categories [--mode direct|cloud]
//   node pc/src/agent-cli.mjs recent [--limit 10] [--category "灵感"] [--lane chat|note] [--mode direct|cloud] [--q "关键词"]
//   node pc/src/agent-cli.mjs categorize --id <id> --category "灵感"
//
// 仅通过 127.0.0.1 loopback 访问本机接收端；不触碰公网，不绕过隐私策略。

import { existsSync, readFileSync, statSync } from 'node:fs';
import { extname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { DEFAULT_ARCHIVE_ROOT, loadConfig } from './config.mjs';

const ALLOWED_IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp']);

function resolvePort(root, explicitPort) {
  if (explicitPort) {
    const p = Number(explicitPort);
    if (Number.isInteger(p) && p > 0 && p < 65536) return p;
    throw new Error('invalid-port');
  }
  const cfg = loadConfig(root ?? DEFAULT_ARCHIVE_ROOT);
  return cfg.port;
}

async function apiFetch(port, path, { method = 'GET', body } = {}) {
  let res;
  try {
    res = await fetch(`http://127.0.0.1:${port}${path}`, {
      method,
      signal: AbortSignal.timeout(15_000),
      headers: body !== undefined ? { 'Content-Type': 'application/json; charset=utf-8' } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch (err) {
    const e = new Error(`无法连接本机随记接收端（127.0.0.1:${port}），请先启动 pc\\scripts\\start-receiver.cmd 或托盘：${err.message}`);
    e.code = 'receiver-unreachable';
    throw e;
  }
  const text = await res.text();
  let parsed = null;
  try { parsed = JSON.parse(text); } catch { /* ignore */ }
  if (!res.ok) {
    const e = new Error(parsed?.error || `HTTP ${res.status}`);
    e.code = parsed?.error || `http-${res.status}`;
    e.status = res.status;
    throw e;
  }
  return parsed ?? { ok: true };
}

function readImages(paths) {
  if (!paths?.length) return [];
  if (paths.length > 8) throw new Error('too-many-images');
  let total = 0;
  return paths.map((rawPath) => {
    const full = resolve(rawPath);
    if (!existsSync(full)) throw new Error(`image-not-found:${full}`);
    const ext = extname(full).toLowerCase();
    if (!ALLOWED_IMAGE_EXT.has(ext)) throw new Error(`unsupported-image-type:${ext}`);
    const st = statSync(full);
    if (st.size <= 0 || st.size > 10 * 1024 * 1024) throw new Error(`image-size-invalid:${full}`);
    total += st.size;
    if (total > 20 * 1024 * 1024) throw new Error('images-total-too-large');
    const data = readFileSync(full);
    return { base64: data.toString('base64') };
  });
}

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks).toString('utf8');
}

export async function runAgentCli(argv) {
  const sub = argv[0];
  if (!sub || sub === '--help' || sub === '-h') {
    return {
      ok: true,
      usage: [
        'send --text "..." [--stdin] [--category "灵感"] [--lane chat|note] [--mode auto|direct|cloud] [--image path]',
        'categories [--mode direct|cloud]',
        'recent [--limit 10] [--category "..."] [--lane chat|note] [--mode direct|cloud] [--q "..."]',
        'categorize --id <id> --category "..."',
      ],
    };
  }

  const { values } = parseArgs({
    args: argv.slice(1),
    options: {
      root: { type: 'string' },
      port: { type: 'string' },
      text: { type: 'string' },
      stdin: { type: 'boolean', default: false },
      category: { type: 'string' },
      lane: { type: 'string' },
      mode: { type: 'string' },
      image: { type: 'string', multiple: true },
      limit: { type: 'string' },
      q: { type: 'string' },
      id: { type: 'string' },
    },
    allowPositionals: false,
  });

  const port = resolvePort(values.root, values.port);

  if (sub === 'categories') {
    if (values.mode === 'direct' || values.mode === 'private') {
      const res = await apiFetch(port, '/api/v1/categories?mode=direct');
      return { ok: true, private: res.items, updatedAt: res.updatedAt };
    }
    if (values.mode === 'cloud' || values.mode === 'general') {
      const res = await apiFetch(port, '/api/v1/categories?mode=cloud');
      return { ok: true, general: res.items, updatedAt: res.updatedAt };
    }
    const [priv, gen] = await Promise.all([
      apiFetch(port, '/api/v1/categories?mode=direct'),
      apiFetch(port, '/api/v1/categories?mode=cloud'),
    ]);
    return { ok: true, private: priv.items, general: gen.items };
  }

  if (sub === 'send') {
    const text = values.stdin ? await readStdin() : (values.text ?? '');
    const images = readImages(values.image);
    if (!text.trim() && images.length === 0) {
      throw new Error('empty-text-and-images');
    }
    const lane = values.lane === 'note' ? 'note' : 'chat';
    const mode = values.mode ?? 'auto';
    if (!['auto', 'direct', 'cloud'].includes(mode)) {
      throw new Error('invalid-mode');
    }
    const payload = {
      text,
      lane,
      category: values.category ?? '',
      images,
    };
    if (mode === 'direct') {
      payload.sendMode = 'direct';
      payload.localOnly = true;
    } else if (mode === 'cloud') {
      payload.sendMode = 'cloud';
      payload.localOnly = false;
    } else {
      const policy = await apiFetch(port, '/api/v1/transfer-policy');
      const isDirect = policy.effectiveMode === 'direct' || policy.mode === 'direct';
      payload.sendMode = isDirect ? 'direct' : 'cloud';
      payload.localOnly = isDirect;
    }
    const res = await apiFetch(port, '/api/v1/desktop-message', { method: 'POST', body: payload });
    return {
      ok: true,
      id: res.id,
      lane,
      category: res.category ?? '',
      localOnly: res.localOnly === true,
      imageCount: images.length,
      cursor: res.cursor,
    };
  }

  if (sub === 'recent') {
    const params = new URLSearchParams();
    params.set('limit', String(Math.max(1, Math.min(Number(values.limit) || 10, 100))));
    if (values.mode === 'direct' || values.mode === 'cloud') params.set('mode', values.mode);
    if (values.lane === 'chat' || values.lane === 'note') params.set('lane', values.lane);
    if (values.category !== undefined) {
      params.set('category', values.category === '' ? '__uncategorized__' : values.category);
    }
    if (values.q) params.set('q', values.q);
    const res = await apiFetch(port, `/api/v1/desktop-history?${params.toString()}`);
    return {
      ok: true,
      total: res.total,
      messages: (res.messages ?? []).map((m) => ({
        id: m.id,
        lane: m.lane,
        category: m.category ?? '',
        source: m.source,
        localOnly: m.localOnly === true,
        updatedAt: m.updatedAt,
        imageCount: m.imageCount ?? 0,
        excerpt: m.excerpt ?? m.text ?? '',
      })),
    };
  }

  if (sub === 'categorize') {
    if (!values.id) throw new Error('missing-id');
    const res = await apiFetch(port, `/api/v1/messages/${encodeURIComponent(values.id)}/category`, {
      method: 'POST',
      body: { category: values.category ?? '' },
    });
    return { ok: true, id: res.id, category: res.category ?? '', cursor: res.cursor };
  }

  throw new Error(`unknown-command:${sub}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  runAgentCli(process.argv.slice(2))
    .then((result) => {
      console.log(JSON.stringify(result, null, 2));
    })
    .catch((err) => {
      console.error(JSON.stringify({ ok: false, error: err.code || err.message, message: err.message }));
      process.exit(1);
    });
}
