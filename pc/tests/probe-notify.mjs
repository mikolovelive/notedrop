// 托盘通知链路的**接收侧**探针。
//
// 用途：在没有交互式桌面的环境里（托盘进程活不过工具调用／WinForms 消息循环跑不起来），
// 仍然把「接收端 → 127.0.0.1:18789/notify」这一跳验证掉：
//   · 端口对不对
//   · 方法/路径对不对
//   · JSON 字段名对不对（title / text / id / lane / hasImages）
//   · 长文本是否被截断
//   · 托盘不在时接收端会不会受影响（这条由「探针没起也在跑」的对照实验覆盖）
//
// 用法： node pc/tests/probe-notify.mjs [--port 18789] [--count 3] [--timeout 20000] [--out <file>]
// 它把收到的每条通知打印成一行 JSON，便于直接断言。

import { createServer } from 'node:http';
import { writeFileSync } from 'node:fs';

const argv = process.argv.slice(2);
function arg(name, fallback) {
  const i = argv.indexOf('--' + name);
  return i >= 0 && i + 1 < argv.length ? argv[i + 1] : fallback;
}

const port = Number(arg('port', 18789));
const want = Number(arg('count', 1));
const timeoutMs = Number(arg('timeout', 15000));
const outFile = arg('out', null);

const received = [];
const server = createServer((req, res) => {
  let body = '';
  req.setEncoding('utf8');
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    const record = { method: req.method, url: req.url, body };
    received.push(record);
    console.log('NOTIFY ' + JSON.stringify(record));
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end('{"ok":true}');
    if (received.length >= want) finish(0);
  });
});

let done = false;
function finish(code) {
  if (done) return;
  done = true;
  if (outFile) {
    try {
      writeFileSync(outFile, JSON.stringify(received, null, 2), 'utf8');
    } catch {
      /* 探针本身不因为写文件失败而报错 */
    }
  }
  console.log('PROBE DONE received=' + received.length);
  server.close(() => process.exit(code));
  setTimeout(() => process.exit(code), 500).unref();
}

server.on('error', (e) => {
  console.log('PROBE ERROR ' + e.code + ' ' + e.message);
  process.exit(2);
});

server.listen(port, '127.0.0.1', () => {
  console.log('PROBE LISTENING 127.0.0.1:' + port + ' want=' + want);
  setTimeout(() => finish(received.length >= want ? 0 : 3), timeoutMs).unref();
});
