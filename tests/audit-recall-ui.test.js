import test from 'node:test';
import assert from 'node:assert/strict';
import {META_KEY,archiveCollisionLookup,commitLeaf,defaultSettings,freshMemory,messageFingerprint,
  normalizeDelta,userFingerprint} from '../core.js';
import {lookupArchive} from '../archive-tool.js';
import {lexicalSearch,sourceEvidence} from '../retrieval-local.js';

function fixture(chat,summary,records={}){
  const i=chat.length-1;
  const memory=commitLeaf(freshMemory(),i,messageFingerprint(chat[i]),
    normalizeDelta({summary,...records},chat[i].mes),userFingerprint(chat,i),true);
  return {memory,ctx:{chat,chatMetadata:{[META_KEY]:memory},getCurrentChatId:()=> 'audit-recall-ui'}};
}

test('archive tool returns useful verified descriptions, statuses and locations, but not unverified fields',()=>{
  const cfg=defaultSettings();
  const mes='钟师是机械匠，留在渡口，受了伤。船票盖有蓝章。封门约定在旧仓互相确认，已取消。';
  const chat=[{mes}];
  const {memory}=fixture(chat,'追查船票与封门约定。',{
    characters:[{op:'add',name:'钟师',description:'机械匠',location:'渡口',status:'受了伤',evidence:'钟师是机械匠，留在渡口，受了伤。'}],
    items:[{op:'add',name:'船票',description:'盖有蓝章',evidence:'船票盖有蓝章。'},
      {op:'add',name:'另一张船票',description:'无人核实的票根'}],
    plans:[{op:'add',name:'封门约定',description:'互相确认',location:'旧仓',status:'已取消',evidence:'封门约定在旧仓互相确认，已取消。'}],
  });
  const lookup=(name,kind)=>lookupArchive(memory,chat,cfg,{name,kind}).结果;
  const character=lookup('钟师','characters');
  assert.deepEqual(character.人物描述,{值:'机械匠',来源楼层:0,待核对:false});
  assert.equal(character.最近确认位置.值,'渡口');
  assert.equal(character.最近确认状态.值,'受了伤');
  assert.equal(lookup('船票','items').物品描述.值,'盖有蓝章');
  assert.equal(lookup('另一张船票','items').物品描述,undefined);
  const plan=lookup('封门约定','plans');
  assert.equal(plan.计划描述.值,'互相确认');
  assert.equal(plan.记录的计划地点.值,'旧仓');
  assert.equal(plan.最近确认状态.值,'已取消');
});

test('lexical recall and source evidence share normalization but evidence quotes original width',()=>{
  const chat=[{is_user:true,mes:'查闸门。'},
    {mes:'㍿'.repeat(400)+' 雨后的闸门编号ＡＢ７０４。'}];
  const {memory,ctx}=fixture(chat,'雨后的闸门编号ＡＢ７０４。');
  const hit=lexicalSearch(ctx,memory,'AB704').find(x=>x.key==='floor:1');
  assert.ok(hit);
  const found=sourceEvidence(ctx,memory,hit,'AB704');
  assert.deepEqual(found.map(x=>x.index),[1]);
  assert.match(found[0].text,/ＡＢ７０４/);
  assert.doesNotMatch(found[0].text,/AB704/);
  assert.match(found[0].text,/^…/);
  chat[1].mes='旧闸门记录撤回。';
  assert.deepEqual(sourceEvidence(ctx,memory,hit,'AB704'),[]);
});

test('removed archive index preserves list order and deduplicates alias matches',()=>{
  const rows=[
    {entity_id:'a',name:'白榆馆',aliases:['旧馆']},
    {entity_id:'b',name:'门厅'},
    {entity_id:'c',name:'旧馆',aliases:['白榆馆','门厅']},
    {entity_id:'d',name:'旧馆',manual:true},
    {entity_id:'e',name:'旧馆口'},
  ];
  const collisions=archiveCollisionLookup(rows);
  assert.deepEqual(collisions({entity_id:'x',name:' 旧馆 ',aliases:['门厅','白榆馆']}).map(x=>x.entity_id),['a','b','c']);
  assert.deepEqual(collisions({entity_id:'c',name:'旧馆'}).map(x=>x.entity_id),['a']);
  assert.deepEqual(collisions({entity_id:'f',name:'旧'}),[]);
});
