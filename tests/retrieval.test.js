import test from 'node:test';
import assert from 'node:assert/strict';
import {defaultSettings,freshMemory,commitLeaf,messageFingerprint,userFingerprint,normalizeDelta,META_KEY,injectionText} from '../core.js';
import {searchTerms,searchIndex,lexicalSearch,selectHistory,sourceEvidence,historyEvidence,sourcePreview} from '../retrieval-local.js';

function fixture(){
  const chat=[
    {is_user:true,mes:'送给她一枚蓝宝石戒指。'},
    {is_user:false,mes:'艾琳收下银质蓝宝石戒指，答应一直戴在左手。',swipe_id:0},
    {is_user:true,mes:'回到旧城堡调查钟楼。'},
    {is_user:false,mes:'主角进入旧城堡，发现北塔的密道入口。',swipe_id:0},
    {is_user:true,mes:'说说我们的约定。'},
    {is_user:false,mes:'艾琳承认戒指的约定已经改变，决定明天归还。',swipe_id:0}
  ];
  let memory=freshMemory();
  for(const i of [1,3,5]){
    memory=commitLeaf(memory,i,messageFingerprint(chat[i]),
      normalizeDelta({summary:i===1?'艾琳收到戒指并做出承诺':i===3?'发现北塔密道': '艾琳决定归还戒指，旧约定被更改',
        items:i===1?[{op:'add',name:'蓝宝石戒指',owner:'艾琳'}]:[]
      }),userFingerprint(chat,i));
  }
  memory.chapters.push({id:'chapter:a',level:1,children:['floor:1','floor:3'],summary:'戒指赠送与城堡调查'});
  memory.chapters.push({id:'chapter:b',level:2,children:['chapter:a','floor:5'],summary:'艾琳的戒指与约定发生变化'});
  const ctx={chat,chatMetadata:{[META_KEY]:memory},getCurrentChatId:()=> 'retrieval-test-chat'};
  return {ctx,memory};
}
test('Chinese keywords find historical names and source records without embeddings',()=>{
  const {ctx,memory}=fixture(),cfg=defaultSettings();
  assert.equal(cfg.retrieval.enabled,true);
  assert.equal(cfg.vector.enabled,false);
  assert.ok(searchTerms('艾琳看着那枚蓝宝石戒指').includes('戒指'));
  const hits=lexicalSearch(ctx,memory,'那枚蓝宝石戒指',10);
  assert.ok(hits.some(x=>x.key==='floor:1'));
  assert.ok(hits.some(x=>x.key==='floor:5'));
  assert.ok(selectHistory(ctx,memory,'蓝宝石戒指',[],3).length>0);
  assert.deepEqual(selectHistory(ctx,memory,'继续',[],5),[]);
});
test('chapter source tracing follows parent links and selects relevant original floors',()=>{
  const {ctx,memory}=fixture();
  const evidence=sourceEvidence(ctx,memory,{key:'chapter:b'},'戒指',3);
  assert.ok(evidence.length);
  assert.ok(evidence.every(x=>x.index===1||x.index===5));
  assert.ok(evidence.some(x=>/戒指/.test(x.text)));
  const original=sourcePreview(ctx,memory,'chapter:a',3);
  assert.ok(original.some(x=>x.index===1));
  assert.ok(original.every(x=>x.text.includes('剧情：')));
  const hits=selectHistory(ctx,memory,'戒指',[],5);
  const traces=historyEvidence(ctx,memory,hits,'戒指',2);
  assert.ok(traces.length<=2);
  assert.equal(new Set(traces.map(x=>x.key)).size,traces.length);
  const cfg=defaultSettings();cfg.summary.keepRecent=0;
  assert.match(injectionText(memory,ctx.chat,cfg,[],traces),/【相关历史】/);
});
test('edited historical messages, stale swipes and deleted originals are never trusted',()=>{
  const {ctx,memory}=fixture();
  assert.ok(lexicalSearch(ctx,memory,'蓝宝石戒指').some(x=>x.key==='floor:1'));
  ctx.chat[1].swipe_id=2;ctx.chat[1].mes='她拒绝戒指';
  assert.ok(!lexicalSearch(ctx,memory,'蓝宝石戒指').some(x=>x.key==='floor:1'));
  assert.deepEqual(sourcePreview(ctx,memory,'floor:1'),[]);
  ctx.chat[1].swipe_id=0;ctx.chat[1].mes='艾琳收下银质蓝宝石戒指，答应一直戴在左手。';
  ctx.chat[0].mes='不再送戒指';
  assert.deepEqual(sourcePreview(ctx,memory,'floor:1'),[]);
  ctx.chat.splice(1,1);
  assert.deepEqual(sourcePreview(ctx,memory,'floor:1'),[]);
});
test('semantic hits and keyword hits combine; cached indexes rebuild on write or chat replacement',()=>{
  const {ctx,memory}=fixture();
  const before=searchIndex(ctx,memory),oldSource=before.source;
  assert.equal(searchIndex(ctx,structuredClone(memory)),before,'canonical chat index is reused');
  const hits=selectHistory(ctx,memory,'戒指',[{key:'floor:3',score:.99}],5);
  assert.ok(hits.some(x=>x.key==='floor:3'),'semantic recall contributes candidates');
  assert.equal(hits.filter(x=>x.key==='floor:1').length,1,'duplicate keyword and embedding hits merge');
  const newer=commitLeaf(memory,5,messageFingerprint(ctx.chat[5]),normalizeDelta({summary:'撤销约定，不再保留戒指'}),userFingerprint(ctx.chat,5));
  ctx.chatMetadata[META_KEY]=newer;
  const after=searchIndex(ctx,newer);
  assert.notEqual(after.source,oldSource);
  assert.ok(lexicalSearch(ctx,newer,'撤销约定',5).some(x=>x.key==='floor:5'));
  ctx.chatMetadata[META_KEY]=freshMemory();
  assert.equal(lexicalSearch(ctx,ctx.chatMetadata[META_KEY],'戒指').length,0);
});
test('locally indexed memory retains only a bounded number of chat scopes',()=>{
  const {ctx,memory}=fixture();
  for(let n=0;n<7;n++){ctx.getCurrentChatId=()=> 'chat-'+n;searchIndex(ctx,memory);}
  ctx.getCurrentChatId=()=> 'retrieval-test-chat';
  assert.ok(searchIndex(ctx,memory).docs.size>=5);
});

test('source viewer reads the entire original reply without the former 1800-character cap',()=>{
  const original='剧情开头：'+ '远方的钟声和雨夜。'.repeat(450)+'剧情结束的约定。';
  const chat=[{is_user:true,mes:'我问起那段故事。'},{is_user:false,mes:original,swipe_id:0}];
  const memory=commitLeaf(freshMemory(),1,messageFingerprint(chat[1]),normalizeDelta({summary:'雨夜的约定'}),userFingerprint(chat,1));
  const ctx={chat,chatMetadata:{[META_KEY]:memory},getCurrentChatId:()=> 'source-long'};
  const items=sourcePreview(ctx,memory,'floor:1');
  assert.equal(items.length,1);
  assert.ok(items[0].text.length>3500);
  assert.ok(items[0].text.includes('剧情开头：'));
  assert.ok(items[0].text.endsWith('剧情结束的约定。'));
});
test('chapter source viewer can page through every original floor in chronological order',()=>{
  const chat=[],leaves=[];let memory=freshMemory();
  for(let i=0;i<14;i++){
    chat.push({is_user:false,mes:'第'+i+'幕结束。',swipe_id:0});
    memory=commitLeaf(memory,i,messageFingerprint(chat[i]),normalizeDelta({summary:'第'+i+'幕'}));
    leaves.push('floor:'+i);
  }
  memory.chapters.push({id:'chapter:long',level:1,children:leaves,summary:'完整剧情'});
  const ctx={chat,chatMetadata:{[META_KEY]:memory},getCurrentChatId:()=> 'source-paged'};
  const first=sourcePreview(ctx,memory,'chapter:long',6,0);
  const second=sourcePreview(ctx,memory,'chapter:long',6,5);
  const third=sourcePreview(ctx,memory,'chapter:long',6,10);
  assert.deepEqual(first.map(x=>x.index),[0,1,2,3,4,5]);
  assert.deepEqual(second.map(x=>x.index),[5,6,7,8,9,10]);
  assert.deepEqual(third.map(x=>x.index),[10,11,12,13]);
});


test('semantic-only history survives a query with no lexical search terms',()=>{
  const {ctx,memory}=fixture();
  assert.deepEqual(searchTerms('嗯'),[]);
  const result=selectHistory(ctx,memory,'嗯',[{key:'floor:1',score:.94}],5);
  assert.equal(result.length,1);
  assert.equal(result[0].key,'floor:1');
  assert.ok(result[0].from.includes('semantic'));
});


test('full entity names outweigh nearby generic Chinese ngrams without downranking old plot clues',()=>{
  const chat=[
    {is_user:false,mes:'通用的调查故事',swipe_id:0},
    {is_user:false,mes:'独特物件登场',swipe_id:0}
  ];
  let memory=freshMemory();
  memory=commitLeaf(memory,0,messageFingerprint(chat[0]),normalizeDelta({summary:'调查许多旧线索'}));
  memory=commitLeaf(memory,1,messageFingerprint(chat[1]),normalizeDelta({summary:'遇见一件普通物品',items:[{op:'add',name:'苍雷灵珠',owner:'少女'}]}));
  const ctx={chat,chatMetadata:{[META_KEY]:memory},getCurrentChatId:()=> 'entity-rank'};
  const results=selectHistory(ctx,memory,'苍雷灵珠后来怎样了',[],2);
  assert.equal(results[0].key,'floor:1');
});

test('a generation uses one validation sweep and fresh edits invalidate summary and source',async()=>{
  const {recallHistory}=await import('../retrieval-local.js');
  const {ctx,memory}=fixture();
  // Each AI swipe is read once during fingerprinting; count only the unrelated
  // middle floor, which cannot contribute a quotation about the ring.
  let reads=0;
  Object.defineProperty(ctx.chat[3],'swipe_id',{get(){reads++;return 0;}});
  const history=recallHistory(ctx,memory,'蓝宝石戒指',[],5,3);
  assert.equal(reads,1);
  assert.ok(history.some(x=>x.key==='source:1'));
  assert.ok(!history.some(x=>x.key==='floor:1'));
  ctx.chat[0].mes='收回刚才说的话，不再送任何东西。';
  ctx.chat.splice(5,1);
  const edited=recallHistory(ctx,memory,'蓝宝石戒指',[{key:'chapter:b'},{key:'floor:1'}],5,3);
  assert.ok(!edited.some(x=>/^(source:1|floor:1|source:5|floor:5|chapter:[ab])$/.test(x.key)));
  ctx.getCurrentChatId=()=> 'different-chat-no-memories';
  ctx.chatMetadata={[META_KEY]:freshMemory()};
  assert.deepEqual(recallHistory(ctx,ctx.chatMetadata[META_KEY],'戒指',[],5,3),[]);
});

test('source excerpts keep Unicode, score ordering and recent-first ties when clipping only the winners',()=>{
  const chat=['验签 ＡＢＣ','验签','验签 ＡＢＣ'].map((suffix,i)=>({mes:'👩‍🌾，'.repeat(150)+suffix+'。 '+i}));
  let memory=freshMemory();
  for(let i=0;i<chat.length;i++){
    const msg=chat[i];
    memory=commitLeaf(memory,i,messageFingerprint(msg),normalizeDelta({summary:'验签记录 ABC',
      items:[{op:i?'update':'add',name:'通行证',status:'归档'+i,evidence:msg.mes.slice(-12)}]},msg.mes),userFingerprint(chat,i),true);
  }
  const ctx={chat},key=[...searchIndex(ctx,memory).docs.keys()].find(k=>k.startsWith('entity:'));
  const query='验签 ABC',all=sourceEvidence(ctx,memory,{key},query,3);
  assert.deepEqual(all.map(r=>r.index),[2,0,1]);
  assert.deepEqual(sourceEvidence(ctx,memory,{key},query,1),all.slice(0,1));
  assert.ok(all[0].text.endsWith('验签 ＡＢＣ。 2'));
});
