import test from 'node:test';
import assert from 'node:assert/strict';
import {archiveHistoryPage,ARCHIVE_HISTORY_LIMITS} from '../archive-history.js';
import {lookupArchive,lookupArchiveBatch} from '../archive-tool.js';
import {commitLeaf,correctEntity,defaultSettings,deriveState,freshMemory,injectionText,messageFingerprint,normalizeDelta,
  rebaseDeletedMessages,setEntityRemoved,userFingerprint} from '../core.js';

const cfg=defaultSettings(),name='雾灯登记册',q={kind:'items',name};
const later=field=>({kind:'items',name,...field});
const row=(kind,name,fields,op='update')=>({[kind]:[{op,name,...fields}]});
const note=(chat,m,i,delta)=>commitLeaf(m,i,messageFingerprint(chat[i]),normalizeDelta({summary:'保存了一条经过验证的记录。',...delta}),userFingerprint(chat,i),true);
function fixture(){
  const chat=[];let m=freshMemory();
  for(const [n,owner] of ['沈灯','顾绫','沈灯'].entries()){
    const place=['北码头','仓库','北码头'][n],time=['六点','八点','六点'][n],presence=['present','absent','present'][n];
    const mes=`${owner}持有雾灯登记册；雾港信使${presence==='present'?'在场':'离场'}；灯室标记为${place}；交接计划改在${time}。`;
    chat.push({mes:'请核对雾港的登记。',is_user:true},{mes,swipe_id:0});
    m=note(chat,m,chat.length-1,{
      ...row('items',name,{owner,evidence:`${owner}持有雾灯登记册`}),
      ...row('characters','雾港信使',{presence,evidence:`雾港信使${presence==='present'?'在场':'离场'}`}),
      ...row('scenes','灯室',{location:place,evidence:`灯室标记为${place}`}),
      ...row('plans','交接计划',{time,evidence:`交接计划改在${time}`}),
    });
  }
  return {chat,m};
}
const ancestors=(result,field)=>result.历史状态?.记录.filter(r=>r.字段===field).map(r=>[r.来源楼层,r.值])??[];
const refs=(lookup)=>ancestors(lookup,'持有者');

test('one normal lookup preserves A→B→A and returns current fields separately, across four archive categories',()=>{
  const {m,chat}=fixture(),before=structuredClone(m);
  const [item,person,scene,plan]=lookupArchiveBatch(m,chat,cfg,[q,{name:'雾港信使'},
    {name:'灯室'},{name:'交接计划'}]).结果;
  assert.deepEqual(item.结果.最近确认持有者,{值:'沈灯',来源楼层:5,待核对:false});
  assert.deepEqual(refs(item),[[1,'沈灯'],[3,'顾绫']]);
  assert.deepEqual(ancestors(person,'在场'),[[1,'在场'],[3,'不在场']]);
  assert.equal(person.结果.在场记录.值,'在场');
  assert.deepEqual(ancestors(scene,'位置'),[[1,'北码头'],[3,'仓库']]);
  assert.equal(scene.结果.最近确认位置.值,'北码头');
  assert.deepEqual(ancestors(plan,'计划时间'),[[1,'六点'],[3,'八点']]);
  assert.equal(plan.结果.记录的计划时间.值,'六点');
  assert.equal(item.历史状态.下一段,undefined);
  assert.deepEqual(before,m,'reading does not rewrite stored layer data or a field history');
});

test('source ranges are inclusive, current does not rewind, and sibling queries are independent',()=>{
  const {m,chat}=fixture();
  const batch=lookupArchiveBatch(m,chat,cfg,[{...q,startFloor:1},{...q,startFloor:3,endFloor:3},
    {...q,endFloor:3},{...q,startFloor:3,endFloor:2},{...q,startFloor:3,historyOffset:1}]).结果;
  assert.deepEqual(refs(batch[0]),[[1,'沈灯']]);
  assert.deepEqual(refs(batch[1]),[[3,'顾绫']]);
  assert.equal(batch[0].结果.最近确认持有者.来源楼层,5);
  assert.match(batch[2].结果,/有效楼层/);assert.match(batch[3].结果,/有效楼层/);
  assert.equal(batch[4].历史状态.总条数,1);
  assert.deepEqual(batch[4].历史状态.记录,[]);
  assert.match(lookupArchive(m,chat,cfg,{...q,historyOffset:0.5}).结果,/有效楼层/);
});

test('tool history follows source fingerprint, pairing, deletion, optional hide and chat-local versions',()=>{
  const {m,chat}=fixture();
  const old=lookupArchive(m,chat,cfg,q);
  assert.deepEqual(refs(old),[[1,'沈灯'],[3,'顾绫']]);
  for(const index of [2,3]){
    chat[index].is_system=true;
    const hidden=lookupArchive(m,chat,cfg,q);
    assert.doesNotMatch(JSON.stringify(hidden),/顾绫/);
    chat[index].is_system=false;
    assert.deepEqual(refs(lookupArchive(m,chat,cfg,q)),refs(old));
  }
  const replaced=chat.map(x=>({...x}));replaced[3].mes='这一楼已重写。';replaced[3].swipe_id=1;
  assert.doesNotMatch(JSON.stringify(lookupArchive(m,replaced,cfg,q)),/顾绫/);
  const editedInput=chat.map(x=>({...x}));editedInput[2].mes='输入已经重写。';
  assert.doesNotMatch(JSON.stringify(lookupArchive(m,editedInput,cfg,q)),/顾绫/);
  const spliced=chat.slice();spliced.splice(2,2);
  assert.doesNotMatch(JSON.stringify(lookupArchive(rebaseDeletedMessages(m,chat,spliced),spliced,cfg,q)),/顾绫/);
  let branch=freshMemory();
  const branchChat=[{mes:'裴舟持有雾灯登记册。'}];
  branch=note(branchChat,branch,0,row('items',name,{owner:'裴舟',evidence:branchChat[0].mes}));
  assert.doesNotMatch(JSON.stringify(lookupArchive(branch,branchChat,cfg,q)),/沈灯|顾绫/);
  assert.match(lookupArchive(m,chat,{injection:{inventory:false}},q).结果,/未在/);
  const removed=setEntityRemoved(m,chat,'items',deriveState(m,chat).items[0].entity_id,true);
  assert.match(lookupArchive(removed,chat,cfg,q).结果,/未在/);
  assert.equal(lookupArchive(removed,chat,cfg,q).历史状态,undefined);
});

test('external hide of a removed record’s origin cannot resurrect it from successive visible updates',()=>{
  const {m,chat}=fixture(),id=deriveState(m,chat).items[0].entity_id;
  const saved=setEntityRemoved(m,chat,'items',id,true);
  for(const floor of [0,1]){
    chat[floor].is_system=true;
    assert.equal(deriveState(saved,chat).items.some(item=>item.name===name),false);
    assert.doesNotMatch(JSON.stringify(lookupArchive(saved,chat,cfg,q)),/沈灯|顾绫|历史状态/);
    assert.doesNotMatch(injectionText(saved,chat,cfg),/最近确认持有者|雾灯登记册.*持有者/);
    chat[floor].is_system=false;
  }
  const restored=setEntityRemoved(saved,chat,'items',id,false);
  assert.deepEqual(refs(lookupArchive(restored,chat,cfg,q)),[[1,'沈灯'],[3,'顾绫']]);
});

test('an explicitly separate new namesake is not suppressed by a hidden removed origin',()=>{
  const {m,chat}=fixture(),id=deriveState(m,chat).items[0].entity_id;
  const saved=setEntityRemoved(m,chat,'items',id,true);
  chat[1].is_system=true;
  chat.push({mes:'安露拿来另一本雾灯登记册，交由安露保管。'});
  const separate=note(chat,saved,6,row('items',name,{owner:'安露',evidence:chat[6].mes},'add'));
  const lookup=lookupArchive(separate,chat,cfg,q);
  assert.equal(lookup.结果.最近确认持有者.值,'安露');
  assert.doesNotMatch(JSON.stringify(lookup),/沈灯|顾绫/);
  chat[1].is_system=false;
  assert.equal(lookupArchive(separate,chat,cfg,q).结果.最近确认持有者.值,'安露');
  assert.equal(deriveState(separate,chat).removed.items[0].entity_id,id);
});

test('unverified changes are never returned as history, and clearing a field never makes a prior holder current',()=>{
  const chat=[{mes:'沈灯持有雾灯登记册。'},{mes:'风响起来了。'},{mes:'登记册现在无人持有。'}];
  let m=note(chat,freshMemory(),0,row('items',name,{owner:'沈灯',evidence:chat[0].mes}));
  m=note(chat,m,1,row('items',name,{owner:'未证实的人'}));
  assert.doesNotMatch(JSON.stringify(lookupArchive(m,chat,cfg,q)),/未证实的人/);
  m=note(chat,m,2,row('items',name,{clear_fields:['owner'],evidence:chat[2].mes}));
  const result=lookupArchive(m,chat,cfg,q);
  assert.equal(result.结果.最近确认持有者,undefined);
  assert.deepEqual(refs(result),[[0,'沈灯']]);
});

test('same-name retired and active identities do not mix; deliberately removed archives are excluded',()=>{
  const chat=[{mes:'沈灯持有雾灯登记册。'},{mes:'雾灯登记册已经销毁。'},{mes:'裴舟带来另一本雾灯登记册。'}];
  let m=note(chat,freshMemory(),0,row('items',name,{owner:'沈灯',evidence:chat[0].mes}));
  const hidden=setEntityRemoved(m,chat,'items',deriveState(m,chat).items[0].entity_id,true);
  const retirement=row('items',name,{evidence:chat[1].mes},'remove');
  const old=note(chat,m,1,retirement),removed=note(chat,hidden,1,retirement);
  const archived=lookupArchive(old,chat,cfg,q);
  assert.equal(archived.结果.档案状态,'仅有历史');assert.equal(archived.结果.最近确认持有者,undefined);
  assert.deepEqual(refs(archived),[[0,'沈灯']]);
  assert.match(lookupArchive(removed,chat,cfg,q).结果,/未在/);
  const newer=note(chat,old,2,row('items',name,{owner:'裴舟',evidence:chat[2].mes},'add'));
  assert.equal(lookupArchive(newer,chat,cfg,q).结果.最近确认持有者.值,'裴舟');
  assert.doesNotMatch(JSON.stringify(lookupArchive(newer,chat,cfg,q)),/沈灯/);
});

test('active locks and older verified user corrections never resurrect a rejected archived extraction',()=>{
  const {m,chat}=fixture(),id=deriveState(m,chat).items[0].entity_id;
  const prefix=note(chat,note(chat,freshMemory(),1,row('items',name,{owner:'沈灯',evidence:'沈灯持有雾灯登记册'})),
    3,row('items',name,{owner:'顾绫',evidence:'顾绫持有雾灯登记册'}));
  const save=(lock)=>correctEntity(prefix,chat,'items',id,{owner:'岑芸'},{owner:lock});
  const updated=locked=>note(chat,save(locked),5,row('items',name,{owner:'沈灯',evidence:'沈灯持有雾灯登记册'}));
  const older=lookupArchive(updated(false),chat,cfg,q);
  assert.equal(older.结果.最近确认持有者.值,'沈灯');
  assert.deepEqual(refs(older),[[1,'沈灯']]);assert.doesNotMatch(JSON.stringify(older),/顾绫/);
  const locked=lookupArchive(updated(true),chat,cfg,q);
  assert.deepEqual(locked.结果.最近确认持有者,{值:'岑芸',来源:'人工纠错'});
  assert.deepEqual(refs(locked),[[1,'沈灯']]);assert.doesNotMatch(JSON.stringify(locked),/顾绫/);
});

test('bounded pagination reaches every recorded change, even many within one source floor',()=>{
  const chat=[{mes:'所有记录写在同一页。'}];
  const many=Array.from({length:35},(_,i)=>({name,op:i===0?'add':'update',owner:'记录'+i,evidence:chat[0].mes}));
  let m=note(chat,freshMemory(),0,{items:many});
  const plain=lookupArchive(m,chat,cfg,q);
  assert.equal(plain.结果.最近确认持有者.值,'记录34');
  const got=[];
  let offset=0;
  do{
    const page=lookupArchive(m,chat,cfg,{...q,startFloor:0,historyOffset:offset}).历史状态;
    assert.ok(page.记录.length<=ARCHIVE_HISTORY_LIMITS.rows);assert.equal(page.总条数,34);
    assert.ok(page.记录.every(x=>x.来源楼层===0));got.unshift(...page.记录.map(x=>x.值));
    const next=page.下一段?.historyOffset;
    assert.ok(next===undefined||next>offset);
    offset=next;
  }while(offset!==undefined);
  assert.deepEqual(got,Array.from({length:34},(_,i)=>'记录'+i));
});

test('extreme history fits the global JSON byte budget with current unchanged and no separate summary lookup',()=>{
  const rows=Array.from({length:45},(_,i)=>({来源楼层:i,字段:'计划描述',值:'\u0000'.repeat(72)}));
  const budget=ARCHIVE_HISTORY_LIMITS.bytes/10,encoded=x=>new TextEncoder().encode(',"历史状态":'+JSON.stringify(x)).byteLength;
  let offset=0,done=0;
  do{
    const page=archiveHistoryPage(rows,{start:0,end:45,offset},budget);
    assert.ok(page.记录.length>0&&encoded(page)<=budget);done+=page.记录.length;offset=page.下一段?.historyOffset;
  }while(offset!==undefined);
  assert.equal(done,45);
  const {m,chat}=fixture();
  const response=lookupArchiveBatch(m,chat,cfg,[{...later({startFloor:200,endFloor:230})},q]).结果;
  assert.deepEqual(response[0].历史状态.记录,[]);
  assert.equal(response[0].结果.最近确认持有者.值,'沈灯');
  assert.equal(response.some(r=>r.类型==='摘要'),false);
});
