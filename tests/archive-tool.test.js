import test from 'node:test';
import assert from 'node:assert/strict';
import {ARCHIVE_TOOL as tool,archiveLookupAvailability,createArchiveTool,lookupArchive,lookupArchiveBatch} from '../archive-tool.js';
import {META_KEY,commitLeaf,correctEntity,defaultSettings,deriveState,floorUserMessages,freshMemory,isArchivePreamble,memorySettings,messageFingerprint,normalizeDelta,pendingFloors,userFingerprint} from '../core.js';

const cfg=defaultSettings();
function fixture(){
  const chat=[{is_user:true,mes:'交给谁？'},{mes:'铜钥匙交给阿甲。'},{mes:'阿甲转交给阿乙。'}];
  let memory=freshMemory();
  for(const [i,owner] of [[1,'阿甲'],[2,'阿乙']])
    memory=commitLeaf(memory,i,messageFingerprint(chat[i]),normalizeDelta({summary:chat[i].mes,items:[{op:i===1?'add':'update',name:'铜钥匙',owner,evidence:chat[i].mes}]},chat[i].mes),userFingerprint(chat,i));
  return {chat,memory};
}
test('lookup shows verified current-branch facts and withholds a rerolled result',()=>{
  const {chat,memory}=fixture(),q={name:' 铜钥匙 ',kind:'items'};
  assert.deepEqual(lookupArchive(memory,chat,cfg,q).结果.最近确认持有者,{值:'阿乙',来源楼层:2,待核对:false});
  chat[2]={mes:'她并未转交，离开了。',swipe_id:1};
  assert.deepEqual(lookupArchive(memory,chat,cfg,q).结果.最近确认持有者,{值:'阿甲',来源楼层:1,待核对:true});
  assert.match(lookupArchive(memory,chat,{injection:{inventory:false}},q).结果,/未在/);
  assert.match(lookupArchive(memory,chat,cfg,{name:'铜钥匙',kind:'constructor'}).结果,/请输入/);
  assert.equal(memorySettings({}).retrieval.modelLookup,false);
});
test('only current host chain gets new tool results; source metadata and other tools stay intact',()=>{
  const {chat,memory}=fixture(),settings=defaultSettings();let definition;
  const context={chatMetadata:{[META_KEY]:memory},chat,getCurrentChatId:()=> 'a',isToolCallingSupported:()=>true,eventTypes:{TOOL_CALLS_PERFORMED:'x'},registerFunctionTool:def=>definition=def};
  const controller=createArchiveTool(()=>context,()=>settings,()=>false);
  controller.register(context);controller.begin('normal');
  assert.equal(definition.shouldRegister(),false);
  settings.retrieval.modelLookup=true;controller.begin('normal');
  assert.equal(definition.shouldRegister(),true);
  assert.equal(JSON.parse(definition.action({queries:[{name:'铜钥匙'}]})).结果[0].结果.最近确认持有者.值,'阿乙');
  assert.equal(definition.shouldRegister(),false);
  const inv=[{name:tool},{name:'another'}],old={is_system:true,extra:{tool_invocations:[{name:tool}]}};
  const prompt=[old,{is_system:true,extra:{tool_invocations:inv}}];
  controller.performed(inv);controller.filterPrompt(prompt,'normal');
  assert.equal(prompt.length,1);assert.equal(prompt[0].extra.tool_invocations.length,2);
  controller.begin('swipe');controller.filterPrompt(prompt,'swipe');
  assert.deepEqual(prompt[0].extra.tool_invocations,[{name:'another'}]);
  assert.equal(inv.length,2);assert.equal(old.extra.tool_invocations.length,1);
  context.chatMetadata={};assert.match(definition.action({queries:[{name:'铜钥匙'}]}),/无法查档/);
});
test('chat lookup receipts do not become floors or sever the paired user prompt',()=>{
  const user={is_user:true,mes:'钥匙呢？'},receipt={is_system:true,mes:'工具回执',extra:{tool_invocations:[{name:tool}]}},reply={mes:'在她包里。'};
  const chat=[user,receipt,reply];
  assert.deepEqual(floorUserMessages(chat,2),[user]);
  assert.deepEqual(pendingFloors(freshMemory(),chat),[2]);
  assert.equal(userFingerprint(chat,2),userFingerprint([user,reply],1));
});

function preambleFixture(){
  const user={is_user:true,mes:'钥匙呢？'};
  const old={mes:'这是先前已经结束的一楼。'};
  const chat=[old,user];
  let def;
  const settings=memorySettings({retrieval:{modelLookup:true,maxCalls:3}});
  const ctx={chat,chatMetadata:{},getCurrentChatId:()=> 'chat',isToolCallingSupported:()=>true,
    eventTypes:{TOOL_CALLS_PERFORMED:'performed'},registerFunctionTool:d=>def=d};
  const c=createArchiveTool(()=>ctx,()=>settings,()=>false);c.register(ctx);
  const capture=(type='normal')=>{c.begin(type);c.capturePreambleBoundary(type);};
  const run=()=>def.action({queries:[{name:'钥匙'}]});
  const receipt=(names=[tool])=>{
    const inv=names.map(name=>({name})),row={is_system:true,extra:{tool_invocations:inv}};
    ctx.chat.push(row);c.performed(inv);return row;
  };
  return {c,ctx,chat,user,old,capture,run,receipt};
}

test('marks only a live, appended lookup preamble and reconnects the final floor to the user',()=>{
  const {c,chat,user,capture,run,receipt}=preambleFixture();
  capture();
  const preamble={mes:'她擦去门上的灰。',swipe_id:0,extra:{hostFlag:true}};
  chat.push(preamble);run();const toolRow=receipt([tool,'another']);
  capture();
  const placeholder={mes:'...'};chat.push(placeholder);run();receipt();
  chat.push({mes:'她在门旁找到钥匙。'});
  assert.deepEqual(pendingFloors(freshMemory(),chat),[0,6]);
  assert.deepEqual(floorUserMessages(chat,6),[user]);
  assert.equal(messageFingerprint(preamble),'');
  assert.equal(preamble.extra.hostFlag,true);
  assert.equal(preamble.mes,'她擦去门上的灰。');
  assert.ok(isArchivePreamble(JSON.parse(JSON.stringify(preamble))));
  c.clear();
  const outgoing=chat.slice();c.filterPrompt(outgoing,'normal');
  assert.ok(outgoing.includes(preamble));
  assert.ok(!outgoing.includes(placeholder));
  assert.deepEqual(outgoing.find(row=>row.extra?.tool_invocations)?.extra.tool_invocations,[{name:'another'}]);
  assert.equal(toolRow.extra.tool_invocations.length,2);
  assert.equal(chat[4].mes,'...');
  for(const changed of [{...preamble,mes:'用户改写的开头。'},{...preamble,swipe_id:1}]){
    assert.ok(!isArchivePreamble(changed));
    assert.ok(messageFingerprint(changed));
  }
});

test('never marks older chat, pure-tool previous row, foreign tools or an uncertain generation boundary',()=>{
  for(const mode of ['pure','foreign','switch','insert','swipe','unexecuted']){
    const {ctx,chat,old,capture,run,receipt}=preambleFixture();
    const draft={mes:'要保留。'};
    capture(mode==='swipe'?'swipe':'normal');
    if(mode!=='pure')chat.push(draft);
    if(mode==='insert')chat.push({mes:'另一个插件插入了普通消息。'});
    if(mode!=='unexecuted')run();
    if(mode==='switch'){ctx.chatMetadata={};ctx.chat=[...chat];}
    receipt(mode==='foreign'?['unrelated']:undefined);
    for(const row of [old,draft])assert.ok(!isArchivePreamble(row),mode);
  }
});

test('batch accepts fewer than the maximum, caps oversized requests and deduplicates exact names',()=>{
  const {chat,memory}=fixture();
  const a={name:'铜钥匙',kind:'items'},b={name:'灯塔',kind:'scenes'};
  assert.equal(lookupArchiveBatch(memory,chat,cfg,[a]).结果.length,1);
  assert.equal(lookupArchiveBatch(memory,chat,cfg,[a,a,b]).结果.length,2);
  assert.equal(lookupArchiveBatch(memory,chat,cfg,Array(5).fill(a)).结果.length,1);
  assert.equal(lookupArchiveBatch(memory,chat,cfg,Array(6).fill(a)).单次最多,5);
  const custom=memorySettings({retrieval:{maxQueries:2,maxCalls:3}});
  assert.equal(lookupArchiveBatch(memory,chat,custom,[a,b]).结果.length,2);
  assert.equal(lookupArchiveBatch(memory,chat,custom,[a,b,a]).单次最多,2);
  assert.equal(memorySettings({retrieval:{maxQueries:500,maxCalls:0}}).retrieval.maxQueries,5);
  assert.equal(memorySettings({retrieval:{maxQueries:500,maxCalls:0}}).retrieval.maxCalls,1);
});

test('call limit and schema update with settings and reset at reply boundary',()=>{
  const {chat,memory}=fixture(),opts=memorySettings({retrieval:{modelLookup:true,maxQueries:3,maxCalls:2}});
  let tool;
  const context={chatMetadata:{[META_KEY]:memory},chat,getCurrentChatId:()=> 'a',isToolCallingSupported:()=>true,eventTypes:{TOOL_CALLS_PERFORMED:'x'},registerFunctionTool:def=>tool=def};
  const controller=createArchiveTool(()=>context,()=>opts,()=>false);
  controller.register(context);controller.begin('normal');
  const input={queries:[{name:'铜钥匙'}]};
  assert.equal(tool.parameters.properties.queries.maxItems,3);
  assert.ok(tool.shouldRegister());
  assert.ok(JSON.parse(tool.action(input)).结果);
  controller.begin('normal');assert.ok(tool.shouldRegister());
  assert.ok(JSON.parse(tool.action(input)).结果);
  assert.equal(tool.shouldRegister(),false);
  assert.match(tool.action(input),/上限/);
  controller.clear();controller.begin('normal');assert.ok(tool.shouldRegister());
  opts.retrieval.maxQueries=7;controller.register(context);
  assert.equal(tool.parameters.properties.queries.maxItems,7);
});

test('host readiness is local and distinguishes an off switch from an unsupported route',()=>{
  const ctx={chatCompletionSettings:{function_calling:false},eventTypes:{TOOL_CALLS_PERFORMED:'x'},registerFunctionTool(){},isToolCallingSupported:()=>true};
  assert.equal(archiveLookupAvailability(ctx),'host-disabled');
  ctx.chatCompletionSettings.function_calling=true;
  assert.equal(archiveLookupAvailability(ctx),'ready');
  ctx.isToolCallingSupported=()=>false;
  assert.equal(archiveLookupAvailability(ctx),'unsupported');
  ctx.groupId='g';
  assert.equal(archiveLookupAvailability(ctx),'group');
  assert.equal(archiveLookupAvailability(null),'host-unavailable');
});

test('lookup failures return a safe result without ending the host reply',()=>{
  const {chat,memory}=fixture(),settings=memorySettings({retrieval:{modelLookup:true}});
  let tool;const broken={...memory,entityAliases:{}};
  broken.entityAliases.self=broken.entityAliases;
  const ctx={chatMetadata:{[META_KEY]:broken},chat,getCurrentChatId:()=>'a',
    chatCompletionSettings:{function_calling:true},isToolCallingSupported:()=>true,eventTypes:{TOOL_CALLS_PERFORMED:'x'},
    registerFunctionTool:def=>tool=def};
  const c=createArchiveTool(()=>ctx,()=>settings,()=>false);c.register(ctx);c.begin('normal');
  const res=JSON.parse(tool.action({queries:[{name:'铜钥匙'}]}));
  assert.match(res.提示,/继续正文/);
  assert.doesNotMatch(res.提示,/circular|TypeError/);
  assert.equal(tool.shouldRegister(),false);
});

test('host tool registration failure disables only lookup and can recover',()=>{
  const settings=memorySettings({retrieval:{modelLookup:true}});
  const ctx={chatMetadata:{},getCurrentChatId:()=>'a',eventTypes:{TOOL_CALLS_PERFORMED:'x'},
    isToolCallingSupported:()=>true,registerFunctionTool(){throw Error('host unavailable');}};
  const c=createArchiveTool(()=>ctx,()=>settings,()=>false);
  assert.doesNotThrow(()=>c.register(ctx));
  assert.equal(c.status(),'host-unavailable');
  assert.doesNotThrow(()=>c.begin('normal'));
  ctx.registerFunctionTool=()=>{};
  c.register(ctx);assert.equal(c.status(),'ready');
});

test('lookup uses active field-level corrections without attributing them to extraction floors',()=>{
  const {chat,memory}=fixture(),id=deriveState(memory,chat).items[0].entity_id,q={name:'铜钥匙'};
  const local=correctEntity(memory,chat,'items',id,{owner:'旅人',location:'背包',status:'随身'},{owner:true});
  const read=(m)=>lookupArchiveBatch(m,chat,cfg,[q]).结果[0].结果;
  assert.deepEqual(read(local).最近确认持有者,{值:'旅人',来源:'人工纠错'});
  assert.deepEqual(read(local).最近确认位置,{值:'背包',来源:'人工纠错'});
  chat.push({mes:'阿乙把铜钥匙放到木桌上。'});
  const next=commitLeaf(local,3,messageFingerprint(chat[3]),normalizeDelta({summary:chat[3].mes,items:[
    {op:'update',name:'铜钥匙',owner:'阿乙',location:'木桌',evidence:chat[3].mes}
  ]},chat[3].mes),userFingerprint(chat,3));
  assert.deepEqual(read(next).最近确认持有者,{值:'旅人',来源:'人工纠错'});
  assert.deepEqual(read(next).最近确认位置,{值:'木桌',来源楼层:3,待核对:false});
  assert.deepEqual(read(next).最近确认状态,{值:'随身',来源:'人工纠错'});
  const cleared=correctEntity(next,chat,'items',id,{owner:''},{owner:true});
  assert.equal(read(cleared).最近确认持有者,undefined);
});

test('lookup does not assert one record when the current branch has a recorded same-category conflict',()=>{
  const chat=[{is_user:true,mes:'守门人呢？'},{mes:'守门人甲在场。'},{mes:'第二位守门人也来了。'}];
  let memory=freshMemory();
  for(const i of [1,2])memory=commitLeaf(memory,i,messageFingerprint(chat[i]),normalizeDelta({
    summary:chat[i].mes,characters:[{op:'add',name:'守门人',presence:'present',evidence:chat[i].mes}],
    items:i===1?[{op:'add',name:'守门人',owner:'旅人',evidence:chat[i].mes}]:[]
  },chat[i].mes),userFingerprint(chat,i));
  const batch=lookupArchiveBatch(memory,chat,cfg,[{name:' 守门人 '},{name:'守门人',kind:'items'}]).结果;
  assert.deepEqual(batch[0].冲突类别,['人物']);
  assert.equal(typeof batch[0].结果,'string');
  assert.equal(batch[1].结果.最近确认持有者.值,'旅人');
  chat[2]={mes:'没有第二个人。',swipe_id:1};
  const result=lookupArchive(memory,chat,cfg,{name:'守门人',kind:'characters'}).结果;
  assert.deepEqual(result.在场记录,{值:'在场',来源楼层:1,待核对:true});
});

test('one batch mixes archive, keyword and inclusive floor lookups with one shared item limit',()=>{
  const {memory,chat}=fixture();
  const q=[{name:'铜钥匙'},{kind:'summary',keyword:'转交给阿乙'},{kind:'summary',startFloor:1,endFloor:2}];
  const mixed=lookupArchiveBatch(memory,chat,cfg,q).结果;
  assert.equal(mixed[0].结果.最近确认持有者.值,'阿乙');
  assert.deepEqual(mixed[1].结果,{摘要片段:'阿甲转交给阿乙。',层级:0,来源楼层:2});
  assert.equal(mixed[2].结果.来源楼层,2);
  assert.equal(lookupArchiveBatch(memory,chat,memorySettings({retrieval:{maxQueries:2}}),q).单次最多,2);
  assert.equal(lookupArchiveBatch(memory,chat,cfg,[q[1],{...q[1],keyword:' 转交给阿乙 '}]).结果.length,1);
  assert.equal(lookupArchiveBatch(memory,chat,cfg,[{kind:'summary',startFloor:1}]).结果[0].结果.来源楼层,1);
  assert.match(lookupArchiveBatch(memory,chat,cfg,[{kind:'summary',keyword:'没发生的事'}]).结果[0].结果,/没有.*匹配/);
});

test('summary lookup never searches originals/manual notes or stale floor/chapter ancestors',()=>{
  const {memory,chat}=fixture();
  chat[1].mes='原文专用密语在这里';
  // Build a fresh verified L0 whose summary intentionally omits the source phrase.
  let m=commitLeaf(memory,1,messageFingerprint(chat[1]),normalizeDelta({summary:'银塔升起。'},chat[1].mes),userFingerprint(chat,1));
  m.manual.summaries=[{id:'manual:1',text:'手记专用密语'}];
  m.chapters=[
    {id:'c1',children:['floor:1'],level:1,summary:'章节独有短语'},
    {id:'c2',children:['c1','floor:2'],level:2,summary:'高层独有短语。转交给阿乙。'},
    {id:'other',children:['floor:2'],level:1,summary:'独立章节短语。'}
  ];
  const search=(q)=>lookupArchiveBatch(m,chat,cfg,[{kind:'summary',...q}]).结果[0].结果;
  assert.equal(search({keyword:'章节独有短语',startFloor:1}).来源楼层,1);
  assert.deepEqual(search({keyword:'高层独有短语'}).来源楼层范围,[1,2]);
  assert.match(search({keyword:'高层独有短语',startFloor:2}),/没有.*匹配/);
  assert.match(search({keyword:'原文专用密语'}),/没有.*匹配/);
  assert.match(search({keyword:'手记专用密语'}),/没有.*匹配/);
  assert.equal(search({keyword:'转交给阿乙',startFloor:1,endFloor:2}).层级,0);
  chat[1]={mes:'重抽后的新剧情。',swipe_id:1};
  for(const keyword of ['银塔','章节独有短语','高层独有短语'])assert.match(search({keyword}),/没有.*匹配/);
  assert.equal(search({keyword:'转交给阿乙'}).来源楼层,2);
  assert.equal(search({keyword:'独立章节短语'}).层级,1);
});

test('summary range validates endpoints, recovers on sibling queries and clips around keyword',()=>{
  const chat=[{mes:'原文不发送'}];
  const summary='㍿'.repeat(65)+'前'.repeat(175)+'ＡＢＣ港打开'+'后'.repeat(240);
  const memory=commitLeaf(freshMemory(),0,messageFingerprint(chat[0]),normalizeDelta({summary},chat[0].mes),userFingerprint(chat,0));
  const bad=[{kind:'summary',endFloor:2},{kind:'summary',startFloor:2,endFloor:1},
    {kind:'summary',startFloor:0,endFloor:200},{kind:'summary',startFloor:'0'}];
  const batch=lookupArchiveBatch(memory,chat,cfg,[...bad,{kind:'summary',keyword:'abc港',startFloor:0,endFloor:199}]).结果;
  batch.slice(0,4).forEach(q=>assert.match(q.结果,/有效楼层/));
  const clip=batch[4].结果.摘要片段;
  assert.match(clip,/ＡＢＣ港打开/);
  assert.ok([...clip].length<=182);
  assert.equal(batch[4].结果.来源楼层,0);
});

function savedSceneAndPlan(){
  const text='守门人约定明晚六点开门；北塔入口有两道铁门。';
  const chat=[{is_user:true,mes:'什么时候开门？'},{mes:text}];
  const memory=commitLeaf(freshMemory(),1,messageFingerprint(chat[1]),normalizeDelta({
    summary:text,plans:[{op:'add',name:'开门约定',time:'明晚六点',status:'未完成',evidence:text}],
    scenes:[{op:'add',name:'北塔',description:'入口有两道铁门',evidence:text}]
  },text),userFingerprint(chat,1));
  return {chat,memory};
}
const sceneAndPlanQueries=[{kind:'plans',name:'开门约定'},{kind:'scenes',name:'北塔'}];

test('archive lookup returns saved plan time and scene description with their source',()=>{
  const {chat,memory}=savedSceneAndPlan();
  const batch=lookupArchiveBatch(memory,chat,cfg,sceneAndPlanQueries).结果;
  assert.deepEqual(batch[0].结果.记录的计划时间,{值:'明晚六点',来源楼层:1,待核对:false});
  assert.deepEqual(batch[1].结果.地点描述,{值:'入口有两道铁门',来源楼层:1,待核对:false});
  const disabled=lookupArchiveBatch(memory,chat,{...cfg,injection:{...cfg.injection,scenes:false,plans:false}},sceneAndPlanQueries).结果;
  assert.ok(disabled.every(x=>typeof x.结果==='string'&&x.结果.includes('未在')));
  assert.deepEqual(chat.map(m=>m.mes),['什么时候开门？','守门人约定明晚六点开门；北塔入口有两道铁门。']);
});

test('archived plan time and scene description follow fresh sources, rerolls and evidence checks',()=>{
  const {chat,memory}=savedSceneAndPlan();
  const newer='守门人把约定改到明晚八点，并封上北塔第二道门。';
  chat.push({mes:newer});
  const next=commitLeaf(memory,2,messageFingerprint(chat[2]),normalizeDelta({
    summary:newer,plans:[{op:'update',name:'开门约定',time:'明晚八点',evidence:newer}],
    scenes:[{op:'update',name:'北塔',description:'第二道门已封',evidence:newer}]
  },newer),userFingerprint(chat,2));
  const fetch=(m)=>lookupArchiveBatch(m,chat,cfg,sceneAndPlanQueries).结果;
  assert.deepEqual(fetch(next)[0].结果.记录的计划时间,{值:'明晚八点',来源楼层:2,待核对:false});
  assert.deepEqual(fetch(next)[1].结果.地点描述,{值:'第二道门已封',来源楼层:2,待核对:false});
  chat[2]={mes:'守门人没有改期。',swipe_id:1};
  const rolled=fetch(next);
  assert.deepEqual(rolled[0].结果.记录的计划时间,{值:'明晚六点',来源楼层:1,待核对:true});
  assert.deepEqual(rolled[1].结果.地点描述,{值:'入口有两道铁门',来源楼层:1,待核对:true});
  const unverified=commitLeaf(next,2,messageFingerprint(chat[2]),normalizeDelta({
    summary:chat[2].mes,plans:[{op:'update',name:'开门约定',time:'没有证据的时间'}],
    scenes:[{op:'update',name:'北塔',description:'没有证据的描述'}]
  },chat[2].mes),userFingerprint(chat,2));
  assert.equal(fetch(unverified)[0].结果.记录的计划时间,undefined);
  assert.equal(fetch(unverified)[1].结果.地点描述,undefined);
});

test('new lookup fields respect per-field corrections, removal and bounded output',()=>{
  const {chat,memory}=savedSceneAndPlan();
  const state=deriveState(memory,chat);
  const afterPlan=correctEntity(memory,chat,'plans',state.plans[0].entity_id,{time:'等钟声再开'},{time:true});
  const afterScene=correctEntity(afterPlan,chat,'scenes',state.scenes[0].entity_id,{description:'夜'.repeat(95)});
  const read=(m)=>lookupArchiveBatch(m,chat,cfg,sceneAndPlanQueries).结果;
  assert.deepEqual(read(afterScene)[0].结果.记录的计划时间,{值:'等钟声再开',来源:'人工纠错'});
  assert.deepEqual(read(afterScene)[1].结果.地点描述,{值:'夜'.repeat(90),来源:'人工纠错'});
  const cleared=correctEntity(afterScene,chat,'scenes',state.scenes[0].entity_id,{description:''},{description:true});
  assert.equal(read(cleared)[1].结果.地点描述,undefined);
});

test('batch folds summary text once and narrow floor search skips unrelated sources',()=>{
  const {chat,memory}=fixture();
  memory.leaves[1].summary='甲港海岸与古灯塔';
  memory.leaves[2].summary='乙港海岸与旧货船';
  const normalize=String.prototype.normalize, folds=new Map();
  String.prototype.normalize=function(...args){
    if(/^(甲港|乙港)海岸/.test(String(this)))folds.set(String(this),(folds.get(String(this))||0)+1);
    return normalize.apply(this,args);
  };
  try{
    const rows=lookupArchiveBatch(memory,chat,cfg,['古灯塔','旧货船','海岸'].map(keyword=>({kind:'summary',keyword}))).结果;
    assert.deepEqual(rows.map(x=>x.结果.来源楼层),[1,2,2]);
    assert.deepEqual([...folds.values()],[1,1]);
  }finally{String.prototype.normalize=normalize;}
  let reads=0;
  Object.defineProperty(chat[2],'mes',{get(){reads++;return '阿甲转交给阿乙。';}});
  memory.chapters=[{id:'chapter-a',level:1,children:['floor:1','floor:2'],summary:'跨区章节'}];
  const find=keyword=>lookupArchiveBatch(memory,chat,cfg,[{kind:'summary',startFloor:1,keyword}]).结果[0].结果;
  assert.equal(find('灯塔').来源楼层,1);
  assert.equal(reads,0,'a direct bounded floor hit need not inspect another floor or the chapters');
  assert.match(find('跨区章节'),/没有.*匹配/);
  const both=lookupArchiveBatch(memory,chat,cfg,[{kind:'summary',keyword:'跨区章节',startFloor:1,endFloor:2}]).结果[0].结果;
  assert.deepEqual(both.来源楼层范围,[1,2]);
  chat[2]={mes:'改走另一条路。',swipe_id:1};
  assert.match(lookupArchiveBatch(memory,chat,cfg,[{kind:'summary',keyword:'跨区章节',startFloor:1,endFloor:2}]).结果[0].结果,/没有.*匹配/);
});

test('an explicit item short name returns names only, never a verified item or an inferred alias',()=>{
  const chat=[], at=()=>chat.length-1;let memory=freshMemory();
  const add=(name,owner)=>{
    const mes=name+'由'+owner+'持有。';chat.push({mes});
    memory=commitLeaf(memory,at(),messageFingerprint(chat[at()]),normalizeDelta({summary:mes,items:[{op:'add',name,owner,evidence:mes}]},mes),userFingerprint(chat,at()));
  };
  add('琥珀匣的铜签','甲');add('紫檀盒的铜签','乙');add('侦探的铜锁','丙');add('古匣的签','丁');
  const lookup=(name,kind='items',options=cfg)=>lookupArchive(memory,chat,options,{name,kind});
  const hint=lookup('铜签');
  assert.deepEqual(hint.候选,[{类别:'物品',名称:'琥珀匣的铜签'},{类别:'物品',名称:'紫檀盒的铜签'}]);
  assert.match(hint.结果,/不得凭名称推断位置、归属或状态/);
  assert.equal(typeof hint.结果,'string');
  assert.equal(lookup('琥珀匣的铜签').结果.最近确认持有者.值,'甲');
  for(const [q,k] of [['假铜签','items'],['签','items'],['铜签','all'],['铜签','characters']])
    assert.equal(lookup(q,k).候选,undefined,q+'/'+k);
  assert.equal(lookup('铜签','items',{injection:{inventory:false}}).候选,undefined);
  assert.deepEqual(lookup('铜锁').候选,[{类别:'物品',名称:'侦探的铜锁'}]);
  add('铜签','戊');
  assert.equal(lookup('铜签').结果.最近确认持有者.值,'戊');
});
test('a past archive miss is not a live result; plain story remains in the next prompt',()=>{
  const {chat,memory}=fixture(), settings=memorySettings({retrieval:{modelLookup:true}});let def;
  const ctx={chat,chatMetadata:{[META_KEY]:memory},getCurrentChatId:()=>'archive-test',
    isToolCallingSupported:()=>true,eventTypes:{TOOL_CALLS_PERFORMED:'x'},registerFunctionTool:d=>def=d};
  const c=createArchiveTool(()=>ctx,()=>settings,()=>false);c.register(ctx);c.begin('normal');
  assert.match(def.description,/this turn received the tool result/);
  assert.match(def.description,/previous miss is not a current result/);
  const result=JSON.parse(def.action({queries:[{name:'纸船',kind:'items'}]}));
  assert.match(result.说明,/不等于事件不存在/);assert.match(result.说明,/不在正文转述插件查档过程/);
  const inv=[{name:tool,result}],ordinary={mes:'他上次说查不到，仍旧走向仓库。'},old={is_system:true,extra:{tool_invocations:inv}};
  c.performed(inv);c.clear();c.begin('normal');
  const outgoing=[old,ordinary];
  c.filterPrompt(outgoing,'normal');
  assert.deepEqual(outgoing,[ordinary]);
  assert.equal(def.shouldRegister(),true);
  assert.equal(JSON.parse(def.action({queries:[{name:'铜钥匙',kind:'items'}]})).结果[0].结果.最近确认持有者.值,'阿乙');
});

test('short lookup reminder is confined to a live first normal request and cleared independently of story text',()=>{
  const {c,ctx,chat,old,user,capture,run,receipt}=preambleFixture(),writes=[];
  ctx.setExtensionPrompt=(...x)=>writes.push(x);
  capture();
  assert.match(writes.at(-1)[1],/本轮只有实际收到/);
  assert.deepEqual(writes.at(-1).slice(2,6),[1,1,false,0]);
  run();receipt();
  assert.equal(writes.at(-1)[1],'');
  const after= writes.length;
  c.capturePreambleBoundary('normal');assert.equal(writes.length,after,'continuation does not add a new hint');
  c.clear();chat.push({is_user:true,mes:'下一轮。'});capture();c.begin('swipe');
  assert.equal(writes.at(-1)[1],'');
  c.capturePreambleBoundary('swipe');assert.equal(writes.at(-1)[1],'');
  c.clear();capture();assert.match(writes.at(-1)[1],/本轮只有实际收到/);
  const checkpoint=writes.length;
  ctx.chatMetadata={};c.capturePreambleBoundary('normal');
  assert.equal(writes.length,checkpoint+1);assert.equal(writes.at(-1)[1],'');
  assert.equal(chat[0],old);assert.equal(chat[1],user);
});
