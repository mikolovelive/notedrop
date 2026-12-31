// Regression tests execute the generated browser scripts and exercise a real receiver.
// Each run keeps its own evidence directory; no existing archives are removed.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createContext, runInContext, Script } from 'node:vm';
import { peekPage, messagePage, indexPage } from '../src/web.mjs';
import { startReceiver } from '../src/receiver.mjs';
import { Store } from '../src/store.mjs';

const lanes = { chat: '速传', note: '随记' };
const tests = [];
const test = (name, fn) => tests.push({ name, fn });
const flush = async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); };
function scriptOf(html) {
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)];
  assert.equal(scripts.length, 1);
  return scripts[0][1];
}
function harness(html, { clipboard, execCopy = true, search = '' } = {}) {
  const elements = new Map();
  const element = (id) => ({
    id, value: '', style: {}, dataset: {}, textContent: '', innerHTML: '', disabled: false,
    listeners: {}, select() {}, remove() {}, focus() {},
    classList: { add() {}, remove() {}, contains() { return false; }, toggle() {} },
    addEventListener(name, fn) { this.listeners[name] = fn; },
  });
  for (const m of html.matchAll(/id="([^"]+)"/g)) elements.set(m[1], element(m[1]));
  const submit = element('submit');
  let fallbackCalls = 0;
  const context = createContext({
    console, navigator: { clipboard }, location: { search }, URLSearchParams,
    setTimeout() {}, clearTimeout() {}, setInterval() {},
    window: { scrollTo() {} },
    document: {
      activeElement: element('active'), body: { appendChild() {} },
      getElementById: id => elements.get(id) ?? null,
      querySelector: () => submit, createElement: () => element('fallback'),
      execCommand: () => { fallbackCalls++; return execCopy; },
      addEventListener() {},
    },
    fetch: async () => ({ ok: true, json: async () => ({ messages: [], stats: { total: 0, today: 0 } }) }),
  });
  runInContext(scriptOf(html), context);
  return { context, elements, submit, eval: code => runInContext(code, context), fallbackCalls: () => fallbackCalls };
}

test('all generated page scripts parse, including untrusted closing-script text', () => {
  const hostile = '</script><script>throw new Error("injected")</script>\n中文 😀';
  for (const html of [
    peekPage({ laneNames: { ...lanes, note: hostile }, serverTime: 1, localWrite: true }),
    peekPage({ laneNames: lanes, serverTime: 1, localWrite: false }),
    messagePage({ payload: { id: 'm_web', text: hostile }, laneNames: lanes, pathInfo: {} }),
    indexPage({ entries: [], stats: {}, lane: '', query: '', laneNames: lanes }),
  ]) new Script(scriptOf(html));
});
test('LAN read-only page still starts polling when the send form is absent', async () => {
  const h = harness(peekPage({ laneNames: lanes, serverTime: 1 }));
  await flush();
  assert.equal(h.elements.get('conn').textContent, '已连接');
});
test('LAN token is passed to polling, attachment URLs and detail links', async () => {
  const h = harness(peekPage({ laneNames: lanes, serverTime: 1 }), { search: '?token=lan-token' });
  await flush();
  let headers;
  h.context.fetch = async (url, options) => {
    headers = options.headers;
    return { ok: true, json: async () => ({ messages: [], stats: {} }) };
  };
  await h.eval('load(false)');
  assert.equal(headers['X-Note-Token'], 'lan-token');
  const row = h.eval(`renderRow({id:'m_web',text:'图',images:[{name:'01.jpg'}]},0)`);
  assert.ok(row.includes('/01.jpg?token=lan-token'));
  assert.ok(row.includes('/message/m_web?token=lan-token'));
});
test('multiline and long content renders buttons without broken inline JavaScript', async () => {
  const h = harness(peekPage({ laneNames: lanes, serverTime: 1 }));
  await flush();
  const row = h.eval(`renderRow({id:'m_web',text:'一\\n二\\n三\\n四\\n五\\n六\\n七\\n八\\n九'},0)`);
  assert.ok(row.includes('data-action="expand"'));
  assert.ok(row.includes('data-action="single-line"'));
  assert.ok(row.includes('data-action="copy"'));
  assert.ok(!row.includes('onclick='));
});
test('clipboard permission denial falls back to native copy', async () => {
  const h = harness(peekPage({ laneNames: lanes, serverTime: 1 }), {
    clipboard: { writeText: async () => { throw new Error('denied'); } },
  });
  await h.eval('copyText("hello")');
  assert.equal(h.fallbackCalls(), 1);
  assert.equal(h.elements.get('toast').textContent, '已复制');
});
test('copy failure is reported on both list and detail pages', async () => {
  for (const detail of [false, true]) {
    const h = harness(detail
      ? messagePage({ payload: { id: 'm_web', text: '正文' }, laneNames: lanes, pathInfo: {} })
      : peekPage({ laneNames: lanes, serverTime: 1 }), { execCopy: false });
    if (detail) await h.elements.get('copyBody').listeners.click();
    else await h.eval('copyText("正文")');
    assert.match(h.elements.get('toast').textContent, /复制失败/);
  }
});
test('single-line action uses the original text and removes actual line breaks', async () => {
  let copied;
  const h = harness(peekPage({ laneNames: lanes, serverTime: 1 }), {
    clipboard: { writeText: async text => { copied = text; } },
  });
  await flush();
  h.eval(`items=[{id:'m_web',text:'  一\\r\\n  二\\n三  '}];`);
  const row = { dataset: { id: 'm_web' } };
  const button = { dataset: { action: 'single-line' }, closest: () => row };
  h.elements.get('feed').listeners.click({ target: { closest: () => button } });
  await flush();
  assert.equal(copied, '  一 二 三  ');
});
test('send is locked while in flight and preserves exact whitespace and a newer draft', async () => {
  const h = harness(peekPage({ laneNames: lanes, serverTime: 1, localWrite: true }));
  await flush();
  let finish, calls = 0, body;
  h.context.fetch = async (url, options) => {
    calls++; body = JSON.parse(options.body);
    return new Promise(resolve => { finish = resolve; });
  };
  h.elements.get('sendText').value = '  缩进\n正文  ';
  const first = h.eval('sendBack()');
  await h.eval('sendBack()');
  assert.equal(calls, 1);
  assert.equal(body.text, '  缩进\n正文  ');
  assert.equal(h.submit.disabled, true);
  h.elements.get('sendText').value = '下一条';
  finish({ ok: true }); await first;
  assert.equal(h.elements.get('sendText').value, '下一条');
  assert.equal(h.submit.disabled, false);
});
test('image-only browser send includes attachment and keeps it for retry on failure', async () => {
  const h = harness(peekPage({ laneNames: lanes, serverTime: 1, localWrite: true }));
  await flush();
  h.context.FileReader = class { readAsDataURL() { this.result='data:image/png;base64,aGVsbG8=';this.onload(); } };
  h.eval("addSendImages([{name:'photo.png',type:'image/png',size:5}])");
  h.context.fetch = async () => { throw new Error('offline'); };
  await h.eval('sendBack()');
  assert.equal(h.eval('sendImages.length'),1);
  let payload;
  h.context.fetch = async (url, options) => {payload=JSON.parse(options.body);return {ok:true};};
  await h.eval('sendBack()');
  assert.equal(payload.text,'');assert.equal(payload.images[0].base64,'aGVsbG8=');
  assert.equal(h.eval('sendImages.length'),0);
});

test('failed send retains the draft and re-enables retry', async () => {
  const h = harness(peekPage({ laneNames: lanes, serverTime: 1, localWrite: true }));
  await flush();
  h.context.fetch = async () => { throw new Error('offline'); };
  h.elements.get('sendText').value = '不能丢';
  await h.eval('sendBack()');
  assert.equal(h.elements.get('sendText').value, '不能丢');
  assert.equal(h.submit.disabled, false);
  assert.match(h.elements.get('toast').textContent, /草稿已保留/);
});
test('unchanged polling does not rebuild expanded rows', async () => {
  const h = harness(peekPage({ laneNames: lanes, serverTime: 1 }));
  await flush();
  h.elements.get('feed').innerHTML = 'expanded row';
  await h.eval('load(false)');
  assert.equal(h.elements.get('feed').innerHTML, 'expanded row');
});

let app;
test('real receiver: send, read back, download HTML/MD/ZIP, preserve JSON API', async () => {
  const root = mkdtempSync(resolve(import.meta.dirname, '../../worktmp/web-test-'));
  app = await startReceiver({ cfg: {
    port: 18797, token: 'web-test-token', laneNames: lanes, notify: false,
    maxRequestBytes: 8 * 1024 * 1024, archiveRoot: root, configPath: join(root, 'config.json'),
  }, consoleLog: false });
  const base = 'http://127.0.0.1:18797';
  const text = '  网页验收\n第二行 😀  ';
  const sent = await fetch(base + '/api/v1/desktop-message', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text }),
  }).then(r => r.json());
  assert.ok(sent.ok);
  const list = await fetch(base + '/api/v1/messages', { headers: { 'X-Note-Token': 'web-test-token' } }).then(r => r.json());
  assert.equal(list.messages[0].text, text);
  const freshStore = new Store({ archiveRoot: root, laneNames: lanes });
  assert.equal(freshStore.get(sent.id).text, text, 'outgoing detail survives reopening the store');
  const version = async () => (await fetch(base + '/api/v1/archive-version').then(r => r.json())).version;
  const before = await version();
  const promote = base + '/api/v1/messages/' + sent.id + '/promote';
  const options = {method:'POST', headers:{'Content-Type':'application/json'}, body:'{}'};
  assert.equal((await fetch(promote, {...options,headers:{...options.headers,Origin:'https://example.org'}})).status,403);
  assert.equal((await fetch(promote,options)).status,200);
  assert.equal(app.store.get(sent.id).lane,'note');
  assert.notEqual(await version(),before);
  const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=', 'base64');
  const imageId = 'm_web_image';
  const auth = { 'X-Note-Token': 'web-test-token' };
  const attached = await fetch(base + '/api/v1/messages/' + imageId + '/attachments/01.png', {
    method: 'POST', headers: { ...auth, 'Content-Type': 'application/octet-stream' }, body: image,
  });
  assert.equal(attached.status, 200);
  const phone = await fetch(base + '/api/v1/messages', {
    method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' },
    body: JSON.stringify({ schema: 'note.store.v1', id: imageId, createdAt: Date.now(), updatedAt: Date.now(),
      lane: 'note', source: 'phone', text: '手机图片记录', images: [{ name: '01.png', bytes: image.length }], tags: [], v: 1 }),
  });
  assert.equal(phone.status, 200);
  const imageResponse = await fetch(base + '/file/' + imageId + '/01.png');
  assert.equal(imageResponse.status, 200);
  assert.deepEqual(Buffer.from(await imageResponse.arrayBuffer()), image);
  for (const page of ['/peek', '/', '/message/' + sent.id]) {
    const response = await fetch(base + page);
    assert.equal(response.status, 200);
    new Script(scriptOf(await response.text()));
  }
  for (const format of ['md', 'html', 'zip']) {
    const json = await fetch(base + '/api/v1/export?format=' + format).then(r => r.json());
    assert.ok(json.ok);
    const res = await fetch(base + '/api/v1/export?download=1&format=' + format);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-disposition'), /^attachment;/);
    const bytes = Buffer.from(await res.arrayBuffer());
    assert.ok(readFileSync(json.file).length > 0);
    assert.equal(bytes.length, Number(res.headers.get('content-length')));
    if (format === 'zip') assert.equal(bytes.readUInt32LE(), 0x04034b50);
    else {
      assert.ok(bytes.toString().includes(text));
      assert.ok(bytes.toString().includes('手机图片记录'));
      if (format === 'html') assert.ok(bytes.toString().includes('data:image/png;base64,'));
    }
  }
  const detail = await fetch(base + '/api/v1/export?format=html&download=1&id=' + sent.id);
  assert.equal(detail.status, 200);
  assert.match(detail.headers.get('content-disposition'), /\.html/);
  for (const suffix of ['format=bad', 'format=zip&id=' + sent.id]) {
    assert.equal((await fetch(base + '/api/v1/export?' + suffix)).status, 400);
  }
  assert.equal((await fetch(base + '/api/v1/ping')).status, 401, 'phone API still requires a token');
  assert.equal((await fetch(base + '/api/v1/messages', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
  })).status, 401, 'upload still requires a token');
  if (app.lanIp !== '127.0.0.1') {
    const remote = 'http://' + app.lanIp + ':18797';
    assert.equal((await fetch(remote + '/api/v1/messages')).status, 401);
    const authed = await fetch(remote + '/api/v1/messages', { headers: { 'X-Note-Token': 'web-test-token' } });
    assert.equal(authed.status, 200);
    assert.equal((await fetch(remote + '/api/v1/desktop-message', {
      method: 'POST', headers: { 'X-Note-Token': 'web-test-token', 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: 'forbidden remote write' }),
    })).status, 404);
  }
  console.log('  evidence: ' + root);
});

let failed = 0;
try {
  for (const { name, fn } of tests) {
    try { await fn(); console.log('PASS ' + name); }
    catch (error) { failed++; console.error('FAIL ' + name, error); }
  }
} finally { await app?.close(); }
console.log(`${tests.length - failed}/${tests.length} WEB CHECKS PASSED`);
process.exitCode = failed ? 1 : 0;
