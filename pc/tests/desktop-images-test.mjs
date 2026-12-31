import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { createHash } from 'node:crypto';
import { loadConfig } from '../src/config.mjs';
import { startReceiver } from '../src/receiver.mjs';
import { decodeDesktopImages } from '../src/desktop-images.mjs';
import { startRelay, relayConfig } from '../../relay/src/server.mjs';
import { createRelayBridge } from '../src/relay-client.mjs';
const root = mkdtempSync(resolve(import.meta.dirname,'../../worktmp/desktop-images-'));
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=','base64');
const encoded={base64:png.toString('base64')};
const broken = Buffer.from(png); broken[48] ^= 1;
assert.throws(()=>decodeDesktopImages([{base64:broken.toString('base64')}]), /PNG/);
assert.throws(()=>decodeDesktopImages([{base64:'not base64'}]));
assert.throws(()=>decodeDesktopImages([{base64:Buffer.from('not image').toString('base64')}]));
assert.throws(()=>decodeDesktopImages(Array(9).fill(encoded)));
const large=Buffer.concat([png,Buffer.alloc(1024*1024)]);
assert.equal(decodeDesktopImages([{base64:large.toString('base64')}])[0].data.length,large.length);
console.log('PASS: strict image validation, count limits, and large base64 input');
const cfg=loadConfig(join(root,'pc'));cfg.port=0;cfg.notify=false;
let pc,relay;
try {
 pc=await startReceiver({cfg,consoleLog:false});
 const post=body=>fetch(pc.url+'/api/v1/desktop-message',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
 const bad=await post({text:'',images:[{base64:'bad'}]});assert.equal(bad.status,400);assert.equal(pc.store.cursor(),0);
 const response=await post({text:'',images:[encoded,encoded]});assert.equal(response.status,200);
 const {id}=await response.json();const stored=pc.store.get(id);
 assert.equal(stored.source,'desktop');assert.equal(stored.text,'');assert.equal(stored.images.length,2);
 for(const img of stored.images) {
   assert.equal(img.sha256,createHash('sha256').update(png).digest('hex'));
   assert.equal(img.bytes,png.length);
   assert.deepEqual(readFileSync(join(cfg.archiveRoot,'archive',id,'attachments',img.name)),png);
   assert.deepEqual(Buffer.from(await (await fetch(pc.url+'/file/'+id+'/'+img.name)).arrayBuffer()),png);
 }
 console.log('PASS: image-only desktop message with multiple attachments, exact bytes, and archive');
 const caption='  配图说明\n第二行  ';
 const captionResponse=await post({text:caption,images:[encoded]});assert.equal(captionResponse.status,200);
 const captionId=(await captionResponse.json()).id;assert.equal(pc.store.get(captionId).text,caption);
 await pc.close();pc=await startReceiver({cfg,consoleLog:false});
 assert.equal(pc.store.get(id).images.length,2);
 assert.deepEqual(readFileSync(join(cfg.archiveRoot,'outbox',id,stored.images[0].name)),png);
 console.log('PASS: captions preserve whitespace; desktop image records survive receiver restart');
 const relayRoot=join(root,'relay'); const credentials=relayConfig(relayRoot);
 relay=await startRelay(relayRoot,{port:0});
 const bridge=createRelayBridge({root:cfg.archiveRoot,relay:{baseUrl:relay.url,token:credentials.desktopToken},localBaseUrl:pc.url,allowLoopbackHttp:true});
 assert.equal((await bridge.syncOnce()).uploaded,2);
 const phoneHeaders={'X-Note-Token':credentials.phoneToken};
 const page=await fetch(relay.url+'/api/v1/messages?since=0&limit=200',{headers:phoneHeaders}).then(r=>r.json());
 const received=page.messages.find(m=>m.id===id);assert.equal(received.images.length,2);
 for(const img of received.images) {
   const r=await fetch(relay.url+'/file/'+id+'/'+img.name,{headers:phoneHeaders});assert.equal(r.status,200);
   assert.deepEqual(Buffer.from(await r.arrayBuffer()),png);
 }
 assert.equal((await bridge.syncOnce()).uploaded,0);
 console.log('PASS: desktop -> relay -> phone-role images, authenticated bytes, no duplicate uploads');
 console.log('Evidence: '+root);
} finally {await pc?.close();await relay?.close();}
