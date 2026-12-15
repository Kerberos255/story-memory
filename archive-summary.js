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
  // Locate the match on normalized text, then keep its window in the original
  // paragraph so punctuation, case and full-width characters remain intact.
  const original=text.trim().replace(/\s+/g,' '), chars=[...original];
  if(chars.length<=MAX_EXCERPT)return original;
  let first=0;
  if(keyword){
    const key=normalized(original),index=key.indexOf(keyword);
    // With the usual one-to-one normalization this points directly to the
    // phrase. If characters expand or compose, use the normalized window.
    if(key.length!==original.length){
      const points=[...key],at=[...key.slice(0,index)].length;
      first=Math.max(0,at-50);
      return (first?'…':'')+points.slice(first,first+MAX_EXCERPT).join('')+
        (first+MAX_EXCERPT<points.length?'…':'');
    }
    first=Math.max(0,[...original.slice(0,index)].length-50);
  }
  return (first?'…':'')+chars.slice(first,first+MAX_EXCERPT).join('')+
    (first+MAX_EXCERPT<chars.length?'…':'');
}

export function lookupSummary(corpus,{keyword,start,end}){
  let hit;
  for(const doc of corpus){
    // Do not return an aggregate spilling outside the requested range.
    if(start!==undefined&&(doc.start<start||doc.end>end))continue;
    if(keyword&&!normalized(doc.summary).includes(keyword))continue;
    if(!hit||doc.level<hit.level||
      (doc.level===hit.level&&(doc.end>hit.end||(doc.end===hit.end&&doc.start>hit.start))))hit=doc;
  }
  if(!hit)return {结果:'当前分支没有匹配的有效摘要；不代表该事件没有发生。'};
  return {结果:{摘要片段:excerpt(hit.summary,keyword),层级:hit.level,
    ...(hit.start===hit.end?{来源楼层:hit.start}:{来源楼层范围:[hit.start,hit.end]})}};
}
