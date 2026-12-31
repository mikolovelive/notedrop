import assert from 'node:assert/strict';
import {mkdtempSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {loadConfig} from '../src/config.mjs';
import {startReceiver} from '../src/receiver.mjs';
import {setTransferPolicy} from '../src/transfer-policy.mjs';
const root=mkdtempSync(resolve(import.meta.dirname,'../../worktmp/desktop-history-'));
const cfg=loadConfig(root);cfg.port=0;cfg.notify=false;
const pc=await startReceiver({cfg,consoleLog:false});
try {
 setTransferPolicy(root,'cloud');
 for(let i=0;i<325;i++) pc.store.recordOutgoing({text:i===0?'older_unique_needle 中文 标签':'general '+i,lane:i%2?'note':'chat',localOnly:false});
 setTransferPolicy(root,'direct');
 const privateNote=pc.store.recordOutgoing({text:'private_needle',localOnly:true});
 const phone={id:'phone_history_probe',schema:'note.store.v1',source:'phone',deviceId:'test',createdAt:Date.now(),updatedAt:Date.now(),text:'phone_private_needle',images:[],localOnly:true};
 assert.equal((await fetch(pc.url+'/api/v1/messages',{method:'POST',headers:{'X-Note-Token':cfg.token,'Content-Type':'application/json'},body:JSON.stringify(phone)})).status,200);
 const get=async path=>(await fetch(pc.url+path,{headers:{'X-Note-Token':cfg.token}})).json();
 let page=await get('/api/v1/desktop-history?limit=100');assert.equal(page.total,327);assert.equal(page.messages.length,100);assert.equal(page.hasMore,true);
 const ids=new Set(page.messages.map(m=>m.id));while(page.hasMore){page=await get('/api/v1/desktop-history?offset='+page.nextOffset);for(const m of page.messages){assert.ok(!ids.has(m.id));ids.add(m.id);}}
 assert.equal(ids.size,327);assert.equal(page.nextOffset,327);
 console.log('PASS: paged history reads all records beyond the old 300-message cap without duplicates');
 page=await get('/api/v1/desktop-history?q=older_unique_needle');assert.equal(page.messages.length,1);assert.equal(page.total,1);
 page=await get('/api/v1/desktop-history?q='+encodeURIComponent('中文'));assert.equal(page.total,1);
 console.log('PASS: search covers full archive and Unicode, not just the visible page');
 page=await get('/api/v1/desktop-history?mode=direct');assert.equal(page.total,2);assert.ok(page.messages.every(m=>m.localOnly));
 page=await get('/api/v1/desktop-history?mode=cloud&source=desktop&lane=note');assert.equal(page.total,162);
 page=await get('/api/v1/desktop-history?mode=direct&source=phone');assert.equal(page.total,1);assert.equal(page.messages[0].id,phone.id);
 page=await get('/api/v1/desktop-history?images=true');assert.equal(page.total,0);
 console.log('PASS: privacy, direction, type and image filters compose independently');
 let latest=await get('/api/v1/latest?mode=direct&source=phone');assert.equal(latest.id,phone.id);assert.equal(latest.localOnly,true);
 latest=await get('/api/v1/latest?mode=direct&source=desktop');assert.equal(latest.id,privateNote.id);
 latest=await get('/api/v1/latest?mode=cloud&source=phone');assert.equal(latest.has,false);
 console.log('PASS: latest received/sent respects mode and empty states without changing legacy clients');
 page=await get('/api/v1/desktop-history?limit=999999&offset=-3');assert.equal(page.messages.length,100);assert.equal(page.nextOffset,100);
 console.log('PASS: pagination bounds are enforced');console.log('Evidence: '+root);
} finally {await pc.close();}
