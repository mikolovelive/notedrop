// NoteDrop — 分类体系 + 隐私隔离 + 本机直控 CLI 专项回归测试
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../src/config.mjs';
import { startReceiver } from '../src/receiver.mjs';
import { startRelay } from '../../relay/src/server.mjs';
import { createRelayBridge } from '../src/relay-client.mjs';
import {
  DEFAULT_CATEGORIES,
  buildGeneralCategoryControlPayload,
  readCategories,
} from '../src/categories.mjs';
import { runAgentCli } from '../src/agent-cli.mjs';

const workBase = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', 'worktmp');
mkdirSync(workBase, { recursive: true });
const root = mkdtempSync(join(workBase, 'cat-test-pc-'));
const relayRoot = mkdtempSync(join(workBase, 'cat-test-relay-'));

let app;
let relay;
let passed = 0;

async function test(name, fn) {
  await fn();
  passed++;
  console.log(`  PASS  ${name}`);
}

try {
  const cfg = loadConfig(root);
  app = await startReceiver({ cfg, consoleLog: false, port: 25479 });
  relay = await startRelay(relayRoot, { port: 25480, consoleLog: false });
  const relayCfg = JSON.parse(readFileSync(join(relayRoot, 'relay.json'), 'utf8'));

  const base = `http://127.0.0.1:${app.port}`;
  const jsonReq = async (path, opts = {}) => {
    const res = await fetch(`${base}${path}`, {
      ...opts,
      headers: { 'Content-Type': 'application/json', ...(opts.headers ?? {}) },
    });
    return { status: res.status, body: await res.json() };
  };

  await test('首次读取自动返回默认 4 预设，隐私与通用各自独立', async () => {
    const p = await jsonReq('/api/v1/categories?mode=direct');
    const g = await jsonReq('/api/v1/categories?mode=cloud');
    assert.equal(p.status, 200);
    assert.equal(g.status, 200);
    assert.deepEqual(p.body.items, DEFAULT_CATEGORIES);
    assert.deepEqual(g.body.items, DEFAULT_CATEGORIES);
  });

  await test('隐私分类新增/重命名/排序不影响通用分类', async () => {
    const add = await jsonReq('/api/v1/categories', {
      method: 'POST',
      body: JSON.stringify({ mode: 'direct', action: 'add', name: '私密手账' }),
    });
    assert.equal(add.status, 200);
    assert.ok(add.body.items.includes('私密手账'));

    const g = await jsonReq('/api/v1/categories?mode=cloud');
    assert.ok(!g.body.items.includes('私密手账'), '隐私分类不得污染通用分类');

    const reordered = await jsonReq('/api/v1/categories', {
      method: 'POST',
      body: JSON.stringify({ mode: 'direct', action: 'reorder', items: ['私密手账', '日常', '灵感', '工作', '收藏'] }),
    });
    assert.equal(reordered.body.items[0], '私密手账');
  });

  await test('重命名与删除分类联动更新记录且绝不删除消息', async () => {
    const send = await jsonReq('/api/v1/desktop-message', {
      method: 'POST',
      body: JSON.stringify({ sendMode: 'direct', localOnly: true, lane: 'note', category: '私密手账', text: '一条带分类的隐私随记' }),
    });
    assert.equal(send.status, 200);
    assert.equal(send.body.category, '私密手账');

    const ren = await jsonReq('/api/v1/categories', {
      method: 'POST',
      body: JSON.stringify({ mode: 'direct', action: 'rename', oldName: '私密手账', newName: '秘密手账' }),
    });
    assert.equal(ren.status, 200);
    assert.equal(ren.body.affected, 1);

    const hist1 = await jsonReq('/api/v1/desktop-history?mode=direct&category=' + encodeURIComponent('秘密手账'));
    assert.equal(hist1.body.total, 1);
    assert.equal(hist1.body.messages[0].id, send.body.id);

    const del = await jsonReq('/api/v1/categories', {
      method: 'POST',
      body: JSON.stringify({ mode: 'direct', action: 'delete', name: '秘密手账' }),
    });
    assert.equal(del.status, 200);
    assert.equal(del.body.affected, 1);

    const histUncat = await jsonReq('/api/v1/desktop-history?mode=direct&category=__uncategorized__');
    assert.ok(histUncat.body.messages.some((m) => m.id === send.body.id), '删除分类后消息必须归回未分类且保留');
  });

  await test('删空分类目录后重新读取仍保持空列表，不再塞回预设', async () => {
    for (const name of [...readCategories(root, 'general').items]) {
      const r = await jsonReq('/api/v1/categories', {
        method: 'POST',
        body: JSON.stringify({ mode: 'cloud', action: 'delete', name }),
      });
      assert.equal(r.status, 200);
    }
    assert.deepEqual(readCategories(root, 'general').items, []);
    // 恢复两个通用分类供后续测试
    await jsonReq('/api/v1/categories', { method: 'POST', body: JSON.stringify({ mode: 'cloud', action: 'add', name: '灵感' }) });
    await jsonReq('/api/v1/categories', { method: 'POST', body: JSON.stringify({ mode: 'cloud', action: 'add', name: '工作' }) });
  });

  await test('负例守卫：private 分类严禁生成公网中转控制帧，且 Relay 拒绝 private 分类接口', async () => {
    assert.throws(
      () => buildGeneralCategoryControlPayload({ mode: 'private', updatedAt: Date.now(), items: ['秘密'] }),
      /private-categories-cannot-use-relay/,
    );
    // 验证 Relay 上看不到任何隐私分类名
    await jsonReq('/api/v1/transfer-policy', {
      method: 'POST',
      body: JSON.stringify({ mode: 'cloud', receiveAll: true }),
    });
    await jsonReq('/api/v1/categories', {
      method: 'POST',
      body: JSON.stringify({ mode: 'direct', action: 'add', name: '绝密隐私分类XYZ' }),
    });
    const bridge = createRelayBridge({
      root,
      relay: { baseUrl: `http://127.0.0.1:${relay.port}`, token: relayCfg.desktopToken },
      localBaseUrl: base,
      allowLoopbackHttp: true,
    });
    await bridge.syncOnce();
    const relayRes = await fetch(`http://127.0.0.1:${relay.port}/api/v1/messages?since=0&limit=200`, {
      headers: { 'X-Note-Token': relayCfg.phoneToken },
    });
    const relayData = await relayRes.json();
    const dumped = JSON.stringify(relayData);
    assert.ok(!dumped.includes('绝密隐私分类XYZ'), '隐私分类名绝不能泄漏到 Relay');
    assert.ok(dumped.includes('notedrop:categories:v1'), '通用分类控制帧应同步至 Relay');
  });

  await test('本机直控 CLI（agent-cli.mjs）：categories / send / recent / categorize 全路径', async () => {
    const cats = await runAgentCli(['categories', '--port', String(app.port)]);
    assert.equal(cats.ok, true);
    assert.ok(Array.isArray(cats.private) && Array.isArray(cats.general));

    const sent = await runAgentCli([
      'send', '--port', String(app.port),
      '--text', '琉璃代发测试消息',
      '--category', '灵感',
      '--lane', 'note',
      '--mode', 'cloud',
    ]);
    assert.equal(sent.ok, true);
    assert.equal(sent.category, '灵感');
    assert.equal(sent.lane, 'note');
    assert.equal(sent.localOnly, false);

    const recent = await runAgentCli([
      'recent', '--port', String(app.port),
      '--category', '灵感',
      '--mode', 'cloud',
      '--limit', '5',
    ]);
    assert.equal(recent.ok, true);
    assert.ok(recent.messages.some((m) => m.id === sent.id));

    const moved = await runAgentCli([
      'categorize', '--port', String(app.port),
      '--id', sent.id,
      '--category', '工作',
    ]);
    assert.equal(moved.ok, true);
    assert.equal(moved.category, '工作');
  });

  console.log(`\n${passed}/${passed} CATEGORY CHECKS PASSED`);
} finally {
  if (app) await app.close();
  if (relay) await relay.close();
  rmSync(root, { recursive: true, force: true });
  rmSync(relayRoot, { recursive: true, force: true });
}
