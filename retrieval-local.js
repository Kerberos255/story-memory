import {chatScopeKey} from './chat-scope.js';
// Local search index and source tracing. Kept in memory and rebuilt from chat metadata.
import {META_KEY,leafValid,validChapters,floorUserMessages,deriveState,entityRemovalSignature} from './core.js';

const snapshots=new Map(),MAX_SCOPES=2;
const STOP=new Set(['继续','然后','接着','好的','好吧','嗯','哦','啊','再说','开始','下一步','现在','怎么','什么','那个','这个','这里','那里','就是','还是','我们','你们','他们','她们','一个','一下','已经','可以','没有','是否','时候','如果','因为','所以','知道','觉得','一点']);
const folded=text=>String(text||'').normalize('NFKC').toLowerCase();
const ngram=(text)=>{
  const result=new Set(),chunks=folded(text)
    .match(/[\p{Script=Han}]{2,}|[a-z0-9_]{2,}/gu)||[];
  for(const chunk of chunks.slice(0,1000)){
    if(STOP.has(chunk))continue;
    if(!/[\p{Script=Han}]/u.test(chunk)){result.add(chunk);continue;}
    if(chunk.length<=4)result.add(chunk);
    for(let i=0;i<chunk.length-1;i++){
      const word=chunk.slice(i,i+2);
      if(!STOP.has(word))result.add(word);
    }
  }
  return [...result].slice(0,250);
};
export const searchTerms=text=>ngram(String(text||'').slice(-1100));
function content(row,kind){
  if(kind==='chapter')return String(row.summary||'');
  const details=[];
  for(const values of Object.values(row.delta||{})){
    if(!Array.isArray(values))continue;
    for(const item of values.slice(0,35)){
      if(item?.name)details.push([item.name,item.description,item.owner,item.location,item.status,
        ...(Array.isArray(item.knowledge)?item.knowledge.map(k=>k?.fact):[])].filter(Boolean).join(' '));
    }
  }
  return [String(row.summary||''),...details].join(' ').slice(0,4500);
}
function entityNames(row){
  const names=new Set();let mutable=false;
  for(const list of Object.values(row.delta||{})){
    if(!Array.isArray(list))continue;
    for(const item of list.slice(0,35)){
      const name=String(item?.name||'').normalize('NFKC').toLowerCase().trim();
      if(name.length>=2&&name.length<=60&&!STOP.has(name))names.add(name);
      if(item?.status||item?.owner||item?.location)mutable=true;
    }
  }
  return {names:[...names],mutable};
}
const ENTITY_LABELS={items:'物品',scenes:'场景',characters:'人物',plans:'计划'};
function entitySearchText(kind,entity){
  const data={类型:ENTITY_LABELS[kind],名称:entity.name};
  for(const field of ['description','location','owner','quantity','status','relationship','presence','time']){
    if(entity[field]!==undefined&&entity[field]!==null&&entity[field]!=='')data[field]=entity[field];
  }
  if(Array.isArray(entity.aliases)&&entity.aliases.length)data.别名=entity.aliases;
  if(Array.isArray(entity.knowledge)&&entity.knowledge.length)
    data.知情记录=entity.knowledge.map(x=>({事实:x.fact,态度:x.stance,来源:x.provenance}));
  return JSON.stringify(data).slice(0,6000);
}
function allDocs(memory,chat,floors){
  const next=new Map();
  for(const [id,leaf] of Object.entries(memory.leaves||{})){
    if(!leaf?.summary)continue;
    const i=Number(id);if(!Number.isInteger(i)||i<0)continue;
    const key='floor:'+i;
    next.set(key,{key,summary:leaf.summary,searchText:content(leaf,'floor'),kind:'floor',sourceIndex:i,...entityNames(leaf)});
  }
  for(const c of memory.chapters||[]){
    if(!c?.id||!c.summary)continue;
    next.set(c.id,{key:c.id,summary:c.summary,searchText:content(c,'chapter'),kind:'chapter'});
  }
  const state=deriveState(memory,chat||[],floors);
  for(const kind of Object.keys(ENTITY_LABELS)){
    for(const entity of state[kind]||[]){
      if(entity.manual||!entity.entity_id)continue;
      const key='entity:'+kind+':'+entity.entity_id;
      const sourceFloors=[...new Set((entity.history||[]).map(x=>x.floor).filter(Number.isSafeInteger))].sort((a,b)=>b-a);
      const names=[entity.name,...(entity.aliases||[])].map(x=>String(x||'').normalize('NFKC').toLowerCase().trim())
        .filter(x=>x.length>=2&&x.length<=60&&!STOP.has(x));
      const searchText=entitySearchText(kind,entity);
      next.set(key,{key,summary:searchText,searchText,kind:'entity',sourceIndex:entity.sourceIndex,
        sourceFloors,names,mutable:true});
    }
    for(const note of memory.manual?.[kind]||[]){
      if(!note?.id||!note.text?.trim())continue;
      const key='manual:'+kind+':'+note.id;
      const searchText=JSON.stringify({类型:ENTITY_LABELS[kind],人工补充:note.text}).slice(0,6000);
      next.set(key,{key,summary:searchText,searchText,kind:'manual',sourceFloors:[],
        names:[String(note.text).normalize('NFKC').toLowerCase().trim()],mutable:false});
    }
  }
  return next;
}
function collectValidFloors(memory,chat){
  const valid=new Set();
  for(const key of Object.keys(memory.leaves||{})){
    const index=Number(key);
    if(Number.isSafeInteger(index)&&leafValid(memory,chat,index))valid.add(index);
  }
  return valid;
}
function reconcile(previous,memory,chat,chatSignature,floors){
  const index=previous||{docs:new Map(),postings:new Map(),revision:-1,source:null};
  if(index.source===memory&&index.chatSignature===chatSignature)return index;
  const fresh=allDocs(memory,chat,floors);
  for(const [key,row] of index.docs){
    const next=fresh.get(key);
    if(next&&next.searchText===row.searchText){
      // Text-equivalent rows can still have different source floors and metadata.
      index.docs.set(key,{...next,terms:row.terms});
      continue;
    }
    for(const term of row.terms){
      const posting=index.postings.get(term);posting?.delete(key);
      if(!posting?.size)index.postings.delete(term);
    }
    index.docs.delete(key);
  }
  for(const [key,row] of fresh){
    if(index.docs.has(key))continue;
    const terms=ngram(row.searchText);
    index.docs.set(key,{...row,terms});
    for(const term of terms){
      if(!index.postings.has(term))index.postings.set(term,new Set());
      index.postings.get(term).add(key);
    }
  }
  index.revision=memory.revision;index.source=memory;index.chatSignature=chatSignature;
  return index;
}
function indexed(ctx,source,chat,floors){
  const key=chatScopeKey(ctx),signature=[...floors].sort((a,b)=>a-b).join(',')+';'+entityRemovalSignature(source,chat);
  if(!key)return reconcile(null,source,chat,signature,floors);
  const updated=reconcile(snapshots.get(key),source,chat,signature,floors);
  snapshots.delete(key);snapshots.set(key,updated);
  while(snapshots.size>MAX_SCOPES)snapshots.delete(snapshots.keys().next().value);
  return updated;
}
export function searchIndex(ctx,memory){
  const source=ctx?.chatMetadata?.[META_KEY]||memory,chat=ctx?.chat||[];
  return indexed(ctx,source,chat,collectValidFloors(source,chat));
}
// Shared only by synchronous steps in one lookup, never across an await
// or between requests, so chat edits must pass a fresh validation.
function historySnapshot(ctx,memory){
  const chat=ctx?.chat||[],source=ctx?.chatMetadata?.[META_KEY]||memory;
  const floors=collectValidFloors(memory,chat);
  const idx=indexed(ctx,source,chat,source===memory?floors:collectValidFloors(source,chat));
  return {idx,chat,floors,chapters:new Set(validChapters(memory,chat,floors).map(x=>x.id))};
}
function validKey(key,{floors,chapters,idx}){
  if(key.startsWith('floor:'))return floors.has(Number(key.slice(6)));
  if(key.startsWith('entity:')||key.startsWith('manual:'))return idx.docs.has(key);
  return chapters.has(key);
}
function rankWords(index,terms){
  const scores=new Map(),count=index.docs.size;
  for(const term of terms){
    const set=index.postings.get(term);if(!set)continue;
    const idf=Math.log(1+(count+1)/(set.size+1));
    for(const id of set)scores.set(id,(scores.get(id)||0)+idf);
  }
  return scores;
}
function rankLexical(snapshot,terms,limit){
  const {idx}=snapshot;
  return [...rankWords(idx,terms)].sort((a,b)=>b[1]-a[1])
    .filter(([key])=>validKey(key,snapshot))
    .slice(0,Math.max(1,Math.min(40,limit)))
    .map(([key,score])=>({...idx.docs.get(key),score}));
}
export function lexicalSearch(ctx,memory,query,limit=18){
  const terms=searchTerms(query);
  return terms.length?rankLexical(historySnapshot(ctx,memory),terms,limit):[];
}
/** Combine lexical and semantic candidates without a second model request. */
export function selectHistory(ctx,memory,query,semantic=[],limit=5){
  const terms=searchTerms(query);
  if(!terms.length&&!semantic.length)return [];
  return selectWithSnapshot(historySnapshot(ctx,memory),query,terms,semantic,limit);
}
function selectWithSnapshot(snapshot,query,terms,semantic,limit){
  const {idx,chat}=snapshot;
  const lex=terms.length?rankLexical(snapshot,terms,30):[];
  const merged=new Map();
  const include=(key,rank,source)=>{
    const row=idx.docs.get(key);
    if(!row||!validKey(key,snapshot))return;
    const prev=merged.get(key)||{...row,rank:0,from:[]};
    prev.rank+=1/(12+rank)*(source==='keyword'?1.2:1);
    prev.from.push(source);merged.set(key,prev);
  };
  lex.forEach((r,i)=>include(r.key,i,'keyword'));
  semantic.forEach((r,i)=>include(r.key,i,'semantic'));
  const normalizedQuery=String(query||'').normalize('NFKC').toLowerCase();
  const latest=chat.length||1;
  for(const row of merged.values()){
    const matched=(row.names||[]).filter(name=>normalizedQuery.includes(name));
    // Prefer exact names (unique NPCs, objects, places) over shared Chinese bigrams.
    if(matched.length)row.rank+=Math.min(0.26,matched.reduce((sum,name)=>sum+0.09+Math.min(name.length,12)*0.012,0));
    // Only current mutable state gains mild recency preference; old plot clues do not decay.
    if(matched.length&&row.mutable&&Number.isInteger(row.sourceIndex))
      row.rank+=0.025*Math.max(0,Math.min(1,row.sourceIndex/latest));
  }
  return [...merged.values()].sort((a,b)=>b.rank-a.rank||
    (b.sourceIndex??-1)-(a.sourceIndex??-1))
    .slice(0,Math.max(1,Math.min(10,Number(limit)||5)));
}
function childFloor(key,memory,idx,terms,limit=3){
  const chapters=new Map((memory.chapters||[]).map(c=>[c.id,c]));
  const picked=[],seen=new Set(),queue=[key];
  let visited=0;
  while(queue.length&&visited++<220&&picked.length<48){
    const id=queue.shift();
    if(seen.has(id))continue;seen.add(id);
    if(id.startsWith('floor:')){
      const i=Number(id.slice(6));
      if(Number.isInteger(i))picked.push(i);
      continue;
    }
    const chapter=chapters.get(id);
    if(!chapter)continue;
    const children=(chapter.children||[]).map(id=>{
      const text=folded(idx.docs.get(id)?.searchText);
      return {id,score:terms.reduce((n,t)=>n+(text.includes(t)?1:0),0)};
    }).sort((a,b)=>b.score-a.score);
    queue.unshift(...children.map(child=>child.id));
  }
  return picked.slice(0,Math.max(3,limit*7));
}
let evidenceSegmenter;
function excerpt(source,searchable,point,maxChars){
  let originalAt=point;
  if(source.normalize('NFKC')!==source||searchable.length!==source.length){
    // NFKC/case folding can expand one grapheme or contract several code
    // units; use normalized positions for matching, but quote original text.
    evidenceSegmenter??=new Intl.Segmenter();
    let offset=0;
    for(const {segment,index} of evidenceSegmenter.segment(source)){
      originalAt=index;
      offset+=folded(segment).length;
      if(offset>point)break;
    }
  }
  const start=Math.max(0,originalAt-100),end=Math.min(source.length,start+maxChars);
  return (start?'…':'')+source.slice(start,end)+(end<source.length?'…':'');
}
/** Lookup a small number of original messages, requiring a verified source and relevant wording. */
export function sourceEvidence(ctx,memory,hit,query,maxFloors=3){
  const terms=searchTerms(query);
  if(!terms.length)return [];
  return traceSource(historySnapshot(ctx,memory),memory,hit,terms,maxFloors);
}
function traceSource(snapshot,memory,hit,terms,maxFloors){
  const {idx,chat,floors}=snapshot;
  if(!validKey(hit.key,snapshot))return [];
  const doc=idx.docs.get(hit.key);
  // Entity facts can survive for thousands of floors. Prefer original floors
  // whose text matches the query, not only the most recent 48 updates.
  const sources=doc?.kind==='entity'?[...(doc.sourceFloors||[])]
    .map(index=>{
      const text=folded(idx.docs.get('floor:'+index)?.searchText);
      return {index,match:terms.reduce((n,t)=>n+(text.includes(t)?1:0),0)};
    }).sort((a,b)=>b.match-a.match||b.index-a.index).slice(0,48).map(x=>x.index):
    doc?.kind==='manual'?[]:childFloor(hit.key,memory,idx,terms,maxFloors);
  const matches=[];
  for(const i of sources){
    if(!floors.has(i))continue;
    const msg=chat[i];
    if(!msg||typeof msg.mes!=='string')continue;
    const user=floorUserMessages(chat,i).map(m=>String(m.mes||'')).join('\n');
    const full=(user?'用户：'+user+'\n':'')+'剧情：'+msg.mes;
    const source=full.trim(),searchable=folded(source);
    const found=terms.map(term=>searchable.indexOf(term)).filter(i=>i>=0);
    if(found.length)matches.push({index:i,source,searchable,point:Math.min(...found),
      score:found.length});
  }
  return matches.sort((a,b)=>b.score-a.score||b.index-a.index)
    .slice(0,Math.max(1,Math.min(5,maxFloors)))
    .map(({index,source,searchable,point,score})=>({index,text:excerpt(source,searchable,point,480),score}));
}
export function historyEvidence(ctx,memory,hits,query,maxSources=3){
  const terms=searchTerms(query);
  if(!terms.length||!hits.length||maxSources<=0)return [];
  return traceHistory(historySnapshot(ctx,memory),memory,hits,terms,maxSources);
}
function traceHistory(snapshot,memory,hits,terms,maxSources){
  const output=[],used=new Set();
  for(const hit of hits){
    if(output.length>=maxSources)break;
    const candidates=traceSource(snapshot,memory,hit,terms,maxSources);
    for(const source of candidates){
      if(output.length>=maxSources)break;
      if(used.has(source.index))continue;
      used.add(source.index);
      output.push({key:'source:'+source.index,text:'[原文 #'+source.index+'] '+source.text});
    }
  }
  return output;
}
// Common read path for preview and generation (only generation supplies vectors).
export function recallHistory(ctx,memory,query,semantic=[],maxHits=5,maxSources=3){
  const terms=searchTerms(query);
  if(!terms.length&&!semantic.length)return [];
  const snapshot=historySnapshot(ctx,memory);
  const hits=selectWithSnapshot(snapshot,query,terms,semantic,maxHits);
  const limit=Math.max(0,Math.min(5,Number(maxSources)||0));
  const sources=limit&&terms.length?traceHistory(snapshot,memory,hits,terms,limit):[];
  const seen=new Set(sources.map(source=>source.key));
  return [...sources,...hits.filter(row=>row.kind!=='floor'||!seen.has('source:'+row.sourceIndex))
    .map(row=>({key:row.key,text:'['+
      (row.kind==='floor'?'#'+row.sourceIndex:row.kind==='entity'?'当前实体':
        row.kind==='manual'?'人工记忆':'历史摘要')+'] '+row.summary}))];
}
/** The manual source viewer preserves complete text and pages through all descendants. */
export function sourcePreview(ctx,memory,key,limit=5,offset=0){
  if(key.startsWith('entity:')||key.startsWith('manual:'))return [];
  const snapshot=historySnapshot(ctx,memory),{chat,floors}=snapshot;
  if(!validKey(key,snapshot))return [];
  const chapterById=new Map((memory.chapters||[]).map(c=>[c.id,c]));
  const pageSize=Math.max(1,Math.min(20,Math.trunc(Number(limit)||5)));
  const skip=Math.max(0,Math.trunc(Number(offset)||0));
  const visited=new Set(),stack=[key],rows=[];
  let matched=0;
  while(stack.length&&rows.length<pageSize){
    const id=stack.pop();
    if(visited.has(id))continue;
    visited.add(id);
    if(id.startsWith('floor:')){
      const index=Number(id.slice(6));
      if(!floors.has(index))continue;
      if(matched++<skip)continue;
      rows.push({index,
        text:[...floorUserMessages(chat,index).map(m=>'用户：'+String(m.mes||'')),
          '剧情：'+String(chat[index]?.mes||'')].join('\n')
      });
      continue;
    }
    const chapter=chapterById.get(id);
    if(!chapter)continue;
    // Traverse source chapters in their original chronological order.
    for(let i=chapter.children.length-1;i>=0;i--)stack.push(chapter.children[i]);
  }
  return rows;
}
