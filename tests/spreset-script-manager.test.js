import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {SPRESET_COMPAT_BUNDLE as actual} from '../spreset-compat.js';
import {sourceSha256,ensureGlobalCompatScript,createGlobalCompatImporter,IMPORT_MARKER} from '../spreset-script-manager.js';

const old='// __SPresetSelectiveToolCompat fixture previous version\nvoid 0;\n';
const oldHash=createHash('sha256').update(old).digest('hex');
const bundle={...actual,legacySha256:[oldHash]};
const script=(id,name,content,enabled=true)=>({type:'script',id,name,content,enabled,info:'user note',button:{enabled:false,buttons:[{name:'keep',visible:true}]},data:{keep:[1,{nested:true}]},export_with:{data:false,button:false}});
const folder=(items)=>({type:'folder',id:'folder-1',name:'我的分类',enabled:false,icon:'custom-icon',color:'#123456',scripts:items});
const unrelated=()=>script('unrelated','别的脚本','console.log("fixture");');
function fixture(trees=[]){
 let current=structuredClone(trees),reads=0,writes=0;
 const helper={getScriptTrees(scope){assert.deepEqual(scope,{type:'global'});reads++;return structuredClone(current);},
  updateScriptTreesWith(updater,scope){assert.deepEqual(scope,{type:'global'});const result=updater(structuredClone(current));assert.ok(Array.isArray(result));writes++;current=structuredClone(result);return structuredClone(current);}};
 return {helper,get current(){return structuredClone(current)},set current(v){current=structuredClone(v)},get reads(){return reads},get writes(){return writes}};
}
const ensure=(f,options={})=>ensureGlobalCompatScript({helper:f.helper,bundle,...options});
test('bundled source SHA, exact canonical CRLF and portable SHA fallback',async()=>{
 assert.equal(await sourceSha256(actual.content),actual.sha256);
 assert.equal(await sourceSha256(old.replace(/\n/g,'\r\n').trimEnd()),oldHash);
 const saved=globalThis.crypto;
 Object.defineProperty(globalThis,'crypto',{value:undefined,configurable:true});
 try{for(const source of [old,actual.content,'中文𠮷😀\n',('a'.repeat(10000))+'\n'])assert.equal(await sourceSha256(source),createHash('sha256').update(source).digest('hex'));}
 finally{Object.defineProperty(globalThis,'crypto',{value:saved,configurable:true});}
});
test('first import preserves complete existing global tree; new script defaults disabled',async()=>{
 const original=[folder([unrelated()]),script('x','普通脚本','void 0;')],f=fixture(original);
 assert.deepEqual(await ensure(f),{status:'imported',id:bundle.id});
 assert.equal(f.writes,1);assert.deepEqual(f.current.slice(0,2),original);
 const added=f.current[2];assert.equal(added.enabled,false);assert.equal(added.content,bundle.content);
 assert.equal(added.name,bundle.name);assert.deepEqual(added.data,{});assert.deepEqual(added.button.buttons,[]);
});
test('latest with stable or manually chosen ID and renamed title: zero writes',async()=>{
 for(const id of [bundle.id,'manual-new']){
  const current=[folder([script(id,'用户改的标题',bundle.content,false),unrelated()])],f=fixture(current);
  assert.equal((await ensure(f)).status,'current');assert.equal(f.writes,0);assert.deepEqual(f.current,current);
 }
});
test('exact old source with manual ID updated in existing folder, only content changes',async()=>{
 for(const enabled of [false,true]){
  const original=[unrelated(),folder([script('manual-old','自定义标题',old,enabled),script('x','其它','x')])],f=fixture(original);
  assert.deepEqual(await ensure(f),{status:'updated',id:'manual-old'});assert.equal(f.writes,1);
  const expected=structuredClone(original);expected[1].scripts[0].content=bundle.content;
  assert.deepEqual(f.current,expected);assert.equal((await ensure(f)).status,'current');assert.equal(f.writes,1);
 }
});
test('same title unknown script, edited source, stable-ID mismatch, duplicate exact scripts and duplicate IDs are left alone',async()=>{
 const cases=[
  [script('x',bundle.name,'unrelated')],
  [script('x','edited',old+'// user modification')],
  [script(bundle.id,'a','unrelated')],
  [script('x','a',old),folder([script('y','b',bundle.content)])],
  [script('same','a',old),script('same','other','unrelated')],
  [{...folder([]),id:bundle.id}],
  [script('x',bundle.name,old),script('y',bundle.name,'unknown')],
 ];
 for(const original of cases){const f=fixture(original);assert.equal((await ensure(f)).status,'conflict');assert.equal(f.writes,0);assert.deepEqual(f.current,original);}
});
test('concurrent unrelated change is preserved using fresh updater snapshot',async()=>{
 const f=fixture([script('old','name',old),unrelated()]),update=f.helper.updateScriptTreesWith.bind(f.helper);
 f.helper.updateScriptTreesWith=(fn,scope)=>{const next=f.current;next.push(folder([script('new','new','new')]));f.current=next;return update(fn,scope);};
 assert.equal((await ensure(f)).status,'updated');assert.equal(f.current[2].scripts[0].id,'new');
});
test('concurrent target edit, duplicate insertion, or independent import aborts before helper store write',async()=>{
 for(const change of [a=>{a[0].content+='// edit';},a=>a.push(script('duplicate','duplicate',old)),a=>{a[0].content=bundle.content;}]){
  const f=fixture([script('old','name',old)]),update=f.helper.updateScriptTreesWith.bind(f.helper);
  f.helper.updateScriptTreesWith=(fn,scope)=>{const next=f.current;change(next);f.current=next;return update(fn,scope);};
  assert.equal((await ensure(f)).status,'changed-during-check');assert.equal(f.writes,0);
 }
});
test('missing helper, unreadable trees, write failure, busy, readback mismatch and cancelled checks fail safely',async()=>{
 assert.deepEqual(await ensureGlobalCompatScript({bundle}),{status:'helper-unavailable',retry:true});
 const invalid=fixture();invalid.helper.getScriptTrees=()=>{throw Error('not ready');};assert.equal((await ensure(invalid)).status,'read-failed');assert.equal(invalid.writes,0);
 const write=fixture();write.helper.updateScriptTreesWith=()=>{throw Error('write failed');};assert.equal((await ensure(write)).status,'write-failed');
 const busy=fixture();assert.deepEqual(await ensure(busy,{canWrite:()=>false}),{status:'busy',retry:true});assert.equal(busy.writes,0);
 const corrupt=fixture();corrupt.helper.updateScriptTreesWith=(fn,scope)=>{const next=fn([]);next[0].enabled=true;corrupt.current=next;};assert.equal((await ensure(corrupt)).status,'readback-mismatch');
 const cancel=fixture();assert.equal((await ensure(cancel,{stillCurrent:()=>false})).status,'cancelled');assert.equal(cancel.writes,0);
});
async function settle(){for(let i=0;i<10;i++)await new Promise(r=>setTimeout(r,0));}
function lifecycle(f,{settings={},helper=f.helper,max=3}={}){
 let saves=0,api=helper,notices=[],timers=new Map(),next=1;
 const ctx={extensionSettings:settings,saveSettingsDebounced(){saves++;}};
 const manager=createGlobalCompatImporter({bundle,getContext:()=>ctx,getHelper:()=>api,notify:x=>notices.push(x),attempts:max,
  setTimer:fn=>{let id=next++;timers.set(id,fn);return id;},clearTimer:id=>timers.delete(id)});
 return {manager,settings,get saves(){return saves;},notices,set api(v){api=v;},timers,
  async tick(){const callbacks=[...timers.values()];timers.clear();for(const cb of callbacks)cb();await settle();}};
}
test('startup import sets own marker once; same-version refresh respects deliberate manual delete',async()=>{
 const f=fixture(),h=lifecycle(f);h.manager.start();await settle();
 assert.equal(h.manager.status().status,'imported');assert.equal(f.writes,1);assert.equal(h.saves,1);
 assert.equal(h.settings[IMPORT_MARKER].sha256,bundle.sha256);
 f.current=[];const reboot=lifecycle(f,{settings:h.settings});reboot.manager.start();await settle();
 assert.equal(reboot.manager.status().status,'already-checked');assert.equal(f.writes,1);assert.equal(reboot.saves,0);
});
test('install/update invalidates only own marker; next loaded code checks current script without tree write',async()=>{
 const f=fixture([script(bundle.id,bundle.name,bundle.content)]),settings={other:'settings',[IMPORT_MARKER]:{version:bundle.version,sha256:bundle.sha256}};
 const oldPage=lifecycle(f,{settings});oldPage.manager.invalidate();assert.deepEqual(settings,{other:'settings'});assert.equal(oldPage.saves,1);
 oldPage.manager.start();await settle();assert.equal(f.writes,0);
 const newPage=lifecycle(f,{settings});newPage.manager.start();await settle();assert.equal(newPage.manager.status().status,'current');
 assert.equal(f.writes,0);assert.equal(newPage.saves,1);
});
test('late helper loads and imports once; no infinite retries; missing helper leaves marker absent',async()=>{
 const f=fixture(),miss=lifecycle(f,{helper:null,max:3});miss.manager.start();await settle();assert.equal(miss.manager.status().status,'helper-unavailable');
 await miss.tick();await miss.tick();assert.equal(miss.timers.size,0);assert.equal(miss.saves,0);assert.equal(f.writes,0);
 const late=lifecycle(f,{helper:null});late.manager.start();await settle();late.api=f.helper;await late.tick();
 assert.equal(late.manager.status().status,'imported');assert.equal(f.writes,1);assert.equal(late.saves,1);
});
test('conflict or unsuccessful write never marks installed; stop does not remove imported script',async()=>{
 const f=fixture([script('fake',bundle.name,'unknown')]);const h=lifecycle(f);h.manager.start();await settle();
 assert.equal(h.manager.status().status,'conflict');assert.equal(h.saves,0);assert.equal(f.writes,0);
 const g=fixture();const live=lifecycle(g);live.manager.start();await settle();live.manager.stop();
 assert.equal(g.current.length,1);assert.equal(g.writes,1);
});
