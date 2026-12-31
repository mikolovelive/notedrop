import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { startRelay, relayConfig } from '../src/server.mjs';
import { startReceiver } from '../../pc/src/receiver.mjs';
import { loadConfig } from '../../pc/src/config.mjs';
import { createRelayBridge, relayOrigin } from '../../pc/src/relay-client.mjs';

const root = mkdtempSync(resolve(import.meta.dirname, '../../worktmp/relay-test-'));
const relayRoot = join(root, 'server');
const pcRoot = join(root, 'pc');
const credentials = relayConfig(relayRoot);
let relay, pc, passed = 0;
async function check(name, fn) { await fn(); passed++; console.log('PASS ' + name); }
let base;
const request = async (path, { role = 'phone', method = 'GET', body, bytes } = {}) => fetch(base + path, {
  method, headers: { ...(role ? { 'X-Note-Token': role === 'phone' ? credentials.phoneToken : credentials.desktopToken } : {}),
    ...(body ? { 'Content-Type': 'application/json' } : {}), ...(bytes ? { 'Content-Type': 'application/octet-stream' } : {}) },
  body: bytes ?? (body ? JSON.stringify(body) : undefined),
});
const now = Date.now();
const image = Buffer.from('image test bytes');
const message = { schema: 'note.store.v1', id: 'm_phone_remote', createdAt: now, updatedAt: now,
  lane: 'chat', source: 'phone', deviceId: 'test-phone', text: '  远程传输\n保留原文 😀  ',
  images: [{ name: '01.jpg', bytes: image.length, sha256: createHash('sha256').update(image).digest('hex') }], tags: [], v: 1 };
try {
  relay = await startRelay(relayRoot, { port: 0 }); base = relay.url;
  const cfg = loadConfig(pcRoot); cfg.port = 0; cfg.notify = false;
  pc = await startReceiver({ cfg, consoleLog: false });
  const options = { root: pcRoot, relay: { baseUrl: base, token: credentials.desktopToken },
    localBaseUrl: pc.url, allowLoopbackHttp: true };
  let bridge = createRelayBridge(options);
  await check('remote URL accepts HTTPS only; test exception is limited to explicit loopback', () => {
    assert.equal(relayOrigin('https://notes.example.com'), 'https://notes.example.com');
    for (const url of ['http://notes.example.com', 'http://127.0.0.1:1234', 'https://x@notes.example.com', 'https://notes.example.com/path'])
      assert.throws(() => relayOrigin(url));
  });
  await check('reverse-proxy loopback has no auth bypass, pairing, export or shutdown access', async () => {
    assert.equal((await request('/api/v1/ping', { role: null })).status, 401);
    assert.equal((await request('/api/v1/ping?token=' + credentials.phoneToken, { role: null })).status, 401);
    for (const path of ['/api/v1/pair', '/api/v1/export?format=zip', '/peek', '/api/v1/shutdown'])
      assert.equal((await request(path, { method: path.includes('shutdown') ? 'POST' : 'GET' })).status, 404);
  });
  await check('phone and desktop credentials cannot impersonate the other role', async () => {
    assert.equal((await request('/api/v1/messages', { role: 'desktop', method: 'POST', body: message })).status, 403);
  });
  await check('partial image delivery never advances the PC receive cursor', async () => {
    assert.equal((await request('/api/v1/messages', { method: 'POST', body: message })).status, 200);
    await assert.rejects(bridge.syncOnce(), /HTTP 404/);
    assert.equal(bridge.state().remoteCursor, 0);
    assert.equal(pc.store.get(message.id), null);
  });
  await check('attachment ownership, metadata files and integrity are enforced', async () => {
    const path = '/api/v1/messages/' + message.id + '/attachments/';
    assert.equal((await request(path + '01.jpg', { role: 'desktop', method: 'POST', bytes: image })).status, 403);
    assert.equal((await request(path + 'payload.json', { method: 'POST', bytes: image })).status, 400);
    assert.equal((await request(path + '01.jpg', { method: 'POST', bytes: Buffer.from('bad') })).status, 400);
    assert.equal((await request(path + '01.jpg', { method: 'POST', bytes: image })).status, 200);
  });
  await check('phone text and image are durably archived on PC and receipt is recorded', async () => {
    const result = await bridge.syncOnce();
    assert.equal(result.received, 1);
    assert.equal(pc.store.get(message.id).text, message.text);
    assert.deepEqual(readFileSync(join(pcRoot, 'archive', message.id, 'attachments', '01.jpg')), image);
    const ping = await request('/api/v1/ping').then(r => r.json());
    assert.equal(ping.delivered.desktop, bridge.state().remoteCursor);
    for (const path of ['/api/v1/channel?since=0', '/api/v1/messages?since=0']) {
      const page = await request(path).then(r => r.json());
      assert.equal(page.desktopAck, ping.delivered.desktop);
    }
  });
  await check('retries and restarting bridge do not duplicate archived messages', async () => {
    const count = pc.store.stats().total;
    bridge = createRelayBridge(options);
    assert.equal((await bridge.syncOnce()).received, 0);
    assert.equal(pc.store.stats().total, count);
  });
  let outgoingId;
  await check('PC reply reaches relay and can be pulled by phone', async () => {
    const sent = await fetch(pc.url + '/api/v1/desktop-message', { method: 'POST',
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: '电脑远程回复' }) }).then(r => r.json());
    outgoingId = sent.id;
    assert.equal((await bridge.syncOnce()).uploaded, 1);
    const page = await request('/api/v1/messages?since=0&limit=200').then(r => r.json());
    assert.ok(page.messages.some(m => m.id === outgoingId && m.text === '电脑远程回复'));
  });
  await check('ascending pagination returns a delivered cursor instead of skipping unseen records', async () => {
    for (let i = 0; i < 5; i++) relay.store.recordOutgoing({ text: 'page-' + i });
    let cursor = 0; const ids = [];
    while (true) {
      const page = await request('/api/v1/messages?since=' + cursor + '&limit=2').then(r => r.json());
      if (!page.messages.length) break;
      assert.ok(page.messages.every(m => m.seq > cursor));
      assert.equal(page.cursor, page.messages.at(-1).seq);
      ids.push(...page.messages.map(m => m.id)); cursor = page.cursor;
    }
    assert.equal(new Set(ids).size, relay.store.stats().total);
    assert.ok(ids.includes(message.id) && ids.includes(outgoingId));
  });
  await check('long polling wakes when a remote message arrives', async () => {
    const since = relay.store.cursor();
    const poll = request('/api/v1/channel?since=' + since + '&wait=2').then(r => r.json());
    const next = { ...message, id: 'm_poll_remote', images: [], text: 'wake', updatedAt: Date.now() };
    await request('/api/v1/messages', { method: 'POST', body: next });
    const page = await poll;
    assert.ok(page.messages.some(m => m.id === next.id));
  });
  await check('relay restart preserves credentials, data and receipt state', async () => {
    const cursor = relay.store.cursor();
    await relay.close(); relay = await startRelay(relayRoot, { port: 0 }); base = relay.url;
    assert.equal(relay.store.cursor(), cursor);
    assert.equal(relay.store.get(message.id).text, message.text);
    assert.equal(relayConfig(relayRoot).phoneToken, credentials.phoneToken);
    assert.ok((await request('/api/v1/ping').then(r => r.json())).delivered.desktop > 0);
  });
  await check('full relay rejects new data without acknowledging or losing the original records', async () => {
    await relay.close();
    writeFileSync(join(relayRoot, 'relay.json'), JSON.stringify({ ...credentials, maxStoreBytes: 1024 * 1024 }));
    relay = await startRelay(relayRoot, { port: 0 }); base = relay.url;
    const cursor = relay.store.cursor();
    const full = { ...message, id: 'm_full', images: [], text: 'x'.repeat(400_000) };
    assert.equal((await request('/api/v1/messages', { method: 'POST', body: full })).status, 507);
    assert.equal(relay.store.cursor(), cursor);
    assert.equal(relay.store.get('m_full'), null);
    assert.equal(relay.store.get(message.id).text, message.text);
  });
  console.log(`${passed}/${passed} RELAY CHECKS PASSED\nEvidence: ${root}`);
} catch (error) { console.error('RELAY CHECK FAILED', error); process.exitCode = 1; }
finally { await relay?.close(); await pc?.close(); }
