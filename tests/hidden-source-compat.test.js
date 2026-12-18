import test from 'node:test';
import assert from 'node:assert/strict';
import {
  META_KEY,automaticFloorIndices,commitLeaf,compressionRoots,defaultSettings,deleteGeneratedLeaf,deriveState,
  freshMemory,hasHiddenSummarySource,injectionText,injectionTextWithinBudget,leafValid,markArchivePreamble,
  messageFingerprint,normalizeDelta,pendingFloors,rebaseDeletedMessages,setEntityRemoved,
  storedSummaryView,userFingerprint,validChapters
} from '../core.js';
import {lookupArchiveBatch} from '../archive-tool.js';
import {recallHistory} from '../retrieval-local.js';
import {candidates} from '../vector-local.js';
import {SummaryQueue} from '../queue.js';

const hide=row=>{row.is_system=true;};
const reveal=row=>{row.is_system=false;};
const user=mes=>({is_user:true,mes});
const ai=mes=>({is_user:false,mes,swipe_id:0});
const names={items:'静海怀表',scenes:'西栈灯室',characters:'守灯人兰舟',plans:'暮潮交接'};
const unique='绝响暗号';
const DELTA=Object.fromEntries(Object.entries(names).map(([kind,name])=>
  [kind,[{name,op:'add',description:name+'已记录',evidence:name}]]));
function record(chat,floor,summary,delta={}){
  return commitLeaf(freshMemory(),floor,messageFingerprint(chat[floor]),
    normalizeDelta({summary,...delta},chat[floor].mes),userFingerprint(chat,floor)).leaves[floor];
}
function fixture(){
  const chat=[user('密门不准外传'),ai(unique+Object.values(names).join('；')),
    user('留下另一页记录'),ai('晨星在大厅亮起'),user('回到港口'),ai('东港仍旧开放'),
    user('后续下一轮'),ai(''),];
  const memory=freshMemory();
  memory.leaves={1:record(chat,1,unique+'与旧档',DELTA),3:record(chat,3,'晨星亮起'),5:record(chat,5,'东港开放')};
  memory.chapters=[
    {id:'comp:qa1',level:1,children:['floor:1','floor:5'],summary:'旧案的'+unique},
    {id:'comp:qa2',level:2,children:['comp:qa1'],summary:'西栈旧案'},
    {id:'legacy-root',level:3,children:['comp:qa2'],summary:'连锁记录'},
    {id:'comp:qa4',level:4,children:['legacy-root'],summary:'旧海图册'}
  ];
  const cfg=defaultSettings();
  cfg.autoSummary=false;cfg.summary.keepRecent=0;
  return {memory,chat,cfg};
}

test('temporary tool placeholder deletion retains external-hidden source, all deltas and nested chapters without sending them',()=>{
 const {memory,chat,cfg}=fixture();
 hide(chat[0]);hide(chat[1]);
 const nextChat=chat.slice(0,-1),next=rebaseDeletedMessages(memory,chat,nextChat);
 assert.deepEqual(next.leaves[1],memory.leaves[1]);
 assert.deepEqual(next.chapters,memory.chapters);
 assert.ok(Object.keys(names).every(k=>next.leaves[1].delta[k].length===1));
 assert.deepEqual(storedSummaryView(next,nextChat).excludedFloors.get(1),[0,1]);
 assert.equal(leafValid(next,nextChat,1),false);
 assert.ok(!pendingFloors(next,nextChat).includes(1));
 assert.equal(validChapters(next,nextChat).length,0);
 const got=storedSummaryView(next,nextChat);
 assert.equal(got.chapters.length,4);
 for(const hidden of got.excludedChapters.values())assert.deepEqual(hidden,[0,1]);
 const diag={},out=injectionText(next,nextChat,cfg,[],[],diag);
 assert.doesNotMatch(out,/绝响暗号|连锁记录|旧海图册|静海怀表/);
 assert.match(out,/晨星亮起/);assert.match(out,/东港开放/);
 assert.ok(!diag.coveredFloors.has(1));
 reveal(chat[0]);reveal(chat[1]);
 assert.equal(leafValid(next,nextChat,1),true);
 assert.equal(storedSummaryView(next,nextChat).excludedFloors.size,0);
 assert.equal(validChapters(next,nextChat).length,4);
 assert.ok(Object.keys(names).every(k=>deriveState(next,nextChat)[k][0].name===names[k]));
});

test('hide a paired user input without overwriting the already summarized visible AI reply',async()=>{
 const {memory,chat,cfg}=fixture();
 hide(chat[0]);
 assert.equal(messageFingerprint(chat[1]),memory.leaves[1].fingerprint);
 assert.equal(leafValid(memory,chat,1),false);
 assert.equal(hasHiddenSummarySource(memory,chat,1),true);
 assert.deepEqual(storedSummaryView(memory,chat).excludedFloors.get(1),[0]);
 assert.ok(!pendingFloors(memory,chat).includes(1));
 assert.ok(!automaticFloorIndices(memory,chat,0).includes(1));
 const ctx={chat,chatMetadata:{[META_KEY]:memory},getCurrentChatId:()=> 'hidden-source-fixture',
   generateQuietPrompt:()=>assert.fail('must not re-summarize a retained hidden source')};
 const queue=new SummaryQueue(()=>ctx,()=>cfg,()=>{});
 await queue.summarize({index:1,key:queue.currentKey()});
 assert.equal(ctx.chatMetadata[META_KEY],memory);
 const spliced=chat.slice(0,-1),next=rebaseDeletedMessages(memory,chat,spliced);
 assert.deepEqual(next.leaves[1],memory.leaves[1]);
 reveal(chat[0]);assert.ok(leafValid(next,spliced,1));
});

test('a multi-input floor preserves only its own original suffix, skipping verified tool auxiliaries',()=>{
 const hiddenFirst=user('以前并未纳入摘要的输入'),oldInput=user('原始线索');
 const preamble=ai('本轮查档前的草稿'),assistant=ai('剧情已确认');
 const chat=[hiddenFirst,oldInput,preamble,assistant,ai('')];
 hide(hiddenFirst);markArchivePreamble(preamble);
 const memory=freshMemory();memory.leaves[3]=record(chat,3,'剧情摘要');
 hide(oldInput);hide(preamble);reveal(hiddenFirst);
 assert.deepEqual(storedSummaryView(memory,chat).excludedFloors.get(3),[1]);
 const spliced=chat.slice(0,-1);
 const next=rebaseDeletedMessages(memory,chat,spliced);
 assert.deepEqual(next.leaves[3],memory.leaves[3]);
 oldInput.mes='改过的真实来源';
 assert.equal(storedSummaryView(next,spliced).timeline.length,0);
 assert.ok(!rebaseDeletedMessages(memory,chat,spliced).leaves[3]);
});

test('preserve deliberate skips and removals across native hides and unrelated deletions',()=>{
 const {memory,chat}=fixture(),item=deriveState(memory,chat).items[0];
 const removed=setEntityRemoved(memory,chat,'items',item.entity_id,true);
 const skipped=deleteGeneratedLeaf(removed,chat,3),before=skipped.skippedFloors[3];
 hide(chat[0]);hide(chat[1]);hide(chat[2]);hide(chat[3]);
 const spliced=chat.slice(0,-1),next=rebaseDeletedMessages(skipped,chat,spliced);
 assert.deepEqual(next.entityRemovals.items,skipped.entityRemovals.items);
 assert.deepEqual(next.skippedFloors[3],before);
 chat.slice(0,4).forEach(reveal);
 assert.equal(deriveState(next,spliced).removed.items[0].name,names.items);
 assert.ok(!pendingFloors(next,spliced).includes(3));
});

test('a real deletion, edit, swipe or replacement never keeps the prior summary even when hidden',()=>{
 for(const change of ['delete-ai','delete-user','edit-ai','edit-user','swipe','replace']){
   const {memory,chat}=fixture();
   hide(chat[0]);hide(chat[1]);
   let spliced=chat.slice(0,-1);
   if(change==='delete-ai')spliced.splice(1,1);
   if(change==='delete-user')spliced.splice(0,1);
   if(change==='edit-ai')chat[1].mes='真正改写了旧回复';
   if(change==='edit-user')chat[0].mes='真正改写了配对输入';
   if(change==='swipe')chat[1].swipe_id++;
   if(change==='replace')spliced[1]={...chat[1]};
   const next=rebaseDeletedMessages(memory,chat,spliced);
   assert.ok(Object.values(next.leaves).every(row=>row.summary!==memory.leaves[1].summary),change);
   assert.equal(next.chapters.length,0,change);
   assert.ok(Object.values(next.leaves).every(row=>!row.delta.items?.length),change);
 }
});

test('legacy summary without user fingerprint is kept locally but does not send a hidden paired input',()=>{
 const {memory,chat,cfg}=fixture();delete memory.leaves[1].userFingerprint;
 hide(chat[0]);
 const next=rebaseDeletedMessages(memory,chat,chat.slice(0,-1));
 assert.deepEqual(next.leaves[1],memory.leaves[1]);
 assert.deepEqual(storedSummaryView(next,chat).excludedFloors.get(1),[0]);
 assert.equal(leafValid(next,chat,1),false);
 assert.doesNotMatch(injectionText(next,chat,cfg),/绝响暗号/);
});

test('freshly hidden floors never enter summary input or native tool, keyword and semantic recall',()=>{
 const {memory,chat,cfg}=fixture();
 const ctx={chat,chatMetadata:{[META_KEY]:memory},getCurrentChatId:()=> 'hidden-retrieval-fixture'};
 const requests=[{kind:'summary',startFloor:1,endFloor:1},
   ...Object.entries(names).map(([kind,name])=>({kind,name}))];
 assert.ok(lookupArchiveBatch(memory,chat,cfg,requests).结果.every(x=>typeof x.结果==='object'));
 assert.ok(recallHistory(ctx,memory,unique).some(r=>/绝响暗号/.test(r.text)));
 assert.ok(candidates(ctx,memory).some(row=>row.key==='floor:1'));
 hide(chat[1]);
 assert.equal(pendingFloors(freshMemory(),chat).includes(1),false);
 assert.ok(lookupArchiveBatch(memory,chat,cfg,requests).结果.every(x=>typeof x.结果!=='object'));
 assert.ok(recallHistory(ctx,memory,unique).every(r=>!/绝响暗号/.test(r.text)));
 assert.ok(candidates(ctx,memory).every(row=>row.key!=='floor:1'&&!Object.values(names).some(name=>row.text.includes(name))));
});

test('native hide during async tokenizer drops cached quotes, summaries and mixed-depth chapters at send',async()=>{
 const {memory,chat,cfg}=fixture();
 cfg.vector.enabled=true;
 const cachedHistory=[{key:'source:1',text:'绝响暗号旧引用'},
   {key:'legacy-root',text:'绝响暗号旧章节'}];
 const cachedVectors=[{kind:'floor',key:'floor:1',text:'绝响暗号旧向量'},
   {kind:'chapter',key:'comp:qa4',text:'绝响暗号高层向量'}];
 let checks=0;
 const countTokens=async text=>{
   if(++checks===1){assert.match(text,/绝响暗号旧引用/);hide(chat[1]);}
   return {tokens:Math.ceil(text.length/3),estimated:false};
 };
 const usage={},out=await injectionTextWithinBudget(memory,chat,cfg,cachedVectors,cachedHistory,countTokens,usage);
 assert.ok(checks>=2);assert.match(out,/东港开放/);
 assert.doesNotMatch(out,/绝响暗号|静海怀表|旧海图册/);
 assert.ok(!usage.coveredFloors.has(1));
});

test('a temporarily ineligible chapter does not give its visible siblings to duplicate compression',()=>{
 const {memory,chat}=fixture();
 hide(chat[1]);
 assert.deepEqual(compressionRoots(memory,chat,0).map(row=>row.id),['floor:3']);
 for(let level=1;level<=4;level++)assert.equal(compressionRoots(memory,chat,level).length,0);
 reveal(chat[1]);
 assert.deepEqual(compressionRoots(memory,chat,4).map(row=>row.id),['comp:qa4']);
});
