import {createHmac,timingSafeEqual} from 'node:crypto';
import {existsSync,mkdirSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {writeFileAtomic} from './config.mjs';
export const MODE_TAG='notedrop:mode:v1';
export function controlText(value) {
  return 'notedrop-mode-v1\n'+value.deviceId+'\n'+value.counter+'\n'+value.mode;
}
export function signMode(value,key) { return createHmac('sha256',key).update(controlText(value)).digest('hex'); }
export function validMode(value,key) {
  if(value?.schema!=='note.mode.v1'||!['direct','cloud'].includes(value.mode)||
     typeof value.deviceId!=='string'||!/^[-A-Za-z0-9_]{1,128}$/.test(value.deviceId)||!Number.isSafeInteger(value.counter)||value.counter<=0||
     typeof value.signature!=='string'||!/^[a-f0-9]{64}$/.test(value.signature)) return false;
  return timingSafeEqual(Buffer.from(value.signature,'hex'),Buffer.from(signMode(value,key),'hex'));
}
export function readPhoneMode(root) {
  const path=join(root,'state','phone-mode.json');
  if(!existsSync(path))return {mode:'direct',counters:{},updatedAt:0};
  const value=JSON.parse(readFileSync(path,'utf8'));
  if(!['direct','cloud'].includes(value.mode)||!value.counters||typeof value.counters!=='object'||Array.isArray(value.counters)||
    Object.entries(value.counters).some(([id,n])=>!/^[-A-Za-z0-9_]{1,128}$/.test(id)||!Number.isSafeInteger(n)||n<0))throw new Error('invalid-phone-mode-state');
  return value;
}
export function applyPhoneMode(root,value,key) {
  if(!validMode(value,key))return {accepted:false,reason:'invalid-signature'};
  const previous=readPhoneMode(root);
  const previousCounter=Object.hasOwn(previous.counters,value.deviceId)?previous.counters[value.deviceId]:0;
  if(value.counter<=previousCounter)return {accepted:false,reason:'replay',mode:previous.mode};
  mkdirSync(join(root,'state'),{recursive:true});
  const state={schema:'note.phone-mode.v1',mode:value.mode,counters:{...previous.counters,[value.deviceId]:value.counter},updatedAt:Date.now()};
  writeFileAtomic(join(root,'state','phone-mode.json'),JSON.stringify(state)+'\n');
  return {accepted:true,mode:value.mode};
}
export function isModeControl(message) { return message.source==='phone'&&message.tags?.includes(MODE_TAG); }
