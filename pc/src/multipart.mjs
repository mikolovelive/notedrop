// NoteDrop 接收端 — multipart/form-data 解析（零依赖）
//
// 只实现接收端需要的最小子集：按 boundary 切分、解析 Content-Disposition 的 name/filename、
// 内容以 Buffer 原样返回（图片是二进制，绝不能中途按字符串处理）。
//
// 明确不做的事：不解析嵌套 multipart、不处理 Content-Transfer-Encoding。
// 本端只接收自己约定的字段（payload / file0..fileN），够用即可。

import { Buffer } from 'node:buffer';

const CRLF = Buffer.from('\r\n');
const CRLF2 = Buffer.from('\r\n\r\n');

/**
 * 从 Content-Type 头里取出 boundary。
 * @returns {string|null}
 */
export function boundaryOf(contentType) {
  if (typeof contentType !== 'string') return null;
  const m = /;\s*boundary=(?:"([^"]+)"|([^;\s]+))/i.exec(contentType);
  return m ? (m[1] ?? m[2]) : null;
}

function parseDisposition(line) {
  const out = { name: null, filename: null };
  const m = /^content-disposition\s*:(.*)$/i.exec(line.trim());
  if (!m) return out;
  for (const part of m[1].split(';')) {
    const kv = /^\s*([A-Za-z-]+)\s*=\s*(?:"([^"]*)"|([^;]*))/.exec(part);
    if (!kv) continue;
    const key = kv[1].toLowerCase();
    const value = (kv[2] ?? kv[3] ?? '').trim();
    if (key === 'name') out.name = value;
    if (key === 'filename') out.filename = value;
  }
  return out;
}

/**
 * 解析 multipart body。
 * @param {Buffer} body
 * @param {string} boundary
 * @returns {Array<{name:string|null, filename:string|null, data:Buffer}>}
 */
export function parseMultipart(body, boundary) {
  if (!Buffer.isBuffer(body)) throw new TypeError('body-must-be-buffer');
  if (typeof boundary !== 'string' || boundary.length === 0) {
    throw new Error('missing-boundary');
  }
  const delim = Buffer.from(`--${boundary}`);
  const parts = [];
  let index = body.indexOf(delim);
  if (index === -1) throw new Error('boundary-not-found');

  while (index !== -1) {
    let start = index + delim.length;
    // 结束标记：--boundary--
    if (body[start] === 0x2d && body[start + 1] === 0x2d) break;
    // 分隔符后必须是 CRLF
    if (body[start] === 0x0d && body[start + 1] === 0x0a) start += 2;
    else break;

    const headerEnd = body.indexOf(CRLF2, start);
    if (headerEnd === -1) break;

    const headerText = body.subarray(start, headerEnd).toString('latin1');
    const next = body.indexOf(delim, headerEnd + CRLF2.length);
    if (next === -1) break;

    // 去掉紧邻下一个分隔符的 CRLF
    let contentEnd = next;
    if (contentEnd >= 2 && body[contentEnd - 2] === 0x0d && body[contentEnd - 1] === 0x0a) {
      contentEnd -= 2;
    }

    let name = null;
    let filename = null;
    for (const headerLine of headerText.split('\r\n')) {
      const d = parseDisposition(headerLine);
      if (d.name) name = d.name;
      if (d.filename !== null) filename = d.filename;
    }
    parts.push({ name, filename, data: body.subarray(headerEnd + CRLF2.length, contentEnd) });
    index = next;
  }
  return parts;
}

/**
 * 把 payload 字段（JSON 文本）解析出来。
 * @returns {{ok:true, value:any} | {ok:false, error:string}}
 */
export function payloadField(parts, fieldName = 'payload') {
  const part = parts.find((p) => p.name === fieldName);
  if (!part) return { ok: false, error: 'missing-payload' };
  try {
    // payload 必须是 UTF-8 文本；带 BOM 也容忍
    const text = part.data.toString('utf8').replace(/^\uFEFF/, '');
    const value = JSON.parse(text);
    return { ok: true, value };
  } catch {
    return { ok: false, error: 'payload-not-json' };
  }
}

/** 收集 file0..fileN 形式的文件字段，按序号排序。 */
export function fileFields(parts) {
  const out = [];
  for (const p of parts) {
    if (typeof p.name !== 'string') continue;
    const m = /^file(\d+)$/.exec(p.name);
    if (!m) continue;
    out.push({ index: Number(m[1]), filename: p.filename, data: p.data });
  }
  out.sort((a, b) => a.index - b.index);
  return out;
}
