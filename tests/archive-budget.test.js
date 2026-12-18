import test from 'node:test';
import assert from 'node:assert/strict';
import {archiveBudgetShare,commitLeaf,defaultSettings,freshMemory,injectionText,injectionTextWithinBudget,
  memorySettings,messageFingerprint,normalizeDelta,userFingerprint,hideReadyIndices,staleHiddenIndices,deriveState,
  META_KEY,SETTINGS_KEY} from '../core.js';
import {budgetFixture,named} from './archive-budget-fixture.mjs';

function render(s,share,limit=null){
  s.cfg.injection.archiveShare=share;
  const report={},text=injectionText(s.memory,s.chat,s.cfg,[],s.hits||[],report,limit);
  return {text,report};
}
const metric=(report,section)=>report.sections.find(x=>x.title==='【'+section+'】')?.selected||0;
const details=text=>text.split('\n').filter(line=>line.startsWith('{')).map(line=>JSON.parse(line));
const sentNames=({text})=>details(text).map(row=>row.name);
const assertRecent=(report,s)=>assert.ok(s.recent.every(i=>report.coveredFloors.has(i)));

test('default archive share upgrades old settings without changing their limits or saved switches',()=>{
  const config=memorySettings({injection:{budget:8000,inventory:false,plans:false},summary:{autoHide:false}});
  assert.equal(config.injection.budget,8000);
  assert.equal(config.injection.archiveShare,15);
  assert.equal(config.injection.inventory,false);assert.equal(config.injection.plans,false);
  assert.equal(config.summary.autoHide,false);
  for(const value of [null,'20',1.1,-1,101])assert.equal(archiveBudgetShare({archiveShare:value}),15);
  for(const value of [0,15,20,100])assert.equal(memorySettings({injection:{archiveShare:value}}).injection.archiveShare,value);
});

test('crowded L0 no longer uses all space; 15% then 20% increase related details while preserving the latest 3',()=>{
  const s=budgetFixture(),baseline=render(s,0),fifteen=render(s,15),twenty=render(s,20);
  assert.ok(baseline.report.entities.details<=4);
  assert.ok(!sentNames(baseline).includes('潮纹铜印章'));
  assert.equal(baseline.report.archivePriority.selected,0);
  assert.ok(fifteen.report.archivePriority.selected>=7);
  assert.ok(twenty.report.archivePriority.selected>fifteen.report.archivePriority.selected);
  for(const scenario of [fifteen,twenty]){
    const {text,report}=scenario,names=sentNames(scenario);
    assertRecent(report,s);
    assert.ok(named.every(name=>names.includes(name)));
    assert.ok(names.includes('钟塔守灯员47号4'));
    assert.ok(names.filter(name=>/偏港|旧约记录/.test(name)).length<=names.length-report.archivePriority.selected,
      'unrelated details can use leftovers, never the reservation');
    assert.ok(text.length<=s.cfg.injection.budget*3);
    assert.equal(new Set(names).size,names.length);
    const ages=text.split('\n').flatMap(row=>row.match(/楼层记录 (\d+)[：:]/)?.slice(1)||[]).map(Number);
    assert.deepEqual(ages,[...ages].sort((a,b)=>a-b));
  }
  assert.ok(metric(baseline.report,'剧情摘要')>=metric(fifteen.report,'剧情摘要'));
  assert.ok(metric(fifteen.report,'剧情摘要')>=metric(twenty.report,'剧情摘要'));
  const max=render(s,100,16000);
  assertRecent(max.report,s);
  assert.ok(max.report.archivePriority.selected>0&&max.text.length<=16000);
});

test('unused reservation returns to old chapters and old L0s even with hundreds of unrelated records',()=>{
  const s=budgetFixture({related:false});
  const first=render(s,0,24500),next=render(s,20,24500);
  assert.equal(next.report.archivePriority.selected,0);
  assert.deepEqual(next.report.coveredFloors,first.report.coveredFloors);
  assert.equal(metric(next.report,'剧情摘要'),metric(first.report,'剧情摘要'));
  assertRecent(next.report,s);
  const chapters=budgetFixture({related:false,long:false});
  for(const row of chapters.memory.chapters)row.summary+='只有守灯人知道旧港口的路线。'.repeat(25);
  const unreserved=render(chapters,0,2700),returned=render(chapters,20,2700);
  assert.ok(metric(returned.report,'分层剧情记忆')>0);
  assert.deepEqual(returned.report.coveredFloors,unreserved.report.coveredFloors);
  // When all archive types are switched off no reserve, entity text or name list survives.
  Object.assign(s.cfg.injection,{inventory:false,scenes:false,characters:false,plans:false});
  const disabled=render(s,100);
  assert.equal(disabled.report.archivePriority,null);
  assert.deepEqual(disabled.report.entities,{details:0,names:0,unsent:0});
  assert.doesNotMatch(disabled.text,/【其余档案名录|【物品】|【人物】|【场景】|【计划与伏笔】/);
  assertRecent(disabled.report,s);
});

function smallFixture(){
  let memory=freshMemory();const chat=[],cfg=defaultSettings();
  cfg.summary.keepRecent=0;cfg.summary.delayFloors=0;cfg.autoSummary=false;
  const add=(delta)=>{
    const index=chat.length;
    chat.push({is_user:false,mes:'模拟原文'+index,swipe_id:0});
    memory=commitLeaf(memory,index,messageFingerprint(chat[index]),normalizeDelta(delta),userFingerprint(chat,index),true);
  };
  add({summary:'旧楼回顾甲。'.repeat(100),items:[
    {name:'清单上的木匣',owner:'保管人',description:'封签下有商行的蓝纹。'.repeat(19)},
    {name:'光塔手册'}],
    characters:[{name:'过去的信使',presence:'present',description:'曾经值班'}],
    plans:[{name:'历史调度安排',status:'未开始',description:'出处很早。'.repeat(70)}]});
  add({summary:'旧楼回顾乙。'.repeat(100)});
  for(let i=0;i<3;i++)add({summary:'最近摘要'+i+'：下游正在交接。'});
  chat.push({is_user:true,mes:'找清单上的木匣和光塔手册。'});
  return {memory,chat,cfg,recent:[2,3,4],hits:[]};
}

test('a current mention can borrow for one complete detail but cannot shrink the newest L0s',()=>{
  const s=smallFixture(),old=render(s,0,780),next=render(s,5,780);
  assertRecent(old.report,s);assertRecent(next.report,s);
  assert.ok(old.report.coveredFloors.has(1));
  assert.equal(next.report.coveredFloors.has(1),false);
  assert.equal(next.report.archivePriority.selected,1);
  assert.ok(sentNames(next).includes('清单上的木匣'));
  assert.ok(next.text.length<=780);
  assert.deepEqual(hideReadyIndices(s.memory,s.chat,s.cfg,next.report.coveredFloors),[2,3,4]);
  s.chat[1].is_system=true;s.chat[1].extra={story_memory_hidden:true};
  assert.ok(staleHiddenIndices(s.memory,s.chat,next.report.coveredFloors,s.cfg).includes(1));
});

test('unrelated plans, stale presence and name-only hits never buy protected space',()=>{
  const s=smallFixture();
  s.chat.at(-1).mes='只查光塔手册。';
  const out=render(s,65,780);
  assert.equal(out.report.archivePriority.selected,0);
  assert.ok(out.report.coveredFloors.has(1));
  assertRecent(out.report,s);
});

test('local recall uses canonical detail, still competes for reserve and never sends duplicates or disabled kinds',()=>{
  const s=smallFixture(),item=deriveState(s.memory,s.chat).items.find(row=>row.name==='清单上的木匣');
  s.chat.at(-1).mes='有什么线索？';
  s.hits=[{key:'entity:items:'+item.entity_id,text:'非正式缓存文本，不应发送'}];
  const out=render(s,35,870);
  assert.equal(out.report.archivePriority.selected,1);
  assert.match(out.text,/"记录时持有者":"保管人"/);
  assert.doesNotMatch(out.text,/非正式缓存文本/);
  assert.equal(sentNames(out).filter(n=>n==='清单上的木匣').length,1);
  s.cfg.injection.inventory=false;
  assert.doesNotMatch(render(s,35,870).text,/清单上的木匣/);
});

test('tokenizer retry reselects coherent records with priorities; the final amount respects the host cap',async()=>{
  const s=budgetFixture(),report={};
  const counter=async text=>({tokens:Math.ceil(text.length*.82),estimated:false});
  const out=await injectionTextWithinBudget(s.memory,s.chat,s.cfg,[],[],counter,report,'',46000);
  assert.equal(report.configuredBudgetTokens,16000);assert.equal(report.budgetTokens,11500);
  assert.ok(report.tokenAdjusted&&report.tokenChecks>1);
  assert.equal(report.usedTokens,Math.ceil(out.length*.82));
  assert.ok(report.usedTokens<=11500&&report.archivePriority.selected>0);
  assertRecent(report,s);assert.ok(details(out).some(row=>row.name==='潮纹铜印章'));
  assert.equal(new Set(details(out).map(row=>row.name)).size,details(out).length);
});

test('the production generation interceptor honors the saved percentage with exactly one archive injection',async()=>{
  const s=budgetFixture();
  s.cfg.injection.archiveShare=20;
  const expected=await injectionTextWithinBudget(s.memory,s.chat,s.cfg,[],[],
    async text=>({tokens:Math.ceil(text.length*.4),estimated:false}),null,'',64000);
  const calls=[],ctx={chat:s.chat,chatMetadata:{[META_KEY]:s.memory},extensionSettings:{[SETTINGS_KEY]:s.cfg},
    getCurrentChatId:()=> 'budget-priority-fixture',getTokenCountAsync:async text=>Math.ceil(text.length*.4),
    setExtensionPrompt:(...args)=>calls.push(args)};
  const previous={window:globalThis.window,document:globalThis.document,hook:globalThis.storyMemoryGenerationInterceptor};
  try{
    globalThis.window={SillyTavern:{getContext:()=>ctx}};
    globalThis.document={readyState:'loading',addEventListener(){}};
    await import('../index.js?archive-budget-test');
    await globalThis.storyMemoryGenerationInterceptor([],64000,()=>assert.fail('valid archive aborted generation'),'normal');
    assert.equal(calls.length,1);assert.equal(calls[0][0],'story_memory_injection_v1');
    assert.equal(calls[0][1],expected);
  }finally{
    globalThis.window=previous.window;globalThis.document=previous.document;
    if(previous.hook===undefined)delete globalThis.storyMemoryGenerationInterceptor;
    else globalThis.storyMemoryGenerationInterceptor=previous.hook;
  }
});
