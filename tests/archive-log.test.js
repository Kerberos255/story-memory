import test from 'node:test';
import assert from 'node:assert/strict';
import {createArchiveLog} from '../archive-log.js';
import {ARCHIVE_TOOL,createArchiveTool} from '../archive-tool.js';
import {defaultSettings} from '../core.js';
import {archiveAccountScope,createArchiveLogScope} from '../archive-log-scope.js';
import {mergeArchiveLogRows,retainArchiveLogCatalog} from '../archive-log-store.js';

const inv=(queries=[],result={结果:[{查询:'灯',结果:{类别:'物品',名称:'灯'}}]})=>({
  name:ARCHIVE_TOOL,parameters:JSON.stringify({queries}),result:JSON.stringify(result)
});
const scope=(key,persistent=false)=>({key,persistent});
const read=(j,key='A')=>j.snapshot(scope(key)).rows;
const record=(j,t,arr,key='A')=>j.record(scope(key),t,arr,ARCHIVE_TOOL);

test('keeps only page-local bounded chat and call histories, with original call numbers',()=>{
  const j=createArchiveLog(),t={logFloor:4},i=inv([{name:'灯'}]);
  record(j,t,[{name:'another',result:'do not keep'}]);
  assert.deepEqual(read(j,'A'),[]);
  record(j,t,Array(25).fill(i));assert.equal(read(j,'A').length,20);assert.equal(read(j,'A')[0].n,6);
  assert.equal(read(j,'A')[19].n,25);assert.equal(read(j,'A')[0].floor,4);
  record(j,{},[i],'B');assert.equal(read(j,'B').length,1);assert.equal(read(j,'A').length,20);
  for(let n=0;n<8;n++)record(j,{},[i],'chat'+n);
  assert.equal(read(j,'A').length,0);assert.equal(read(j,'chat7').length,1);
});

test('shows whitelisted real queries and verbatim ordinary replies, including summary floor and mixed batch status',()=>{
  const j=createArchiveLog(),i=inv([{kind:'items',name:'灯'},{kind:'summary',keyword:'北岸',startFloor:1,endFloor:3}],
    {结果:[{查询:'灯',结果:{名称:'灯'}},{查询:'北岸',结果:'当前分支没有可返回的匹配摘要；不代表该事件没有发生。'}]});
  record(j,{},[i]);const row=read(j,'A')[0];assert.deepEqual(row.queries,['物品 · 灯','摘要 · 北岸 · #1–3']);
  assert.equal(row.reply,i.result);assert.equal(row.status,'部分命中');assert.equal(row.note,'');
});

test('records failures, limits, misses and candidates without inventing hits or retaining unsafe input',()=>{
  const j=createArchiveLog();const bad={name:ARCHIVE_TOOL,error:true,parameters:'{ invalid',headers:{secret:'NO-HEADER'},reasoning:'NO-REASON',result:'STACK-DO-NOT-RECORD'};
  const secret='sk-exampleOnly123456';const layered=inv([{name:'Authorization: Bearer '+secret,headers:{'X-Add':'NO-HEADER'}}],{结果:[{查询:'KEY: '+secret,结果:'未在当前聊天的有效档案中找到；不要据此断言事实。'}]});
  const t={},rows=[bad,layered,inv([],{提示:'本轮已达到查档次数上限，请继续正文。'}),inv([],{提示:'本次查档失败。请继续正文。'}),inv([],{结果:[{查询:'灯',结果:'有多个匹配。',候选:[{}]}]})];
  record(j,t,rows);
  assert.deepEqual(read(j,'A').map(x=>x.status),['失败','未命中','已达上限','失败','有候选']);
  const saved=JSON.stringify(read(j,'A'));for(const s of [secret,'NO-HEADER','NO-REASON','STACK-DO-NOT-RECORD'])assert.ok(!saved.includes(s));
  assert.ok(read(j,'A')[1].note);assert.notEqual(read(j,'A')[1].reply,layered.result);
  assert.ok(layered.result.includes(secret),'never changes a real returned result to make the log');
});

test('does not retain nested credential fields or provider diagnostics, even without recognizable token prefixes',()=>{
  const j=createArchiveLog(),result={结果:[{查询:'北岸',结果:{名称:'灯'}}],
    headers:{'X-Add':'secret-from-header',cookie:'secret-cookie'},stack:'secret-stack',
    other:{api_key:'opaque-value-only',reasoning_content:'secret-notes'}};
  record(j,{},[inv([{kind:'items',name:'灯'}],result)]);
  const [row]=read(j,'A');assert.equal(row.status,'命中');assert.match(row.note,/隐藏/);
  for(const secret of ['secret-from-header','secret-cookie','secret-stack','opaque-value-only','secret-notes'])
    assert.ok(!row.reply.includes(secret));
});

test('oversized input and returned text have bounded, explicitly disclosed displays',()=>{
  const j=createArchiveLog(),t={};const ins=Array(21).fill({kind:'scenes',name:'码头'});
  record(j,t,[inv(ins,{结果:[{查询:'码头',结果:{说明:'景'.repeat(14000)}}]})]);
  assert.equal(read(j,'A')[0].queries.length,11);assert.equal(read(j,'A')[0].reply.length,8192);
  assert.match(read(j,'A')[0].note,/仅展示前段/);
  record(j,t,[{name:ARCHIVE_TOOL,parameters:'x'.repeat(99000),result:'x'.repeat(99000)}]);const row=read(j,'A')[1];
  assert.match(row.queries[0],/过长/);assert.equal(row.reply,'');assert.ok(row.note);
});

test('tracks native, same-chat received invocations only, not direct actions, stale deliveries, or duplicates',()=>{
 const cfg=defaultSettings();cfg.retrieval.modelLookup=true;
 let key='A',def;const ctx={...fakeCtx(),chat:[{is_user:true,mes:'何处？'}],getCurrentChatId:()=>key,
  eventTypes:{TOOL_CALLS_PERFORMED:'x'},registerFunctionTool:d=>def=d,isToolCallingSupported:()=>true};
 const ctl=createArchiveTool(()=>ctx,()=>cfg,()=>false,{onChange:()=>{throw Error('broken inspector');},readHost:()=>({accountsEnabled:false})});ctl.register(ctx);
 const start=()=>{ctl.begin('normal');ctl.capturePreambleBoundary('normal');};
 const args={queries:[{kind:'scenes',name:'远岸'}]};start();
 const data=[{name:ARCHIVE_TOOL,parameters:JSON.stringify(args),result:def.action(args)}];
 assert.deepEqual(ctl.readLog().rows,[]);ctl.performed([...data]);assert.deepEqual(ctl.readLog().rows,[]);
 ctx.chat.push({is_system:true,extra:{tool_invocations:data}});ctl.performed(data);ctl.performed(data);
 assert.equal(ctl.readLog().rows.length,1);assert.equal(ctl.readLog().rows[0].status,'未命中');
 key='B';ctx.chatMetadata=fakeCtx().chatMetadata;ctx.chat=[{is_user:true,mes:'分支'}];ctl.clear();start();ctx.chat.push({is_system:true,extra:{tool_invocations:data}});ctl.performed(data);
 assert.deepEqual(ctl.readLog().rows,[]);key='A';assert.equal(ctl.readLog().rows.length,1);
 key='B';const b=[{...data[0],result:def.action(args)}];ctl.clear();ctx.chat.push({is_system:true,extra:{tool_invocations:b}});ctl.performed(b);
 assert.deepEqual(ctl.readLog().rows,[],'late completion cannot restore a stopped turn');
 ctl.clear();start();const c=[{...b[0],result:def.action(args)}];ctx.chat.push({is_system:true,extra:{tool_invocations:c}});
 ctl.performed(c);assert.equal(ctl.readLog().rows.length,1);assert.equal(ctl.readLog().rows[0].n,1);
});

const fakeCtx=(card='a.png',file='chat',integrity='11111111-2222-4333-8444-555555555555')=>({
  characterId:0,characters:[{name:'同名',avatar:card}],chatMetadata:{integrity},getCurrentChatId:()=>file
});

test('durable scopes bind verified account, native card/group, chat file and native integrity separately',()=>{
  let host={accountsEnabled:true,currentUser:{handle:'alpha',created:1234}};
  const get=createArchiveLogScope(()=>host),one=fakeCtx(),key=get(one).key;
  assert.equal(get(one).persistent,true);
  const same=fakeCtx();same.characterId=1;same.characters.unshift({name:'无关',avatar:'b.png'});
  assert.equal(get(same).key,key,'display names and array slot changes do not affect the same card');
  assert.notEqual(get(fakeCtx('b.png')).key,key,'same display name on a different character file');
  assert.notEqual(get(fakeCtx('a.png','branch')).key,key,'named branch');
  assert.notEqual(get(fakeCtx('a.png','chat','22222222-3333-4444-8555-666666666666')).key,key,'recreated a chat with same filename');
  const group={...one,groupId:'a.png'};assert.notEqual(get(group).key,key,'group and solo namespaces differ');
  assert.notEqual(get({...group,groupId:'g2'}).key,get(group).key);
  host={accountsEnabled:true,currentUser:{handle:'beta',created:1234}};assert.notEqual(get(one).key,key);
  host={accountsEnabled:true,currentUser:{handle:'alpha',created:999}};assert.notEqual(get(one).key,key,'recreated account with the same handle');
  host={accountsEnabled:false};assert.notEqual(get(one).key,key,'single-user mode is isolated from account mode');
  assert.equal(typeof get(one).key,'string');assert.equal(get(one).persistent,true);
});

test('unknown identity or missing reliable chat metadata never use the persistent store',()=>{
  let host={accountsEnabled:true,currentUser:null,getCurrentUserHandle:()=> 'default-user'};
  const get=createArchiveLogScope(()=>host),one=fakeCtx();
  assert.equal(archiveAccountScope(host),null);
  const a=get(one);assert.equal(a.persistent,false);assert.equal(get(one).key,a.key);
  assert.notEqual(get(fakeCtx()).key,a.key,'fresh metadata even with the same path is isolated');
  host={accountsEnabled:true,currentUser:{handle:'alpha',created:123}};
  assert.notEqual(get(one).key,a.key,'known identities never inherit temporary receipts');
  assert.equal(get(fakeCtx('none')).persistent,false);assert.equal(get(fakeCtx('a.png','main','arbitrary')).persistent,false);
  const j=createArchiveLog({read(){assert.fail('unexpected read');},append(){assert.fail('unexpected write');}});
  j.load(a);j.record(a,{},[inv([{name:'灯'}])],ARCHIVE_TOOL);
  assert.equal(j.snapshot(a).mode,'page');assert.equal(j.snapshot(a).rows.length,1);
});

test('retention evicts older whole chats within 48 buckets and 2 MiB; rows stay at most 20',()=>{
  const older=Array.from({length:60},(_,i)=>({key:String(i),at:i,bytes:200}));
  const a=retainArchiveLogCatalog(older,'latest',{key:'latest',at:61,bytes:400});
  assert.equal(a.kept.length,48);assert.equal(a.kept[0].key,'latest');assert.equal(a.removed.at(-1),'0');
  const b=retainArchiveLogCatalog(older.map(r=>({...r,bytes:700000})),'latest',{key:'latest',at:62,bytes:600000});
  assert.deepEqual(b.kept.map(x=>x.key),['latest','59','58']);
  const rows=Array.from({length:21},(_,i)=>({turn:'page:1',n:i+1,at:1}));
  assert.equal(mergeArchiveLogRows(rows,rows)[0].n,2);
});

test('async storage failure stays readable in RAM and a later receipt retries the bounded history',async()=>{
  const cache=new Map();let rejectWrite=true,failedReads=false;
  const storage={async read(key){if(failedReads)throw Error('storage denied');return cache.get(key)??[];},async append(key,rows){
    if(rejectWrite)throw Error('quota');const merged=mergeArchiveLogRows(cache.get(key)??[],rows);cache.set(key,merged);return merged;
  }};
  const ready=()=>new Promise(resolve=>setTimeout(resolve,0));
  const a=scope('A',true),b=scope('B',true),i=inv([{name:'灯'}]),j=createArchiveLog(storage);
  j.record(a,{},[i],ARCHIVE_TOOL);await ready();assert.equal(j.snapshot(a).mode,'page');assert.equal(j.snapshot(a).rows.length,1);
  assert.equal(j.snapshot(b).rows.length,0);assert.equal(cache.has('A'),false);
  rejectWrite=false;j.record(a,{},[i],ARCHIVE_TOOL);await ready();assert.equal(j.snapshot(a).mode,'browser');
  assert.equal(cache.get('A').length,2);
  const restarted=createArchiveLog(storage);restarted.load(a);assert.equal(restarted.snapshot(a).waiting,true);
  await ready();assert.equal(restarted.snapshot(a).rows.length,2);assert.equal(restarted.snapshot(b).rows.length,0);
  failedReads=true;restarted.load(a);await ready();assert.equal(restarted.snapshot(a).mode,'page');assert.equal(restarted.snapshot(a).rows.length,2);
});
