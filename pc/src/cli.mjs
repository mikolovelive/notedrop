// NoteDrop — CLI 入口（薄壳）
//
//   node pc/src/cli.mjs [--root <归档根>] [--port <端口>] [--no-console]
//
// 真正的服务逻辑全在 receiver.mjs 的 startReceiver() 里，本文件只负责：解析参数、
// 起服务、打印配对信息、接住 Ctrl+C。
//
// 这样拆开的原因很实际：测试可以在同一个进程里直接调 startReceiver()，不依赖子进程管道
// （受限环境下 spawn 管道会被拒绝，而且进程内测试也更快、更可靠）。

import { parseArgs } from 'node:util';
import { DEFAULT_ARCHIVE_ROOT, loadConfig, maskToken, pairingString } from './config.mjs';
import { startReceiver } from './receiver.mjs';

const { values: args } = parseArgs({
  options: {
    root: { type: 'string' },
    port: { type: 'string' },
    'no-console': { type: 'boolean', default: false },
    help: { type: 'boolean', default: false },
  },
  allowPositionals: false,
});

if (args.help) {
  console.log(`NoteDrop 接收端

  --root <dir>     归档根目录（默认 ${DEFAULT_ARCHIVE_ROOT}）
  --port <n>       监听端口（默认取 config.json，首次为 8788）
  --no-console     不把日志打到控制台（供托盘/后台拉起）
`);
  process.exit(0);
}

const cfg = loadConfig(args.root ?? DEFAULT_ARCHIVE_ROOT);
if (args.port) {
  const p = Number(args.port);
  if (Number.isInteger(p) && p > 0 && p < 65536) cfg.port = p;
}

const app = await startReceiver({ cfg, consoleLog: !args['no-console'] });

console.log('');
console.log('  NoteDrop 接收端已启动');
console.log(`  本机复制页     http://127.0.0.1:${app.port}/peek`);
console.log(`  令牌           ${cfg.token}   （只在本机显示前 4 位：${maskToken(cfg.token)}）`);
console.log(`  归档目录       ${cfg.archiveRoot}`);
console.log('');

// 每种网络路径都打印一条配对串：手机连得上的路不止"同一个 Wi-Fi"一种。
// 装了 Tailscale / ZeroTier 之类的虚拟内网时，100.64/10 那条在外网也能用。
const labels = { virtual: '虚拟内网（Tailscale 等，外网可用）', lan: '局域网（同一 Wi-Fi）', vm: '虚拟机网卡（一般不用）' };
const list = app.addresses ?? [];
if (list.length === 0) {
  console.log(`  配对串         ${pairingString(app.lanIp, cfg)}`);
} else {
  for (const item of list) {
    console.log(`  ${labels[item.kind] ?? item.kind}  [${item.name}]`);
    console.log(`    ${pairingString(item.address, cfg)}`);
  }
}
console.log('');
console.log('  手机端：设置 → 粘贴上面任意一整行（选你手机能走通的那条网络）。');
console.log('  同一 Wi-Fi 用「局域网」那条；不在家就用虚拟内网那条。');
console.log('');

const stop = async () => {
  await app.close();
  process.exit(0);
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
