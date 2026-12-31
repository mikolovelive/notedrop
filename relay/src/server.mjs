// One personal relay per data directory. TLS is terminated by Caddy on the same host.
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { startReceiver } from '../../pc/src/receiver.mjs';

export function relayConfig(root) {
  root = resolve(root);
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const file = join(root, 'relay.json');
  if (!existsSync(file)) {
    writeFileSync(file, JSON.stringify({
      schema: 'note.relay.v1', port: 18790,
      phoneToken: randomBytes(24).toString('hex'), desktopToken: randomBytes(24).toString('hex'),
      maxStoreBytes: 1024 * 1024 * 1024,
    }, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
  }
  const raw = JSON.parse(readFileSync(file, 'utf8'));
  if (![raw.phoneToken, raw.desktopToken].every(t => /^[a-zA-Z0-9]{32,128}$/.test(t)) ||
      raw.phoneToken === raw.desktopToken) throw new Error('invalid relay device tokens');
  if (!Number.isInteger(raw.port) || raw.port < 0 || raw.port > 65535) throw new Error('invalid port');
  if (!Number.isSafeInteger(raw.maxStoreBytes) || raw.maxStoreBytes < 1024 * 1024) throw new Error('invalid storage quota');
  return { ...raw, relayMode: true, notify: false, listenHost: '127.0.0.1',
    archiveRoot: root, configPath: file, laneNames: { chat: '速传', note: '随记' },
    maxRequestBytes: 2 * 1024 * 1024, maxAttachmentBytes: 24 * 1024 * 1024 };
}

export async function startRelay(root, { port, consoleLog = false } = {}) {
  const cfg = relayConfig(root);
  if (port !== undefined) cfg.port = port;
  return startReceiver({ cfg, consoleLog });
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const { values } = parseArgs({ options: {
    root: { type: 'string' }, port: { type: 'string' }, url: { type: 'string' },
    pairing: { type: 'boolean', default: false },
  } });
  if (!values.root) throw new Error('--root is required (private relay data directory)');
  const cfg = relayConfig(values.root);
  if (values.pairing) {
    const url = new URL(values.url);
    if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash)
      throw new Error('--url must be an HTTPS origin, e.g. https://notes.example.com');
    console.log('Phone pairing (keep private): NOTE2 ' + url.origin + ' ' + cfg.phoneToken);
    console.log('Desktop relay config (save privately):');
    console.log(JSON.stringify({ schema: 'note.relay-client.v1', baseUrl: url.origin, token: cfg.desktopToken }, null, 2));
  } else {
    const app = await startRelay(values.root, { port: values.port ? Number(values.port) : undefined, consoleLog: true });
    console.log('Relay backend listening on loopback port ' + app.port + '; publish through HTTPS reverse proxy.');
    const close = async () => { await app.close(); process.exit(0); };
    process.on('SIGINT', close); process.on('SIGTERM', close);
  }
}
