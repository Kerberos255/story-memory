import test from 'node:test';
import assert from 'node:assert/strict';
import {META_KEY,commitLeaf,defaultSettings,deriveState,exactArchiveCollisions,freshMemory,injectionText,messageFingerprint,normalizeDelta,rebaseDeletedMessages,setEntityRemoved,userFingerprint} from '../core.js';
import {buildSummaryMessages} from '../api.js';
import {lookupArchive} from '../archive-tool.js';
import {searchIndex} from '../retrieval-local.js';
import {candidates} from '../vector-local.js';

const names={items:'雾银徽章',scenes:'白沙档案馆',characters:'抄录员韩洛',plans:'黎明封存'};
const kinds=Object.keys(names);
const scene={items:{owner:'韩洛'},scenes:{description:'门口有钟'},characters:{description:'有一只遮目的护镜'},plans:{time:'黎明'}};
const lines=['风停了。','整理现场。',Object.values(names).join('、')+'各有线索。','后来出现另一块徽章。'];
const record=(mem,chat,i,rows,user=true)=>commitLeaf(mem,i,messageFingerprint(chat[i]),
  normalizeDelta({summary:'案件仍待调查。',...rows},chat[i].mes),user?userFingerprint(chat,i):'');
function fixture(user=true){
  const chat=lines.map((mes,i)=>({mes,is_user:i===1}));
  const rows=Object.fromEntries(kinds.map(k=>[k,[{op:'add',name:names[k],...scene[k],evidence:chat[2].mes}]]));
  return {chat,memory:record(freshMemory(),chat,2,rows,user)};
}
test('four categories can be excluded from retrieval and restored without rewriting evidence',()=>{
  const {chat,memory}=fixture(),initial=deriveState(memory,chat);
  let m=memory;
  for(const kind of kinds)m=setEntityRemoved(m,chat,kind,initial[kind][0].entity_id,true);
  m=JSON.parse(JSON.stringify(m));
  assert.deepEqual(m.leaves,memory.leaves);
  const ctx={chat,chatMetadata:{[META_KEY]:m},getCurrentChatId:()=> 'archive-removal-test'};
  for(const kind of kinds){
    const id=initial[kind][0].entity_id;
    assert.equal(deriveState(m,chat)[kind].length,0);
    assert.equal(deriveState(m,chat).removed[kind][0].entity_id,id);
    assert.match(lookupArchive(m,chat,defaultSettings(),{name:names[kind],kind}).结果,/未在/);
    assert.equal(searchIndex(ctx,m).docs.has('entity:'+kind+':'+id),false);
    assert.ok(!candidates(ctx,m).some(row=>row.key==='entity:'+kind+':'+id));
    assert.ok(!injectionText(m,chat,defaultSettings()).includes(names[kind]));
    assert.ok(!JSON.stringify(buildSummaryMessages(3,chat,m,defaultSettings())).includes(id));
    m=setEntityRemoved(m,chat,kind,id,false);
    assert.deepEqual(deriveState(m,chat)[kind][0],initial[kind][0]);
  }
  assert.deepEqual(deriveState(m,chat).timeline,initial.timeline);
});
test('same name after story retirement is independently retrievable and independently restored',()=>{
  const {chat,memory}=fixture(),id=deriveState(memory,chat).items[0].entity_id;
  let m=setEntityRemoved(memory,chat,'items',id,true);
  m=record(m,chat,3,{items:[{op:'remove',name:names.items,evidence:chat[3].mes}]});
  chat.push({mes:'赵茵发现了另一块雾银徽章。'});
  m=record(m,chat,4,{items:[{op:'add',name:names.items,owner:'赵茵',evidence:chat[4].mes}]});
  const state=deriveState(m,chat);
  assert.notEqual(state.items[0].entity_id,id);
  assert.equal(state.items[0].owner,'赵茵');
  assert.equal(state.removed.items[0].entity_id,id);
  assert.equal(exactArchiveCollisions(state.removed.items[0],state.items).length,1);
  assert.equal(exactArchiveCollisions({name:'徽章'},state.items).length,0);
  assert.equal(exactArchiveCollisions({name:'完全不同',aliases:[' 雾银徽章 ']},state.items).length,1);
  m=setEntityRemoved(m,chat,'items',id,false);
  assert.equal(deriveState(m,chat).archived.items[0].entity_id,id);
  assert.equal(deriveState(m,chat).items[0].owner,'赵茵');
});
test('a shifted source rebinds by object identity; changed swipe or dialogue does not inherit the mark',()=>{
  const {chat,memory}=fixture(),id=deriveState(memory,chat).items[0].entity_id;
  const m=setEntityRemoved(memory,chat,'items',id,true);
  const shortened=chat.slice(1),moved=rebaseDeletedMessages(m,chat,shortened);
  const newId=deriveState(moved,shortened).removed.items[0].entity_id;
  assert.notEqual(newId,id);
  assert.equal(deriveState(moved,shortened).items.length,0);
  let deleted=rebaseDeletedMessages(m,chat,chat.filter((_,i)=>i!==2));
  assert.equal(Object.keys(deleted.entityRemovals.items).length,0);
  const branch=chat.map(x=>({...x}));branch[2].swipe_id=1;
  const fresh=record(m,branch,2,{items:[{op:'add',name:names.items,owner:'新角色',evidence:branch[2].mes}]});
  assert.equal(deriveState(fresh,branch).items[0].owner,'新角色');
  assert.equal(deriveState(m,chat).removed.items[0].entity_id,id);
});
test('old summaries without paired-turn fingerprint cannot leave removal cached after an edit',()=>{
  const {chat,memory}=fixture(false),id=deriveState(memory,chat).items[0].entity_id;
  const m=setEntityRemoved(memory,chat,'items',id,true),cfg=defaultSettings();
  assert.ok(!injectionText(m,chat,cfg).includes(names.items));
  chat[1].mes='换个问法。';
  assert.equal(deriveState(m,chat).items[0].entity_id,id);
  assert.ok(injectionText(m,chat,cfg).includes(names.items));
});
