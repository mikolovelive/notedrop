// 校验已解压的 NoteDrop 备份，可选择恢复到全新的数据目录。
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Store, normalizePayload } from './store.mjs';

export function verifyBackup(root, destination) {
  const manifestPath = join(root, 'manifest.json');
  const hasManifest = existsSync(manifestPath);
  let manifest = null;
  let index = null;
  if (hasManifest) {
    manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    if (typeof manifest.schema !== 'string' || !/^notedrop\.backup\.v1(\.\d+)?$/.test(manifest.schema)) {
      throw new Error('无法识别备份格式');
    }
    index = new Map(manifest.files.map(f => [f.path, f]));
  }
  function read(path) {
    if (index) {
      const item = index.get(path);
      if (!item) throw new Error('清单缺少 ' + path);
      const data = readFileSync(join(root, path));
      if (data.length !== item.bytes || createHash('sha256').update(data).digest('hex') !== item.sha256)
        throw new Error('校验失败 ' + path);
      return data;
    }
    return readFileSync(join(root, path));
  }
  if (hasManifest) read('notes.md');
  const records = [];
  let attachments = 0;
  const payloadPaths = index
    ? [...index.keys()]
    : (existsSync(join(root, 'archive'))
        ? readdirSync(join(root, 'archive'), { withFileTypes: true })
            .filter(d => d.isDirectory())
            .map(d => `archive/${d.name}/payload.json`)
            .filter(p => existsSync(join(root, p)))
        : []);
  for (const path of payloadPaths) {
    const match = /^archive\/([-A-Za-z0-9_]{1,128})\/payload\.json$/.exec(path);
    if (!match) continue;
    const payload = JSON.parse(read(path));
    const normalized = normalizePayload(payload);
    if (!normalized.ok || payload.id !== match[1] || payload.deletedAt != null ||
        !Array.isArray(payload.images) || normalized.message.images.length !== payload.images.length)
      throw new Error('无效记录 ' + path);
    const base = 'archive/' + payload.id + '/';
    if (hasManifest) read(base + 'note.md');
    for (const img of payload.images) {
      if (img.name.toLowerCase() === 'payload.json') throw new Error('无效附件名');
      read(base + 'attachments/' + img.name);
      attachments++;
    }
    records.push(payload);
  }
  if (hasManifest && (records.length !== manifest.count || attachments !== manifest.attachments ||
      index.size !== manifest.files.length || index.size !== 1 + records.length * 2 + attachments))
    throw new Error('清单数量不符');
  if (destination) {
    mkdirSync(destination); // 拒绝覆盖已有目录
    const store = new Store({ archiveRoot: destination });
    for (const payload of records.sort((a,b) => a.seq - b.seq)) {
      const dir = join(store.paths.outbox, payload.id);
      mkdirSync(dir);
      for (const img of payload.images) {
        const bytes = read('archive/' + payload.id + '/attachments/' + img.name);
        writeFileSync(join(dir, img.name), bytes, { flag: 'wx' });
      }
      store.ingest(payload);
    }
  }
  return { count: records.length, attachments };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [, , root, target] = process.argv;
  if (!root) throw new Error('用法：node pc/src/backup.mjs 解压目录 [新数据目录]');
  const result = verifyBackup(root, target);
  console.log(target ? '已恢复到 ' + target : '校验通过', result);
}
