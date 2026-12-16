import test from 'node:test';
import assert from 'node:assert/strict';
import {floorSource,splitSource,summarizeFloor,summarizeChapter} from '../summary-workflow.js';
import {defaultSettings,freshMemory,commitLeaf,messageFingerprint,userFingerprint,hideReadyIndices} from '../core.js';
import {makeBody,requestChat,ApiFault} from '../api.js';

test('source splitting preserves every original character including long user inputs and surrogate pairs',()=>{
  const source='【用户】\n'+('第一件礼物。'.repeat(3200))+'😀'+('第二段变化。'.repeat(1700))+'【最后约定】';
  const parts=splitSource(source,4000);
  assert.ok(parts.length>2);
  assert.equal(parts.join(''),source);
  assert.ok(parts.every(part=>part.length<=4000));
  assert.equal(parts[0].startsWith('【用户】'),true);
  assert.equal(parts.at(-1).endsWith('【最后约定】'),true);
  assert.equal(parts.filter(part=>part.includes('😀')).length,1);
});

test('blank output cap does not override either provider or main API, while explicit override still works',async()=>{
  const base=defaultSettings().api;
  assert.equal(base.maxTokens,null);
  const custom={...base,mode:'custom',url:'https://example.invalid/v1',key:'synthetic-test-only',model:'synthetic'};
  const body=makeBody(custom,[{role:'user',content:'hello'}]);
  assert.equal(Object.hasOwn(body,'max_tokens'),false);
  assert.equal(makeBody({...custom,maxTokens:4096},[{role:'user',content:'hello'}]).max_tokens,4096);
  assert.throws(()=>makeBody({...custom,maxTokens:5},[{role:'user',content:'hello'}]),ApiFault);
  const calls=[],ctx={generateRaw:async payload=>{calls.push(payload);return '{"summary":"OK"}';}};
  await requestChat({...base,mode:'main'},[{role:'user',content:'hello'}],ctx);
  await requestChat({...base,mode:'main',maxTokens:5000},[{role:'user',content:'hello'}],ctx);
  assert.equal(Object.hasOwn(calls[0],'responseLength'),false);
  assert.equal(calls[1].responseLength,5000);
});

test('long floor summarizes each chunk and keeps its earliest item and latest character states',async()=>{
  const fullAi='起始：守门人送出铜钥匙。'+('城堡长廊与细雨。'.repeat(3600))+'结局：艾琳接过银盒。';
  const chat=[{is_user:true,mes:'玩家答应调查。'},{is_user:false,mes:fullAi,swipe_id:0}];
  const ctx={chat,getCurrentChatId:()=> 'multi-floor'};
  const settings=defaultSettings(),prompts=[];settings.api.mode='main';
  ctx.generateRaw=async ({prompt})=>{
    const text=prompt[1].content;prompts.push(text);
    if(prompt[0].content.includes('同一楼层按时间顺序提取')){
      return JSON.stringify({summary:'起始得到铜钥匙，最终艾琳接过银盒。'});
    }
    if(text.includes('原文 1/')){
      return JSON.stringify({summary:'守门人送出铜钥匙',items:[{op:'add',name:'铜钥匙',
        evidence:'守门人送出铜钥匙'}]});
    }
    if(text.includes('结局：艾琳接过银盒。')){
      return JSON.stringify({summary:'艾琳收到银盒',characters:[{op:'add',name:'艾琳',evidence:'艾琳接过银盒'}],
        items:[{op:'add',name:'银盒',evidence:'艾琳接过银盒'}]});
    }
    return JSON.stringify({summary:'走过长廊',scenes:[{op:'add',name:'城堡长廊',evidence:'城堡长廊与细雨'}]});
  };
  const outcome=await summarizeFloor(1,ctx,freshMemory(),settings);
  assert.ok(prompts.length>2,'several source requests plus a final merge');
  assert.ok(prompts[0].includes('起始：守门人送出铜钥匙。'));
  assert.ok(prompts.some(p=>p.includes('结局：艾琳接过银盒。')));
  assert.ok(outcome.sourceParts.length>1);
  assert.match(outcome.summary,/铜钥匙/);
  assert.deepEqual(outcome.delta.items.map(x=>x.name),['铜钥匙','银盒']);
  assert.ok(outcome.delta.characters.some(x=>x.name==='艾琳'));
  assert.ok(outcome.delta.scenes.some(x=>x.name==='城堡长廊'));
  const committed=commitLeaf(freshMemory(),1,messageFingerprint(chat[1]),outcome,userFingerprint(chat,1),true);
  assert.equal(committed.leaves[1].sourceComplete,true);
  assert.equal(committed.leaves[1].sourceParts.length,outcome.sourceParts.length);
  settings.summary.autoHide=true;settings.summary.keepRecent=0;settings.summary.delayFloors=0;
  assert.deepEqual(hideReadyIndices(committed,chat,settings),[0,1],
    'after full verified multi-request coverage, original messages can be hidden safely');
  const legacy=commitLeaf(freshMemory(),1,messageFingerprint(chat[1]),outcome,userFingerprint(chat,1));
  assert.deepEqual(hideReadyIndices(legacy,chat,settings),[],
    'legacy summaries lack proof of full coverage and must not hide oversized original text');
});

test('failure during a later source chunk does not expose incomplete floor records',async()=>{
  const chat=[{is_user:true,mes:'开始'},{is_user:false,mes:'开端。'+('长剧情内容。'.repeat(2600))+'结尾。'}];
  const ctx={chat,getCurrentChatId:()=> 'multi-failure'},settings=defaultSettings();
  let requests=0;
  ctx.generateRaw=async ()=>{
    requests++;
    if(requests===2)throw Error('synthetic remote interruption');
    return JSON.stringify({summary:'第一段完成',items:[{op:'add',name:'钥匙'}]});
  };
  const memory=freshMemory();
  await assert.rejects(()=>summarizeFloor(1,ctx,memory,settings),/主 API 生成失败/);
  assert.ok(requests>=2);
  assert.deepEqual(memory.leaves,{});
  assert.equal(memory.revision,0);
});

test('chapter summaries over the old size threshold are processed in ordered batches',async()=>{
  const rows=Array.from({length:9},(_,i)=>({summary:'第'+i+'幕：'+('事件发生。'.repeat(620))+'第'+i+'幕结尾。'}));
  const seen=[],ctx={generateRaw:async ({prompt})=>{
    seen.push(prompt[1].content);
    return '这是一份简洁的阶段摘要：第'+seen.length+'部分。';
  }};
  const text=await summarizeChapter(rows,defaultSettings(),'chapter',ctx);
  assert.match(text,/阶段摘要/);
  assert.ok(seen.length>2);
  assert.ok(seen.some(x=>x.includes('第0幕：')));
  assert.ok(seen.some(x=>x.includes('第8幕结尾。')));
  assert.ok(seen.at(-1).includes('第1部分')||seen.at(-1).includes('阶段摘要'));
});

test('chunking a single large chapter entry keeps its beginning and ending',async()=>{
  const source='开头设下约定。'+('详细历史。'.repeat(4200))+'最后约定被解除。';
  const seen=[],ctx={generateRaw:async ({prompt})=>{
    seen.push(prompt[1].content);
    return '这一段保留了主要剧情和因果。';
  }};
  const result=await summarizeChapter([{summary:source}],defaultSettings(),'overview',ctx);
  assert.ok(result);
  assert.ok(seen.some(s=>s.includes('开头设下约定。')));
  assert.ok(seen.some(s=>s.includes('最后约定被解除。')));
});

test('verified context-length rejection automatically splits the affected part again',async()=>{
  const oldFetch=globalThis.fetch;
  const settings=defaultSettings();
  settings.api={...settings.api,mode:'custom',url:'https://example.invalid/v1',
    model:'synthetic',key:'synthetic-test-only'};
  const ctx={chat:[{is_user:true,mes:'开始'},{is_user:false,mes:'开头。'+('记录册仍在。'.repeat(1900))+'终点。'}],
    getRequestHeaders:()=>({'Content-Type':'application/json'})};
  let tooLarge=0,succeeded=0;
  globalThis.fetch=async (_url,{body})=>{
    const request=JSON.parse(body);
    const content=request.messages[1].content;
    if(content.length>6000){tooLarge++;return {ok:false,status:413};}
    succeeded++;
    return {ok:true,json:async()=>({choices:[{message:{content:JSON.stringify({
      summary:'根据分段确认的剧情',items:[{op:'add',name:'记录册',evidence:'记录册仍在'}]
    })}}]})};
  };
  try{
    const result=await summarizeFloor(1,ctx,freshMemory(),settings);
    assert.ok(tooLarge>0);
    assert.ok(succeeded>1);
    assert.ok(result.sourceParts.length>1);
    assert.equal(result.delta.items.length,result.sourceParts.length);
  }finally{globalThis.fetch=oldFetch;}
});

test('oversized chapter output is compressed again instead of silently losing its tail',async()=>{
  let calls=0;
  const ctx={generateRaw:async()=>{calls++;return calls===1
    ?'历史剧情：'+('重大线索与约定。'.repeat(2400))+'最终兑现。'
    :'历史剧情从起因到兑现均已核对。';}};
  const output=await summarizeChapter([{summary:'起因与过程'}],defaultSettings(),'chapter',ctx);
  assert.equal(output,'历史剧情从起因到兑现均已核对。');
  assert.equal(calls,2,'an oversized model result needs a second compression');
});
test('uncompressible oversized chapter output is rejected rather than truncated',async()=>{
  const ctx={generateRaw:async()=>('冗长重复。'.repeat(2800))};
  await assert.rejects(()=>summarizeChapter([{summary:'短源'}],defaultSettings(),'chapter',ctx),e=>
    e instanceof ApiFault&&e.code==='chapter_no_progress');
});
test('completed source chunks can resume safely without persisting partial leaf state',async()=>{
  const chat=[{is_user:true,mes:'开始调查'},{is_user:false,mes:'开场。'+('长篇剧情。'.repeat(4600))+'完整收束。'}];
  const ctx={chat,getCurrentChatId:()=> 'checkpoint-fixture'},settings=defaultSettings();
  let calls=0,failed=false,checkpoint;
  ctx.generateRaw=async({prompt})=>{
    if(prompt[0].content.includes('同一楼层按时间顺序提取'))
      return JSON.stringify({summary:'所有片段均按序归纳。'});
    calls++;
    if(calls===2&&!failed){failed=true;throw Object.assign(Error('503'),{status:503});}
    return JSON.stringify({summary:'局部关键事件 '+calls});
  };
  const memory=freshMemory();
  await assert.rejects(()=>summarizeFloor(1,ctx,memory,settings,null,{
    onCheckpoint:async progress=>{checkpoint=progress;}
  }),e=>e instanceof ApiFault&&e.status===503);
  assert.ok(checkpoint);
  assert.equal(checkpoint.results.length,1);
  assert.deepEqual(memory.leaves,{},'checkpoint is not an accepted L0 leaf');
  const before=calls;
  settings.api.timeoutSeconds=600;
  const expectedNewChunks=checkpoint.lengths.length-checkpoint.results.length;
  const full=await summarizeFloor(1,ctx,memory,settings,null,{
    resume:checkpoint,onCheckpoint:async progress=>{checkpoint=progress;}
  });
  assert.ok(full.summary);
  assert.equal(calls-before,expectedNewChunks,'changing the wait must not rerun completed chunks');
  assert.ok(checkpoint.results.length>=2);
  const oldCount=calls;
  await summarizeFloor(1,ctx,memory,{...settings,api:{...settings.api,model:'changed-model'}},
    null,{resume:checkpoint});
  assert.ok(calls>oldCount,'changing model invalidates the checkpoint');
});

test('checkpoint keeps completed parts after a later floor but invalidates when actual prior prompt changes',async()=>{
  const long='开场。'+('长篇剧情。'.repeat(4600))+'收尾。';
  const chat=['先前的剧情。',long,'之后的剧情。'].map(mes=>({mes,is_user:false}));
  const sourceCalls=[];
  const settings=defaultSettings(),ctx={chat};
  let rejectSecond=true,checkpoint;
  ctx.generateRaw=async({prompt})=>{
    if(prompt[0].content.includes('同一楼层按时间顺序提取'))return '{"summary":"合并结果"}';
    const part=Number(prompt[1].content.match(/本楼层原文 (\d+)\//)?.[1]);
    sourceCalls.push(part);
    if(part===2&&rejectSecond)throw Object.assign(Error('503'),{status:503});
    return '{"summary":"片段结果"}';
  };
  const memory=freshMemory();
  await assert.rejects(summarizeFloor(1,ctx,memory,settings,null,{onCheckpoint:part=>{checkpoint=part;}}),
    e=>e instanceof ApiFault&&e.status===503);
  assert.deepEqual(sourceCalls,[1,2]);
  const leaf=(index,summary,snapshot)=>commitLeaf(snapshot,index,messageFingerprint(chat[index]),{summary},userFingerprint(chat,index));
  const later=leaf(2,'后续已完成的摘要',memory);
  rejectSecond=false;
  sourceCalls.length=0;
  await summarizeFloor(1,ctx,later,settings,null,{resume:checkpoint});
  assert.equal(sourceCalls[0],2,'later floor did not change the prefix');
  sourceCalls.length=0;
  await summarizeFloor(1,ctx,leaf(0,'改过的早期线索',later),settings,null,{resume:checkpoint});
  assert.equal(sourceCalls[0],1,'updated prior prompt must not reuse stale parts');
});

test('all chapter levels shrink only explicit provider capacity failures and merge in order',async()=>{
  const settings=defaultSettings(),calls=[];
  const entries=[{time:'第1天',summary:'最早出发。'+('经过长廊。'.repeat(1000))+'最后交还。'}];
  const ctx={generateRaw:async({prompt})=>{
    const input=prompt[1].content;calls.push(input);
    if(input.length>3100)throw {error:{code:'context_length_exceeded'}};
    if(input.includes('最早出发'))return '开头状态';
    if(input.includes('最后交还'))return '旧约已取消';
    if(input.includes('开头状态')&&input.includes('旧约已取消')){
      assert.ok(input.indexOf('开头状态')<input.indexOf('旧约已取消'));
      return '从出发到旧约取消';
    }
    return '沿途事件';
  }};
  for(const level of ['chapter','resummary2','overview']){
    calls.length=0;
    assert.equal(await summarizeChapter(entries,settings,level,ctx),'从出发到旧约取消');
    assert.ok(calls.length>3&&calls.length<20);
    assert.equal(calls.slice(1).filter(x=>x.length<=3100&&x.includes('第1天')).length,1);
  }
});

test('chapter shrink stays bounded and never repeats an unrelated provider rejection',async()=>{
  let tries=0;
  const cfg=defaultSettings(),rows=[{summary:'保持所有原文片段。'.repeat(960)}];
  const ctx={generateRaw:async()=>{tries++;throw {status:413};}};
  await assert.rejects(()=>summarizeChapter(rows,cfg,'chapter',ctx),e=>e.code==='chapter_capacity_limit');
  assert.ok(tries>1&&tries<=25);
  tries=0;ctx.generateRaw=async()=>{tries++;throw {status:401};};
  await assert.rejects(()=>summarizeChapter(rows,cfg,'chapter',ctx),e=>e.code==='upstream_http_401');
  assert.equal(tries,1);
});

test('an explicit custom 400 capacity code shrinks batches, but a generic 400 never does',async()=>{
  const prev=globalThis.fetch,cfg=defaultSettings();
  cfg.api={...cfg.api,mode:'custom',url:'https://provider.invalid/v1',model:'fixture',key:'synthetic'};
  const ctx={getRequestHeaders:()=>({})},rows=[{summary:'最初。'+('经过很长的走廊。'.repeat(620))+'最后。'}];
  let calls=0,unknown=false;
  globalThis.fetch=async(_url,{body})=>{
    calls++;
    const input=JSON.parse(body).messages[1].content;
    if(input.length>4000)return {ok:false,status:400,json:async()=>({error:{code:unknown?'invalid_request_error':'context_window_exceeded'}})};
    return {ok:true,json:async()=>({choices:[{message:{content:input.includes('片段')?'整合后的成品':'片段结果'}}]})};
  };
  try{
    assert.equal(await summarizeChapter(rows,cfg,'chapter',ctx),'整合后的成品');
    assert.ok(calls>3);
    calls=0;unknown=true;
    await assert.rejects(()=>summarizeChapter(rows,cfg,'chapter',ctx),e=>e.code==='upstream_http_400');
    assert.equal(calls,1);
  }finally{globalThis.fetch=prev;}
});
