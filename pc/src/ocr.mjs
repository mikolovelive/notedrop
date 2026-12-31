// 手动在电脑本机生成可删除的全文索引。识别文本不写入消息或中转。
import { execFileSync } from 'node:child_process';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Store, isSafeFileName, writeFileAtomic } from './store.mjs';
import { DEFAULT_ARCHIVE_ROOT } from './config.mjs';

export function readIndex(root) {
  const file = join(root,'state','ocr.json');
  if (!existsSync(file)) return {};
  try {
    return JSON.parse(readFileSync(file,'utf8')) ?? {};
  } catch {
    return {}; // 派生索引损坏不应阻止访问归档
  }
}

export function indexImages(root, language = 'chi_sim+eng') {
  const store = new Store({ archiveRoot: root });
  const previous = readIndex(root);
  const index = Object.create(null);
  let failed = 0, indexed = 0;
  for (const entry of store.list({limit:0})) {
    if (!entry.images?.length) continue;
    const texts = [];
    const files = entry.images.map(img => {
      if (!isSafeFileName(img.name)) throw new Error('无效附件名');
      return join(store.paths.outbox,entry.id,img.name);
    });
    try {
      const stamp = JSON.stringify([language,entry.seq,...files.map(f => statSync(f).mtimeMs)]);
      if (previous[entry.id]?.stamp === stamp) index[entry.id] = previous[entry.id];
      else {
        for (const file of files) {
          texts.push(execFileSync('tesseract',[file,'stdout','-l',language], {
            timeout:60000, encoding:'utf8', windowsHide:true,
          }).trim());
        }
        index[entry.id] = {stamp,seq:entry.seq,text:texts.join('\n')};
      }
      indexed++;
    } catch (error) {
      if (error.code === 'ENOENT' && error.path === 'tesseract') throw error;
      console.warn('无法识别', entry.id);
      failed++;
    }
  }
  writeFileAtomic(join(root,'state','ocr.json'), JSON.stringify(index));
  return {indexed, failed};
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const root = resolve(process.argv[2] || DEFAULT_ARCHIVE_ROOT);
  if (!existsSync(join(root,'outbox'))) throw new Error('找不到归档目录');
  const result = indexImages(root,process.argv[3]);
  console.log(result);
  if (result.failed) process.exitCode = 1;
}
