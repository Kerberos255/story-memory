import assert from 'node:assert/strict';
import test from 'node:test';
import {lookupArchive} from '../archive-tool.js';
import * as c from '../core.js';

test('same-name archive lookup shows distinguishable evidence, and never lists a removed record',()=>{
  const chat=[{mes:'第一张船票由小林保管。'},{mes:'另一张同名船票由小陈保管。'},{mes:'船票到底在哪里？'}];
  let m=c.freshMemory();
  const put=(i,fields)=>{
    const {mes}=chat[i];
    m=c.commitLeaf(m,i,c.messageFingerprint(chat[i]),c.normalizeDelta({summary:mes,
      items:[{op:'add',name:'船票',evidence:mes,...fields}]},mes),c.userFingerprint(chat,i),true);
  };
  const find=()=>lookupArchive(m,chat,c.defaultSettings(),{kind:'items',name:'船票'});
  put(0,{owner:'小林'});put(1,{owner:'小陈'});
  assert.deepEqual(find().候选.map(x=>[x.来源楼层,x.持有记录.值]),[[0,'小林'],[1,'小陈']]);
  const [first]=c.deriveState(m,chat).items;
  m=c.setEntityRemoved(m,chat,'items',first.entity_id,true);
  assert.equal(find().结果.最近确认持有者.值,'小陈');
  put(2,{op:'update',location:'不应覆盖'});
  const conflict=find();
  assert.deepEqual(conflict.冲突楼层,[{类别:'物品',来源楼层:2}]);
  assert.deepEqual(conflict.候选.map(x=>x.持有记录.值),['小陈']);
  assert.equal(conflict.候选[0].地点记录,undefined);
});

test('same-name candidate evidence respects active manual corrections, clearing, and branch changes',()=>{
  const chat=[{mes:'第一张船票由小林保管。'},{mes:'另一张同名船票由小陈保管。'}];
  const put=(memory,i,owner)=>c.commitLeaf(memory,i,c.messageFingerprint(chat[i]),
    c.normalizeDelta({summary:chat[i].mes,items:[{op:'add',name:'船票',owner,evidence:chat[i].mes}]},chat[i].mes),
    c.userFingerprint(chat,i),true);
  const memory=put(put(c.freshMemory(),0,'小林'),1,'小陈');
  const first=c.deriveState(memory,chat).items[0];
  const lookup=m=>lookupArchive(m,chat,c.defaultSettings(),{kind:'items',name:'船票'}).候选;
  const corrected=c.correctEntity(memory,chat,'items',first.entity_id,{owner:'小周'},{owner:true});
  assert.deepEqual(lookup(corrected).map(x=>x.持有记录),[{值:'小周',来源:'人工纠错'},{值:'小陈',来源楼层:1}]);
  const cleared=c.correctEntity(corrected,chat,'items',first.entity_id,{owner:''},{owner:true});
  assert.equal(lookup(cleared)[0].持有记录,undefined);
  chat[0]={mes:'第一张船票由小杜保管。',swipe_id:1};
  assert.deepEqual(lookup(put(corrected,0,'小杜'))[0].持有记录,{值:'小杜',来源楼层:0});
});
