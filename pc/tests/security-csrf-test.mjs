// NoteDrop — 本机 loopback CSRF / DNS Rebinding 防护回归测试
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig } from '../src/config.mjs';
import { startReceiver } from '../src/receiver.mjs';

const root = mkdtempSync(join(tmpdir(), 'notedrop-csrf-test-'));

function rawReq(port, path, { method = 'GET', headers = {}, body = '' } = {}) {
  return new Promise((resolve, reject) => {
    const buf = Buffer.from(body, 'utf8');
    const req = httpRequest(
      {
        host: '127.0.0.1',
        port,
        path,
        method,
        headers: {
          ...(buf.length ? { 'Content-Length': String(buf.length) } : {}),
          ...headers,
        },
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try { json = JSON.parse(text); } catch { /* ignore */ }
          resolve({ status: res.statusCode, text, json });
        });
      },
    );
    req.on('error', reject);
    if (buf.length) req.write(buf);
    req.end();
  });
}

let app;
try {
  const cfg = loadConfig(root);
  cfg.port = 0;
  app = await startReceiver({ cfg, consoleLog: false });
  const port = app.port;

  // 1. 外部 Origin 必须被拒绝（含 POST 写接口和 GET /api/v1/pair）
  let r = await rawReq(port, '/api/v1/desktop-message', {
    method: 'POST',
    headers: {
      Host: `127.0.0.1:${port}`,
      Origin: 'https://evil.example',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ text: 'csrf attempt' }),
  });
  assert.equal(r.status, 403);
  assert.equal(r.json?.error, 'forbidden-origin');

  r = await rawReq(port, '/api/v1/pair', {
    method: 'GET',
    headers: { Host: `127.0.0.1:${port}`, Origin: 'https://evil.example' },
  });
  assert.equal(r.status, 403);
  assert.equal(r.json?.error, 'forbidden-origin');

  // 2. sandboxed iframe 的 Origin: null 必须被拒绝
  r = await rawReq(port, '/api/v1/shutdown', {
    method: 'POST',
    headers: {
      Host: `127.0.0.1:${port}`,
      Origin: 'null',
      'Content-Type': 'application/json',
    },
    body: '{}',
  });
  assert.equal(r.status, 403);
  assert.equal(r.json?.error, 'forbidden-origin');

  // 3. Sec-Fetch-Site: cross-site 必须被拒绝
  r = await rawReq(port, '/api/v1/categories', {
    method: 'POST',
    headers: {
      Host: `127.0.0.1:${port}`,
      'Sec-Fetch-Site': 'cross-site',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ action: 'add', mode: 'cloud', name: 'evil' }),
  });
  assert.equal(r.status, 403);
  assert.equal(r.json?.error, 'forbidden-cross-site');

  // 4. DNS Rebinding（非本机 Host 头）必须被拒绝
  r = await rawReq(port, '/api/v1/pair', {
    method: 'GET',
    headers: { Host: `rebind.evil.example:${port}` },
  });
  assert.equal(r.status, 403);
  assert.equal(r.json?.error, 'forbidden-host');

  // 5. 简单跨站表单 text/plain 必须被 415 拒绝
  r = await rawReq(port, '/api/v1/desktop-message', {
    method: 'POST',
    headers: {
      Host: `127.0.0.1:${port}`,
      'Content-Type': 'text/plain',
    },
    body: JSON.stringify({ text: 'simple-cors-bypass' }),
  });
  assert.equal(r.status, 415);
  assert.equal(r.json?.error, 'json-content-type-required');

  // 6. 合法本机 CLI / 托盘（无 Origin，application/json）正常通过
  r = await rawReq(port, '/api/v1/desktop-message', {
    method: 'POST',
    headers: {
      Host: `127.0.0.1:${port}`,
      'Content-Type': 'application/json; charset=utf-8',
    },
    body: JSON.stringify({ text: 'legit local send' }),
  });
  assert.equal(r.status, 200);
  assert.equal(r.json?.ok, true);

  // 7. 合法同源浏览器网页（Origin: http://127.0.0.1:<port> + same-origin）正常通过
  r = await rawReq(port, '/api/v1/pair', {
    method: 'GET',
    headers: {
      Host: `127.0.0.1:${port}`,
      Origin: `http://127.0.0.1:${port}`,
      'Sec-Fetch-Site': 'same-origin',
    },
  });
  assert.equal(r.status, 200);
  assert.equal(r.json?.ok, true);

  console.log('PASS: loopback CSRF, Origin:null, Sec-Fetch-Site, DNS Rebinding, and Content-Type guards verified (7/7)');
} finally {
  if (app) await app.close();
  rmSync(root, { recursive: true, force: true });
}
