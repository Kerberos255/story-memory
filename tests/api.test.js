import test from 'node:test';
import assert from 'node:assert/strict';
import {normalizeHeaders,normalizeChannelUrl,makeBody,parseL0Response,ApiFault,buildSummaryMessages} from '../api.js';
import {defaultSettings,freshMemory,summaryTimeoutSeconds,normalizeDelta,commitLeaf,deriveState,messageFingerprint} from '../core.js';
test('custom headers and body parameters pass through ST Custom route',()=>{
 const api={...defaultSettings().api,mode:'custom',url:'https://example.invalid/v1',key:'synthetic-test-only',model:'sample',
   exclude:['temperature','chat_completion_source','messages'],
   headers:{'X-Project':'private-test','Connection':'drop-me'},include:{reasoning_effort:'low'}};
 const body=makeBody(api,[{role:'user',content:'hello'}]);
 assert.equal(body.chat_completion_source,'custom');
 assert.equal(body.custom_url,'https://example.invalid/v1');
 assert.equal(body.temperature,0);
 assert.equal(Object.hasOwn(body,'max_tokens'),false,'blank output limit uses provider defaults');
 assert.match(body.custom_exclude_body,/^- temperature/m);
 assert.match(body.custom_exclude_body,/^- messages/m);
 assert.equal(body.tool_choice,'none');
 assert.equal(body.messages.length,1);
 assert.equal(JSON.parse(body.custom_include_headers)['X-Project'],'private-test');
 assert.equal(JSON.parse(body.custom_include_headers).Authorization,'Bearer synthetic-test-only');
 assert.equal(JSON.parse(body.custom_include_headers).Connection,undefined);
 assert.equal(JSON.parse(body.custom_include_body).reasoning_effort,'low');
});
test('invalid headers and URL credentials are rejected',()=>{
 assert.deepEqual(normalizeHeaders({'Bad\r\nHeader':'x','Authorization':'Bearer demo','Cookie':'hi','x-example-session':'manual-session'}),{'x-example-session':'manual-session'});
 assert.throws(()=>normalizeChannelUrl('https://person:pass@some.invalid/v1'),ApiFault);
 assert.throws(()=>normalizeChannelUrl('javascript:alert(1)'),ApiFault);
});
test('production L0 parser accepts wrapped JSON and rejects missing JSON',()=>{
 const fenced=String.fromCharCode(96).repeat(3);
 assert.deepEqual(parseL0Response('<thinking>checked</thinking>\n'+fenced+'json\n{"summary":"抵达小镇"}\n'+fenced,defaultSettings()).summary,'抵达小镇');
 assert.throws(()=>parseL0Response('no json',defaultSettings()),ApiFault);
});
test('summary payload is small, tool-free, independent from RP preset',()=>{
 const c=[{is_user:true,mes:'打开门'},{is_user:false,mes:'打开门后发现地图'}];
 const msgs=buildSummaryMessages(1,c,freshMemory(),defaultSettings());
 assert.deepEqual(msgs.map(x=>x.role),['system','user']);
 assert.ok(msgs[0].content.includes('JSON'));
 assert.ok(msgs[1].content.includes('地图'));
 assert.ok(!msgs[0].content.includes('NVWA'));
});

import {parseExtraBody,parseExcluded,parseHeaderLines,requestChat,DEFAULT_SUMMARY_PROMPT,DEFAULT_CHAPTER_PROMPT,DEFAULT_OVERVIEW_PROMPT,effectiveSummaryPrompt,buildChapterMessages} from '../api.js';
test('default extraction prompts defend evidence and NPC knowledge; chapter input is never clipped',()=>{
 const cfg=defaultSettings();
 assert.match(DEFAULT_SUMMARY_PROMPT,/knowledge/);
 assert.match(DEFAULT_SUMMARY_PROMPT,/原文证据/);
 assert.match(DEFAULT_SUMMARY_PROMPT,/未听见/);
 assert.match(DEFAULT_CHAPTER_PROMPT,/全部输入|所有输入/);
 assert.throws(()=>buildChapterMessages([{summary:'序章'},{summary:'后半段'.repeat(9000)}],cfg,'chapter'),/安全上限/);
});
test('character and item descriptions are requested when grounded and persist without forced backfill',()=>{
 const cfg=defaultSettings(),mes='沈青是往返北境的邮差。她提着一只帆布包推开了门。';
 const chat=[{is_user:false,mes,swipe_id:0},{is_user:false,mes:'沈青走到站台。',swipe_id:0}];
 const [system,user]=buildSummaryMessages(0,chat,freshMemory(),cfg);
 assert.match(system.content,/本轮原文依据才用一句话填写 description/);
 assert.match(system.content,/简介未变化或无依据则省略/);
 assert.match(system.content,/有辨识度的外观、用途或组成时，在 description/);
 assert.ok(user.content.includes(mes));
 const d=normalizeDelta({summary:'沈青推门',characters:[{name:'沈青',op:'add',description:'往返北境的邮差。',
   evidence:'沈青是往返北境的邮差。'}],items:[{name:'包',op:'add',description:'帆布包。',evidence:'提着一只帆布包'}]},mes);
 let mem=commitLeaf(freshMemory(),0,messageFingerprint(chat[0]),d);
 mem=commitLeaf(mem,1,messageFingerprint(chat[1]),normalizeDelta({summary:'走到站台',characters:[
   {name:'沈青',op:'update',location:'站台',evidence:'沈青走到站台。'}],items:[{name:'包',op:'update',location:'站台',evidence:'沈青走到站台。'}]},chat[1].mes));
 assert.equal(deriveState(mem,chat).characters[0].description,'往返北境的邮差。');
 assert.equal(deriveState(mem,chat).items[0].description,'帆布包。');
 assert.match(system.content,/本轮明确补全重要资料时 update/);
 assert.match(system.content,/遗失或被盗记状态，不移除档案/);
 assert.match(system.content,/明确不再持有才清除旧 owner/);
 assert.match(system.content,/回忆、梦境、转述的时空仅入摘要/);
 assert.match(system.content,/characters:[^；]+；description、location、status/);
 assert.match(system.content,/items:[^；]+；owner、location、quantity、status、description/);
 assert.match(system.content,/plans:[^\n]+status、description、time、location/);
 assert.match(system.content,/只填该证据支持的新值/);
});

test('long-turn split evidence does not imply all fields were semantically verified',()=>{
 const first='沈青从桌上接过信筒。',last='抵达石桥时，信筒封盖已磕瘪。';
 const story=first+'她沿河走了许久。'+last;
 const reply={summary:'转交后封盖损坏',items:[{name:'信筒',op:'update',owner:'沈青',status:'封盖磕瘪',evidence:last}]};
 const parsed=normalizeDelta(reply,story);
 assert.equal(parsed.delta.items[0].owner,'沈青','normalization checks the quote, not field-level entailment');
 reply.items[0].owner='未在原文出现的人';
 assert.equal(normalizeDelta(reply,story).delta.items[0].owner,'未在原文出现的人','prompt-only changes cannot guarantee semantic evidence');
 reply.items[0].evidence=first+last;
 assert.equal(normalizeDelta(reply,story).delta.items.length,0,'non-contiguous quotes do not become evidence');
});

test('additional request parameters accept concise ST-style lines and JSON',()=>{
 const params=parseExtraBody('prefix: true\nreasoning_effort: low\nmax_tokens: 8192');
 assert.deepEqual(params,{prefix:true,reasoning_effort:'low',max_tokens:8192});
 assert.deepEqual(parseExtraBody('{"prefix":false}'),{prefix:false});
 assert.deepEqual(parseExcluded('- frequency_penalty\n- presence_penalty\ntop_p'),['frequency_penalty','presence_penalty','top_p']);
 assert.deepEqual(parseHeaderLines('x-example-session: demo\nX-Source: manual'),
   {'x-example-session':'demo','X-Source':'manual'});
 assert.throws(()=>parseHeaderLines('Authorization: Bearer synthetic'),/不允许/);
 assert.throws(()=>parseHeaderLines('x-demo: abc\nX-DEMO: def'),/重复/);
});
test('follow main API uses ST generateRaw without calling custom endpoint',async()=>{
 const cfg=defaultSettings().api;cfg.mode='main';cfg.url='';cfg.model='';
 let options;
 const ctx={generateRaw:async arg=>{options=arg;return '{"summary":"发现遗失的灯"}';}};
 const text=await requestChat(cfg,[{role:'system',content:'提取摘要'},{role:'user',content:'故事片段'}],ctx);
 assert.match(text,/发现遗失的灯/);
 assert.deepEqual(options.prompt.map(m=>m.role),['system','user']);
 assert.equal(Object.hasOwn(options,'responseLength'),false,'following main API keeps its response setting');
});
test('default prompt contents and custom full replacement are exactly effective',()=>{
 const settings=defaultSettings();
 assert.equal(effectiveSummaryPrompt(settings),DEFAULT_SUMMARY_PROMPT);
 assert.match(DEFAULT_SUMMARY_PROMPT,/items/);
 assert.match(DEFAULT_SUMMARY_PROMPT,/scenes/);
 assert.match(DEFAULT_SUMMARY_PROMPT,/characters/);
 assert.match(DEFAULT_SUMMARY_PROMPT,/plans/);
 assert.match(DEFAULT_CHAPTER_PROMPT,/章节/);
 assert.match(DEFAULT_OVERVIEW_PROMPT,/长期/);
 settings.prompts.summaryFull='只返回 JSON 对象。';
 assert.equal(effectiveSummaryPrompt(settings),'只返回 JSON 对象。');
 assert.equal(buildChapterMessages([{summary:'月夜的约定'}],settings,'overview')[0].content,DEFAULT_OVERVIEW_PROMPT);
 settings.prompts.overview='长期总结自定义';
 assert.equal(buildChapterMessages([{summary:'月夜的约定'}],settings,'overview')[0].content,'长期总结自定义');
});

import {listSummaryModels} from '../api.js';
test('model refresh uses only standalone key and leaves main API untouched',async()=>{
 const oldFetch=globalThis.fetch;
 let request;
 globalThis.fetch=async(url,options)=>{
   request={url,body:JSON.parse(options.body)};
   return {ok:true,json:async()=>({data:[{id:'model-b'},{id:'model-a'},{id:'model-a'}]})};
 };
 try{
   const ctx={getRequestHeaders:()=>({'Content-Type':'application/json'})};
   const models=await listSummaryModels(ctx,{
     url:'https://summary.example.invalid/v1',
     key:'synthetic-summary-key',
     headers:{'x-example-session':'custom-session'}
   });
   assert.deepEqual(models,['model-a','model-b']);
   assert.equal(request.url,'/api/backends/chat-completions/status');
   assert.equal(request.body.chat_completion_source,'custom');
   assert.equal(request.body.custom_url,'https://summary.example.invalid/v1');
   assert.equal(request.body.secret_id,undefined);
   const h=JSON.parse(request.body.custom_include_headers);
   assert.equal(h.Authorization,'Bearer synthetic-summary-key');
   assert.equal(h['x-example-session'],'custom-session');
 }finally{globalThis.fetch=oldFetch;}
});
test('standalone channel refuses missing keys, and defaults to main API',()=>{
 const settings=defaultSettings();
 assert.equal(settings.api.mode,'main');
 assert.equal(settings.api.key,'');
 assert.throws(()=>makeBody({...settings.api,mode:'custom',url:'https://summary.example.invalid/v1',model:'model-a'},
   [{role:'user',content:'test'}]),/密钥/);
});

test('max tokens is configurable up to 65536, temperature 0 remains explicit',()=>{
 const api={...defaultSettings().api,mode:'custom',url:'https://example.invalid/v1',key:'synthetic-test-only',model:'sample',maxTokens:65536,temperature:0};
 const body=makeBody(api,[{role:'user',content:'test'}]);
 assert.equal(body.max_tokens,65536);
 assert.equal(body.temperature,0);
});

test('summary request provides bounded prior entity IDs without leaking later story state',async()=>{
 const {commitLeaf,normalizeDelta,messageFingerprint}=await import('../core.js');
 const chat=[
  {is_user:false,mes:'拾取一把银钥匙'},
  {is_user:false,mes:'钥匙移交给同伴'},
  {is_user:false,mes:'后续才遇见一位新人物'}
 ];
 let mem=commitLeaf(freshMemory(),0,messageFingerprint(chat[0]),normalizeDelta({
   summary:'获得道具',items:[{op:'add',name:'银钥匙',owner:'守卫'}],
   scenes:[{op:'add',name:'东侧走廊'}],
   characters:[{op:'add',name:'旅人'}]
 }));
 mem=commitLeaf(mem,2,messageFingerprint(chat[2]),normalizeDelta({
   summary:'后来才出现的人物',characters:[{op:'add',name:'后来才出现的访客'}]
 }));
 const req=buildSummaryMessages(1,chat,mem,defaultSettings());
 assert.equal(req.length,2);
 assert.ok(req[1].content.includes('已登记物品'));
 assert.ok(req[1].content.includes('银钥匙'));
 assert.match(req[1].content,/items:0:[a-f0-9]{8}/);
 assert.ok(req[1].content.includes('东侧走廊'));
 assert.ok(req[1].content.includes('旅人'));
 assert.ok(!req[1].content.includes('后来才出现的访客'));
 assert.ok(req[0].content.includes('稳定身份'));
});

test('legacy source cap is ignored and the summary builder preserves complete input',()=>{
  const cfg=defaultSettings();
  assert.equal(cfg.summary.maxInputChars,undefined);
  const start='前文关键事实：铜钥匙已被交付。';
  const last='最后确认：角色抵达石塔。';
  const exact=start+'中间剧情'.repeat(20000);
  const allowed=exact.slice(0,65535-last.length)+last;
  assert.equal(allowed.length,65535);
  const chat=[{is_user:true,mes:'现在继续。'},{is_user:false,mes:allowed}];
  const ok=buildSummaryMessages(1,chat,freshMemory(),cfg);
  assert.ok(ok[1].content.includes(start));
  assert.ok(ok[1].content.includes(last));
  chat[1].mes=allowed+'又一个字符';
  assert.ok(buildSummaryMessages(1,chat,freshMemory(),cfg)[1].content.includes('又一个字符'));
  cfg.summary.maxInputChars=2000;
  assert.ok(buildSummaryMessages(1,chat,freshMemory(),cfg)[1].content.includes('又一个字符'));
});

test('Think dropdown effort is opt-in, supports Auto through Max without overriding other custom fields',()=>{
  const base={...defaultSettings().api,mode:'custom',url:'https://example.invalid/v1',
    model:'synthetic-reasoning-model',key:'synthetic-test-only',include:{prefix:true}};
  assert.equal(base.thinkLevel,'auto');
  const prompt=[{role:'user',content:'故事摘要'}];
  const plain=makeBody(base,prompt);
  assert.equal(Object.hasOwn(JSON.parse(plain.custom_include_body),'reasoning_effort'),false);
  for(const level of ['low','medium','high','max']){
    const custom=makeBody({...base,thinkLevel:level},prompt);
    const included=JSON.parse(custom.custom_include_body);
    assert.equal(included.reasoning_effort,level);
    assert.equal(included.prefix,true);
    assert.equal(Object.hasOwn(custom,'reasoning_effort'),false,
      'Custom route forwards extra effort through included request body');
  }
  assert.deepEqual(base.include,{prefix:true},'request assembly does not mutate saved settings');
  assert.throws(()=>makeBody({...base,thinkLevel:'xhigh'},prompt),/思考等级无效/);
});

test('Think effort follows SillyTavern main settings and explicit dropdown wins over advanced custom extras',async()=>{
  const messages=[{role:'user',content:'整理这段剧情'}],captures=[];
  const main={...defaultSettings().api,mode:'main',thinkLevel:'max'};
  await requestChat(main,messages,{generateRaw:async opts=>{
    captures.push(opts);return '{"summary":"已整理"}';
  }});
  assert.equal(Object.hasOwn(captures[0],'reasoning_effort'),false);
  assert.equal(Object.hasOwn(captures[0],'thinkingLevel'),false);
  const custom={...defaultSettings().api,mode:'custom',url:'https://example.invalid/v1',
    model:'synthetic',key:'synthetic-test-only',
    include:{reasoning_effort:'low',prefix:true},thinkLevel:'high'};
  const body=makeBody(custom,messages);
  assert.equal(JSON.parse(body.custom_include_body).reasoning_effort,'high');
  assert.equal(custom.include.reasoning_effort,'low','advanced settings stay unchanged until saved');
});

test('main API recognizes structured transient faults without retrying permanent failures',async()=>{
  const {requestChat}=await import('../api.js');
  const channel={...defaultSettings().api,mode:'main'};
  const requests=[{error:Object.assign(Error('capacity'),{status:429}),code:'upstream_http_429',status:429},
    {error:Object.assign(Error('server'),{response:{status:503}}),code:'upstream_http_503',status:503},
    {error:{error:{code:'rate_limit_exceeded'}},code:'upstream_http_429',status:429},
    {error:Object.assign(Error('HTTP 500'),{status:'500'}),code:'upstream_http_500',status:500},
    {error:Error('Provider returned HTTP 429'),code:'upstream_http_429',status:429},
    {error:Error('upstream statusCode: 503'),code:'upstream_http_503',status:503},
    {error:Error('status 403'),code:'upstream_http_403',status:403},
    {error:Error('Episode 503 had no resources'),code:'main_api_error',status:422},
    {error:Object.assign(Error('timed out'),{code:'ETIMEDOUT'}),code:'timeout',status:504},
    {error:Object.assign(Error('offline'),{code:'ECONNRESET'}),code:'network_error',status:502},
    {error:Object.assign(Error('access denied'),{status:403}),code:'upstream_http_403',status:403},
    {error:Error('invalid prompt'),code:'main_api_error',status:422}];
  for(const {error,code,status} of requests){
    await assert.rejects(()=>requestChat(channel,[{role:'user',content:'test'}],
      {generateRaw:async()=>{throw error;}}),e=>e instanceof ApiFault&&e.code===code&&e.status===status);
  }
});


test('timeout default and migration distinguish the old implicit 90 from a deliberate setting',()=>{
 assert.equal(summaryTimeoutSeconds(defaultSettings().api),180);
 assert.equal(summaryTimeoutSeconds({timeout:90}),180);
 assert.equal(summaryTimeoutSeconds({timeout:270}),270);
 assert.equal(summaryTimeoutSeconds({timeout:300,timeoutSeconds:90}),90);
 assert.equal(summaryTimeoutSeconds({timeoutSeconds:999}),999);
 assert.equal(summaryTimeoutSeconds({timeoutSeconds:0}),180);
 assert.equal(summaryTimeoutSeconds({timeoutSeconds:1}),1);
});

test('standalone timeout covers response headers and body, not an upstream HTTP 504',async()=>{
 const oldFetch=globalThis.fetch,oldSetTimeout=globalThis.setTimeout;
 let elapsed,expire,mode='headers',calls=0;
 const abortable=signal=>new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(Error('aborted')),{once:true}));
 globalThis.setTimeout=(fn,ms)=>{elapsed=ms;expire=fn;return 0;};
 globalThis.fetch=async(_,options)=>{
   calls++;
   assert.equal(Object.hasOwn(JSON.parse(options.body),'timeoutSeconds'),false);
   if(mode==='headers')return abortable(options.signal);
   if(mode==='body')return {ok:true,json:()=>abortable(options.signal)};
   return {ok:false,status:504};
 };
 const cfg={...defaultSettings().api,mode:'custom',url:'https://example.invalid/v1',
   key:'synthetic',model:'sample',timeoutSeconds:600};
 const ctx={getRequestHeaders:()=>({})};
 try{
   for(const phase of ['headers','body']){
     mode=phase;
     const p=requestChat(cfg,[],ctx);
     await Promise.resolve();
     assert.equal(elapsed,600000);
     expire();
     await assert.rejects(p,e=>e.code==='timeout'&&e.timeoutSeconds===600&&e.timeoutStage===phase);
   }
   mode='headers';
   const long=requestChat({...cfg,timeoutSeconds:2147488},[],ctx);
   assert.equal(elapsed,2147483000);
   expire();
   assert.equal(elapsed,5000,'an oversized wait continues instead of aborting early');
   expire();
   await assert.rejects(long,e=>e.code==='timeout'&&e.timeoutSeconds===2147488);
   mode='gateway';
   await assert.rejects(requestChat(cfg,[],ctx),e=>e.code==='upstream_http_504'&&e.timeoutSeconds===undefined);
   const ctrl=new AbortController();ctrl.abort();
   await assert.rejects(requestChat(cfg,[],ctx,ctrl.signal),e=>e.code==='cancelled');
   assert.equal(calls,4);
 }finally{globalThis.fetch=oldFetch;globalThis.setTimeout=oldSetTimeout;}
});

test('refresh model discovery aborts on its own 15 second limit and on caller cancellation',async t=>{
  const realFetch=globalThis.fetch;
  t.mock.timers.enable({apis:['setTimeout']});
  const ctx={getRequestHeaders:()=>({})},cfg={url:'https://summary.example.invalid/v1',key:'mock'};
  globalThis.fetch=(_,{signal})=>Promise.resolve({ok:true,json:()=>new Promise((_,reject)=>
    signal.addEventListener('abort',()=>reject(signal.reason),{once:true}))});
  try{
    const slow=listSummaryModels(ctx,cfg);
    const timeout=assert.rejects(slow,e=>e.code==='model_list_timeout'&&e.status===504);
    await Promise.resolve();
    t.mock.timers.tick(15000);
    await timeout;
    const controller=new AbortController(),pending=listSummaryModels(ctx,cfg,controller.signal);
    const cancelled=assert.rejects(pending,e=>e.code==='cancelled');
    await Promise.resolve();
    controller.abort();
    await cancelled;
  }finally{globalThis.fetch=realFetch;}
});

test('the stock ST proxy 200 reason phrase confirms 413, without guessing generic errors',async()=>{
  const before=globalThis.fetch;
  const cfg={...defaultSettings().api,mode:'custom',url:'https://provider.invalid/v1',model:'fixture',key:'synthetic'};
  const ctx={getRequestHeaders:()=>({})},messages=[{role:'user',content:'合成输入'}];
  try{
    for(const reason of ['Payload Too Large','Request Entity Too Large','Content Too Large']){
      globalThis.fetch=async()=>({ok:true,json:async()=>({error:{message:reason},quota_error:false})});
      await assert.rejects(()=>requestChat(cfg,messages,ctx),e=>e.code==='request_too_large'&&e.status===413);
    }
    globalThis.fetch=async()=>({ok:true,json:async()=>({error:{message:'Bad Request'}})});
    await assert.rejects(()=>requestChat(cfg,messages,ctx),e=>e.code==='upstream_rejected');
  }finally{globalThis.fetch=before;}
});

test('custom summary output length is detected only from the explicit upstream finish reason',async()=>{
 const old=globalThis.fetch;
 const cfg={...defaultSettings().api,mode:'custom',url:'https://provider.invalid/v1',model:'fixture',key:'synthetic'};
 const ctx={getRequestHeaders:()=>({}),generateRaw:async()=>''};
 try{
   for(const content of ['', '{"summary":"半个']){
     globalThis.fetch=async()=>({ok:true,json:async()=>({choices:[{finish_reason:'length',message:{content}}]})});
     await assert.rejects(requestChat(cfg,[],ctx),e=>e.code==='summary_output_truncated'&&e.status===422);
   }
   globalThis.fetch=async()=>({ok:true,json:async()=>({choices:[{finish_reason:'stop',message:{content:''}}]})});
   await assert.rejects(requestChat(cfg,[],ctx),e=>e.code==='empty_response');
   await assert.rejects(requestChat({...cfg,mode:'main'},[],ctx),e=>e.code==='empty_response');
 }finally{globalThis.fetch=old;}
});
