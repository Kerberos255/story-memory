import test from 'node:test';
import assert from 'node:assert/strict';
import {defaultSettings,freshMemory,commitLeaf,normalizeDelta,messageFingerprint,userFingerprint,injectionText,
  injectionTextWithinBudget,hideReadyIndices,META_KEY,SETTINGS_KEY} from '../core.js';

const f=i=>'floor:'+i;
const chapter=(id,level,children,summary=id)=>({id,level,children,summary,time:'2099/01/01',updatedAt:0});
const date=t=>'2025/07/26 '+t;
function fixture(times){
  const chat=times.map((_,i)=>({is_user:false,mes:'测试原文 '+i,swipe_id:0}));
  let memory=freshMemory();
  times.forEach((time,i)=>{memory=commitLeaf(memory,i,messageFingerprint(chat[i]),
    normalizeDelta({summary:'逐楼'+i,time}),userFingerprint(chat,i),true);});
  const cfg=defaultSettings();cfg.summary.keepRecent=0;cfg.summary.delayFloors=0;cfg.retrieval.enabled=false;
  return {chat,memory,cfg};
}
const render=({memory,chat,cfg},usage=null,limit=null)=>injectionText(memory,chat,cfg,[],[],usage,limit);
const label=times=>{
  const s=fixture(times);
  s.memory.chapters=[chapter('old',1,times.map((_,i)=>f(i)).reverse(),'章节正文含 2088/01/01 · 00:00')];
  return render(s).split('\n').find(line=>line.startsWith('[L'))?.split('] ')[0]+']';
};
test('generation interceptor sends the mixed-age selections as one floor-ordered timeline, through L4',async()=>{
  const s=fixture([date('17:02'),date('19:40'),'2020/01/01 05:00','2025/12/30 09:00',
    '2026/01/01 07:00','','2025/01/01 00:05','2025/03/01 12:45','深夜',date('20:00'),'','','']);
  const m=s.memory;
  // Newest floors were compressed first; children of a chapter may also arrive in reverse.
  m.chapters=[
    chapter('n1',1,[f(11),f(9)]),chapter('n2',2,['n1']),chapter('n3',3,['n2']),chapter('n4',4,['n3'],'钟响'),
    chapter('q1',1,[f(7),f(6)]),chapter('q2',2,['q1']),chapter('q3',3,['q2'],'天亮'),
    chapter('b2',1,[f(4)]),chapter('b1',1,[f(3)]),chapter('b',2,['b2','b1'],'跨年'),
    chapter('rebuilt',1,[f(1),f(0)],'相遇')
  ];
  // Our hidden source is still valid. A gap inside #9–#11 is not a source of that chapter.
  s.chat[7].is_system=true;s.chat[7].extra={story_memory_hidden:true};
  const prompt=[],ctx={chat:s.chat,chatMetadata:{[META_KEY]:m},extensionSettings:{[SETTINGS_KEY]:s.cfg},
    getCurrentChatId:()=> 'chronology-fixture',getTokenCountAsync:async text=>text.length,
    setExtensionPrompt:(...args)=>prompt.push(args)};
  const documentBefore=globalThis.document,windowBefore=globalThis.window;
  globalThis.document={readyState:'loading',addEventListener:()=>{}};
  globalThis.window={SillyTavern:{getContext:()=>ctx}};
  const before=JSON.stringify(m);
  try{
    await import('../index.js');
    await globalThis.storyMemoryGenerationInterceptor([],32768,()=>assert.fail('valid archive aborted generation'));
    assert.equal(prompt.length,1);assert.equal(prompt[0][0],'story_memory_injection_v1');
    const serialized=prompt[0][1];
    assert.deepEqual(serialized.split('【剧情摘要】\n')[1].split('\n'),[
      '[L1｜#0–#1｜2025/07/26 · 17:02–19:40] 相遇','[2020/01/01 · 05:00] 逐楼2',
      '[L2｜#3–#4｜2025/12/30 · 09:00 → 2026/01/01 · 07:00] 跨年','逐楼5',
      '[L3｜#6–#7｜2025/01/01 · 00:05 → 03/01 · 12:45] 天亮','[深夜] 逐楼8',
      '[L4｜#9–#11｜起于 2025/07/26 · 20:00] 钟响','逐楼10','逐楼12'
    ]);
    assert.equal(serialized.split('【剧情摘要】').length,2);
    assert.doesNotMatch(serialized,/2099|【分层剧情记忆】/);
    assert.deepEqual(prompt[0].slice(2),[1,10000,false,0,null]);
    assert.equal(JSON.stringify(m),before);
  }finally{globalThis.document=documentBefore;globalThis.window=windowBefore;}
});

test('time tags use only true endpoints; vague text or a missing edge cannot borrow the nearest interior time',()=>{
  assert.equal(label(['昨夜',date('04:00'),'明天']),'[L1｜#0–#2]');
  assert.equal(label(['',date('00:05'),date('06:30')]),'[L1｜#0–#2｜截至 2025/07/26 · 06:30]');
  assert.equal(label(['2025/02/30 · 10:00']),'[L1｜#0]');
  assert.equal(label(['2025/07/26 · 25:30']),'[L1｜#0]');
  assert.equal(label(['11:40','12:00']),'[L1｜#0–#1]');
  assert.equal(label(['2024-02-29T04:13']),'[L1｜#0｜2024/02/29 · 04:13]');
  assert.equal(label([date('17:02–17:04'),date('17:08–17:15')]),'[L1｜#0–#1｜2025/07/26 · 17:02–17:15]');
  assert.equal(label([date('17:02'),date('17:02')]),'[L1｜#0–#1｜2025/07/26 · 17:02]');
  assert.equal(label(['2025/07/26',date('13:00')]),'[L1｜#0–#1｜2025/07/26]');
  assert.equal(label(['2025/07/26','2025/07/29']),'[L1｜#0–#1｜2025/07/26 → 07/29]');
});
test('reversals at an endpoint, within an interval or at an interior source suppress the entire time label',()=>{
  assert.equal(label([date('21:00'),date('17:00')]),'[L1｜#0–#1]');
  assert.equal(label([date('23:00–01:00')]),'[L1｜#0]');
  assert.equal(label([date('12:00'),'2024/10/01',date('15:00')]),'[L1｜#0–#2]');
  assert.equal(label([date('12:00'),'2025/07/26',date('10:00'),date('15:00')]),'[L1｜#0–#3]');
  assert.equal(label(['',date('13:00'),date('11:00')]),'[L1｜#0–#2]');
});
test('legacy chapters with no time or level tag the real leaves; unrelated, rerolled or externally hidden sources cannot supply evidence',()=>{
  const s=fixture([date('17:00'),date('23:00'),date('18:00'),'']);
  s.memory.chapters=[chapter('left',undefined,[f(2),f(0)]),chapter('right',undefined,['left'],'合章')];
  assert.match(render(s),/\[L2｜#0–#2｜2025\/07\/26 · 17:00–18:00\] 合章/);
  s.chat[0].is_system=true;
  assert.doesNotMatch(render(s),/合章|逐楼0/);assert.match(render(s),/逐楼2/);
  s.chat[0].is_system=false;s.chat[2].swipe_id=1;
  assert.doesNotMatch(render(s),/合章|逐楼2/);assert.match(render(s),/逐楼0/);
});
test('newest 12 chapter roots are chosen by source floor before the count limit; newest 22 uncovered L0s are retained',()=>{
  const s=fixture(Array(40).fill(''));
  s.memory.chapters=Array.from({length:15},(_,i)=>chapter('c'+(14-i),1,[f(14-i)],'合章'+(14-i)));
  const stats={},lines=render(s,stats).split('\n');
  assert.equal(lines.filter(x=>x.startsWith('[L')).length,12);
  assert.ok(lines.includes('[L1｜#3] 合章3'));assert.ok(lines.includes('[L1｜#14] 合章14'));
  assert.ok(!lines.includes('[L1｜#2] 合章2'));assert.ok(!lines.includes('逐楼17'));assert.ok(lines.includes('逐楼18'));
  assert.equal(stats.coveredFloors.size,34);assert.ok(!stats.coveredFloors.has(15));
});
test('shared header is counted once, selection remains L0-first, tight budgets keep whole rows and exact descendant coverage',async()=>{
  const s=fixture(['','','','','']);
  s.memory.chapters=[chapter('new',1,[f(4)],'较新章'),chapter('old',1,[f(0),f(2)],'旧章')];
  const stats={},full=render(s,stats);
  assert.equal(render(s,null,full.length),full);
  assert.deepEqual(stats.sections.map(x=>[x.title,x.selected]),[['【剧情摘要】',2],['【分层剧情记忆】',2]]);
  assert.equal(stats.sections.reduce((n,x)=>n+x.chars,0),Array.from(full.slice(full.indexOf('【剧情摘要】'))).length);
  const tight=full.replace('[L1｜#0–#2] 旧章\n',''),usage={};
  assert.equal(render(s,usage,tight.length),tight);
  assert.deepEqual([...usage.coveredFloors].sort((a,b)=>a-b),[1,3,4]);
  assert.deepEqual(hideReadyIndices(s.memory,s.chat,s.cfg,usage.coveredFloors),[1,3,4]);
  const leafOnly=tight.replace('\n[L1｜#4] 较新章','');
  assert.equal(render(s,{},leafOnly.length),leafOnly);
  // A host tokenizer sees the final, merged text and cannot silently pass an oversized archive.
  const measured={},limit=tight.length;
  const prompt=await injectionTextWithinBudget(s.memory,s.chat,s.cfg,[],[],async t=>({tokens:t.length,estimated:false}),measured,'',limit*4);
  assert.ok(prompt.length<=limit);assert.equal(measured.usedTokens,prompt.length);
});
test('dedup ignores the new metadata: a selected leaf/another newer chapter with the same text wins, not its unselected siblings',()=>{
  const s=fixture(['','','','','']);s.memory.leaves[4].summary='重合文本';
  s.memory.chapters=[chapter('same',1,[f(0)],'重合文本'),chapter('newer',1,[f(3)],'同章'),
    chapter('older',1,[f(1)],'同章')];
  const usage={},payload=render(s,usage);
  assert.equal(payload.split('重合文本').length,2);assert.equal(payload.split('同章').length,2);
  assert.deepEqual([...usage.coveredFloors].sort((a,b)=>a-b),[2,3,4]);
});

test('a sparse chapter is not evidence for an unselected interior floor',()=>{
  const s=fixture([date('12:00'),date('18:00'),date('13:00')]);
  s.memory.leaves[1].summary='xx'.repeat(1000);
  s.memory.chapters=[chapter('split',1,[f(0),f(2)],'两条线索')];
  const usage={},text=render(s,usage,160);
  assert.match(text,/12:00–13:00/);
  assert.deepEqual([...usage.coveredFloors].sort((a,b)=>a-b),[0,2]);
  assert.deepEqual(hideReadyIndices(s.memory,s.chat,s.cfg,usage.coveredFloors),[0,2]);
});

test('reused leaf objects cannot retain a stale parsed timestamp across edits',()=>{
  const s=fixture([date('12:00'),date('13:00')]);s.memory.chapters=[chapter('tag',1,[f(0),f(1)])];
  assert.match(render(s),/12:00–13:00/);s.memory.leaves[0].time=date('14:00');
  assert.match(render(s),/\[L1｜#0–#1\] tag/);
  s.memory.leaves[1].time=date('15:00');assert.match(render(s),/14:00–15:00/);
});
