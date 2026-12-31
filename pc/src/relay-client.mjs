// Durable PC bridge: local receiver remains the authority; the relay is an optional transport.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { loadConfig } from './config.mjs';
import { writeFileAtomic } from './store.mjs';
import { readTransferPolicy, isPrivateMessage, validateTransferPrivacy } from './transfer-policy.mjs';
import {applyPhoneMode,isModeControl} from './mode-control.mjs';
import {isCategoryControl,mergeRemoteCategories,parseGeneralCategoryControl} from './categories.mjs';

export function relayOrigin(value, { allowLoopbackHttp = false } = {}) {
  const url = new URL(value);
  if (url.username || url.password || url.search || url.hash || url.pathname !== '/') throw new Error('relay URL must be an origin');
  if (url.protocol !== 'https:' && !(allowLoopbackHttp && url.protocol === 'http:' && url.hostname === '127.0.0.1'))
    throw new Error('remote relay requires HTTPS');
  return url.origin;
}

export function createRelayBridge({ root, relay, localBaseUrl, allowLoopbackHttp = false }) {
  const remoteBase = relayOrigin(relay.baseUrl, { allowLoopbackHttp });
  if (!/^[A-Za-z0-9]{32,128}$/.test(relay.token)) throw new Error('invalid desktop relay token');
  const localCfg = loadConfig(root);
  const localBase = localBaseUrl ?? 'http://127.0.0.1:' + localCfg.port;
  const localUrl = new URL(localBase);
  if (localUrl.protocol !== 'http:' || localUrl.hostname !== '127.0.0.1' || localUrl.pathname !== '/' ||
      localUrl.username || localUrl.password || localUrl.search || localUrl.hash) throw new Error('local receiver must be loopback');
  const identity = createHash('sha256').update(remoteBase + relay.token).digest('hex').slice(0, 16);
  const stateFile = join(localCfg.archiveRoot, 'state', 'relay-client-' + identity + '.json');
  let state = existsSync(stateFile) ? JSON.parse(readFileSync(stateFile, 'utf8')) : { localCursor: 0, remoteCursor: 0 };
  state.controlCursor ??= state.remoteCursor;
  if (![state.localCursor, state.remoteCursor].every(n => Number.isSafeInteger(n) && n >= 0)) throw new Error('invalid bridge state');
  let running = false;
  if(!Number.isSafeInteger(state.controlCursor)||state.controlCursor<0)throw new Error('invalid control cursor');
  const maxImageBytes = 24 * 1024 * 1024;
  async function request(remote, path, { method = 'GET', body, binary = false } = {}) {
    const res = await fetch((remote ? remoteBase : localBase) + path, {
      method, redirect: 'error', signal: AbortSignal.timeout(35_000),
      headers: { 'X-Note-Token': remote ? relay.token : localCfg.token,
        ...(body ? { 'Content-Type': binary ? 'application/octet-stream' : 'application/json' } : {}) },
      body: body ? (binary ? body : JSON.stringify(body)) : undefined,
    });
    if (!res.ok) { await res.body?.cancel(); throw new Error((remote ? 'relay' : 'local') + ' HTTP ' + res.status); }
    if (!binary) return res.json();
    const chunks = []; let size = 0;
    for await (const chunk of res.body) {
      size += chunk.length;
      if (size > maxImageBytes) { await res.body.cancel().catch(() => {}); throw new Error('relay image too large'); }
      chunks.push(Buffer.from(chunk));
    }
    return Buffer.concat(chunks);
  }
  function save(patch) {
    const next = { ...state, ...patch };
    writeFileAtomic(stateFile, JSON.stringify(next) + '\n'); state = next;
  }
  function checkImage(img, bytes) {
    if (img.bytes && img.bytes !== bytes.length) throw new Error('attachment length mismatch');
    if (img.sha256 && img.sha256 !== createHash('sha256').update(bytes).digest('hex')) throw new Error('attachment hash mismatch');
  }
  const filePath = (m, img) => '/file/' + encodeURIComponent(m.id) + '/' + encodeURIComponent(img.name);
  const uploadPath = (m, img) => '/api/v1/messages/' + encodeURIComponent(m.id) + '/attachments/' + encodeURIComponent(img.name);
  async function transfer(m, toRelay) {
    if (toRelay && ((readTransferPolicy(root).mode === 'direct' && !readTransferPolicy(root).receiveAll) || isPrivateMessage(root,m))) return false;
    // Download every attachment first; incomplete uploads cannot advance the receive cursor.
    const images = [];
    if (!m.deletedAt) for (const img of m.images ?? []) {
      const bytes = await request(!toRelay, filePath(m, img), { binary: true });
      checkImage(img, bytes); images.push({ img, bytes });
    }
    const payload = { ...m }; delete payload.seq; delete payload.textLower; delete payload.excerpt; delete payload.imageCount;
    // Relay requires metadata first to bind attachment ownership to a device.
    if (toRelay && ((readTransferPolicy(root).mode === 'direct' && !readTransferPolicy(root).receiveAll) || isPrivateMessage(root,m))) return false;
    if (toRelay) await request(true, '/api/v1/messages', { method: 'POST', body: payload });
    for (const { img, bytes } of images) await request(toRelay, uploadPath(m, img), { method: 'POST', body: bytes, binary: true });
    if (!toRelay) await request(false, '/api/v1/messages', { method: 'POST', body: payload });
    return true;
  }
  async function syncOnce() {
    if (running) return { busy: true };
    running = true;
    try {
      validateTransferPrivacy(root);
      if (readTransferPolicy(root).mode === 'direct'&&!readTransferPolicy(root).automatic&&!readTransferPolicy(root).receiveAll) return {paused:true,uploaded:0,received:0,...state};
      const ping = await request(true, '/api/v1/ping');
      if (ping.server !== 'notedrop-relay') throw new Error('endpoint is not a NoteDrop relay');
      if(readTransferPolicy(root).automatic || readTransferPolicy(root).receiveAll) {
        for(let round=0;round<20;round++) {
          const page=await request(true,'/api/v1/messages?since='+state.controlCursor+'&limit=200');
          for(const message of page.messages) {
            if(!(message.seq>state.controlCursor))throw new Error('invalid control cursor order');
            if(isModeControl(message)) {
              let value;try{value=JSON.parse(message.text);}catch{}
              applyPhoneMode(root,value,localCfg.token);
            }
            save({controlCursor:message.seq});
          }
          if(page.messages.length<200)break;
        }
      }
      if(readTransferPolicy(root).mode==='direct' && !readTransferPolicy(root).receiveAll) return {paused:true,controlOnly:true,uploaded:0,received:0,...state};
      let uploaded = 0, received = 0;
      for (let round = 0; round < 20; round++) {
        const page = await request(false, '/api/v1/messages?since=' + state.localCursor + '&limit=200');
        for (const m of page.messages) {
          if (!(m.seq > state.localCursor)) throw new Error('invalid local cursor order');
          if (readTransferPolicy(root).mode === 'direct' && !readTransferPolicy(root).receiveAll) return {paused:true,uploaded,received:0,...state};
          if (m.source === 'desktop' && !isPrivateMessage(root,m) && await transfer(m, true)) uploaded++;
          save({ localCursor: m.seq });
        }
        if (page.messages.length < 200) break;
      }
      for (let round = 0; round < 20; round++) {
        if (readTransferPolicy(root).mode === 'direct' && !readTransferPolicy(root).receiveAll) return {paused:true,uploaded,received:0,...state};
        const page = await request(true, '/api/v1/messages?since=' + state.remoteCursor + '&limit=200');
        for (const m of page.messages) {
          if (!(m.seq > state.remoteCursor)) throw new Error('invalid relay cursor order');
          if (m.source === 'phone' && isCategoryControl(m)) {
            const parsed = parseGeneralCategoryControl(m);
            if (parsed) mergeRemoteCategories(root, 'general', parsed);
          } else if (m.source === 'phone'&&!isModeControl(m)) { await transfer(m, false); received++; }
          save({ remoteCursor: m.seq });
        }
        if (page.messages.length < 200) break;
      }
      await request(true, '/api/v1/relay-ack', { method: 'POST', body: { cursor: state.remoteCursor } });
      return { uploaded, received, ...state };
    } finally { running = false; }
  }
  return { syncOnce, state: () => ({ ...state }), stateFile };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const { values } = parseArgs({ options: { root: { type: 'string' }, config: { type: 'string' },
    'local-port': { type: 'string' }, 'status-file': { type: 'string' }, once: { type: 'boolean', default: false } } });
  if (!values.root || !values.config) throw new Error('--root and --config are required');
  const relay = JSON.parse(readFileSync(values.config, 'utf8'));
  const bridge = createRelayBridge({ root: values.root, relay,
    localBaseUrl: values['local-port'] ? 'http://127.0.0.1:' + Number(values['local-port']) : undefined });
  if (values.once) console.log(await bridge.syncOnce());
  else {
    console.log('NoteDrop remote bridge started; retrying every 3 seconds.');
    let lastSuccessAt = 0;
    const status = (connected, error = '', dataPaused = false) => {
      if (!values['status-file']) return;
      writeFileAtomic(values['status-file'], JSON.stringify({ pid: process.pid, baseUrl: relay.baseUrl,
        connected, error, dataPaused, lastSuccessAt, updatedAt: Date.now() }) + '\n');
    };
    status(false);
    const tick = async () => {
      try {
        const result = await bridge.syncOnce();
        if (result.busy) return;
        if (result.paused) {
          if(result.controlOnly) {lastSuccessAt=Date.now();status(true,'',true);}
          else status(false,'隐私模式：云中转已停止',true);
          return;
        }
        lastSuccessAt = Date.now(); status(true);
        if (result.uploaded || result.received) console.log(result);
      }
      catch (error) { status(false, error.message); console.error('Remote sync paused: ' + error.message); }
    };
    await tick(); setInterval(tick, 3000);
  }
}
