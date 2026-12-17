import test from 'node:test';
import assert from 'node:assert/strict';
import {commitLeaf,defaultSettings,freshMemory,messageFingerprint,normalizeDelta} from '../core.js';
import {recallWithDeadline} from '../recall-deadline.js';
import {embed,indexSummaries,recall} from '../vector-local.js';
import {VectorIndexScheduler} from '../vector-index-scheduler.js';

const deferred=()=>{
  let resolve,reject;
  const promise=new Promise((ok,no)=>{resolve=ok;reject=no;});
  return {promise,resolve,reject};
};

function settings(){
  const cfg=defaultSettings();
  cfg.vector.enabled=true;
  cfg.vector.key='synthetic-key';
  return cfg;
}

test('recall keeps bounded cosine hits at a stalled reranker deadline, even before reranker resolves',async()=>{
  const originals={fetch:globalThis.fetch,indexedDB:globalThis.indexedDB,IDBKeyRange:globalThis.IDBKeyRange};
  const stored=new Map(),stall=deferred(),rerankStarted=deferred();
  const request=fn=>{
    const req={};queueMicrotask(()=>{req.result=fn();req.onsuccess?.();});return req;
  };
  const database={objectStoreNames:{contains:()=>true},transaction:()=>{
    const tx={};
    tx.objectStore=()=>({
      getAll:range=>request(()=>[...stored.values()].filter(v=>v.id>=range.min&&v.id<=range.max)),
      put:row=>{stored.set(row.id,row);queueMicrotask(()=>tx.oncomplete?.());},
    });
    return tx;
  }};
  globalThis.indexedDB={open:()=>request(()=>database)};
  globalThis.IDBKeyRange={bound:(min,max)=>({min,max})};
  let verdict='stalled';
  globalThis.fetch=async (url,options)=>{
    if(url.endsWith('/rerank')){
      rerankStarted.resolve(options.signal);
      return verdict==='stalled'?stall.promise:{ok:true,json:async()=>({results:[{index:1,relevance_score:.9}]})};
    }
    const {input}=JSON.parse(options.body);
    return {ok:true,json:async()=>({data:input.map((text,index)=>({
      index,embedding:text==='第二个线索摘要'?[3,1]:[1,0],
    }))})};
  };
  try{
    const chat=[{mes:'第一个线索'},{mes:'第二个线索'}];
    const ctx={chat,getCurrentChatId:()=> 'audit-rerank-deadline'};
    const memory=chat.reduce((m,row,i)=>commitLeaf(m,i,messageFingerprint(row),normalizeDelta({summary:row.mes+'摘要'})),freshMemory());
    const cfg=settings();cfg.vector.rerankEnabled=true;cfg.vector.topK=1;
    assert.equal(await indexSummaries(ctx,memory,cfg),2);
    const run=(signal,keepFallback)=>recall(ctx,memory,cfg,'线索',signal,keepFallback);
    const pending=recallWithDeadline(run,120);
    const deadlineHits=await pending;
    assert.deepEqual(deadlineHits.map(x=>x.key),['floor:0']);
    assert.equal((await rerankStarted.promise).aborted,true);
    verdict='fast';
    const reranked=await recallWithDeadline(run,400);
    assert.deepEqual(reranked.map(x=>x.key),['floor:1']);
    assert.equal(reranked[0].rerankScore,.9);
  }finally{
    stall.resolve({ok:true,json:async()=>({results:[{index:1,relevance_score:.9}]})});
    Object.assign(globalThis,originals);
  }
});

test('embedding reorders valid indices, rejects duplicates and can use index-less array order',async()=>{
  const oldFetch=globalThis.fetch;
  let reply;
  globalThis.fetch=async()=>({ok:true,json:async()=>({data:reply})});
  const cfg=settings();
  try{
    reply=[{index:1,embedding:[0,1]},{index:0,embedding:[1,0]}];
    assert.deepEqual(await embed(cfg,['甲','乙']),[[1,0],[0,1]]);
    reply=[{index:0,embedding:[1,0]},{index:0,embedding:[0,1]}];
    await assert.rejects(embed(cfg,['甲','乙']),/索引不合法/);
    reply=[{index:0,embedding:[1,0]},{embedding:[0,1]}];
    await assert.rejects(embed(cfg,['甲','乙']),/索引不合法/);
    reply=[{index:0,embedding:[1,0]},{index:3,embedding:[0,1]}];
    await assert.rejects(embed(cfg,['甲','乙']),/索引不合法/);
    reply=[{embedding:[0,1]},{embedding:[1,0]}];
    assert.deepEqual(await embed(cfg,['甲','乙']),[[0,1],[1,0]]);
  }finally{globalThis.fetch=oldFetch;}
});

const chat=(characterId=0,metadata={})=>({getCurrentChatId:()=> 'same-file-name',characterId,chatMetadata:metadata,chat:[]});

test('manual indexing after a busy wait never starts in a different chat with the same filename',async()=>{
  let current=chat();
  const release=deferred(),cfg=settings(),calls=[];
  const v=new VectorIndexScheduler(()=>current,()=>cfg,(ctx,_memory,_cfg,_signal,opts)=>{
    calls.push([ctx.characterId,Boolean(opts)]);
    return opts?release.promise:Promise.resolve(1);
  });
  v.dirty=true;
  const bg=v.flush();
  const stale=v.rebuild();
  current=chat(1);
  release.resolve(0);
  await Promise.all([bg,assert.rejects(stale,/取消/)]);
  assert.deepEqual(calls,[[0,true]]);
  assert.equal(await v.rebuild(),1);
  assert.deepEqual(calls,[[0,true],[1,false]]);
  assert.equal(v.status().busy,false);
});

test('manual indexing joins double clicks while waiting for background and while actively indexing',async()=>{
  const current=chat(),bgRelease=deferred(),started=deferred(),finish=deferred(),cfg=settings();
  let manual=0;
  const v=new VectorIndexScheduler(()=>current,()=>cfg,(_ctx,_memory,_cfg,_signal,opts)=>{
    if(opts)return bgRelease.promise;
    manual++;
    started.resolve();
    return finish.promise;
  });
  v.dirty=true;
  const bg=v.flush(),first=v.rebuild();
  const repeated=v.rebuild();
  assert.equal(first,repeated);
  bgRelease.resolve(0);
  await started.promise;
  assert.equal(v.status().busy,true);
  assert.equal(v.rebuild(),first);
  finish.resolve(4);
  await bg;
  assert.deepEqual(await Promise.all([first,repeated]),[4,4]);
  assert.equal(manual,1);
  assert.deepEqual(v.status(),{enabled:true,busy:false,pending:false,error:'',lastCount:4});
});

test('manual indexing cancellation during a wait does not start the same filename after metadata was replaced',async()=>{
  let current=chat();
  const release=deferred(),cfg=settings();
  let manual=0;
  const v=new VectorIndexScheduler(()=>current,()=>cfg,(_ctx,_memory,_cfg,_signal,opts)=>{
    if(opts)return release.promise;
    manual++;
    return Promise.resolve(1);
  });
  v.dirty=true;
  const bg=v.flush(),stale=v.rebuild();
  current=chat(0);
  v.cancel();
  const replacement=v.rebuild();
  release.resolve(0);
  await Promise.all([assert.rejects(stale,/取消/),bg]);
  assert.equal(await replacement,1);
  assert.equal(manual,1);
});
