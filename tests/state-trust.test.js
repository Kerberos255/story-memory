import test from 'node:test';
import assert from 'node:assert/strict';
import {freshMemory,defaultSettings,commitLeaf,normalizeDelta,messageFingerprint,userFingerprint,deriveState,storyLocationState,injectionText,deleteGeneratedLeaf,correctEntity,pendingFloors} from '../core.js';
import {buildSummaryMessages,composeL0Prompt} from '../api.js';
const reply=mes=>({is_user:false,mes,swipe_id:0});
const user=mes=>({is_user:true,mes});
const save=(memory,chat,i,data)=>commitLeaf(memory,i,messageFingerprint(chat[i]),normalizeDelta(data,chat[i].mes),userFingerprint(chat,i),true);

test('late original dialogue does not fight old presence; a fresh summary restores current presence',()=>{
  const chat=[reply('林白不在车站。'),user('林白走到了面前。')];
  let memory=save(freshMemory(),chat,0,{summary:'林白不在场。',characters:[{name:'林白',presence:'absent',evidence:'林白不在车站。'}]});
  let prompt=injectionText(memory,chat,defaultSettings());
  assert.match(prompt,/"记录时在场":"不在场"/);
  assert.doesNotMatch(prompt,/当前不在场|"presence":"absent"/);
  chat.push(reply('林白走进车站。'));
  memory=save(memory,chat,2,{summary:'林白到了。',characters:[{name:'林白',presence:'present',evidence:'林白走进车站。'}]});
  prompt=injectionText(memory,chat,defaultSettings());
  assert.match(prompt,/"presence":"present"/);
  assert.doesNotMatch(prompt,/记录时在场/);
});

test('skipping a newer summary does not let an older scene pretend to be current',()=>{
  const chat=[reply('你站在旧城火车站。'),reply('你已经进了河谷旅馆。')];
  let memory=save(freshMemory(),chat,0,{summary:'在车站。',location:'旧城火车站'});
  memory=save(memory,chat,1,{summary:'到了旅馆。',location:'河谷旅馆'});
  assert.equal(storyLocationState(deriveState(memory,chat),memory,chat).confirmed,true);
  memory=deleteGeneratedLeaf(memory,chat,1);
  assert.deepEqual(pendingFloors(memory,chat),[]);
  assert.deepEqual(storyLocationState(deriveState(memory,chat),memory,chat),{name:'旧城火车站',confirmed:false,unprocessed:1});
});

test('an unquoted owner change or removal cannot override a verified value; a cited transfer can',()=>{
  const chat=[reply('云青持有钥匙。'),reply('这轮只看了天空。'),reply('大家继续抬头看。'),reply('云青把钥匙交给林白。')];
  let memory=save(freshMemory(),chat,0,{summary:'云青持有钥匙。',items:[{name:'银钥匙',owner:'云青',evidence:'云青持有钥匙。'}]});
  memory=save(memory,chat,1,{summary:'只看了天空。',items:[{name:'银钥匙',owner:'林白'}]});
  assert.equal(deriveState(memory,chat).items[0].owner,'云青');
  assert.deepEqual(deriveState(memory,chat).items[0].unverifiedFields,['owner']);
  memory=save(memory,chat,2,{summary:'继续抬头看。',items:[{name:'银钥匙',op:'remove'}]});
  assert.equal(deriveState(memory,chat).items[0].owner,'云青');
  memory=save(memory,chat,3,{summary:'钥匙交给林白。',items:[{name:'银钥匙',owner:'林白',evidence:'云青把钥匙交给林白。'}]});
  assert.equal(deriveState(memory,chat).items[0].owner,'林白');
  assert.ok(!deriveState(memory,chat).items[0].unverifiedFields?.includes('owner'));
});

test('L0 description catalog keeps explicitly mentioned old known IDs over newer filler',()=>{
  const chat=[reply('发现红木钥匙。')];let memory=save(freshMemory(),chat,0,{
    summary:'取得红木钥匙。',items:[{name:'红木钥匙',owner:'云青',evidence:'发现红木钥匙。'}]
  });
  const key=deriveState(memory,chat).items[0].entity_id;
  for(let i=1;i<=40;i++){
    chat.push(reply('发现普通物件'+i+'。'));
    memory=save(memory,chat,i,{summary:'继续搜查。',items:[{name:'普通物件'+i,location:'仓'.repeat(180)}]});
  }
  chat.push(reply('云青把红木钥匙交给守卫。'));
  const prompt=buildSummaryMessages(41,chat,memory,defaultSettings())[1].content;
  assert.ok(prompt.split('\n').some(x=>x.includes(key)&&x.includes('红木钥匙')));
});
test('legacy custom supplement actually reaches L0, without overriding a newer full prompt or the protocol',()=>{
  const cfg=defaultSettings();cfg.prompts.summary='只补充明确发生的航海事件。';
  assert.match(composeL0Prompt(cfg),/只补充明确发生的航海事件/);
  cfg.prompts.summaryFull='我已换了新版自定义提示。';
  const prompt=composeL0Prompt(cfg);
  assert.match(prompt,/我已换了新版自定义提示/);
  assert.doesNotMatch(prompt,/只补充明确发生的航海事件/);
  assert.match(prompt,/固定输出协议/);
});

test('a pending gap remains stale for earlier facts without invalidating a later confirmed location',()=>{
  const chat=[reply('到了老车站。'),reply('走过一片空地。'),reply('进入旅馆。')];
  let mem=save(freshMemory(),chat,0,{summary:'到了老车站。',location:'老车站'});
  mem=save(mem,chat,2,{summary:'进入旅馆。',location:'旅馆'});
  assert.deepEqual(storyLocationState(deriveState(mem,chat),mem,chat),{name:'旅馆',confirmed:true,unprocessed:1});
});

test('cited updates still respect a user-locked field and discarded alternatives are not injected',()=>{
  const chat=[reply('云青持有银钥匙。'),reply('林白拿走银钥匙。')];
  let mem=save(freshMemory(),chat,0,{summary:'云青持有银钥匙。',items:[{name:'银钥匙',owner:'云青',evidence:'云青持有银钥匙。'}]});
  const id=deriveState(mem,chat).items[0].entity_id;
  mem=correctEntity(mem,chat,'items',id,{owner:'云青'},{owner:true});
  mem=save(mem,chat,1,{summary:'林白拿走银钥匙。',items:[{name:'银钥匙',owner:'林白',evidence:'林白拿走银钥匙。'}]});
  assert.equal(deriveState(mem,chat).items[0].owner,'云青');
  assert.ok(deriveState(mem,chat).items[0].lockConflicts.some(x=>x.field==='owner'));
  assert.doesNotMatch(injectionText(mem,chat,defaultSettings()),/"owner":"林白"|"unverifiedFields"/);
});

test('L0 top-up respects disabled kinds, later-story cutoff and original lookup budget',()=>{
  const chat=[],opts=defaultSettings();opts.extraction.items=false;
  let mem=freshMemory();
  for(let i=0;i<43;i++){
    chat.push(reply('新事件'+i+'。'));
    mem=save(mem,chat,i,{summary:'新事件'+i,items:[{name:'不会发送的戒指'+i}],
      scenes:[{name:'场景档案'+i,location:'远处'.repeat(350)}],
      characters:[{name:'人物档案'+i,location:'东边'.repeat(330)}],
      plans:[{name:'计划档案'+i,location:'后山'.repeat(330)}]});
  }
  chat[40]=reply('去找人物档案0并查看场景档案0。');
  const prompt=buildSummaryMessages(40,chat,mem,opts)[1].content;
  const identity=prompt.slice(prompt.indexOf('【已登记'),prompt.indexOf('【实体引用要求】')).trimEnd();
  assert.ok(identity.length<=8500);
  assert.match(identity,/"name":"人物档案0"/);assert.match(identity,/"name":"场景档案0"/);
  assert.match(identity,/【已登记计划/);
  assert.doesNotMatch(identity,/不会发送的戒指|(?:档案41|档案42)"/);
});
