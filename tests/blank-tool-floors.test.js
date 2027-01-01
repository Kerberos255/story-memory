import test from 'node:test';
import assert from 'node:assert/strict';
import {META_KEY,defaultSettings,freshMemory,readMemory,writeMemory,hashText,hasStoryBody,messageFingerprint,markArchivePreamble,isArchivePreamble,pendingFloors,automaticFloorIndices,recentAiStart,floorUserMessages,userFingerprint,taskForFloor,commitLeaf,normalizeDelta,leafValid,storedSummaryView,deriveState,hideReadyIndices,staleHiddenIndices,rebaseDeletedMessages} from '../core.js';
import {buildSummaryMessages} from '../api.js';
import {SummaryQueue} from '../queue.js';
import {actionableSummaryFailures} from '../notifications.js';
import {pendingGroups} from '../pending-ui.js';
const user=mes=>({is_user:true,mes});
const blank=(mes='',extra={reasoning:'fixture thought'})=>({is_user:false,is_system:false,mes,extra,swipe_id:0});
const receipt=(name='story_memory_lookup')=>({is_system:true,is_user:false,mes:'tool receipt',extra:{tool_invocations:[{name,id:'r',parameters:'{}',result:'fixture result'}]}});
const ai=mes=>({is_user:false,is_system:false,mes,swipe_id:0});
const save=(memory,chat,i,userFp=userFingerprint(chat,i))=>commitLeaf(memory,i,messageFingerprint(chat[i]),normalizeDelta({summary:'valid summary '+i}),userFp,true);
function fixture(chat){
  let saves=0;
  const ctx={chat,chatMetadata:{},getCurrentChatId:()=>'isolated',getRequestHeaders:()=>({'Content-Type':'application/json'}),saveMetadataDebounced:()=>{saves++}};
  const cfg=defaultSettings();cfg.summary.retry=0;cfg.summary.autoHide=false;cfg.api={...cfg.api,mode:'custom',url:'http://127.0.0.1:9999/v1',key:'synthetic-fixture',model:'fixture'};
  return {ctx,cfg,saves:()=>saves,queue:new SummaryQueue(()=>ctx,()=>cfg,()=>{})};
}
async function idle(q){for(let i=0;i<200;i++){if(!q.busy&&!q.jobs.length)return;await new Promise(r=>setTimeout(r,5));}throw Error('queue not idle');}
test('blank, zero width, missing and reasoning-only rows cannot become floors; nonempty punctuation remains narrative',()=>{
 const chat=[user('a'),blank(''),blank(' \t\r\n\u00a0'),blank('\u200b \u200d\u2060\ufeff'),blank(null),ai('...'),ai('你好\u200b')];
 assert.deepEqual(pendingFloors(freshMemory(),chat),[5,6]);assert.equal(recentAiStart(chat,2),0);
 assert.equal(recentAiStart(chat,1),6);assert.deepEqual(automaticFloorIndices(freshMemory(),chat,1),[5]);
 assert.ok(hasStoryBody(chat[5]));assert.ok(!hasStoryBody(chat[3]));
 for(const i of [1,2,3,4]){assert.equal(messageFingerprint(chat[i]),'');assert.throws(()=>buildSummaryMessages(i,chat,freshMemory(),defaultSettings()),e=>e.code==='invalid_summary_source');}
});
test('reasoning-only lookup phase, even missing or stale marker, reconnects user inputs and excludes auxiliary rows',()=>{
 const inputs=[user('first'),user('second')];
 const row=blank('\u200b');markArchivePreamble(row);row.mes='';assert.equal(isArchivePreamble(row),false);
 const chat=[ai('previous'),...inputs,row,receipt(),blank(' '),receipt(),ai('final')];
 assert.deepEqual(floorUserMessages(chat,7),inputs);assert.deepEqual(pendingFloors(freshMemory(),chat),[0,7]);
 assert.equal(userFingerprint(chat,7),userFingerprint([...inputs,chat[7]],2));
 const text=buildSummaryMessages(7,chat,freshMemory(),defaultSettings()).map(x=>x.content).join('\n');
 assert.match(text,/first\n\nsecond/);assert.match(text,/final/);assert.doesNotMatch(text,/fixture thought|tool receipt/);
});
test('standalone blank responses, arbitrary system rows or external hidden blank are not bridged',()=>{
 for(const middle of [[blank()], [blank(),receipt('other_tool')],[blank(),{is_system:true,mes:'unrelated system'}], [{...blank(),is_system:true},receipt()]]){
  const chat=[user('previous user'),...middle,ai('real')];assert.deepEqual(floorUserMessages(chat,chat.length-1),[]);
 }
});
test('valid marked preambles still preserve existing pairing and nonempty source without guessing',()=>{
 const u=user('input'),pre=ai('opening');
 markArchivePreamble(pre);const chat=[u,pre,receipt(),ai('final')];
 assert.ok(isArchivePreamble(pre));assert.deepEqual(floorUserMessages(chat,3),[u]);assert.deepEqual(pendingFloors(freshMemory(),chat),[3]);
 pre.mes='rewritten real text';assert.ok(!isArchivePreamble(pre));assert.deepEqual(pendingFloors(freshMemory(),chat),[1,3]);assert.deepEqual(floorUserMessages(chat,3),[]);
});
test('legacy failed empty task is no longer actionable, retained on disk, and valid task remains visible',()=>{
 const chat=[user('input'),blank(),receipt(),ai('final')],m=freshMemory();
 m.tasks[1]={status:'failed',code:'api_error',fingerprint:hashText('|swipe=0'),userFingerprint:hashText('input'),updatedAt:1};
 m.tasks[3]={status:'failed',code:'upstream_http_400',fingerprint:messageFingerprint(chat[3]),userFingerprint:userFingerprint(chat,3),updatedAt:2};
 const snapshot=structuredClone(m);
 assert.equal(taskForFloor(m,chat,1),null);assert.deepEqual(actionableSummaryFailures({chat},m),[3]);
 assert.deepEqual(pendingGroups(m,chat,defaultSettings()).groups.failed,[3]);assert.deepEqual(m,snapshot);
});
test('automatic and manual queue never request empty floor; final summary sends complete paired user and saves only genuine floor',async()=>{
 const chat=[user('input'),blank(),receipt(),ai('final')],f=fixture(chat),m=freshMemory();
 m.tasks[1]={status:'failed',code:'api_error',fingerprint:hashText('|swipe=0'),updatedAt:1};writeMemory(f.ctx,m);
 let calls=0,request;const old=globalThis.fetch;
 globalThis.fetch=async(_url,opt)=>{calls++;request=JSON.parse(opt.body);return{ok:true,json:async()=>({choices:[{message:{content:'{"summary":"fixture valid"}'}}]})};};
 try{
  f.queue.enqueueAutomatic();await idle(f.queue);assert.equal(calls,0);
  f.queue.enqueueTrial(1);f.queue.enqueue([1]);f.queue.retryArchives(1);await idle(f.queue);assert.equal(calls,0);
  f.queue.enqueueMissing();await idle(f.queue);assert.equal(calls,1);
  assert.match(JSON.stringify(request),/input/);assert.match(JSON.stringify(request),/final/);assert.doesNotMatch(JSON.stringify(request),/fixture thought|tool receipt/);
  const mem=readMemory(f.ctx);assert.deepEqual(Object.keys(mem.leaves),['3']);assert.equal(mem.tasks[1].status,'failed');assert.deepEqual(actionableSummaryFailures(f.ctx,mem),[]);
  assert.ok(chat.every(x=>!x.extra?.story_memory_hidden));assert.equal(chat[1].is_system,false);assert.equal(chat[2].is_system,true);
 }finally{globalThis.fetch=old;f.queue.cancel(false);}
});
test('previous valid final summary retains exact leaf and chapter; does not hide newly paired input',()=>{
 const chat=[user('input'),blank(),receipt(),ai('final'),user('next'),ai('next answer')];
 let m=save(freshMemory(),chat,3,hashText(''));m=save(m,chat,5);
 const snapshot=structuredClone(m);assert.ok(leafValid(m,chat,3));assert.ok(!pendingFloors(m,chat).includes(3));
 assert.deepEqual(storedSummaryView(m,chat).timeline.map(x=>x.sourceIndex),[3,5]);
 const cfg=defaultSettings();cfg.summary.keepRecent=1;cfg.summary.delayFloors=1;
 assert.deepEqual(hideReadyIndices(m,chat,cfg),[3]);assert.deepEqual(m,snapshot);
 const newM=save(freshMemory(),chat,3);assert.deepEqual(hideReadyIndices(newM,chat,cfg),[0,3]);
});
test('existing blank-source saved leaf stays on disk but not in active history or timeline',()=>{
 const chat=[user('input'),blank(),receipt(),ai('final')];
 let m=commitLeaf(freshMemory(),1,hashText('|swipe=0'),normalizeDelta({summary:'legacy incorrect empty summary'}),hashText('input'),true);
 m=save(m,chat,3);const snapshot=structuredClone(m);
 assert.equal(leafValid(m,chat,1),false);assert.deepEqual(deriveState(m,chat).timeline.map(x=>x.sourceIndex),[3]);
 assert.deepEqual(storedSummaryView(m,chat).timeline.map(x=>x.sourceIndex),[3]);assert.deepEqual(m,snapshot);
});
test('previously plugin-hidden empty row safely restored; receipt never auto-hidden',()=>{
 const chat=[user('input'),{...blank(),is_system:true,extra:{story_memory_hidden:true,reasoning:'thought'}},receipt(),ai('final'),ai('next')];
 const m=save(freshMemory(),chat,3),cfg=defaultSettings();cfg.summary.keepRecent=1;
 assert.ok(staleHiddenIndices(m,chat,null,cfg).includes(1));assert.ok(!hideReadyIndices(m,chat,cfg).includes(2));
 assert.ok(!hideReadyIndices(m,chat,cfg).includes(1));
});
test('old failure from in-flight real floor becoming blank is not actionable and no retry',async()=>{
 const row=ai('real'),f=fixture([user('input'),row]);let calls=0;const old=globalThis.fetch;
 globalThis.fetch=async()=>{calls++;row.mes='';return{ok:false,status:503};};
 try{f.queue.enqueue([1],true);await idle(f.queue);assert.equal(calls,1);const m=readMemory(f.ctx);
  assert.deepEqual(pendingFloors(m,f.ctx.chat),[]);assert.deepEqual(actionableSummaryFailures(f.ctx,m),[]);assert.equal(f.queue.retryTimer,null);
 }finally{globalThis.fetch=old;f.queue.cancel(false);}
});
test('restored content becomes eligible; stale blank failure does not attach to edited/swiped real reply',()=>{
 const row=blank(),chat=[user('input'),row],m=freshMemory();
 m.tasks[1]={status:'failed',code:'api_error',fingerprint:hashText('|swipe=0')};
 row.mes='new narrative';row.swipe_id=1;
 assert.deepEqual(pendingFloors(m,chat),[1]);assert.equal(taskForFloor(m,chat,1),null);
});
test('legacy old paired summary and chapter survive unrelated chat deletion with blank lookup phase intact',()=>{
 const removed=ai('unrelated'),chat=[removed,user('input'),blank(),receipt(),ai('final'),user('next'),ai('next answer')];
 let m=save(freshMemory(),chat,4,hashText(''));m=save(m,chat,6);
 m.chapters.push({id:'comp:fixture',level:2,children:['floor:4','floor:6'],summary:'fixture chapter'});
 assert.deepEqual(storedSummaryView(m,chat).chapters.map(c=>c.id),['comp:fixture']);
 const previous=chat.slice();chat.shift();
 const next=rebaseDeletedMessages(m,previous,chat);
 assert.ok(leafValid(next,chat,3));assert.ok(leafValid(next,chat,5));
 assert.deepEqual(storedSummaryView(next,chat).chapters[0].children,['floor:3','floor:5']);
 assert.deepEqual(deriveState(next,chat).timeline.map(x=>x.sourceIndex),[3,5]);
});
test('new complete pairing preserves hidden input boundaries: external hide retains local leaf but withholds it from active history',()=>{
 const chat=[user('input'),blank(),receipt(),ai('final')];
 const m=save(freshMemory(),chat,3),snapshot=structuredClone(m);
 chat[0].is_system=true;
 assert.equal(leafValid(m,chat,3),false);assert.deepEqual(deriveState(m,chat).timeline,[]);
 const stored=storedSummaryView(m,chat);
 assert.deepEqual(stored.timeline.map(x=>x.sourceIndex),[3]);assert.deepEqual(stored.excludedFloors.get(3),[0]);
 chat[0].is_system=false;assert.ok(leafValid(m,chat,3));assert.deepEqual(m,snapshot);
});
