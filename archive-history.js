// The archive read path reuses validated per-floor field versions. It does not
// re-extract a story, infer a missing value, or consult the saved-but-hidden view.
export const ARCHIVE_HISTORY_LIMITS=Object.freeze({rows:16,bytes:6400,value:72});
const encoder=new TextEncoder();

export function archiveHistorySelection(query){
  const {startFloor:start,endFloor:end=start,historyOffset:offset=0}=query;
  if(!Number.isSafeInteger(offset)||offset<0||
    (start===undefined&&end!==undefined)||
    (start!==undefined&&(!Number.isSafeInteger(start)||start<0||!Number.isSafeInteger(end)||end<start)))return null;
  return {start,end,offset};
}

export function archiveVersionDisplay(field,value,limit=ARCHIVE_HISTORY_LIMITS.value,ellipsis=false){
  if(value==null||value==='')return null;
  if(field==='presence')return value==='present'?'在场':value==='absent'?'不在场':null;
  const chars=[...String(value)];
  return chars.length<=limit?chars.join(''):chars.slice(0,limit).join('')+(ellipsis?'…':'');
}

export function archiveHistoryRows(entity,fields,shown){
  const rows=[];
  for(const [field,,label] of fields){
    const correctedAt=entity.archiveCorrectionSources?.[field];
    const activeCutoff=entity.appliedCorrectionFields?.includes(field)===true;
    for(const version of entity.fieldVersions?.[field]||[]){
      const floor=version.validFromFloor;
      if(shown.get(field)===version||version.evidenceStatus!=='verified'||!version.evidence||
        !Number.isSafeInteger(floor)||floor<0)continue;
      // Never give the model the rejected extraction as a historical fact,
      // including after a newer source has superseded an unlocked correction.
      if(Number.isSafeInteger(correctedAt)&&floor<=correctedAt&&
        (version.validToFloor===null||version.validToFloor>correctedAt))continue;
      // A live user correction/lock also suppresses newer conflicting values.
      if(activeCutoff&&(!Number.isSafeInteger(correctedAt)||floor>=correctedAt))continue;
      const value=archiveVersionDisplay(field,version.value,ARCHIVE_HISTORY_LIMITS.value,true);
      if(value!==null)rows.push({来源楼层:floor,字段:label,值:value});
    }
  }
  // Stable sorting keeps repeated values in the order of the saved changes,
  // without inventing a finer ordering between different fields in one floor.
  return rows.sort((a,b)=>a.来源楼层-b.来源楼层);
}

export function archiveHistoryPage(rows,{start,end,offset},budget=ARCHIVE_HISTORY_LIMITS.bytes){
  const matches=start===undefined?rows:rows.filter(r=>r.来源楼层>=start&&r.来源楼层<=end);
  if(!matches.length&&start===undefined&&!offset)return null;
  const count=matches.length,stop=Math.max(0,count-offset);
  const page=first=>({记录:matches.slice(first,stop),总条数:count,
    ...(start===undefined?{}:{来源楼层范围:[start,end]}),
    ...(first>0&&stop>first?{下一段:{historyOffset:offset+stop-first}}:{})});
  let first=stop;
  while(first>0&&stop-first<ARCHIVE_HISTORY_LIMITS.rows){
    const candidate=page(first-1);
    // Include the envelope and continuation metadata in the shared budget.
    if(encoder.encode(',"历史状态":'+JSON.stringify(candidate)).byteLength>budget)break;
    first--;
  }
  if(first===stop&&stop>0)return {...page(stop),提示:'本批历史空间不足；可减少同一调用中的查询项。'};
  return page(first);
}
