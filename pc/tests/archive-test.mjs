import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { inflateRawSync } from 'node:zlib';
import { archiveView } from '../src/archive-view.mjs';
import { verifyBackup } from '../src/backup.mjs';
import { exportAll } from '../src/exporter.mjs';
import { Store } from '../src/store.mjs';

const now = new Date(2026,4,19,12);
const entries = Array.from({length:501}, (_,i) => ({
  id:String(i), text:'- [ ] 回顾', lane:'chat', updatedAt:+now-2*86400000,
  createdAt:+new Date(2025,4,19), pinned:i===1, localOnly:i===2,
}));
const view = options => archiveView(entries,new URLSearchParams(options),now);
assert.equal(view({page:11}).entries[0].id,'500');
assert.equal(view({review:'today'}).total,501);
assert.equal(view({date:'2025-05-19'}).total,501);
assert.equal(view({review:'week'}).total,0);
assert.equal(view({review:'todo'}).total,501);
assert.equal(view({general:1}).total,2);
assert.equal(view({general:1,review:'expired'}).total,499);
assert.equal(view({direct:1,review:'expired'}).entries[0].id,'2');
assert.equal(view({review:'random'}).entries.length,1);

const root = mkdtempSync(join(tmpdir(),'nd-test-'));
const store = new Store({ archiveRoot:root });
const outDir = store.paths.exports;
const item = store.recordOutgoing({text:'随记',localOnly:true},{images:[{extension:'png',data:Buffer.from('test')}]});
const promoted = store.promote(item.id);
assert.equal(promoted.lane,'note');
assert.equal(promoted.localOnly,true);
assert.equal(store.list({query:'OCR',ocr:{[item.id]:{text:'ocr',seq:promoted.seq}}}).length,1);
const backup = () => exportAll({format:'zip',store,outDir});
const result = await backup();
const zip = readFileSync(result.file);
const extracted = join(root,'extracted');
let offset = 0;
while (zip.readUInt32LE(offset) === 0x04034b50) {
  const method = zip.readUInt16LE(offset+8);
  const length = zip.readUInt32LE(offset+18);
  const nameLength = zip.readUInt16LE(offset+26);
  const name = zip.toString('utf8',offset+30,offset+30+nameLength);
  offset += 30+nameLength;
  const bytes = zip.subarray(offset,offset+length);
  const target = join(extracted,name);
  mkdirSync(dirname(target),{recursive:true});
  writeFileSync(target,method === 8 ? inflateRawSync(bytes) : bytes);
  offset += length;
}
const restored = join(root,'restored');
assert.deepEqual(verifyBackup(extracted,restored),{count:1,attachments:1});
assert.equal(new Store({archiveRoot:restored}).get(item.id).localOnly,true);
assert.throws(()=>verifyBackup(extracted,restored),/EEXIST/);
writeFileSync(join(extracted,'notes.md'),'bad');
assert.throws(()=>verifyBackup(extracted),/校验失败/);
const image = join(store.paths.outbox,item.id,'01.png');
writeFileSync(image,'oops');
await assert.rejects(backup(),{code:'missing-files'});
rmSync(image);
await assert.rejects(backup(),{code:'missing-files'});
assert.equal(existsSync(result.file+'.tmp'),false);
assert.deepEqual(readFileSync(result.file),zip);
await new Promise(resolve=>setImmediate(resolve));
rmSync(root,{recursive:true});
console.log('Archive pagination, retention, OCR search, integrity and recovery passed');
