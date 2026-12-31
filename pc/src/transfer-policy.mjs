import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { writeFileAtomic } from './config.mjs';
import {readPhoneMode} from './mode-control.mjs';

export function readTransferPolicy(root) {
  const path = join(root, 'state', 'transfer-policy.json');
  if (!existsSync(path)) return { mode: 'cloud', automatic:false };
  const value = JSON.parse(readFileSync(path, 'utf8'));
  if (!['direct', 'cloud','auto'].includes(value.mode)) throw new Error('invalid-transfer-policy');
  return { mode: value.mode==='auto'?readPhoneMode(root).mode:value.mode, automatic:value.mode==='auto', ...(value.receiveAll === true ? {receiveAll:true} : {}) };
}
export function setTransferPolicy(root, mode, options = {}) {
  if (!['direct', 'cloud','auto'].includes(mode)) throw new Error('invalid-transfer-policy');
  let previous = {}; try { previous = readTransferPolicy(root); } catch {}
  const receiveAll = options.receiveAll ?? previous.receiveAll ?? false;
  if (typeof receiveAll !== 'boolean') throw new Error('invalid-receive-policy');
  mkdirSync(join(root, 'state'), {recursive:true});
  writeFileAtomic(join(root, 'state', 'transfer-policy.json'), JSON.stringify({schema:'note.transfer-policy.v1',mode,receiveAll})+'\n');
  return {mode, ...(receiveAll ? {receiveAll:true} : {})};
}
function privateIds(root) {
  const path=join(root,'state','private-message-ids.txt');
  if (!existsSync(path)) return new Set();
  const ids=readFileSync(path,'utf8').split('\n').map(s=>s.trim()).filter(Boolean);
  if (ids.some(id=>!/^[-A-Za-z0-9_]{1,128}$/.test(id))) throw new Error('invalid-private-message-registry');
  return new Set(ids);
}
export function isPrivateMessage(root, message) {
  return message.localOnly === true || message.extra?.localOnly === true || privateIds(root).has(message.id);
}
export function validateTransferPrivacy(root) { readTransferPolicy(root); privateIds(root); }
export function markPrivateMessage(root, id) {
  if (!/^[-A-Za-z0-9_]{1,128}$/.test(id)) throw new Error('invalid-private-message-id');
  if (privateIds(root).has(id)) return;
  mkdirSync(join(root,'state'),{recursive:true});
  appendFileSync(join(root,'state','private-message-ids.txt'),id+'\n',{encoding:'utf8',flush:true});
}
export function protectLocalMessage(root, message, {explicitCloud = false} = {}) {
  const policy = readTransferPolicy(root);
  const lock = policy.mode === 'direct' && (!policy.receiveAll || (message.source === 'desktop' && !explicitCloud));
  if (lock || isPrivateMessage(root,message)) {
    markPrivateMessage(root,message.id);
    message.localOnly=true;
  }
  return message;
}
