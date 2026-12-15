import {leafValid,messageFingerprint,validChapters} from './core.js';

const MAX_KEYWORD=60, MAX_FLOOR_SPAN=200, MAX_EXCERPT=180;
const normalized=s=>String(s??'').normalize('NFKC').toLowerCase().replace(/\s+/g,' ').trim();

export function summaryQuery(row){
  const hasStart=row.startFloor!==undefined,hasEnd=row.endFloor!==undefined;
  const {startFloor:start,endFloor:end=start}=row;
  const keyword=typeof row.keyword==='string'&&row.keyword.length<=MAX_KEYWORD*2?normalized(row.keyword):'';
  if(row.keyword!==undefined&&(!keyword||[...keyword].length>MAX_KEYWORD))return null;
  if((hasEnd&&!hasStart)||(hasStart&&(!Number.isSafeInteger(start)||start<0||
    !Number.isSafeInteger(end)||end<start||end-start>=MAX_FLOOR_SPAN)))return null;
  if(!keyword&&!hasStart)return null;
  return {keyword,start,end};
}

function floorCorpus(memory,chat,start,end){
  const docs=[];
  for(let floor=start,last=Math.min(end,chat.length-1);floor<=last;floor++){
    const summary=memory.leaves?.[floor]?.summary;
    if(typeof summary==='string'&&summary.trim()&&messageFingerprint(chat[floor])&&leafValid(memory,chat,floor))
      docs.push({summary,start:floor,end:floor,level:0});
  }
  return docs;
}

export function summaryCorpus(memory,chat){
  const docs=[],spans=new Map(),floors=new Set();
  for(const id of Object.keys(memory.leaves||{})){
    const floor=Number(id);
    if(!Number.isSafeInteger(floor)||floor<0||String(floor)!==id||
      !messageFingerprint(chat[floor])||!leafValid(memory,chat,floor))continue;
    floors.add(floor);spans.set('floor:'+floor,{start:floor,end:floor});
    const summary=memory.leaves[id]?.summary;
    if(typeof summary==='string'&&summary.trim())docs.push({summary,start:floor,end:floor,level:0});
  }
  for(const chapter of validChapters(memory,chat,floors)){
    let start=Infinity,end=-Infinity;
    for(const id of chapter.children){
      const span=spans.get(id);
      if(!span){start=Infinity;break;}
      start=Math.min(start,span.start);end=Math.max(end,span.end);
    }
    if(!Number.isFinite(start)||typeof chapter.id!=='string'||spans.has(chapter.id))continue;
    spans.set(chapter.id,{start,end});
    if(typeof chapter.summary==='string'&&chapter.summary.trim())
      docs.push({summary:chapter.summary,start,end,level:Math.max(1,Number(chapter.level)||1)});
  }
  return docs;
}

function excerpt(text,keyword){
  const original=text.trim().replace(/\s+/g,' '), chars=[...original];
  if(chars.length<=MAX_EXCERPT)return original;
  let first=0;
  if(keyword){
    // A single original grapheme can expand to several searchable characters
    // (e.g. ㍿). Locate in normalized text, but slice only the saved summary.
    const parts=[...new Intl.Segmenter().segment(original)];
    const offsets=[];let searchable='',foldedLength=0;
    for(const {segment,index} of parts){
      offsets.push([foldedLength,index]);
      const folded=segment.normalize('NFKC').replace(/\s+/g,' ');
      searchable+=folded;
      foldedLength+=folded.toLowerCase().length;
    }
    const index=searchable.toLowerCase().indexOf(keyword);
    if(index<0)return null;
    const originalAt=offsets.findLast(([n])=>n<=index)?.[1]??0;
    first=Math.max(0,[...original.slice(0,originalAt)].length-50);
  }
  const selected=chars.slice(first,first+MAX_EXCERPT).join('');
  // With unusual Unicode expansion, never advertise a match the caller can't see.
  if(keyword&&!normalized(selected).includes(keyword))return null;
  return (first?'…':'')+selected+(first+MAX_EXCERPT<chars.length?'…':'');
}

export function lookupSummary(corpus,{keyword,start,end},normalizedDocs){
  const candidates=[];
  for(const doc of corpus){
    // Do not return an aggregate spilling outside the requested range.
    if(start!==undefined&&(doc.start<start||doc.end>end))continue;
    if(keyword){
      let text=normalizedDocs?.get(doc);
      if(text===undefined){text=normalized(doc.summary);normalizedDocs?.set(doc,text);}
      if(!text.includes(keyword))continue;
    }
    candidates.push(doc);
  }
  candidates.sort((a,b)=>a.level-b.level||b.end-a.end||b.start-a.start);
  for(const hit of candidates){
    const text=excerpt(hit.summary,keyword);
    if(text!==null)return {结果:{摘要片段:text,层级:hit.level,
      ...(hit.start===hit.end?{来源楼层:hit.start}:{来源楼层范围:[hit.start,hit.end]})}};
  }
  return {结果:'当前分支没有可返回的匹配摘要；不代表该事件没有发生。'};
}

// Lifetime is one synchronous batch: no cached text crosses a chat change or re-roll.
export function summaryLookup(memory,chat){
  let corpus;
  const normalizedDocs=new WeakMap();
  return query=>{
    // Individual floors always rank before chapters. Fall back to full
    // ancestry validation only if the bounded scan did not return an excerpt.
    if(!corpus&&query.start!==undefined){
      const result=lookupSummary(floorCorpus(memory,chat,query.start,query.end),query);
      if(typeof result.结果!=='string'||!memory.chapters?.length)return result;
    }
    return lookupSummary(corpus??=summaryCorpus(memory,chat),query,normalizedDocs);
  };
}
