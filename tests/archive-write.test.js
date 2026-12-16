
import test from 'node:test';
import assert from 'node:assert/strict';
import {SummaryQueue} from '../queue.js';
import {summarizeFloor} from '../summary-workflow.js';
import {defaultSettings,freshMemory,peekMemory,hideReadyIndices,staleHiddenIndices,deriveState} from '../core.js';
const denial='这两项我从没听人提过，答不上来。', observation='我没听见钟响。', rumor='听老秦说档案室冒蓝光。', suspicion='我猜是馆长拿了账簿。';
const source=denial+observation+rumor+suspicion+'她把铜签锁进二号柜。';
const rows=()=>[{mes:'北栏七号、薄荷烟是谁发现的？',is_user:true},{mes:source},{mes:'Next floor.',is_user:true},{mes:'Later.'}];
const note=(fact,evidence,stance='knows',provenance='firsthand')=>({fact,evidence,stance,provenance});
const fixture=()=>{let count=0,result;const cfg=defaultSettings();cfg.api.mode='main';cfg.summary.keepRecent=0;cfg.summary.delayFloors=0;cfg.summary.retry=0;
 const ctx={chat:rows(),chatMetadata:{},getCurrentChatId:()=> 'archive-test',saveChat:async()=>{},generateRaw:async()=>{count++;if(result instanceof Error)throw result;return JSON.stringify(result);}};
 return {cfg,ctx,set:v=>{result=v;},count:()=>count};};
async function idle(q){for(let i=0;i<150;i++){if(!q.busy&&!q.jobs.length)return;await new Promise(r=>setTimeout(r,5));}throw Error('queue not idle');}
test('wrong archive category or row neither writes unsupported data nor drops the good summary',async()=>{
 const {cfg,ctx,set,count}=fixture();set({summary:'沈纪没有回答。',scenes:{name:'not array'},items:[
 {name:'铜签',op:'update',location:'二号柜',relationship:'bad cross-field',evidence:'她把铜签锁进二号柜。'},
 {name:'无证据',op:'add',owner:'陆巡'}, {name:'错误操作',op:'delete',evidence:observation}],
 characters:[{name:'铜签',op:'add',description:'nickname',owner:'not a character field',evidence:observation}]});
 const r=await summarizeFloor(1,ctx,freshMemory(),cfg);assert.equal(count(),1);assert.equal(r.summary,'沈纪没有回答。');
 assert.equal(r.archivesIncomplete,true);assert.deepEqual(r.delta.scenes,[]);
 assert.equal(r.delta.items.length,1);assert.equal(r.delta.items[0].location,'二号柜');assert.equal(r.delta.items[0].relationship,undefined);
 assert.equal(r.delta.characters[0].name,'铜签');assert.equal(r.delta.characters[0].owner,undefined);
});
test('blocks standalone denial, retains negative observation, rumor and suspicion without false firsthand',async()=>{
 const {cfg,ctx,set}=fixture();
 set({summary:'原摘要。',characters:[{name:'沈纪',op:'add',evidence:denial,status:'在门房',knowledge:[
 note('知道北栏七号和薄荷烟',denial),note('自己没有听见钟响',observation),
 note('听老秦这样说',rumor,'knows','secondhand'),note('怀疑是馆长',suspicion,'suspects')]}]});
 const r=await summarizeFloor(1,ctx,freshMemory(),cfg);assert.equal(r.archivesIncomplete,undefined);
 const [p]=r.delta.characters;assert.equal(p.status,'在门房');
 assert.deepEqual(p.knowledge.map(n=>n.provenance),['firsthand','secondhand','unknown']);
 assert.ok(p.knowledge.every(n=>!n.fact.includes('薄荷烟')));
});
test('partial leaf stays visible; retry is manual, failed or partial retries preserve accepted data',async()=>{
 const {cfg,ctx,set,count}=fixture(),q=new SummaryQueue(()=>ctx,()=>cfg,()=>{});
 set({summary:'原摘要。',scenes:{name:'bad'},items:[{op:'add',name:'铜签',evidence:'铜签'}]});
 q.enqueue([1]);await idle(q);
 const first=peekMemory(ctx).leaves[1];assert.ok(first.archivesIncomplete);assert.deepEqual(hideReadyIndices(peekMemory(ctx),ctx.chat,cfg,new Set([1])),[]);
 ctx.chat[0].extra={story_memory_hidden:true};ctx.chat[0].is_system=true;
 ctx.chat[1].extra={story_memory_hidden:true};ctx.chat[1].is_system=true;
 assert.deepEqual(staleHiddenIndices(peekMemory(ctx),ctx.chat,new Set([1])),[0,1]);
 await q.restoreStale();
 q.enqueue([1],true);await idle(q);assert.equal(count(),1);
 set(new Error('failed'));q.retryArchives(1);await idle(q);assert.equal(peekMemory(ctx).leaves[1],first);
 assert.equal(peekMemory(ctx).tasks[1].status,'failed');
 set({summary:'不能替换',items:{name:'bad'}});q.retryArchives(1);await idle(q);assert.equal(peekMemory(ctx).leaves[1],first);
 assert.equal(peekMemory(ctx).tasks[1].code,'archive_retry_incomplete');
 set({summary:'完整结果。',items:[{op:'add',name:'铜签',location:'二号柜',evidence:'铜签锁进二号柜'}]});
 q.retryArchives(1);await idle(q);const m=peekMemory(ctx);assert.equal(m.leaves[1].summary,'完整结果。');assert.equal(m.leaves[1].archivesIncomplete,undefined);
 assert.equal(m.tasks[1],undefined);
 const list=deriveState(m,ctx.chat).items;assert.equal(list.length,1);assert.equal(list[0].location,'二号柜');
 assert.equal(list[0].history.length,1);
});

test('an explicit account of hiding is kept, but a bare denial cannot prove concealed knowledge',async()=>{
 const {cfg,ctx,set}=fixture(),confirmed='沈纪认出刻字并故意装作没听过。';ctx.chat[1].mes+=confirmed;
 set({summary:'沈纪隐瞒了一部分。',characters:[{name:'沈纪',op:'update',evidence:confirmed,knowledge:[
 note('他认出刻字但故意不说',confirmed,'hides'),note('另一个秘密也被藏住了',denial,'hides')
 ]}]});
 const d=await summarizeFloor(1,ctx,freshMemory(),cfg);
 assert.equal(d.archivesIncomplete,true);assert.equal(d.delta.characters[0].knowledge.length,1);
 assert.equal(d.delta.characters[0].knowledge[0].stance,'hides');
});
