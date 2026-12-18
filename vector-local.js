// Standalone browser-side embeddings, completely independent from SillyTavern's secret vault.
// Cache is rebuildable; canonical summaries always remain in chat metadata.
import {META_KEY,hashText,leafValid,validChapters,deriveState,externalVisibilitySignature} from './core.js';
const DB='story-memory-embeddings-v1',TABLE='entries';
let opening;
function db(){
  if(typeof indexedDB==='undefined')throw Error('当前浏览器不支持向量索引存储');
  if(!opening)opening=new Promise((resolve,reject)=>{
    const req=indexedDB.open(DB,1);
    req.onupgradeneeded=()=>{
      if(!req.result.objectStoreNames.contains(TABLE))req.result.createObjectStore(TABLE,{keyPath:'id'});
    };
    req.onsuccess=()=>resolve(req.result);
    req.onerror=()=>reject(Error('向量索引无法打开'));
  }).catch(e=>{opening=null;throw e;});
  return opening;
}
// Query-time scope cache: avoid cloning the entire IndexedDB vector collection
// before every user message. Bound both age and number of retained chat scopes.
const scopeRows=new Map(),SCOPE_CACHE_TTL=30000,MAX_SCOPE_CACHES=2;
const MAX_SCOPE_CACHE_BYTES=48*1024*1024;
function rememberRows(prefix,records){
  // Keep large worlds usable without pinning hundreds of MB of embeddings in JS heap.
  let bytes=0;
  for(const row of records){
    bytes+=(row.vector?.byteLength||row.vector?.length*8||0)+String(row.text||'').length*2+120;
    if(bytes>MAX_SCOPE_CACHE_BYTES){scopeRows.delete(prefix);return;}
  }
  scopeRows.delete(prefix);scopeRows.set(prefix,{records,at:Date.now()});
  while(scopeRows.size>MAX_SCOPE_CACHES)scopeRows.delete(scopeRows.keys().next().value);
}
function invalidateRows(ids){
  for(const id of ids){
    const separator=String(id).indexOf(':');
    if(separator>=0)scopeRows.delete(String(id).slice(0,separator+1));
  }
}
async function rows(prefix){
  const hit=scopeRows.get(prefix);
  if(hit&&Date.now()-hit.at<SCOPE_CACHE_TTL){
    scopeRows.delete(prefix);scopeRows.set(prefix,hit);
    return hit.records;
  }
  const database=await db();
  return new Promise((resolve,reject)=>{
    const store=database.transaction(TABLE,'readonly').objectStore(TABLE);
    const range=typeof IDBKeyRange!=='undefined'?IDBKeyRange.bound(prefix,prefix+'\uffff'):undefined;
    const req=store.getAll(range);
    req.onsuccess=()=>{
      const records=req.result.filter(x=>x.id.startsWith(prefix));
      rememberRows(prefix,records);resolve(records);
    };
    req.onerror=()=>reject(Error('向量索引读取失败'));
  });
}
async function write(additions=[],removals=[]){
  if(!additions.length&&!removals.length)return;
  const database=await db();
  return new Promise((resolve,reject)=>{
    const tx=database.transaction(TABLE,'readwrite'),store=tx.objectStore(TABLE);
    for(const id of removals)store.delete(id);
    for(const item of additions)store.put(item);
    tx.oncomplete=()=>{invalidateRows([...additions.map(x=>x.id),...removals]);resolve();};
    tx.onerror=()=>reject(Error('向量索引保存失败'));
  });
}
export function embeddingEndpoint(url){
  let u;
  try{u=new URL(String(url||'').trim());}catch{throw Error('请填写有效的 Embedding API 地址');}
  if(!['https:','http:'].includes(u.protocol)||u.username||u.password||u.search||u.hash)throw Error('Embedding API 地址无效');
  const base=u.href.replace(/\/+$/,'').replace(/\/(?:embeddings|rerank|chat\/completions)$/i,'');
  return base+'/embeddings';
}
export async function embed(settings,texts,signal){
  if(!texts?.length)return [];
  if(signal?.aborted)throw Error('向量请求已取消');
  const cfg=settings.vector||{};
  if(!cfg.key?.trim()||!cfg.model?.trim())throw Error('请配置独立向量 API Key 和模型');
  const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),20000);
  const cancel=()=>controller.abort();
  signal?.addEventListener('abort',cancel,{once:true});
  try{
    const response=await fetch(embeddingEndpoint(cfg.url),{
      method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+cfg.key.trim()},
      body:JSON.stringify({model:cfg.model,input:texts}),signal:controller.signal
    });
    if(!response.ok)throw Error('Embedding 请求失败（HTTP '+response.status+'）');
    const result=await response.json();
    if(!Array.isArray(result?.data))throw Error('Embedding 返回格式错误');
    const data=result.data;
    if(data.length!==texts.length)throw Error('Embedding 返回数量不一致');
    // Some compatible endpoints omit every index and return the input order.
    // If indices are present, require a permutation; a partial or duplicate
    // index would bind an embedding to the wrong archive or summary.
    const indexed=data.some(row=>row&&Object.hasOwn(row,'index'));
    const ordered=new Array(data.length);
    for(const [position,row] of data.entries()){
      const index=indexed?row?.index:position;
      if(!Number.isInteger(index)||index<0||index>=data.length||ordered[index]!==undefined)
        throw Error('Embedding 返回索引不合法');
      ordered[index]=row??null;
    }
    return ordered.map(x=>{
      const v=x?.embedding;
      if(!Array.isArray(v)||!v.length||v.length>8192||!v.every(Number.isFinite))throw Error('Embedding 向量不合法');
      return v;
    });
  }catch(e){
    if(controller.signal.aborted&&!signal?.aborted)throw Error('Embedding 请求超时');
    if(e instanceof TypeError)throw Error('Embedding 连接失败，请检查跨域 CORS 和地址');
    throw e;
  }finally{clearTimeout(timer);signal?.removeEventListener('abort',cancel);}
}
// IndexedDB can structured-clone typed arrays; Float32 reduces stored vector bytes.
// Older Array<number> cache entries remain readable through cosine().
export function normalizeEmbedding(v){
  let squared=0;
  for(const n of v)squared+=n*n;
  const length=Math.sqrt(squared),out=new Float32Array(v.length);
  if(length)for(let i=0;i<v.length;i++)out[i]=v[i]/length;
  return out;
}
export function cosine(a,b){
  if(a.length!==b.length)return -1;
  let sum=0;for(let i=0;i<a.length;i++)sum+=a[i]*b[i];return sum;
}
/** Standard /v1/rerank endpoint, sharing the independent embedding provider credentials. */
export function rerankEndpoint(url){
  return embeddingEndpoint(url).replace(/\/embeddings$/,'/rerank');
}
export async function rerankCandidates(settings,query,ranked,signal){
  if(!ranked?.length||!settings.vector?.rerankEnabled)return ranked||[];
  const cfg=settings.vector;
  if(!cfg.key?.trim()||!cfg.rerankModel?.trim())throw Error('请配置重排模型和向量 API Key');
  if(signal?.aborted)throw Error('重排已取消');
  const controller=new AbortController(),cancel=()=>controller.abort();
  const timer=setTimeout(()=>controller.abort(),12000);
  signal?.addEventListener('abort',cancel,{once:true});
  try{
    const response=await fetch(rerankEndpoint(cfg.url),{
      method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+cfg.key.trim()},
      body:JSON.stringify({model:cfg.rerankModel.trim(),query:String(query).slice(-1800),
        documents:ranked.map(x=>String(x.text||'').slice(0,2400)),
        top_n:ranked.length,return_documents:false}),signal:controller.signal
    });
    if(!response.ok)throw Error('重排请求失败（HTTP '+response.status+'）');
    const data=await response.json();
    if(!Array.isArray(data?.results)||!data.results.length)throw Error('重排结果无效');
    const seen=new Set(),sorted=[];
    for(const hit of data.results){
      const i=hit?.index,score=hit?.relevance_score;
      if(!Number.isInteger(i)||i<0||i>=ranked.length||seen.has(i)||!Number.isFinite(score))
        throw Error('重排结果索引或分数不合法');
      seen.add(i);sorted.push({...ranked[i],rerankScore:score});
    }
    // Some providers return partial rankings. Retain all missing candidates in vector order.
    return [...sorted.sort((a,b)=>b.rerankScore-a.rerankScore),...ranked.filter((_,i)=>!seen.has(i))];
  }finally{
    clearTimeout(timer);signal?.removeEventListener('abort',cancel);
  }
}
export function scopeId(ctx,settings){
  const chat=ctx?.getCurrentChatId?.();
  if(!chat)throw Error('请先打开聊天');
  const scope=[ctx.groupId||'',ctx.characterId||'',chat,settings.vector?.url||'',settings.vector?.model||''].join('|');
  return hashText(scope)+hashText([...scope].reverse().join(''))+':';
}
const ENTITY_LABELS={items:'物品',scenes:'场景',characters:'人物',plans:'计划'};
function entityDocument(kind,entity){
  const data={类型:ENTITY_LABELS[kind],名称:entity.name};
  for(const field of ['description','location','owner','quantity','status','relationship','presence','time']){
    if(entity[field]!==undefined&&entity[field]!==null&&entity[field]!=='')data[field]=entity[field];
  }
  if(Array.isArray(entity.aliases)&&entity.aliases.length)data.别名=entity.aliases;
  if(Array.isArray(entity.knowledge)&&entity.knowledge.length)
    data.知情记录=entity.knowledge.map(x=>({事实:x.fact,态度:x.stance,来源:x.provenance}));
  return JSON.stringify(data).slice(0,6000);
}
export function candidates(ctx,memory){
  const result=[];
  for(const [key,leaf] of Object.entries(memory.leaves||{})){
    const i=Number(key);
    if(!leafValid(memory,ctx.chat,i)||!leaf.summary?.trim())continue;
    result.push({key:'floor:'+i,text:leaf.summary,kind:'floor'});
  }
  for(const chapter of validChapters(memory,ctx.chat||[])){
    if(chapter.summary?.trim())result.push({key:chapter.id,text:chapter.summary,kind:'chapter'});
  }
  const state=deriveState(memory,ctx.chat||[]);
  for(const kind of Object.keys(ENTITY_LABELS)){
    for(const entity of state[kind]||[]){
      if(entity.manual||!entity.entity_id)continue;
      const text=entityDocument(kind,entity);
      if(text)result.push({key:'entity:'+kind+':'+entity.entity_id,text,kind:'entity'});
    }
    for(const note of memory.manual?.[kind]||[]){
      if(!note?.id||!note.text?.trim())continue;
      const text=JSON.stringify({类型:ENTITY_LABELS[kind],人工补充:note.text}).slice(0,6000);
      result.push({key:'manual:'+kind+':'+note.id,text,kind:'manual'});
    }
  }
  return result.filter(x=>x.text?.trim());
}
/**
 * Full indexing remains available for initial backfill. Automatic maintenance can
 * select only changed keys/kinds while still pruning stale rows from this chat.
 */
export async function indexSummaries(ctx,memory,settings,signal,options=null){
  if(!settings.vector?.enabled)return 0;
  const prefix=scopeId(ctx,settings),stored=await rows(prefix);
  const records=candidates(ctx,memory),lookup=new Map(stored.map(x=>[x.id,x]));
  let visibility=externalVisibilitySignature(ctx.chat),liveText=null;
  const desired=new Set(records.map(x=>prefix+x.key));
  const stale=stored.filter(x=>!desired.has(x.id)).map(x=>x.id);
  const full=!options||options.full===true;
  const keys=new Set(options?.keys||[]),kinds=new Set(options?.refreshKinds||[]);
  let changed=records.filter(row=>(full||keys.has(row.key)||kinds.has(row.kind))&&(()=>{
    const cached=lookup.get(prefix+row.key);
    return !cached||cached.hash!==hashText(row.text);
  })());
  const cap=Number(options?.maxRecords);
  if(Number.isSafeInteger(cap)&&cap>0)changed=changed.reverse().slice(0,Math.min(60,cap));
  let count=0;
  for(let i=0;i<changed.length;i+=6){
    if(signal?.aborted)break;
    const currentVisibility=externalVisibilitySignature(ctx.chat);
    if(currentVisibility!==visibility){
      visibility=currentVisibility;
      liveText=new Map(candidates(ctx,memory).map(row=>[row.key,row.text]));
    }
    const batch=changed.slice(i,i+6).filter(row=>!liveText||liveText.get(row.key)===row.text);
    if(!batch.length)continue;
    const vectors=await embed(settings,batch.map(x=>x.text),signal);
    if(signal?.aborted||prefix!==scopeId(ctx,settings))return count;
    const latest=ctx.chatMetadata?.[META_KEY]||memory;
    // Never write embeddings computed from a superseded metadata snapshot.
    if(latest!==memory)return count;
    await write(batch.map((item,j)=>({
      id:prefix+item.key,hash:hashText(item.text),key:item.key,text:item.text,kind:item.kind,
      vector:normalizeEmbedding(vectors[j])
    })));
    count+=batch.length;
  }
  if(signal?.aborted||prefix!==scopeId(ctx,settings))return count;
  const latest=ctx.chatMetadata?.[META_KEY]||memory;
  if(latest!==memory)return count;
  if(stale.length)await write([],stale);
  return count;
}
/** Cheap preselection and fail-open rerank, independently testable without IndexedDB. */
export async function selectRecallHits(settings,query,ranked,signal){
  const limit=Math.max(1,Math.min(10,Number(settings.vector?.topK)||5));
  if(!settings.vector?.rerankEnabled||ranked.length<2)return ranked.slice(0,limit);
  const pool=Math.max(limit,Math.min(30,Number(settings.vector.rerankCandidates)||15));
  try{return (await rerankCandidates(settings,query,ranked.slice(0,pool),signal)).slice(0,limit);}
  catch{return ranked.slice(0,limit);} // Never lose vector candidates if rerank is unavailable.
}
/** Fixed-size top-K avoids sorting and allocating a row for every stored vector. */
export function topVectorMatches(cached,current,target,threshold,limit){
  const cap=Math.max(1,Math.min(30,Math.trunc(Number(limit)||5))),best=[];
  for(const row of cached){
    if(current.get(row.key)!==row.text)continue;
    const score=cosine(target,row.vector);
    if(!Number.isFinite(score)||score<threshold||best.length>=cap&&score<=best.at(-1).score)continue;
    let place=best.findIndex(item=>score>item.score);
    if(place<0)place=best.length;
    best.splice(place,0,{text:row.text,score,key:row.key});
    if(best.length>cap)best.pop();
  }
  return best;
}
export function similarityThreshold(value){
  if(value===null||value===undefined||value==='')return 0.35;
  const raw=Number(value);
  return Math.max(-1,Math.min(1,Number.isFinite(raw)?raw:0.35));
}
export async function recall(ctx,memory,settings,query,signal,keepFallback){
  if(!settings.vector?.enabled||!query?.trim())return [];
  const prefix=scopeId(ctx,settings);
  const [q]=await embed(settings,[query.slice(-1800)],signal),target=normalizeEmbedding(q);
  const cached=await rows(prefix);
  if(signal?.aborted)return [];
  // Native hides can change source eligibility without updating metadata.
  const current=new Map(candidates(ctx,memory).map(x=>[x.key,x.text]));
  const threshold=similarityThreshold(settings.vector.threshold);
  const limit=Math.max(1,Math.min(10,Number(settings.vector.topK)||5));
  const pool=settings.vector.rerankEnabled?Math.max(limit,Math.min(30,Number(settings.vector.rerankCandidates)||15)):limit;
  const ranked=topVectorMatches(cached,current,target,threshold,pool);
  if(settings.vector.rerankEnabled&&ranked.length>=2)keepFallback?.(ranked.slice(0,limit));
  return selectRecallHits(settings,query,ranked,signal);
}
