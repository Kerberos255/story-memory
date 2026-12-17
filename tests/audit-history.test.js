import test from 'node:test';
import assert from 'node:assert/strict';
import {
  commitCompression, commitLeaf, compressionRoots, defaultSettings,
  deleteGeneratedChapter, editGeneratedLeaf, floorUserMessages, freshMemory,
  hideReadyIndices, injectionTextWithinBudget, markArchivePreamble, messageFingerprint,
  nextCompression, rebaseDeletedMessages, staleHiddenIndices, userFingerprint, writeMemory,
} from '../core.js';
import {SummaryQueue} from '../queue.js';

const user=mes=>({mes,is_user:true});
const reply=mes=>({mes,is_user:false});
const archiveRow=(...other)=>({mes:'回执',is_system:true,extra:{
  tool_invocations:['story_memory_lookup',...other].map(name=>({name})),
}});
const ownHide=row=>{row.is_system=true;row.extra={...row.extra,story_memory_hidden:true};return row;};
const cfg=()=>{const settings=defaultSettings();Object.assign(settings.summary,{
  autoHide:true,keepRecent:0,delayFloors:0,leafBatchThreshold:2,leafKeepRecent:0,
});return settings;};
const put=(m,chat,i,overrides={},complete=true)=>commitLeaf(
  m,i,messageFingerprint(chat[i]),{summary:'摘要 '+i,...overrides},userFingerprint(chat,i),complete,
);
const count=async text=>({tokens:text.length,estimated:false});

test('queue hides only the paired source inputs and final reply across archive tool rows',async()=>{
  const preamble=reply('...');markArchivePreamble(preamble);
  const row=archiveRow('foreign');
  const ownUserA=user('玩家第一条输入'),ownUserB=user('OOC：仍然是普通用户输入');
  const manuallyHidden={...user('由酒馆单独隐藏，不能动'),is_system:true};
  const chat=[user('上一轮无摘要'),reply('尚未处理'),manuallyHidden,ownUserA,preamble,row,ownUserB,reply('最终正文')];
  const settings=cfg();
  assert.deepEqual(floorUserMessages(chat,7),[ownUserA,ownUserB]);
  const m=put(freshMemory(),chat,7);
  assert.deepEqual(hideReadyIndices(m,chat,settings,new Set([7])),[3,6,7]);
  let saves=0;
  const ctx={chat,chatMetadata:{},getCurrentChatId:()=> 'fixture',getTokenCountAsync:async s=>s.length,
    saveChat:async()=>{saves++;}};
  writeMemory(ctx,m);
  const q=new SummaryQueue(()=>ctx,()=>settings);
  assert.equal(await q.hideCompleted(),3);
  assert.equal(saves,1);
  assert.equal(preamble.extra.story_memory_hidden,undefined);
  assert.equal(row.extra.story_memory_hidden,undefined);
  assert.equal(manuallyHidden.is_system,true);
  assert.equal(manuallyHidden.extra,undefined);
  assert.deepEqual(staleHiddenIndices(m,chat,new Set([7]),settings),[]);
  chat[7].mes='改写了正文';
  assert.equal(await q.protectOriginals(ctx),3);
  assert.equal(saves,2);
  assert.equal(manuallyHidden.is_system,true);
  assert.equal(row.is_system,true);
});

test('foreign-only tools, foreign system rows, and stale preambles stop pairing',()=>{
  const stale=reply('工具草稿');markArchivePreamble(stale);stale.mes='不再是原草稿';
  for(const boundary of [
    {mes:'系统提示',is_system:true},
    {mes:'外部工具',is_system:true,extra:{tool_invocations:[{name:'another'}]}},
    stale,
  ]){
    const chat=[ownHide(user('已失去配对')),boundary,reply('继续剧情')];
    const m=put(freshMemory(),chat,2);
    assert.deepEqual(floorUserMessages(chat,2),[]);
    assert.deepEqual(hideReadyIndices(m,chat,cfg(),new Set([2])),[2]);
    assert.deepEqual(staleHiddenIndices(m,chat,new Set([2])),[0]);
  }
});

test('orphan original across archive rows is restored without touching any tool rows',()=>{
  const draft=reply('...');markArchivePreamble(draft);
  const chat=[ownHide(user('用户原文')),draft,archiveRow()];
  assert.deepEqual(staleHiddenIndices(freshMemory(),chat,new Set(),cfg()),[0]);
});

test('a higher recent-original setting restores recent input and reply even inside selected L1 coverage',async()=>{
  const chat=[user('第一轮'),reply('旧正文本轮'),user('第二轮'),archiveRow(),reply('近期正文')];
  const settings=cfg();
  let m=put(put(freshMemory(),chat,1),chat,4);
  m=commitCompression(m,chat,nextCompression(m,chat,settings),'覆盖两轮的章节');
  for(const i of hideReadyIndices(m,chat,settings))ownHide(chat[i]);
  settings.summary.keepRecent=1;
  const usage={};
  await injectionTextWithinBudget(m,chat,settings,[],[],count,usage,'',16384);
  assert.deepEqual([...usage.coveredFloors].sort(),[1,4], 'the chapter is still selected');
  assert.deepEqual(staleHiddenIndices(m,chat,usage.coveredFloors,settings),[2,4]);
  let writes=0;
  const ctx={chat,chatMetadata:{},getCurrentChatId:()=> 'fixture',getTokenCountAsync:async s=>s.length,
    saveChat:async()=>{writes++;}};
  writeMemory(ctx,m);
  const q=new SummaryQueue(()=>ctx,()=>settings);
  assert.equal(await q.protectOriginals(ctx),2);
  assert.equal(writes,1);
  assert.deepEqual(chat.map(x=>Boolean(x.is_system)),[true,true,false,true,false]);
  assert.equal(await q.hideCompleted(),0);
});

test('manual reveal of the AI does not permit hiding more of its input or strand a hidden input',()=>{
  const chat=[user('仍可读'),ownHide(user('原被隐藏')),ownHide(reply('助理正文'))];
  const m=put(freshMemory(),chat,2);
  chat[2].is_system=false; // Host's /unhide leaves extra metadata intact.
  assert.deepEqual(hideReadyIndices(m,chat,cfg(),new Set([2])),[]);
  assert.deepEqual(staleHiddenIndices(m,chat,new Set([2])),[1]);
});

test('deletion rebases skipped chapter children and drops only skips whose source really disappeared',()=>{
  const chat=['开场','甲','乙','尾声'].map(reply);
  const settings=cfg();
  let m=put(put(freshMemory(),chat,1),chat,2);
  m=commitCompression(m,chat,nextCompression(m,chat,settings),'甲乙章节');
  m=deleteGeneratedChapter(m,chat,m.chapters[0].id);
  assert.deepEqual(m.skippedPlans,['1|floor:1|floor:2']);
  const tail=chat.slice(0,-1),head=chat.slice(1);
  const withoutTail=rebaseDeletedMessages(m,chat,tail);
  assert.deepEqual(withoutTail.skippedPlans,m.skippedPlans);
  assert.equal(nextCompression(withoutTail,tail,settings),null);
  const withoutHead=rebaseDeletedMessages(m,chat,head);
  assert.deepEqual(withoutHead.skippedPlans,['1|floor:0|floor:1']);
  assert.equal(nextCompression(withoutHead,head,settings),null);
  const withoutSource=[chat[0],chat[2],chat[3]];
  assert.deepEqual(rebaseDeletedMessages(m,chat,withoutSource).skippedPlans,[]);
});

test('a deleted higher chapter remains skipped after deletion of unrelated chat text',()=>{
  const chat=Array.from({length:5},(_,i)=>reply('正文 '+i));
  const settings=cfg();settings.summary.resummaryThreshold=2;
  let m=freshMemory();for(let i=0;i<4;i++)m=put(m,chat,i);
  for(let i=0;i<3;i++)m=commitCompression(m,chat,nextCompression(m,chat,settings),'章节 '+i);
  const higher=m.chapters.at(-1);
  assert.equal(higher.level,2);
  m=deleteGeneratedChapter(m,chat,higher.id);
  const after=chat.slice(0,-1),rebased=rebaseDeletedMessages(m,chat,after);
  assert.deepEqual(rebased.skippedPlans,m.skippedPlans);
  assert.equal(nextCompression(rebased,after,settings),null);
});

test('manual long-summary edit preserves source coverage without making legacy truncation hideable',()=>{
  const chat=[user('想知道外面发生了什么'),reply('原文'.repeat(9000)),reply('下一轮')];
  const settings=cfg();
  const parts=['首段摘要','次段摘要'];
  const changes={summary:'手改完整摘要',time:'',location:''};
  const m=put(freshMemory(),chat,1,{sourceParts:parts});
  const edited=editGeneratedLeaf(m,chat,1,changes);
  assert.deepEqual(edited.leaves[1].sourceParts,parts);
  assert.equal(edited.leaves[1].sourceComplete,true);
  assert.deepEqual(hideReadyIndices(edited,chat,settings,new Set([1])),[0,1]);
  const legacy=put(freshMemory(),chat,1,{},false);
  const legacyEdited=editGeneratedLeaf(legacy,chat,1,changes);
  assert.equal(legacyEdited.leaves[1].sourceComplete,false);
  assert.deepEqual(hideReadyIndices(legacyEdited,chat,settings,new Set([1])),[]);
});

test('planner keeps chronological roots and ignores invalid chapter branches',()=>{
  const chat=Array.from({length:9},(_,i)=>reply('正文 '+i));
  let m=freshMemory();for(let i=0;i<chat.length;i++)m=put(m,chat,i);
  m.chapters=[
    {id:'later',level:1,children:['floor:4','floor:5'],summary:'后'},
    {id:'first',level:1,children:['floor:0','floor:1'],summary:'先'},
    {id:'invalid',level:1,children:['floor:9','floor:8'],summary:'无'},
    {id:'second',level:2,children:['later'],summary:'后一级'},
    {id:'earliest',level:2,children:['first'],summary:'先一级'},
  ];
  assert.deepEqual(compressionRoots(m,chat,0).map(r=>r.floor),[2,3,6,7,8]);
  assert.deepEqual(compressionRoots(m,chat,2).map(r=>[r.id,r.floor]),[['earliest',0],['second',4]]);
  const settings=cfg();Object.assign(settings.summary,{leafBatchThreshold:0,resummaryThreshold:0,higherResummaryThreshold:2});
  assert.deepEqual(nextCompression(m,chat,settings)?.children,['earliest','second']);
});


test('inactive automatic summary delay does not silently override keep-recent',()=>{
  const chat=[user('前轮'),reply('前轮结果'),user('本轮'),reply('本轮结果')];
  const m=put(put(freshMemory(),chat,1),chat,3),settings=cfg();
  settings.summary.keepRecent=1;settings.summary.delayFloors=7;
  assert.deepEqual(hideReadyIndices(m,chat,settings),[]);
  settings.autoSummary=false;
  assert.deepEqual(hideReadyIndices(m,chat,settings),[0,1]);
  ownHide(chat[0]);ownHide(chat[1]);
  assert.deepEqual(staleHiddenIndices(m,chat,new Set([1,3]),settings),[]);
});
