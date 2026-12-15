import {test} from 'node:test';
import assert from 'node:assert/strict';
import {commitLeaf,deriveState,freshMemory,messageFingerprint,normalizeDelta,userFingerprint} from '../core.js';
import {knowledgePreviewRoles,knowledgePreviewRows} from '../knowledge-preview.js';

function fixture(){
  const chat=[{is_user:true,mes:'这句是阿乙听到的话。'},
    {mes:'旅人独自将钥匙藏在花盆里。阿乙只听说钥匙已收好。'},
    {mes:'阿乙怀疑钥匙在旧钟里。',swipe_id:0}];
  const know=(fact,stance,provenance,evidence)=>({fact,stance,provenance,evidence});
  const make=(op,name,knowledge)=>({op,name,knowledge});
  let mem=freshMemory();
  for(const [i,characters] of [
    [1,[make('add','旅人',[know('钥匙在花盆','knows','firsthand','旅人独自将钥匙藏在花盆里')]),
      make('add','阿乙',[know('钥匙已经收好','knows','secondhand','这句是阿乙听到的话')]),
      make('add','阿丙',[])]],
    [2,[make('update','阿乙',[know('钥匙也许在旧钟','suspects','unknown','阿乙怀疑钥匙在旧钟里')])]]
  ]){
    mem=commitLeaf(mem,i,messageFingerprint(chat[i]),
      normalizeDelta({summary:'记录',characters},chat[0].mes+'\n'+chat[i].mes),userFingerprint(chat,i));
  }
  return {chat,mem};
}
test('projects only the chosen role, labels hearsay and preserves source-floor order',()=>{
  const {chat,mem}=fixture(),state=deriveState(mem,chat);
  const choose=name=>knowledgePreviewRoles(state).find(role=>role.name===name);
  assert.deepEqual(knowledgePreviewRows(choose('阿乙'),chat),[
    {fact:'钥匙也许在旧钟',stance:'怀疑',source:'获知方式未记录',floor:2,verified:true},
    {fact:'钥匙已经收好',stance:'听说',source:'转述',floor:1,verified:true}
  ]);
  assert.deepEqual(knowledgePreviewRows(choose('旅人'),chat).map(row=>row.fact),['钥匙在花盆']);
  assert.deepEqual(knowledgePreviewRows(choose('阿丙'),chat),[]);
  assert.deepEqual(knowledgePreviewRows(undefined,chat),[]);
});

test('regeneration removes stale records and unverified evidence is marked conservatively',()=>{
  const {chat,mem}=fixture();
  chat[2]={mes:'阿乙沉默着离开了。',swipe_id:1};
  const role=knowledgePreviewRoles(deriveState(mem,chat)).find(x=>x.name==='阿乙');
  assert.deepEqual(knowledgePreviewRows(role,chat).map(row=>row.fact),['钥匙已经收好']);
  const withMissing={...role,role:{...role.role,knowledge:[{...role.role.knowledge[0],evidence:'不存在的引文'}]}};
  assert.equal(knowledgePreviewRows(withMissing,chat)[0].verified,false);
});

test('does not expose knowledge under a disputed same-name or alias identity',()=>{
  const {chat,mem}=fixture();
  const state=deriveState(mem,chat);
  const role=state.characters.find(x=>x.name==='阿乙');
  const ambiguous=knowledgePreviewRoles({...state,
    characters:[{...role,aliases:['铁匠']}],
    ambiguities:{characters:[{name:'铁匠'}]}
  })[0];
  assert.equal(ambiguous.ambiguous,true);
  assert.deepEqual(knowledgePreviewRows(ambiguous,chat),[]);
  const duplicate=knowledgePreviewRoles({...state,characters:[role,{...role,entity_id:'other'}]});
  assert.ok(duplicate.every(x=>x.ambiguous));
});
