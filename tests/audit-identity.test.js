import test from 'node:test';
import assert from 'node:assert/strict';
import * as c from '../core.js';
const put=(m,t,i,items)=>c.commitLeaf(m,i,c.messageFingerprint(t[i]),
  c.normalizeDelta({summary:t[i].mes,items},t[i].mes),c.userFingerprint(t,i),true);
const item=(m,t,i,name,owner,evidence=t[i].mes)=>put(m,t,i,[{op:'add',name,owner,evidence}]);
const msg=(mes,swipe_id=0)=>({mes,swipe_id});

test('both locked and unlocked corrections follow the originating swipe and return when it returns',()=>{
  const t=[{is_user:true,mes:'检查'},msg('小林保管通行证')];
  const base=item(c.freshMemory(),t,1,'通行证','小林'),id=c.deriveState(base,t).items[0].entity_id;
  for(const locks of [{},{owner:true}]){
    let m=c.correctEntity(base,t,'items',id,{owner:'小方'},locks);
    const old=t[1];t[1]=msg('小陈保管通行证',1);
    m=item(m,t,1,'通行证','小陈');
    let [row]=c.deriveState(m,t).items;
    assert.equal(row.owner,'小陈');
    assert.equal(row.correctionStale,undefined);
    assert.equal(row.manualCorrection,undefined);
    assert.equal(row.lockedFields,undefined);
    assert.equal(c.activeEntityCorrection(m,'items',row,'owner'),false);
    assert.equal(m.entityCorrections.items[id].values.owner,'小方');
    t[1]=old;m=item(m,t,1,'通行证','小林');
    [row]=c.deriveState(m,t).items;
    assert.equal(row.owner,'小方');
    assert.equal(c.activeEntityCorrection(m,'items',row,'owner'),true);
  }
});
test('editing a typo outside the exact origin evidence does not drop a correction',()=>{
  const t=[msg('小林保管通行证。窗下有划狠。')];
  let m=item(c.freshMemory(),t,0,'通行证','小林','小林保管通行证。');
  let id=c.deriveState(m,t).items[0].entity_id;
  m=c.correctEntity(m,t,'items',id,{owner:'小方'});
  t[0]=msg('小林保管通行证。窗下有划痕。');
  m=item(m,t,0,'通行证','小林','小林保管通行证。');
  assert.equal(c.deriveState(m,t).items[0].owner,'小方');
});
test('a surviving identity cannot keep even a locked field when its source swipe is replaced',()=>{
  const t=[msg('桌上有通行证'),msg('小林拿起通行证')];
  let m=item(c.freshMemory(),t,0,'通行证','桌面');
  const update=(m,owner)=>put(m,t,1,[{op:'update',name:'通行证',owner,evidence:t[1].mes}]);
  m=update(m,'小林');
  const id=c.deriveState(m,t).items[0].entity_id;
  const unlocked=c.correctEntity(m,t,'items',id,{owner:'小方'},{});
  const locked=c.correctEntity(m,t,'items',id,{owner:'小方'},{owner:true});
  t[1]=msg('小陈拿起通行证',1);
  assert.equal(c.deriveState(update(unlocked,'小陈'),t).items[0].owner,'小陈');
  const after=c.deriveState(update(locked,'小陈'),t).items[0];
  assert.equal(after.owner,'小陈');
  assert.equal(after.correctionStale,true);
  assert.equal(after.lockedFields,undefined);
});
test('age alone is insufficient: old legacy corrections are bound before a replacement',()=>{
  const t=[msg('小林保管通行证')];
  let m=item(c.freshMemory(),t,0,'通行证','小林'),id=c.deriveState(m,t).items[0].entity_id;
  m.entityCorrections.items={[id]:{values:{owner:'小方'},sources:{owner:0},locks:{owner:true}}};
  assert.equal(c.deriveState(m,t).items[0].owner,'小方');
  t[0]=msg('小陈保管通行证',1);m=item(m,t,0,'通行证','小陈');
  assert.equal(c.deriveState(m,t).items[0].owner,'小陈');
});
test('an alias is inactive when either of its origins is replaced; original swipe can recover it',()=>{
  for(const replaced of [0,1]){
    const t=[msg('小蓝牌在仓房'),msg('蓝底登记牌由小林领取')];
    let m=item(item(c.freshMemory(),t,0,'小蓝牌','仓房'),t,1,'蓝底登记牌','小林');
    const [from,to]=c.deriveState(m,t).items;
    m=c.mergeEntities(m,t,'items',from.entity_id,to.entity_id);
    assert.equal(c.deriveState(m,t).items.length,1);
    const before=t[replaced],name=replaced?'蓝底登记牌':'小蓝牌',owner=replaced?'小林':'仓房';
    t[replaced]=msg(name+'属于另一个人',1);
    m=item(m,t,replaced,name,'小陈');
    assert.equal(c.deriveState(m,t).items.length,2,'same raw name and same index are not sufficient');
    t[replaced]=msg('作业证由小陈领取',1);
    m=item(m,t,replaced,'作业证','小陈');
    const active=c.deriveState(m,t).items.map(row=>row.name);
    assert.equal(active.length,2);
    assert.ok(active.includes('作业证'));
    assert.ok(!active.includes(name),'must not invent the missing endpoint');
    assert.ok(m.entityAliases.items[from.entity_id]);
    t[replaced]=before;m=item(m,t,replaced,name,owner);
    assert.deepEqual(c.deriveState(m,t).items.map(row=>row.entity_id),[to.entity_id]);
  }
});
test('a separate evidenced namesake survives restore; a bare add or later uncertain update cannot merge it',()=>{
  const t=[msg('旧船票由小林保管。'),msg('另一张同名船票由小陈保管。')];
  let m=item(c.freshMemory(),t,0,'船票','小林'),id=c.deriveState(m,t).items[0].entity_id;
  m=c.setEntityRemoved(m,t,'items',id,true);
  const other=item(m,t,1,'船票','小陈');
  assert.equal(c.deriveState(other,t).items[0].owner,'小陈');
  assert.equal(c.deriveState(other,t).removed.items[0].entity_id,id);
  const restored=c.setEntityRemoved(other,t,'items',id,false);
  const items=c.deriveState(restored,t).items;
  assert.deepEqual(items.map(row=>row.owner),['小林','小陈']);
  assert.equal(new Set(items.map(row=>row.entity_id)).size,2);
  t.push(msg('船票在北岸。'));
  const ambiguous=put(restored,t,2,[{op:'update',name:'船票',location:'北岸',evidence:t[2].mes}]);
  assert.ok(c.deriveState(ambiguous,t).ambiguities.items.length);
  assert.ok(c.deriveState(ambiguous,t).items.every(row=>row.location===undefined));
  const explicit=put(restored,t,2,[{op:'update',entity_id:items[1].entity_id,name:'船票',location:'北岸',evidence:t[2].mes}]);
  assert.equal(c.deriveState(explicit,t).items[1].location,'北岸');
  t[1]=msg('船票由小陈保管。',1);
  const duplicate=item(m,t,1,'船票','小陈');
  assert.equal(c.deriveState(duplicate,t).items.length,0);
  assert.equal(c.deriveState(duplicate,t).ambiguities.items.length,1);
});
test('a chain of explicit merges still ends at its intended final target',()=>{
  const t=[msg('蓝牌在仓房'),msg('登记牌由小林领取'),msg('船牌交给小陈')];
  let m=item(item(item(c.freshMemory(),t,0,'蓝牌','仓房'),t,1,'登记牌','小林'),t,2,'船牌','小陈');
  const [a,b,end]=c.deriveState(m,t).items;
  m=c.mergeEntities(m,t,'items',a.entity_id,b.entity_id);
  m=c.mergeEntities(m,t,'items',b.entity_id,end.entity_id);
  assert.deepEqual(c.deriveState(m,t).items.map(row=>row.entity_id),[end.entity_id]);
  t[2]=msg('小陈说没有船牌',1);m=put(m,t,2,[]);
  assert.deepEqual(c.deriveState(m,t).items.map(row=>row.entity_id),[b.entity_id]);
});
test('another person handling the same item is not a second item',()=>{
  const t=[msg('船票由小林保管'),msg('另一个人把船票交给了小陈')];
  let m=item(c.freshMemory(),t,0,'船票','小林');
  m=c.setEntityRemoved(m,t,'items',c.deriveState(m,t).items[0].entity_id,true);
  m=item(m,t,1,'船票','小陈');
  assert.equal(c.deriveState(m,t).items.length,0);
  assert.equal(c.deriveState(m,t).ambiguities.items.length,1);
});
test('deleting a summary preserves its explicit skip and prevents old unbound rules moving to a new swipe',()=>{
  const t=[msg('小蓝牌在仓房'),msg('蓝底登记牌由小林领取')];
  let m=item(item(c.freshMemory(),t,0,'小蓝牌','仓房'),t,1,'蓝底登记牌','小林');
  const [a,b]=c.deriveState(m,t).items;
  m.entityAliases.items={'小蓝牌':{name:'小蓝牌',to:'蓝底登记牌',targetId:b.entity_id}};
  m.entityCorrections.items={[b.entity_id]:{values:{owner:'小方'},sources:{owner:1},locks:{owner:true}}};
  assert.deepEqual(c.deriveState(m,t).items.map(row=>row.owner),['小方']);
  m=c.deleteGeneratedLeaf(m,t,1);
  assert.ok(m.skippedFloors[1]);
  assert.deepEqual(c.pendingFloors(m,t),[]);
  assert.equal(m.leaves[1],undefined);
  assert.deepEqual(c.deriveState(m,t).items.map(row=>row.entity_id),[a.entity_id]);
  t[1]=msg('另一次：小陈领取蓝底登记牌',1);
  m=item(m,t,1,'蓝底登记牌','小陈');
  assert.deepEqual(c.deriveState(m,t).items.map(row=>row.owner),['仓房','小陈']);
  assert.equal(m.entityCorrections.items[b.entity_id].values.owner,'小方');
});
test('a new manually added field is anchored to the latest entity source, not just its origin',()=>{
  const t=[msg('桌上有通行证'),msg('小林拿起通行证')];
  let m=item(c.freshMemory(),t,0,'通行证','桌面');
  m=put(m,t,1,[{op:'update',name:'通行证',owner:'小林',evidence:t[1].mes}]);
  const id=c.deriveState(m,t).items[0].entity_id;
  m=c.correctEntity(m,t,'items',id,{location:'一号柜'},{location:true});
  assert.equal(m.entityCorrections.items[id].sources.location,1);
  t[1]=msg('小陈拿起通行证',1);
  m=put(m,t,1,[{op:'update',name:'通行证',owner:'小陈',evidence:t[1].mes}]);
  assert.equal(c.deriveState(m,t).items[0].location,undefined);
});
test('an unrelated edit to a bound field source still preserves a lock through later updates',()=>{
  const t=[msg('桌上有通行证'),msg('小林拿起通行证。门坏子。'),msg('小陈接过通行证。')];
  function setOwner(m,i,owner,evidence){return put(m,t,i,[{op:'update',name:'通行证',owner,evidence}]);}
  let m=setOwner(item(c.freshMemory(),t,0,'通行证','桌面'),1,'小林','小林拿起通行证。');
  const id=c.deriveState(m,t).items[0].entity_id;
  m=c.correctEntity(m,t,'items',id,{owner:'小方'},{owner:true});
  m=setOwner(m,2,'小陈',t[2].mes);
  assert.equal(c.deriveState(m,t).items[0].owner,'小方');
  t[1]=msg('小林拿起通行证。门坏了。');
  m=setOwner(m,1,'小林','小林拿起通行证。');
  assert.equal(c.deriveState(m,t).items[0].owner,'小方');
});
test('verified source deletion permanently deactivates that field, not a different surviving binding',()=>{
  const t=[msg('小林拿到船票'),msg('小林把船票放到桌上'),msg('船票现在归小陈')];
  let m=item(c.freshMemory(),t,0,'船票','小林');
  m=put(m,t,1,[{op:'update',name:'船票',location:'桌上',evidence:t[1].mes}]);
  m=put(m,t,2,[{op:'update',name:'船票',owner:'小陈',evidence:t[2].mes}]);
  const id=c.deriveState(m,t).items[0].entity_id;
  m=c.correctEntity(m,t,'items',id,{owner:'小方',location:'柜里'},{owner:true,location:true});
  const rest=[t[0],t[2]];
  m=c.rebaseDeletedMessages(m,t,rest);
  let [row]=c.deriveState(m,rest).items;
  assert.equal(row.owner,'小方');
  assert.equal(row.location,undefined);
  assert.deepEqual(row.lockedFields,['owner']);
  assert.equal(m.entityCorrections.items[id].sourceBindings.location.deleted,true);
  assert.equal(m.entityCorrections.items[id].sources.location,-1);
  const again=put(m,rest,1,[{op:'update',name:'船票',owner:'小陈',evidence:rest[1].mes}]);
  [row]=c.deriveState(again,rest).items;
  assert.equal(row.location,undefined);
});
test('three confirmed namesakes remain distinct; corroborated updates and restore use the exact identity',()=>{
  const t=[msg('旧船票由小林保管。'),msg('另一张褪色的船票由小陈保管。'),msg('第三张船票由小吴保管。'),
    msg('小林把自己的船票放在红柜。')];
  let m=item(c.freshMemory(),t,0,'船票','小林');
  const first=c.deriveState(m,t).items[0].entity_id;
  m=c.setEntityRemoved(m,t,'items',first,true);
  m=item(m,t,1,'船票','小陈');
  const second=c.deriveState(m,t).items[0].entity_id;
  m=item(m,t,2,'船票','小吴');
  const third=c.deriveState(m,t).items[1].entity_id;
  assert.deepEqual(c.deriveState(m,t).items.map(row=>row.owner),['小陈','小吴']);
  m=put(m,t,3,[{op:'update',name:'船票',owner:'小林',location:'红柜',evidence:t[3].mes}]);
  assert.equal(c.deriveState(m,t).removed.items.find(row=>row.entity_id===first).location,'红柜');
  assert.ok(c.deriveState(m,t).items.every(row=>row.location===undefined));
  m=c.setEntityRemoved(m,t,'items',second,true);
  m=c.setEntityRemoved(m,t,'items',first,false);
  assert.deepEqual(c.deriveState(m,t).items.map(row=>row.entity_id),[first,third]);
  m=c.setEntityRemoved(m,t,'items',second,false);
  assert.deepEqual(c.deriveState(m,t).items.map(row=>row.entity_id),[first,second,third]);
  assert.equal(c.deriveState(m,t).items[0].location,'红柜');
});
test('a regenerated same-swipe reply may reuse a quotation but not inherit its correction',()=>{
  for(const marker of ['gen_started','send_date']){
    const t=[{...msg('小林保管通行证。窗关着。'),[marker]:'old'}];
    let m=item(c.freshMemory(),t,0,'通行证','小林','小林保管通行证。');
    const id=c.deriveState(m,t).items[0].entity_id;
    m=c.correctEntity(m,t,'items',id,{owner:'小方'},{owner:true});
    t[0]={...msg('小林保管通行证。门开了。'),[marker]:'new'};
    m=item(m,t,0,'通行证','小林','小林保管通行证。');
    const [row]=c.deriveState(m,t).items;
    assert.equal(row.owner,'小林');
    assert.equal(row.correctionStale,undefined);
  }
});


test('timestamp provenance survives chat JSON reload before editing an unrelated typo',()=>{
  const t=[{...msg('小林保管通行证。墙上有刻狠。'),gen_started:new Date('2026-12-17T03:00:00.000Z')}];
  let mem=item(c.freshMemory(),t,0,'通行证','小林','小林保管通行证。');
  const id=c.deriveState(mem,t).items[0].entity_id;
  mem=c.correctEntity(mem,t,'items',id,{owner:'小方'});
  const reloaded=JSON.parse(JSON.stringify(t));reloaded[0].mes='小林保管通行证。墙上有刻痕。';
  mem=item(JSON.parse(JSON.stringify(mem)),reloaded,0,'通行证','小林','小林保管通行证。');
  assert.equal(c.deriveState(mem,reloaded).items[0].owner,'小方');
});

for(const aliasFloor of [0,1,3])test('a manual merge follows the second namesake ID with alias at floor '+aliasFloor,()=>{
  const t=Array.from({length:5},()=>msg('空白'));
  const firstFloor=aliasFloor===0?1:0;
  t[firstFloor]=msg('小林把船票放进蓝柜。');
  t[2]=msg('小陈把另一张同名船票收进红柜。');
  t[aliasFloor]=msg('往返票背面有印章。');
  t[4]=msg('小陈把船票装进红匣。');
  let m=c.freshMemory();
  for(let i=0;i<4;i++){
    if(i===firstFloor)m=item(m,t,i,'船票','小林');
    if(i===2)m=item(m,t,i,'船票','小陈');
    if(i===aliasFloor)m=put(m,t,i,[{op:'add',name:'往返票',description:'背面有印章',evidence:t[i].mes}]);
  }
  const before=c.deriveState(m,t).items,first=before.find(x=>x.owner==='小林');
  const second=before.find(x=>x.owner==='小陈'),alias=before.find(x=>x.name==='往返票');
  m=c.mergeEntities(m,t,'items',alias.entity_id,second.entity_id);
  m=put(m,t,4,[{op:'update',name:'船票',owner:'小陈',location:'红匣',evidence:t[4].mes}]);
  const state=c.deriveState(m,t);
  assert.deepEqual(state.ambiguities.items,[]);
  assert.equal(state.items.length,2);
  assert.equal(state.items.find(x=>x.entity_id===first.entity_id).description,undefined);
  const merged=state.items.find(x=>x.entity_id===second.entity_id);
  assert.equal(merged.description,'背面有印章');
  assert.equal(merged.location,'红匣');
  assert.deepEqual(merged.aliases,['往返票']);
  assert.equal(c.deriveState(c.unmergeEntity(m,'items','往返票'),t).items.length,3);
});

function ticketFixture(){
  const t=['旧船票由小林保管。','另一张同名船票由小陈保管。','往返票背面盖章。','码头凭条印有日期。',
    '小林把自己的船票放在红柜。','小陈把自己的船票放在蓝柜。',
    '船票放进绿柜了。','小陈把往返票放到黄柜。'].map(s=>msg(s));
  const m=put(put(item(item(c.freshMemory(),t,0,'船票','小林'),t,1,'船票','小陈'),t,2,
    [{op:'add',name:'往返票',description:'背面盖章',evidence:t[2].mes}]),t,3,
    [{op:'add',name:'码头凭条',description:'印有日期',evidence:t[3].mes}]);
  const ids=c.deriveState(m,t).items.map(x=>x.entity_id);
  const row=(mem,id)=>c.deriveState(mem,t).items.find(x=>x.entity_id===id);
  const change=(mem,i,owner,location,name='船票',entity_id)=>put(mem,t,i,
    [{op:'update',name,...(owner?{owner}:{}),location,evidence:t[i].mes,entity_id}]);
  return {t,m,ids,row,change};
}
test('round-trip aliases do not steal evidenced updates, and ambiguous updates change neither archive',()=>{
  const {t,m,ids:[lin,chen,target],row,change}=ticketFixture();
  let next=c.mergeEntities(m,t,'items',chen,target);
  next=change(change(next,4,'小林','红柜'),5,'小陈','蓝柜');
  assert.equal(row(next,lin).location,'红柜');
  assert.equal(row(next,target).location,'蓝柜','the old alias is still recognized');
  next=change(next,6,null,'绿柜');
  assert.equal(row(next,lin).location,'红柜');
  assert.equal(row(next,target).location,'蓝柜');
  assert.equal(c.deriveState(next,t).ambiguities.items.at(-1).sourceIndex,6);
  next=change(next,7,'小陈','黄柜','往返票');
  assert.equal(row(next,target).location,'黄柜','the current name still works');
  const undo=c.unmergeEntity(next,'items',chen);
  assert.equal(row(undo,lin).location,'红柜');
  assert.equal(row(undo,chen).location,'蓝柜');
  assert.equal(row(undo,target).location,'黄柜');
});
test('two namesakes can be merged separately, kept hidden from lookup without guessing, and undone by exact ID',()=>{
  const {t,m,ids:[lin,chen,target,other],row,change}=ticketFixture();
  let next=c.mergeEntities(m,t,'items',lin,other);
  assert.equal(row(next,chen).owner,'小陈','merging the first must not consume the second');
  next=c.mergeEntities(next,t,'items',chen,target);
  assert.equal(Object.keys(next.entityAliases.items).length,2);
  assert.throws(()=>c.unmergeEntity(next,'items','船票'),/多条同名/);
  next=change(change(next,4,'小林','红柜'),5,'小陈','蓝柜');
  assert.equal(row(next,other).location,'红柜');
  assert.equal(row(next,target).location,'蓝柜');
  next=c.setEntityRemoved(next,t,'items',other,true);
  next=change(next,6,null,'绿柜');
  assert.equal(row(next,target).location,'蓝柜','one visible record does not establish identity');
  assert.equal(c.deriveState(next,t).removed.items[0].location,'红柜');
  next=c.setEntityRemoved(next,t,'items',other,false);
  next=c.unmergeEntity(next,'items',chen);
  assert.equal(row(next,other).location,'红柜');
  assert.equal(row(next,chen).location,'蓝柜');
  assert.equal(row(next,target).location,undefined);
  assert.equal(Object.keys(next.entityAliases.items).length,1);
});
test('explicit source IDs follow a merge; an explicit target update stays at the target after undo',()=>{
  const {t,m,ids:[lin,chen,target],row,change}=ticketFixture();
  let next=c.mergeEntities(m,t,'items',chen,target);
  next=change(change(next,4,'小林','红柜','船票',lin),5,'小陈','蓝柜','船票',chen);
  assert.equal(row(next,lin).location,'红柜');
  assert.equal(row(next,target).location,'蓝柜');
  next=change(next,7,'小陈','黄柜','往返票',target);
  const undo=c.unmergeEntity(next,'items',chen);
  assert.equal(row(undo,chen).location,'蓝柜');
  assert.equal(row(undo,target).location,'黄柜');
});
test('old name-keyed rules with concrete source IDs still work; ambiguous name-only rules never bind',()=>{
  const {t,m,ids:[lin,chen,target],row,change}=ticketFixture();
  const base=c.mergeEntities(m,t,'items',chen,target);
  const {sourceName,...oldRule}=base.entityAliases.items[chen];
  base.entityAliases.items={船票:oldRule};
  const before=change(base,4,'小林','红柜');
  assert.equal(row(before,lin).location,'红柜');
  assert.equal(row(before,target).owner,'小陈');
  const unbound=structuredClone(base);
  delete unbound.entityAliases.items.船票.sourceId;
  delete unbound.entityAliases.items.船票.sourceBinding;
  assert.ok(row(unbound,lin)&&row(unbound,chen));
  assert.ok(!c.deriveState(unbound,t).activeAliasKeys.items.includes('船票'));
  const legacyAlias={...m,entityAliases:{items:{海雾票:{name:'海雾票',to:'往返票',targetId:target}}}};
  assert.deepEqual(row(legacyAlias,target).aliases,['海雾票']);
  assert.strictEqual(row(legacyAlias,target).description,'背面盖章');
});
test('warm checkpoint undo of one link in a chain leaves the other edge intact',()=>{
  const {t,m,ids:[lin,chen,target,other],row,change}=ticketFixture();
  let next=c.mergeEntities(c.mergeEntities(m,t,'items',chen,target),t,'items',target,other);
  next=change(change(next,4,'小林','红柜'),5,'小陈','蓝柜');
  for(let i=t.length;i<145;i++){t.push(msg('空楼 '+i));next=put(next,t,i,[]);}
  assert.equal(row(next,other).location,'蓝柜');
  assert.equal(row(next,other).location,'蓝柜');
  const middleUndone=c.unmergeEntity(next,'items',target);
  // Use the same chat and exact same leaf objects on both sides of the change.
  const shared={...next,entityAliases:middleUndone.entityAliases};
  assert.equal(row(shared,target).location,'蓝柜');
  assert.equal(row(shared,other).location,undefined);
  assert.equal(row(next,other).location,'蓝柜');
  assert.equal(row(middleUndone,target).location,'蓝柜');
  assert.equal(row(middleUndone,lin).location,'红柜');
  assert.equal(row(middleUndone,other).location,undefined);
  assert.equal(Object.keys(middleUndone.entityAliases.items).length,1);
  assert.equal(row(next,other).location,'蓝柜');
});

test('a legacy ambiguous alias cannot activate when a namesake is swiped, replaced or deleted',()=>{
  const {t,m,ids:[lin,chen,target]}=ticketFixture();
  m.entityAliases.items={船票:{name:'船票',to:'往返票',targetId:target}};
  assert.deepEqual(c.deriveState(m,t,new Set([0,2])).activeAliasKeys.items,[]);
  const before=t.slice();t[1]=msg('另一段没有船票的剧情。',1);
  assert.deepEqual(c.deriveState(m,t).activeAliasKeys.items,[]);
  const replaced=put(m,t,1,[]);
  assert.equal(replaced.entityAliases.items.船票.sourceBinding?.deleted,true);
  assert.deepEqual(c.deriveState(replaced,t).activeAliasKeys.items,[]);
  const deleted=t.filter((_,i)=>i!==1);
  const rebased=c.rebaseDeletedMessages(m,before,deleted);
  assert.equal(rebased.entityAliases.items.船票.sourceBinding?.deleted,true);
  assert.deepEqual(c.deriveState(rebased,deleted).activeAliasKeys.items,[]);
  assert.equal(c.deriveState(rebased,deleted).items.find(r=>r.entity_id===lin).owner,'小林');
  assert.deepEqual(c.unmergeEntity(rebased,'items','船票').entityAliases.items,{});
  // The old memory never acquires a different source ID by reading it.
  assert.equal(m.entityAliases.items.船票.sourceId,undefined);
  assert.notEqual(lin,chen);
});
test('a legacy rule with a recorded source ID captures the previous source before replacement',()=>{
  const {t,m,ids:[,chen,target]}=ticketFixture();
  m.entityAliases.items={船票:{name:'船票',to:'往返票',targetId:target,sourceId:chen}};
  const prior=t[1];t[1]=msg('另一张同名船票由小吴保管。',1);
  const changed=item(m,t,1,'船票','小吴');
  assert.equal(changed.entityAliases.items.船票.sourceBinding.fingerprint,c.messageFingerprint(prior));
  assert.deepEqual(c.deriveState(changed,t).activeAliasKeys.items,[]);
  t[1]=prior;
  assert.deepEqual(c.deriveState(item(changed,t,1,'船票','小陈'),t).activeAliasKeys.items,['船票']);
});
for(const reverse of [false,true])test('update then add in the same reply never takes the wrong identity, reverse='+reverse,()=>{
  const t=[msg('船票由小林保管。'),msg('小林将船票放进红柜。另一张同名船票由小陈保管。'),msg('往返票背面盖章。')];
  let m=item(c.freshMemory(),t,0,'船票','小林');
  m=put(m,t,1,[{op:'update',name:'船票',owner:'小林',location:'红柜',evidence:'小林将船票放进红柜。'},
    {op:'add',name:'船票',owner:'小陈',evidence:'另一张同名船票由小陈保管。'}]);
  m=put(m,t,2,[{op:'add',name:'往返票',description:'背面盖章',evidence:t[2].mes}]);
  const [lin,chen,round]=c.deriveState(m,t).items;
  m=reverse?c.mergeEntities(m,t,'items',round.entity_id,chen.entity_id):
    c.mergeEntities(m,t,'items',chen.entity_id,round.entity_id);
  const rows=c.deriveState(m,t).items;
  assert.equal(rows.length,2);
  assert.equal(rows.find(r=>r.entity_id===lin.entity_id).location,'红柜');
  assert.equal(rows.find(r=>r.owner==='小陈').location,undefined);
  assert.equal(rows.find(r=>r.owner==='小陈').description,'背面盖章');
});

for(const targetFirst of [false,true])test('same-floor merge retains both original identities and fields on undo, target first='+targetFirst,()=>{
  const t=[msg('旅人保管铜牌。随身收着红盒。')];
  const a={op:'add',name:'铜牌',owner:'旅人',evidence:'旅人保管铜牌。'};
  const b={op:'add',name:'红盒',location:'身边',evidence:'随身收着红盒。'};
  const memory=put(c.freshMemory(),t,0,targetFirst?[b,a]:[a,b]);
  const initial=c.deriveState(memory,t).items;
  const from=initial.find(x=>x.name==='铜牌'),to=initial.find(x=>x.name==='红盒');
  const merged=c.mergeEntities(memory,t,'items',from.entity_id,to.entity_id);
  const state=c.deriveState(merged,t);
  assert.deepEqual(state.ambiguities.items,[]);
  assert.deepEqual(state.items.map(x=>[x.entity_id,x.name,x.owner,x.location,x.aliases]),
    [[to.entity_id,'红盒','旅人','身边',['铜牌']]]);
  assert.deepEqual(c.deriveState(c.unmergeEntity(merged,'items',from.entity_id),t).items,initial);
});

test('same-floor aliases chain into the final target without losing any fields',()=>{
  const t=[msg('旅人的铜牌有印记，红盒随身，凭证为纸制。')];
  const memory=put(c.freshMemory(),t,0,[
    {op:'add',name:'铜牌',owner:'旅人',evidence:t[0].mes},
    {op:'add',name:'红盒',location:'身边',evidence:t[0].mes},
    {op:'add',name:'凭证',description:'纸制',evidence:t[0].mes},
  ]);
  const [a,b,d]=c.deriveState(memory,t).items;
  const first=c.mergeEntities(memory,t,'items',a.entity_id,b.entity_id);
  const both=c.mergeEntities(first,t,'items',b.entity_id,d.entity_id);
  assert.deepEqual(c.deriveState(both,t).items.map(x=>[x.entity_id,x.owner,x.location,x.description,x.aliases]),
    [[d.entity_id,'旅人','身边','纸制',['铜牌','红盒']]]);
  assert.deepEqual(c.deriveState(c.unmergeEntity(both,'items',b.entity_id),t).items,c.deriveState(first,t).items);
});

test('an alias to a retired target on the same floor does not recreate it',()=>{
  const t=[msg('旅人随身带着红盒。红盒毁了。旅人收到铜牌。')];
  const memory=put(c.freshMemory(),t,0,[
    {op:'add',name:'红盒',owner:'旅人',evidence:'旅人随身带着红盒。'},
    {op:'remove',name:'红盒',evidence:'红盒毁了。'},
    {op:'add',name:'铜牌',owner:'旅人',evidence:'旅人收到铜牌。'},
  ]);
  const target=c.deriveState(memory,t).archived.items[0];
  memory.entityAliases.items={铜牌:{name:'铜牌',to:'红盒',targetId:target.entity_id}};
  const result=c.deriveState(memory,t);
  assert.equal(result.items.length,0);
  assert.equal(result.ambiguities.items[0].name,'铜牌');
});

test('blank alias undo cannot select a legacy rule with missing sourceName',()=>{
  const memory=c.freshMemory();
  memory.entityAliases.items={原名:{name:'原名',to:'现名',targetId:'retained'}};
  assert.throws(()=>c.unmergeEntity(memory,'items',' 　'),/没有可撤销/);
  assert.ok(memory.entityAliases.items.原名);
  assert.deepEqual(c.unmergeEntity(memory,'items','原名').entityAliases.items,{});
});

test('prefix validation with different aliases keeps full reads correct across leaf edits and undo',()=>{
  const t=Array.from({length:280},(_,i)=>msg('正文'+i));
  let m=c.freshMemory();
  for(let i=0;i<t.length;i++)m=put(m,t,i,[]);
  m=item(m,t,150,'铜牌','旅人');
  m=item(m,t,195,'凭证','馆员');
  const id=name=>c.deriveState(m,t).items.find(x=>x.name===name).entity_id;
  const from=id('铜牌'),to=id('凭证');
  m=c.mergeEntities(m,t,'items',from,to);
  const full=new Set(t.keys()),prefix=new Set([...full].filter(i=>i<180));
  const expected=c.deriveState(m,t.slice(),full);
  assert.deepEqual(c.deriveState(m,t,full),expected);
  assert.deepEqual(c.deriveState(m,t,prefix).items.map(x=>x.entity_id),[from]);
  assert.deepEqual(c.deriveState(m,t,full),expected);
  t[150]=msg('新分支：还没找到铜牌',1);
  m=put(m,t,150,[]);
  assert.deepEqual(c.deriveState(m,t,full),c.deriveState(m,t.slice(),full));
  m=c.unmergeEntity(m,'items',from);
  assert.deepEqual(c.deriveState(m,t,full).items.map(x=>x.entity_id),[to]);
});

function countArchiveReplays(leaf){
  const delta=leaf.delta;
  let reads=0;
  // The original leaf stays referentially equal. Reading its archive delta
  // indicates replay rather than just verifying the saved source fingerprint.
  Object.defineProperty(leaf,'delta',{enumerable:true,get(){reads++;return delta;}});
  return ()=>reads;
}

test('historical prefix with the same aliases also preserves a warmer full checkpoint',()=>{
  const t=Array.from({length:280},(_,i)=>msg('档案'+i));
  let m=c.freshMemory();
  for(let i=0;i<t.length;i++)m=put(m,t,i,[]);
  const reads=countArchiveReplays(m.leaves[265]);
  const full=new Set(t.keys()),prefix=new Set([...full].slice(0,260));
  const expected=c.deriveState(m,t,full);
  assert.equal(c.deriveState(m,t,prefix).timeline.length,260);
  const afterHistory=reads();
  assert.deepEqual(c.deriveState(m,t,full),expected);
  assert.equal(reads(),afterHistory,'full archive must reuse its checkpoint after reading the prefix');
});

for(const explicitFull of [false,true])test('actual chat rewind can warm another checkpoint, explicit full set='+explicitFull,()=>{
  const t=Array.from({length:280},(_,i)=>msg('档案'+i));
  let m=c.freshMemory();
  for(let i=0;i<t.length;i++)m=put(m,t,i,[]);
  m=item(m,t,258,'铜牌','旅人');
  m=item(m,t,270,'红盒','馆员');
  const [from,to]=c.deriveState(m,t).items;
  m=c.mergeEntities(m,t,'items',from.entity_id,to.entity_id);
  const reads=countArchiveReplays(m.leaves[5]);
  c.deriveState(m,t);
  t.length=200;
  const valid=explicitFull?new Set(t.keys()):null;
  const first=c.deriveState(m,t,valid);
  const afterRewind=reads();
  assert.equal(first.timeline.length,200);
  assert.equal(first.items.length,0);
  assert.deepEqual(c.deriveState(m,t,valid),first);
  assert.equal(reads(),afterRewind,'the displaced checkpoint must be rebuilt and reused');
});

test('permanently inactive legacy aliases stay retractable without scanning archive rows for a source',()=>{
  const t=[msg('红盒归馆员。'),msg('旅人保管铜牌。')];
  let m=item(c.freshMemory(),t,0,'红盒','馆员');
  m=item(m,t,1,'铜牌','旅人');
  const target=c.deriveState(m,t).items[0];
  m.entityAliases.items={铜牌:{name:'铜牌',to:'红盒',targetId:target.entity_id,sourceBinding:{deleted:true}}};
  const reads=countArchiveReplays(m.leaves[1]);
  const result=c.deriveState(m,t);
  assert.equal(reads(),1,'historical rows only read for replay, not for a dead rule');
  assert.deepEqual(result.activeAliasKeys.items,[]);
  assert.equal(result.items.length,2);
  assert.deepEqual(c.unmergeEntity(m,'items','铜牌').entityAliases.items,{});
});
