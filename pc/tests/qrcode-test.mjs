import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { encodeQrMatrix, renderQrSvg } from '../src/qrcode.mjs';
import { loadConfig } from '../src/config.mjs';
import { startReceiver } from '../src/receiver.mjs';

// 1. QR matrix structure and SVG rendering tests
const samples = [
  'NOTE1 http://192.168.1.115:18788 ABCDEFGH23456789ABCDEFGH23456789',
  'NOTE2 https://relay.example.com:8443 TOKEN_WITH_LONGER_PAYLOAD_0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ',
  'hello-notedrop',
];

for (const text of samples) {
  const qr = encodeQrMatrix(text);
  assert.ok(qr.version >= 1 && qr.version <= 10, `version in range for ${text.length} bytes`);
  assert.equal(qr.size, qr.version * 4 + 17);
  assert.equal(qr.modules.length, qr.size);
  // Verify top-left finder pattern 7x7 outer border and 3x3 dark core
  for (let i = 0; i < 7; i++) {
    assert.equal(qr.modules[0][i], 1);
    assert.equal(qr.modules[6][i], 1);
    assert.equal(qr.modules[i][0], 1);
    assert.equal(qr.modules[i][6], 1);
  }
  assert.equal(qr.modules[3][3], 1);
  assert.equal(qr.modules[1][1], 0);
  // Verify dark module at (size - 8, 8)
  assert.equal(qr.modules[qr.size - 8][8], 1);
  // Verify timing patterns
  for (let i = 8; i < qr.size - 8; i++) {
    assert.equal(qr.modules[6][i], i % 2 === 0 ? 1 : 0);
    assert.equal(qr.modules[i][6], i % 2 === 0 ? 1 : 0);
  }
  const svg = renderQrSvg(text, { size: 224 });
  assert.ok(svg.startsWith('<svg ') && svg.endsWith('</svg>'));
  assert.ok(svg.includes('<path d="M'));
}

assert.throws(() => encodeQrMatrix(''));
assert.throws(() => encodeQrMatrix('x'.repeat(250)));

// 2. Live receiver /pair page and /api/v1/diagnostics endpoint
const root = mkdtempSync(join(tmpdir(), 'nd-qr-'));
const cfg = loadConfig(root);
cfg.port = 0;
cfg.notify = false;
const app = await startReceiver({ cfg, consoleLog: false });
try {
  const pairHtmlRes = await fetch(`${app.url}/pair`);
  assert.equal(pairHtmlRes.status, 200);
  const pairHtml = await pairHtmlRes.text();
  assert.ok(pairHtml.includes('<svg '), '/pair page renders inline QR SVG');
  assert.ok(pairHtml.includes('NOTE1 '), '/pair page includes NOTE1 pairing string');
  assert.ok(pairHtml.includes('/api/v1/diagnostics'), '/pair page wires diagnostics');

  const diagRes = await fetch(`${app.url}/api/v1/diagnostics`);
  assert.equal(diagRes.status, 200);
  const diag = await diagRes.json();
  assert.equal(diag.ok, true);
  assert.equal(typeof diag.node.version, 'string');
  assert.equal(typeof diag.node.major, 'number');
  assert.ok(Array.isArray(diag.addresses));
  assert.equal(typeof diag.firewall.detail, 'string');

  // Verify CSRF/Origin guard protects /api/v1/diagnostics
  const blocked = await fetch(`${app.url}/api/v1/diagnostics`, {
    headers: { Origin: 'https://evil.example' },
  });
  assert.equal(blocked.status, 403);
} finally {
  await app.close();
  rmSync(root, { recursive: true, force: true });
}

console.log('PASS: QR code encoder, /pair page, and /api/v1/diagnostics verified');
