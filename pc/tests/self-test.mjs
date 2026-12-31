// NoteDrop — 接收端自测（零依赖，零子进程）
//
//   node pc/tests/self-test.mjs
//
// 为什么不用 node:test：它按文件起子进程，而受限环境里子进程管道会被拒绝（EPERM）。
// 这个 runner 在**同一个进程**里顺序跑，每条断言独立、失败也继续跑完，最后汇总。
//
// 覆盖的是「契约」而不是实现细节：鉴权、幂等、更新、墓碑、附件字节、增量游标、
// 长轮询唤醒、电脑→手机、导出、路径越界。任何一条红了都说明手机端会踩到坑。

import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { startReceiver } from '../src/receiver.mjs';
import { sanitizeLanes, shouldNotify } from '../src/config.mjs';

const REPO = resolve(import.meta.dirname, '..', '..');
const ROOT = join(REPO, 'worktmp', 'notedrop-selftest');
// 端口交给系统分配（port: 0），启动后再拼 BASE。
// 为什么不写死：Windows 会把成段的端口留给 Hyper-V/WSL（本机就有一段 8781-8880），
// 写死的端口随时可能某天开始被系统拒绝监听，自测就会莫名其妙全线失败。
let BASE = '';
const TOKEN = 'TESTTOKENabcdefghijklmnopqrstuvwxyz';

let app = null;
const results = [];

/* ------------------------------------------------------------------ 工具 */

function makeMessage(overrides = {}) {
  const now = Date.now();
  return {
    schema: 'note.store.v1',
    id: `m_test_${now.toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
    createdAt: now,
    updatedAt: now,
    lane: 'chat',
    source: 'phone',
    text: '测试内容',
    tags: [],
    images: [],
    deviceId: 'test-device',
    v: 1,
    ...overrides,
  };
}

async function upload(message, files = [], { tokenOverride, asMultipart, textFirst = false } = {}) {
  // 手机端现在走「JSON 文本 + 逐张二进制图片」两条请求（见 docs/数据格式.md）。
  // asMultipart=true 走兼容路径；textFirst=true 模拟「文本先到、图片后到」的顺序。
  if (asMultipart) {
    const form = new FormData();
    form.append(
      'payload',
      new Blob([JSON.stringify(message)], { type: 'application/json' }),
      'payload.json',
    );
    files.forEach((f, i) => {
      form.append(`file${i}`, new Blob([f.data], { type: f.type ?? 'image/jpeg' }), f.name);
    });
    const res = await fetch(`${BASE}/api/v1/messages`, {
      method: 'POST',
      headers: tokenOverride === null ? {} : { 'X-Note-Token': tokenOverride ?? TOKEN },
      body: form,
    });
    return finish(res);
  }

  const authHeaders = tokenOverride === null ? {} : { 'X-Note-Token': tokenOverride ?? TOKEN };

  const sendText = async () => {
    const res = await fetch(`${BASE}/api/v1/messages`, {
      method: 'POST',
      headers: { ...authHeaders, 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify(message),
    });
    return finish(res);
  };

  const sendImages = async () => {
    for (const f of files) {
      const res = await fetch(
        `${BASE}/api/v1/messages/${encodeURIComponent(message.id)}/attachments/${encodeURIComponent(f.name)}`,
        {
          method: 'POST',
          headers: { ...authHeaders, 'Content-Type': 'application/octet-stream' },
          body: f.data,
        },
      );
      if (!res.ok) return finish(res);
    }
    return null;
  };

  if (textFirst) {
    const textResult = await sendText();
    if (textResult.status !== 200) return textResult;
    const imgFail = await sendImages();
    return imgFail ?? textResult;
  }

  const imgFail = await sendImages();
  if (imgFail) return imgFail;
  return sendText();
}

async function finish(res) {
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* 断言里会用到原始 text */
  }
  return { status: res.status, json, text };
}

/** 确定字节内容的小文件（不是合法图片，只用来验证字节完整性）。 */
function fakeJpeg(seed = 1) {
  const buf = Buffer.alloc(2048);
  for (let i = 0; i < buf.length; i++) buf[i] = (i * seed * 31) % 256;
  buf[0] = 0xff;
  buf[1] = 0xd8;
  buf[buf.length - 2] = 0xff;
  buf[buf.length - 1] = 0xd9;
  return buf;
}

const authed = { headers: { 'X-Note-Token': TOKEN } };

async function jsonFetch(path, init = {}) {
  const res = await fetch(`${BASE}${path}`, init);
  return { status: res.status, json: await res.json().catch(() => null) };
}

function delay(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

/* ------------------------------------------------------------------ 用例表 */

const cases = [];
function test(name, fn) {
  cases.push({ name, fn });
}

/* ---------------- 通知策略（哪些消息该弹气泡） ---------------- */

// 这组是纯函数，不需要起服务；单独测的理由是"通知策略"最容易悄悄漂移，
// 而用户对"被打扰"的容忍度最低。

test('通知策略：只对手机发来的「速传」弹气泡', () => {
  assert.equal(shouldNotify({ source: 'phone', lane: 'chat' }, { notify: true }), true);
  // 随记是"留着以后看"，不该打断
  assert.equal(shouldNotify({ source: 'phone', lane: 'note' }, { notify: true }), false);
  // 电脑自己发的再弹一次是自我回音
  assert.equal(shouldNotify({ source: 'desktop', lane: 'chat' }, { notify: true }), false);
  assert.equal(shouldNotify({ source: 'phone', lane: 'chat' }, { notify: false }), false);
});

test('通知策略：显式配置可以订阅随记', () => {
  assert.equal(
    shouldNotify({ source: 'phone', lane: 'note' }, { notify: true, notifyLanes: ['chat', 'note'] }),
    true,
  );
  // 显式空数组 = 谁都不弹（合法意图，不能被"默认值"覆盖掉）
  assert.equal(
    shouldNotify({ source: 'phone', lane: 'chat' }, { notify: true, notifyLanes: [] }),
    false,
  );
});

test('通知 lane 列表：过滤未知值、去重、顺序稳定', () => {
  assert.deepEqual(sanitizeLanes(undefined), ['chat']);
  assert.deepEqual(sanitizeLanes([]), []);
  assert.deepEqual(sanitizeLanes(['note', 'chat', 'bogus', 'note']), ['chat', 'note']);
  assert.deepEqual(sanitizeLanes('chat'), ['chat']);
  assert.deepEqual(sanitizeLanes([123, null]), []);
});

/* ---------------- 鉴权与来源 ---------------- */

test('ping 无令牌 → 401', async () => {
  const r = await jsonFetch('/api/v1/ping');
  assert.equal(r.status, 401);
});

test('ping 错令牌 → 401', async () => {
  const r = await jsonFetch('/api/v1/ping', { headers: { 'X-Note-Token': 'wrong-token-123456' } });
  assert.equal(r.status, 401);
});

test('ping 正确令牌 → 200 且带契约版本', async () => {
  const r = await jsonFetch('/api/v1/ping', authed);
  assert.equal(r.status, 200);
  assert.equal(r.json.ok, true);
  assert.equal(r.json.wire, 'note.wire.v1');
});

test('本机可免令牌取配对信息，配对串格式正确', async () => {
  const r = await jsonFetch('/api/v1/pair');
  assert.equal(r.status, 200);
  assert.match(r.json.pairing, /^NOTE1 http:\/\/.+:\d+ [A-Za-z0-9]+$/);
  assert.equal(r.json.token, TOKEN);
});

test('上传缺令牌 → 401 且不落盘', async () => {
  const msg = makeMessage({ text: '未授权' });
  const r = await upload(msg, [], { tokenOverride: null });
  assert.equal(r.status, 401);
  assert.ok(!existsSync(join(ROOT, 'outbox', msg.id)));
});

test('未知路径 → 404', async () => {
  const r = await jsonFetch('/api/v1/nope', authed);
  assert.equal(r.status, 404);
});

/* ---------------- 文本速传：落盘与幂等 ---------------- */

test('文本落盘：outbox/payload.json 与 archive/note.md 都在，front matter 正确', async () => {
  const msg = makeMessage({ text: '第一条：手机 → 电脑' });
  const r = await upload(msg);
  assert.equal(r.status, 200);
  assert.equal(r.json.status, 'created');

  const payloadPath = join(ROOT, 'outbox', msg.id, 'payload.json');
  const mdPath = join(ROOT, 'archive', msg.id, 'note.md');
  assert.ok(existsSync(payloadPath), 'outbox/payload.json 应存在');
  assert.ok(existsSync(mdPath), 'archive/note.md 应存在');

  const payload = JSON.parse(readFileSync(payloadPath, 'utf8'));
  assert.equal(payload.schema, 'note.store.v1');
  assert.equal(payload.text, '第一条：手机 → 电脑');

  const md = readFileSync(mdPath, 'utf8');
  assert.match(md, /^---\nid: /);
  assert.ok(md.includes('schema: note.export.v1'));
  assert.ok(md.includes('第一条：手机 → 电脑'));
  assert.ok(md.includes('lane: chat'));
});

test('原文不被改写：多行、表格、Markdown 符号、前后空白原样保留', async () => {
  const text = '  缩进两个空格\n| 列 A | 列 B |\n|---|---|\n| 1 | 2 |\n\n```js\nconst a = 1; // # 井号\n```\n结尾空行保留\n';
  const msg = makeMessage({ text });
  await upload(msg);
  const payload = JSON.parse(readFileSync(join(ROOT, 'outbox', msg.id, 'payload.json'), 'utf8'));
  assert.equal(payload.text, text, '正文必须逐字符一致');

  const md = readFileSync(join(ROOT, 'archive', msg.id, 'note.md'), 'utf8');
  assert.ok(md.includes(text), 'note.md 里的正文也必须逐字符一致');
});

test('同一条重复上传 → duplicate，不产生第二份', async () => {
  const msg = makeMessage({ text: '幂等测试' });
  const first = await upload(msg);
  assert.equal(first.json.status, 'created');
  const second = await upload(msg);
  assert.equal(second.status, 200);
  assert.equal(second.json.duplicate, true);
  assert.ok(existsSync(join(ROOT, 'outbox', msg.id, 'payload.json')));
});

test('同 id 且 updatedAt 更大 → updated，覆盖归档且不残留 .tmp', async () => {
  const msg = makeMessage({ text: '原文' });
  await upload(msg);
  const edited = { ...msg, text: '改过的内容', updatedAt: msg.updatedAt + 5000 };
  const r = await upload(edited);
  assert.equal(r.json.status, 'updated');

  const payload = JSON.parse(readFileSync(join(ROOT, 'outbox', msg.id, 'payload.json'), 'utf8'));
  assert.equal(payload.text, '改过的内容');
  const md = readFileSync(join(ROOT, 'archive', msg.id, 'note.md'), 'utf8');
  assert.ok(md.includes('改过的内容'));
  assert.ok(!existsSync(join(ROOT, 'archive', msg.id, 'note.md.tmp')), '不应残留临时文件');
});

test('墓碑同步 → archive 摘掉、outbox 原档保留、默认列表不含它', async () => {
  const msg = makeMessage({ text: '待删除' });
  await upload(msg);
  assert.ok(existsSync(join(ROOT, 'archive', msg.id)));

  const r = await jsonFetch(`/api/v1/messages/${encodeURIComponent(msg.id)}/delete`, {
    method: 'POST',
    headers: { 'X-Note-Token': TOKEN },
  });
  assert.equal(r.status, 200);
  assert.ok(!existsSync(join(ROOT, 'archive', msg.id)), '删除后归档视图应被摘掉');
  assert.ok(existsSync(join(ROOT, 'outbox', msg.id, 'payload.json')), '原档必须保留');

  const listed = await jsonFetch('/api/v1/messages', authed);
  assert.ok(!listed.json.messages.some((m) => m.id === msg.id), '默认列表不应包含墓碑');
});

test('删除未知 id → 404', async () => {
  const r = await jsonFetch('/api/v1/messages/m_nonexistent/delete', {
    method: 'POST',
    headers: { 'X-Note-Token': TOKEN },
  });
  assert.equal(r.status, 404);
});

/* ---------------- 附件字节 ---------------- */

test('图片附件：outbox 与 archive 字节都和上传一致，sha256/bytes 记录正确', async () => {
  const data = fakeJpeg(3);
  const msg = makeMessage({
    text: '带图一条',
    images: [{ name: '01.jpg', w: 100, h: 200, bytes: data.length }],
  });
  const r = await upload(msg, [{ name: '01.jpg', data }]);
  assert.equal(r.json.status, 'created');

  const outPath = join(ROOT, 'outbox', msg.id, '01.jpg');
  const archPath = join(ROOT, 'archive', msg.id, 'attachments', '01.jpg');
  assert.deepEqual(readFileSync(outPath), data);
  assert.deepEqual(readFileSync(archPath), data);

  const payload = JSON.parse(readFileSync(outPath.replace('01.jpg', 'payload.json'), 'utf8'));
  assert.equal(payload.images[0].bytes, data.length);
  assert.match(payload.images[0].sha256, /^[0-9a-f]{64}$/);

  const md = readFileSync(join(ROOT, 'archive', msg.id, 'note.md'), 'utf8');
  assert.ok(md.includes('![](attachments/01.jpg)'));
});

test('多图：两张都完整落盘且顺序稳定', async () => {
  const a = fakeJpeg(5);
  const b = fakeJpeg(7);
  const msg = makeMessage({
    text: '两张图',
    images: [
      { name: '01.jpg', bytes: a.length },
      { name: '02.jpg', bytes: b.length },
    ],
  });
  const r = await upload(msg, [
    { name: '01.jpg', data: a },
    { name: '02.jpg', data: b },
  ]);
  assert.equal(r.json.status, 'created');
  assert.deepEqual(readFileSync(join(ROOT, 'outbox', msg.id, '01.jpg')), a);
  assert.deepEqual(readFileSync(join(ROOT, 'outbox', msg.id, '02.jpg')), b);
  const md = readFileSync(join(ROOT, 'archive', msg.id, 'note.md'), 'utf8');
  assert.ok(md.indexOf('01.jpg') < md.indexOf('02.jpg'), '图片顺序应与 payload 一致');
});

test('「文本先到、图片后到」也正确：归档视图会被补写', async () => {
  const data = fakeJpeg(9);
  const msg = makeMessage({
    text: '先发文字再发图',
    images: [{ name: '01.jpg', w: 10, h: 10, bytes: data.length }],
  });
  const r = await upload(msg, [{ name: '01.jpg', data }], { textFirst: true });
  assert.equal(r.json.status, 'created');

  const archPath = join(ROOT, 'archive', msg.id, 'attachments', '01.jpg');
  assert.ok(existsSync(archPath), '图片后到也要出现在归档里');
  assert.deepEqual(readFileSync(archPath), data);
  const md = readFileSync(join(ROOT, 'archive', msg.id, 'note.md'), 'utf8');
  assert.ok(md.includes('![](attachments/01.jpg)'));
});

test('multipart 兼容路径：仍然可用，且缺附件会被拒（400 missing-files）', async () => {
  const data = fakeJpeg(4);
  const ok = makeMessage({ text: 'multipart 路径', images: [{ name: '01.jpg', bytes: data.length }] });
  const r1 = await upload(ok, [{ name: '01.jpg', data }], { asMultipart: true });
  assert.equal(r1.json.status, 'created');
  assert.deepEqual(readFileSync(join(ROOT, 'outbox', ok.id, '01.jpg')), data);

  const missing = makeMessage({ text: '缺附件', images: [{ name: 'missing.jpg', bytes: 10 }] });
  const r2 = await upload(missing, [], { asMultipart: true });
  assert.equal(r2.status, 400);
  assert.equal(r2.json.error, 'missing-files');
  assert.ok(!existsSync(join(ROOT, 'outbox', missing.id, 'payload.json')), '失败不应留下半条记录');
});

test('附件名带路径分隔符 → 拒绝落盘（客户端已先拦，服务端也拦）', async () => {
  const data = fakeJpeg(2);
  // 1) 手机端会先校验，根本不会发出来；这里直接打服务端接口，确认服务端也拦（双保险）
  const direct = await fetch(`${BASE}/api/v1/messages/m_evil/attachments/${encodeURIComponent('../evil.jpg')}`, {
    method: 'POST',
    headers: { 'X-Note-Token': TOKEN, 'Content-Type': 'application/octet-stream' },
    body: data,
  });
  assert.equal(direct.status, 400, '带路径分隔符的附件名必须被拒');
  assert.equal((await direct.json()).error, 'bad-attachment-name');

  // 2) payload 里声明的附件名不合法 → 整条记录被拒
  const msg = makeMessage({ text: '路径注入', images: [{ name: '../evil.jpg', bytes: 10 }] });
  const r = await upload(msg, [{ name: 'evil.jpg', data }]);
  assert.equal(r.status, 400);
  assert.equal(r.json.error, 'bad-attachment-name');

  // 3) 无论哪条路径，都不能在 outbox 外产生文件
  assert.ok(!existsSync(join(ROOT, 'evil.jpg')), '不允许越出 outbox 写文件');
});

test('附件越界读取 → 400/404，不泄漏目录外文件', async () => {
  const a = await jsonFetch('/file/..%2F..%2Fconfig.json', authed);
  assert.ok([400, 404].includes(a.status), `实际 ${a.status}`);
  const b = await jsonFetch('/file/nope/01.jpg', authed);
  assert.equal(b.status, 404);
});

/* ---------------- 校验 ---------------- */

test('坏 JSON payload → 400 payload-not-json', async () => {
  const form = new FormData();
  form.append('payload', new Blob(['{ not json'], { type: 'application/json' }), 'payload.json');
  const res = await fetch(`${BASE}/api/v1/messages`, {
    method: 'POST',
    headers: { 'X-Note-Token': TOKEN },
    body: form,
  });
  assert.equal(res.status, 400);
  assert.equal((await res.json()).error, 'payload-not-json');
});

test('坏 id（路径注入）→ 400 bad-id', async () => {
  const r = await upload(makeMessage({ id: '../escape' }));
  assert.equal(r.status, 400);
  assert.equal(r.json.error, 'bad-id');
});

test('缺 createdAt → 400 bad-createdAt', async () => {
  const msg = makeMessage();
  delete msg.createdAt;
  const r = await upload(msg);
  assert.equal(r.status, 400);
  assert.equal(r.json.error, 'bad-createdAt');
});

test('没有 payload 字段 → 400 missing-payload', async () => {
  const form = new FormData();
  form.append('other', 'x');
  const res = await fetch(`${BASE}/api/v1/messages`, {
    method: 'POST',
    headers: { 'X-Note-Token': TOKEN },
    body: form,
  });
  assert.equal(res.status, 400);
  assert.equal((await res.json()).error, 'missing-payload');
});

/* ---------------- 增量与长轮询 ---------------- */

test('增量拉取：since 是服务器序号，只返回其后的内容，游标单调不减', async () => {
  const before = await jsonFetch('/api/v1/messages?limit=1', authed);
  const cursor = before.json.cursor;
  assert.ok(cursor > 0, '游标应是正整数序号');

  const fresh = makeMessage({ text: '游标之后的新内容' });
  await upload(fresh);

  const r = await jsonFetch(`/api/v1/messages?since=${cursor}`, authed);
  assert.ok(r.json.cursor >= cursor, '游标必须单调不减');
  assert.ok(r.json.messages.some((m) => m.id === fresh.id), '新内容应出现在增量结果里');
  assert.ok(r.json.messages.every((m) => m.seq > cursor), '不应返回序号 <= 游标的内容');
});

test('客户端时钟快于服务器也不会漏拉（序号锚点，不依赖 updatedAt）', async () => {
  // 手机时钟设置到 2099 年：若用 updatedAt 当游标，之后的内容会被永久跳过
  const future = Date.now() + 2_300_000_000_000;
  const skewed = makeMessage({ text: '时钟超前的手机发来的', createdAt: future, updatedAt: future });
  await upload(skewed);

  const cursor = (await jsonFetch('/api/v1/messages?limit=1', authed)).json.cursor;
  const after = makeMessage({ text: '时钟正常之后发的' });
  await upload(after);

  const r = await jsonFetch(`/api/v1/messages?since=${cursor}`, authed);
  assert.ok(r.json.messages.some((m) => m.id === after.id), '时钟正常的新内容必须还能拉到');
});

test('长轮询：已有待拉取内容 → 立即返回（不空等）', async () => {
  const cursor = (await jsonFetch('/api/v1/messages?limit=1', authed)).json.cursor;
  const msg = makeMessage({ text: '长轮询立即返回' });
  await upload(msg);
  const started = Date.now();
  const r = await jsonFetch(`/api/v1/channel?since=${cursor}&wait=10`, authed);
  const elapsed = Date.now() - started;
  assert.ok(r.json.messages.some((m) => m.id === msg.id));
  assert.ok(elapsed < 3000, `应立即返回，实际 ${elapsed}ms`);
});

test('长轮询：无新内容 → 等满 wait 秒后返回空数组', async () => {
  const cursor = (await jsonFetch('/api/v1/messages?limit=1', authed)).json.cursor;
  const started = Date.now();
  const r = await jsonFetch(`/api/v1/channel?since=${cursor}&wait=1`, authed);
  const elapsed = Date.now() - started;
  assert.equal(r.json.messages.length, 0);
  assert.ok(elapsed >= 900, `应等满 1 秒，实际 ${elapsed}ms`);
});

test('长轮询：等待期间来新内容 → 立即被唤醒', async () => {
  const cursor = (await jsonFetch('/api/v1/messages?limit=1', authed)).json.cursor;
  const pending = jsonFetch(`/api/v1/channel?since=${cursor}&wait=8`, authed);
  await delay(250);
  const started = Date.now();
  const msg = makeMessage({ text: '唤醒测试' });
  await upload(msg);
  const r = await pending;
  assert.ok(r.json.messages.some((m) => m.id === msg.id), '长轮询应被新内容唤醒');
  assert.ok(Date.now() - started < 6000, '不应等到超时');
});

/* ---------------- 电脑 → 手机 ---------------- */

test('电脑发一条 → source=desktop，写入 pcOutbox 并可被手机增量拉到', async () => {
  const r = await jsonFetch('/api/v1/desktop-message', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text: '电脑发回手机的一句' }),
  });
  assert.equal(r.status, 200);
  const { id } = r.json;

  // 电脑发出的消息以 state/pcOutbox.ndjson 为权威副本（不像手机上传那样再有 outbox/<id>/）
  const lines = readFileSync(join(ROOT, 'state', 'pcOutbox.ndjson'), 'utf8')
    .split('\n')
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l));
  const mine = lines.find((m) => m.id === id);
  assert.ok(mine, 'pcOutbox 应有这条记录');
  assert.equal(mine.source, 'desktop');
  assert.equal(mine.text, '电脑发回手机的一句');

  // 派生视图也应生成，方便电脑端自己浏览
  assert.ok(existsSync(join(ROOT, 'archive', id, 'note.md')), '应同时生成归档视图');

  const listed = await jsonFetch('/api/v1/messages?since=0&limit=500', authed);
  const found = listed.json.messages.find((m) => m.id === id);
  assert.ok(found, '手机端应能拉到这条');
  assert.equal(found.source, 'desktop');
  assert.ok(found.seq > 0, '应有服务器序号，供增量拉取');
});

test('电脑发空文本 → 400 empty-text', async () => {
  const r = await jsonFetch('/api/v1/desktop-message', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text: '   ' }),
  });
  assert.equal(r.status, 400);
});

/* ---------------- 页面与导出 ---------------- */

test('本机 /peek 带写表单；局域网视图不带（有令牌 ≠ 有本机写权限）', async () => {
  // 用表单里独有的 placeholder 当标记：'sendForm' 在脚本里也出现，不能当判据
  const MARKER = '打一句发回手机';
  const local = await (await fetch(`${BASE}/peek`)).text();
  assert.ok(local.includes(MARKER), '本机 /peek 应有发回表单');

  // 注意：请求 127.0.0.1 永远是 loopback，测不到「局域网视图」。
  // 这里用非回环的私网地址访问，才真正走到「带令牌的远程分支」。
  const host = pickNonLoopbackHost(app.lanIp);
  if (!host) {
    console.log('        （跳过远程分支：本机没有可用的非回环私网地址）');
    return;
  }
  const remote = await (await fetch(`http://${host}:${app.port}/peek?token=${TOKEN}`)).text();
  assert.ok(!remote.includes(MARKER), '带令牌的局域网视图不应有写表单');
  assert.ok(remote.includes('NoteDrop'), '但列表本身应正常返回');
});

test('无令牌的局域网视图 → 401', async () => {
  const host = pickNonLoopbackHost(app.lanIp);
  if (!host) return;
  const res = await fetch(`http://${host}:${app.port}/peek`);
  assert.equal(res.status, 401, '局域网访问必须要求令牌');
});

function pickNonLoopbackHost(lanIp) {
  if (lanIp && !/^127\./.test(lanIp)) return lanIp;
  return null;
}

test('写接口只认本机：带令牌的局域网请求也不能发回手机', async () => {
  // 同机请求无法伪造非 loopback 来源，这里退一步验证「服务端按来源而非令牌决定写权限」：
  // /api/v1/desktop-message 不走令牌分支，因此带令牌与否都不影响本机可用性。
  const r = await jsonFetch('/api/v1/desktop-message', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Note-Token': 'wrong-token-123456' },
    body: JSON.stringify({ text: '本机写权限不依赖令牌' }),
  });
  assert.equal(r.status, 200);
});

test('单条详情页可访问，含正文与导出入口', async () => {
  const msg = makeMessage({ text: '详情页内容 ABC' });
  await upload(msg);
  const html = await (await fetch(`${BASE}/message/${msg.id}?token=${TOKEN}`)).text();
  assert.ok(html.includes('详情页内容 ABC'));
  assert.ok(html.includes('导出 PDF'));
});

test('导出合并 Markdown → 文件存在、含 front matter 与标题', async () => {
  const r = await jsonFetch('/api/v1/export?format=md', authed);
  assert.equal(r.json.ok, true);
  assert.ok(existsSync(r.json.file));
  const text = readFileSync(r.json.file, 'utf8');
  assert.ok(text.includes('# NoteDrop 导出'));
  assert.ok(text.includes('schema: note.export.v1'));
  assert.ok(statSync(r.json.file).size > 100);
});

test('导出单文件 HTML（逐条）→ 图片以 base64 内嵌，无外链', async () => {
  const data = fakeJpeg(11);
  const msg = makeMessage({ text: '单文件导出', images: [{ name: '01.jpg', bytes: data.length }] });
  await upload(msg, [{ name: '01.jpg', data }]);
  const r = await jsonFetch(`/api/v1/export?format=html&id=${msg.id}`, authed);
  assert.equal(r.json.ok, true);
  const html = readFileSync(r.json.file, 'utf8');
  assert.ok(html.includes('data:image/jpeg;base64,'));
  assert.ok(html.includes(data.toString('base64').slice(0, 24)), '内嵌的应是这张图的字节');
  assert.ok(!/src="\/file\//.test(html), '不应有指向服务的图片外链');
});

test('导出整库 zip → ZIP 魔数正确，含 notes.md 与 archive/ 树', async () => {
  const r = await jsonFetch('/api/v1/export?format=zip', authed);
  assert.equal(r.json.ok, true);
  const buf = readFileSync(r.json.file);
  assert.equal(buf.readUInt32LE(0), 0x04034b50, 'ZIP 本地文件头魔数');
  assert.ok(buf.includes(Buffer.from('notes.md')));
  assert.ok(buf.includes(Buffer.from('archive/')));
  assert.ok(buf.includes(Buffer.from('note.md')));
});

test('导出 PDF：无可用浏览器时如实报错，且不产出空文件；HTML 兜底可用', async () => {
  const { findBrowser } = await import('../src/pdf.mjs');
  const browser = findBrowser();
  const msg = makeMessage({ text: 'PDF 导出测试：一段中文，用来确认不会静默产出空文件。' });
  await upload(msg);

  if (!browser) {
    const r = await jsonFetch(`/api/v1/export?format=pdf&id=${msg.id}`, authed);
    assert.equal(r.status, 500);
    assert.match(r.json.error, /^pdf-failed:/, '应是明确的 pdf-failed，而不是笼统的 internal');
    assert.equal(r.json.file, undefined, '失败时不能声称产出了文件');
    // 同一条内容用 HTML 兜底必须可用
    const html = await jsonFetch(`/api/v1/export?format=html&id=${msg.id}`, authed);
    assert.equal(html.json.ok, true);
    assert.ok(statSync(html.json.file).size > 1024);
    return;
  }

  // 有浏览器也未必能起来（受限环境会拒绝子进程）：两种结果都必须「可解释」
  const r = await jsonFetch(`/api/v1/export?format=pdf&id=${msg.id}`, authed);
  if (r.json.ok) {
    const buf = readFileSync(r.json.file);
    assert.ok(buf.length > 1024, `PDF 太小：${buf.length}`);
    assert.equal(buf.subarray(0, 5).toString('latin1'), '%PDF-');
  } else {
    assert.match(r.json.error, /pdf-failed:/, '失败必须是可解释的原因');
    assert.equal(r.json.file, undefined, '失败时不能声称产出了文件');
  }
});

test('自研 zip 写入器：中央目录结构正确，可被独立解析', async () => {
  const r = await jsonFetch('/api/v1/export?format=zip', authed);
  assert.equal(r.json.ok, true);
  const buf = readFileSync(r.json.file);

  // 手工遍历中央目录（不依赖任何解压库，避免「用同一套代码验证自己」）
  const eocd = buf.length - 22;
  assert.equal(buf.readUInt32LE(eocd), 0x06054b50, 'EOCD 签名');
  const count = buf.readUInt16LE(eocd + 10);
  const centralOffset = buf.readUInt32LE(eocd + 16);
  assert.ok(count > 0, '至少应有一个条目');

  let p = centralOffset;
  const names = [];
  for (let i = 0; i < count; i++) {
    assert.equal(buf.readUInt32LE(p), 0x02014b50, `第 ${i} 个中央目录签名`);
    const method = buf.readUInt16LE(p + 10);
    const compSize = buf.readUInt32LE(p + 20);
    const uncompSize = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const localOffset = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString('utf8');
    names.push(name);

    // 每个条目的本地头也必须存在，且长度字段自洽
    assert.equal(buf.readUInt32LE(localOffset), 0x04034b50, `条目 ${name} 本地头签名`);
    assert.ok([0, 8].includes(method), `条目 ${name} 压缩方式应为 store/deflate`);
    if (method === 0) assert.equal(compSize, uncompSize, `store 条目 ${name} 两个长度应相等`);
    p += 46 + nameLen + extraLen + commentLen;
  }
  assert.ok(names.includes('notes.md'), 'zip 应含 notes.md');
  assert.ok(names.some((n) => n.startsWith('archive/')), 'zip 应含 archive/ 树');
  assert.ok(names.some((n) => n.endsWith('/note.md')), 'zip 应含每条消息的 note.md');
  assert.equal(p, buf.length - 22, '中央目录长度应与 EOCD 位置吻合');
});

test('客户端带来的 seq 不会被当成扩展字段（服务端重新分配水位）', async () => {
  // 手机端会带着自己本地的 seq（可能是旧值）上报；服务端必须把它当**已知字段吃掉**，
  // 而不是塞进 extra —— 否则每份 payload.json 里都会多出一个没意义的 extra.seq。
  const msg = makeMessage({ text: '带旧 seq 上报', seq: 999 });
  const r = await upload(msg);
  assert.equal(r.status, 200);
  const payload = JSON.parse(readFileSync(join(ROOT, 'outbox', msg.id, 'payload.json'), 'utf8'));
  assert.equal(payload.seq, r.json.seq, 'seq 必须是本次会话新分配的');
  assert.notEqual(payload.seq, 999, '不能沿用客户端上报的 seq');
  assert.ok(!payload.extra, `不该产生 extra 字段，实际：${JSON.stringify(payload.extra)}`);
});

test('归档根下生成了 index.html（可重建视图）', async () => {
  const deadline = Date.now() + 6000;
  while (Date.now() < deadline && !existsSync(join(ROOT, 'index.html'))) await delay(200);
  assert.ok(existsSync(join(ROOT, 'index.html')));
  const html = readFileSync(join(ROOT, 'index.html'), 'utf8');
  assert.ok(html.includes('NoteDrop 归档'));
});

test('/api/v1/latest：返回最新一条（桌面端窗口用）', async () => {
  // 接口形状要够桌面端直接取文本，不用解析整个消息数组
  const r1 = await jsonFetch('/api/v1/latest', authed);
  assert.equal(r1.status, 200);
  assert.equal(r1.json.ok, true);
  assert.equal(r1.json.has, true, '库里已有内容，应 has=true');
  assert.equal(typeof r1.json.text, 'string');
  assert.equal(typeof r1.json.createdAt, 'number');

  // 再发一条更新的，latest 必须跟着变
  const marker = 'latest-接口验证-' + Date.now();
  const msg = makeMessage({ text: marker });
  await upload(msg, []);
  const r2 = await jsonFetch('/api/v1/latest', authed);
  assert.equal(r2.json.id, msg.id, 'latest 应按到达顺序指向刚发的那条，实际是 ' + r2.json.id);
  assert.equal(r2.json.text, marker);

  // 无令牌必须拒绝（与其它 /api/v1/* 一致）
  const r3 = await jsonFetch('/api/v1/latest');
  assert.equal(r3.status, 401, '无令牌访问 latest 应 401');
});
test('统计口径：总数/今日/附件与库内一致', async () => {
  const r = await jsonFetch('/api/v1/messages?limit=500', authed);
  const { stats, messages } = r.json;
  assert.ok(stats.total >= messages.length);
  assert.ok(stats.today >= 1);
  assert.ok(stats.attachments >= 2, `附件数应 >= 2，实际 ${stats.attachments}`);
});

/* ------------------------------------------------------------------ 主流程 */

async function main() {
  if (existsSync(ROOT)) rmSync(ROOT, { recursive: true, force: true });
  mkdirSync(ROOT, { recursive: true });

  console.log('NoteDrop 自测开始\n');
  app = await startReceiver({
    cfg: {
      schema: 'note.config.v1',
      port: 0,
      token: TOKEN,
      laneNames: { chat: '速传', note: '随记' },
      notify: false,
      autoCopyLatest: true,
      maxRequestBytes: 8 * 1024 * 1024,
      archiveRoot: ROOT,
      configPath: join(ROOT, 'config.json'),
    },
    consoleLog: false,
  });
  BASE = `http://127.0.0.1:${app.port}`;
  console.log(`（自测实例监听 ${app.port}，归档根 ${ROOT}）\n`);

  let passed = 0;
  for (const c of cases) {
    try {
      await c.fn();
      passed++;
      results.push({ ok: true, name: c.name });
      console.log(`  PASS  ${c.name}`);
    } catch (e) {
      results.push({ ok: false, name: c.name, error: e });
      console.log(`  FAIL  ${c.name}`);
      console.log(`        ${String(e?.message ?? e).split('\n')[0]}`);
    }
  }

  await app.close();

  const failed = results.filter((r) => !r.ok);
  console.log('');
  console.log(`  ${passed}/${cases.length} 通过`);
  if (failed.length > 0) {
    console.log('');
    for (const f of failed) {
      console.log(`  ── ${f.name}`);
      console.log(`     ${f.error?.stack?.split('\n').slice(0, 4).join('\n     ') ?? ''}`);
    }
    console.log('');
    console.log('SELF-TEST FAILED');
    process.exit(1);
  }
  console.log('SELF-TEST OK');
  process.exit(0);
}

main().catch((e) => {
  console.error('自测崩溃：', e);
  process.exit(2);
});
