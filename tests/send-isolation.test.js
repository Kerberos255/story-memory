import test from 'node:test';
import assert from 'node:assert/strict';
import {SummaryQueue} from '../queue.js';
import {defaultSettings,freshMemory,commitLeaf,normalizeDelta,messageFingerprint,userFingerprint,
  META_KEY,SETTINGS_KEY,peekMemory,writeMemory,addManual} from '../core.js';

function fixture(){
  const cfg=defaultSettings();cfg.autoSummary=false;cfg.retrieval.enabled=false;
  Object.assign(cfg.summary,{keepRecent:0,delayFloors:0,retry:0});
  Object.assign(cfg.api,{mode:'custom',url:'http://127.0.0.1:1/v1',key:'synthetic',model:'fixture'});
  const chat=['too-long','valid','pending','external'].flatMap(n=>[
    {is_user:true,mes:n+' request'},{is_user:false,mes:n+' story'}]);
  const ctx={chat,chatMetadata:{},extensionSettings:{[SETTINGS_KEY]:cfg},getCurrentChatId:()=>'fixture',
    saveChat:async()=>{},getTokenCountAsync:async v=>v.length,getRequestHeaders:()=>({})};
  let m=freshMemory();
  for(const [i,summary] of [[1,'旧章太长。'.repeat(220)],[3,'valid-archive'],[7,'never-inject-this']]){
    m=commitLeaf(m,i,messageFingerprint(chat[i]),normalizeDelta({summary}),userFingerprint(chat,i),true);
  }
  writeMemory(ctx,m);for(const i of [0,1,2,3]){chat[i].is_system=true;chat[i].extra={story_memory_hidden:true};}
  chat[6].is_system=chat[7].is_system=true;
  return {ctx,cfg};
}
const flags=ctx=>ctx.chat.map(r=>Boolean(r.is_system));

test('a failed secondary request racing preflight does not prevent selective pre-filter recovery',async t=>{
  const {ctx,cfg}=fixture(),rev=peekMemory(ctx).revision;
  const q=new SummaryQueue(()=>ctx,()=>cfg,()=>{},{hostBudget:async()=>1000});
  t.after(()=>q.cancel(false));t.mock.method(globalThis,'fetch',async()=>({ok:false,status:503}));
  const calc=q.preparedCoverage.bind(q);let checks=0;
  q.preparedCoverage=async(...args)=>{
    const covered=await calc(...args);
    if(!checks++)await q.summarize({index:5,key:q.currentKey(),trial:true});
    return covered;
  };
  assert.equal(await q.protectOriginals(ctx),2);
  assert.equal(checks,1,'task-only writes do not invalidate coverage');
  assert.equal(peekMemory(ctx).revision,rev);
  assert.equal(peekMemory(ctx).tasks[5].code,'upstream_http_503');
  assert.deepEqual(flags(ctx),[false,false,true,true,false,false,true,true]);
});
test('pre-filter continuous archive writes expose our originals only; no infinite retry or external unhide',async()=>{
  const {ctx,cfg}=fixture();let checks=0;
  const q=new SummaryQueue(()=>ctx,()=>cfg,()=>{});
  q.preparedCoverage=async()=>{writeMemory(ctx,addManual(peekMemory(ctx),'summaries','changed '+(++checks)));return new Set([1,3]);};
  assert.equal(await q.protectOriginals(ctx),4);assert.equal(checks,2);
  assert.deepEqual(flags(ctx),[false,false,false,false,false,false,true,true]);
});
test('same-revision source edit invalidates a previously measured hidden floor; valid siblings remain hidden',async()=>{
  const {ctx,cfg}=fixture(),q=new SummaryQueue(()=>ctx,()=>cfg,()=>{});const rev=peekMemory(ctx).revision;
  const calc=q.preparedCoverage.bind(q);
  q.preparedCoverage=async(...a)=>{const covered=await calc(...a);ctx.chat[1].mes='edited during count';return covered;};
  assert.equal(await q.protectOriginals(ctx),2);assert.equal(peekMemory(ctx).revision,rev);
  assert.deepEqual(flags(ctx),[false,false,true,true,false,false,true,true]);
});
test('same-revision non-task replacements and changes while another restore saves get rechecked',async()=>{
  const {ctx,cfg}=fixture(),q=new SummaryQueue(()=>ctx,()=>cfg,()=>{});
  let checks=0;
  q.preparedCoverage=async()=>{
    if(checks++)return new Set([3]);
    // A concurrently finishing save/restore changes immutable content while we wait.
    q.restoring=Promise.resolve().then(()=>{
      const old=peekMemory(ctx);writeMemory(ctx,{...old,manual:{...old.manual,summaries:['now consumes budget']}});
      q.restoring=null;
    });
    return new Set([1,3]);
  };
  assert.equal(await q.protectOriginals(ctx),2);assert.equal(checks,2);
  assert.deepEqual(flags(ctx),[false,false,true,true,false,false,true,true]);
});
test('a chat switch during coverage must not restore or save either the old chat or a new chat of the same name',async()=>{
  const a=fixture(),b=fixture();let current=a.ctx;
  const q=new SummaryQueue(()=>current,()=>a.cfg,()=>{});let saves=0;
  a.ctx.saveChat=b.ctx.saveChat=async()=>{saves++;};
  q.preparedCoverage=async()=>{current=b.ctx;return new Set();};
  assert.equal(await q.protectOriginals(a.ctx),0);assert.equal(saves,0);
  assert.ok(a.ctx.chat[1].is_system&&b.ctx.chat[1].is_system);
});
test('an optional background hide still declines to use an obsolete snapshot',async()=>{
  const {ctx,cfg}=fixture();for(const i of [0,1,2,3]){ctx.chat[i].is_system=false;delete ctx.chat[i].extra.story_memory_hidden;}
  const q=new SummaryQueue(()=>ctx,()=>cfg,()=>{});
  q.preparedCoverage=async()=>{const m=peekMemory(ctx);writeMemory(ctx,{...m,tasks:{...m.tasks}});return new Set([1,3]);};
  assert.equal(await q.hideCompleted(),0);
  assert.deepEqual(flags(ctx),[false,false,false,false,false,false,true,true]);
});

let hookInstance=0;
async function runHook(ctx,mode,fn,budget=65536){
  const keys=['window','document','storyMemoryGenerationInterceptor'];const saved=keys.map(k=>globalThis[k]);
  const writes=[],stops=[];
  globalThis.window={SillyTavern:{getContext:()=>ctx}};globalThis.document={readyState:'loading',addEventListener(){}};
  ctx.setExtensionPrompt=(_key,text)=>writes.push(text);
  try{await import('../index.js?isolation-test-'+(++hookInstance));await globalThis.storyMemoryGenerationInterceptor([],budget,now=>stops.push(now),mode);
    fn(writes,stops);
  }finally{keys.forEach((key,i)=>saved[i]===undefined?delete globalThis[key]:globalThis[key]=saved[i]);}
}
test('one true revision change during final tokenization rebuilds the prompt and preserves hidden coverage',async()=>{
  const {ctx}=fixture();let count=0;
  ctx.getTokenCountAsync=async v=>{if(!count++)writeMemory(ctx,addManual(peekMemory(ctx),'summaries','new-commit-while-counting'));return Math.ceil(v.length/4);};
  await runHook(ctx,'normal',(writes,stops)=>{
    assert.deepEqual(stops,[]);assert.equal(writes.length,1);assert.match(writes[0],/valid-archive/);
    assert.match(writes[0],/new-commit-while-counting/);assert.doesNotMatch(writes[0],/never-inject-this/);
  });
});
test('persistent changes after ST filtered originals still stop safely, without stale injection or raw synthesis',async()=>{
  const {ctx}=fixture();let i=0;ctx.getTokenCountAsync=async v=>{writeMemory(ctx,addManual(peekMemory(ctx),'summaries','live '+(++i)));return Math.ceil(v.length/4);};
  await runHook(ctx,'continue',(writes,stops)=>{assert.deepEqual(stops,[true]);assert.ok(writes.every(text=>text===''));assert.ok(i>=2);});
});
test('if the filtered turn actually lacks a full substitute, it is not sent silently',async()=>{
  const {ctx}=fixture();delete ctx.chatMetadata[META_KEY].leaves[1];
  await runHook(ctx,'regenerate',(writes,stops)=>{assert.deepEqual(stops,[true]);assert.ok(writes.every(text=>text===''));});
});

test('optional archive recall never displaces the only full summary for a host-filtered floor',async()=>{
  const {budgetFixture}=await import('./archive-budget-fixture.mjs');
  const {injectionTextWithinBudget,staleHiddenIndices}=await import('../core.js');
  const {recallHistory}=await import('../retrieval-local.js');
  const {chat,memory,cfg}=budgetFixture({related:false,long:false}),budget=2332;
  chat.at(-1).mes='海图编号04';cfg.retrieval.enabled=true;
  for(const i of [10,11]){chat[i].is_system=true;chat[i].extra={story_memory_hidden:true};}
  const ctx={chat,chatMetadata:{[META_KEY]:memory},extensionSettings:{[SETTINGS_KEY]:cfg},getCurrentChatId:()=>'recall-safety',
    getTokenCountAsync:async value=>Math.ceil(value.length/3)};
  const counter=async text=>({tokens:await ctx.getTokenCountAsync(text),estimated:false});
  const withHits={},withoutHits={};
  const hits=recallHistory(ctx,memory,chat.at(-1).mes,[],5,3);
  await injectionTextWithinBudget(memory,chat,cfg,[],hits,counter,withHits,'',budget);
  const expected=await injectionTextWithinBudget(memory,chat,cfg,[],[],counter,withoutHits,'',budget);
  assert.ok(staleHiddenIndices(memory,chat,withHits.coveredFloors,cfg).length>0,'the first selection really does omit a needed source');
  assert.deepEqual(staleHiddenIndices(memory,chat,withoutHits.coveredFloors,cfg),[]);
  await runHook(ctx,'normal',(writes,stops)=>{assert.deepEqual(stops,[]);assert.deepEqual(writes,[expected]);},budget);
});
