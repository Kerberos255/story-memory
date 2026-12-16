// Request-sized chunks are internal safeguards, not model limits or user settings.
import {ApiFault,requestChat,buildSummaryMessages,buildChapterMessages,
  parseL0Response,repairL0Messages} from './api.js';
import {floorUserMessages,normalizeDelta,hashText,SUMMARY_TIMEOUT_DEFAULT} from './core.js';

const SOURCE_CHUNK=14000,MERGE_INPUT=13000,MAX_PARTS=64;
const isCapacityFault=err=>err instanceof ApiFault&&
  ['request_too_large','context_length_exceeded'].includes(err.code);

export function floorSource(chat,index){
  const users=floorUserMessages(chat,index).map(row=>String(row.mes||'')).join('\n\n');
  const ai=String(chat?.[index]?.mes||'');
  return '【本轮用户输入】\n'+users+'\n\n【本轮 AI 剧情】\n'+ai;
}

/** Preserve all source characters in order, preferring paragraph and sentence boundaries. */
export function splitSource(text,maxChars=SOURCE_CHUNK){
  const raw=String(text||''),chunks=[];
  if(!raw.length)return [];
  const limit=Math.max(1000,Math.trunc(maxChars)||SOURCE_CHUNK);
  for(let start=0;start<raw.length;){
    let end=Math.min(raw.length,start+limit);
    if(end<raw.length){
      const slice=raw.slice(start,end);
      let stop=-1;
      for(const mark of ['\n\n','\n','。','！','？','；','.','!','?']){
        const at=slice.lastIndexOf(mark);
        if(at>stop && at>limit*0.58)stop=at+mark.length;
      }
      if(stop>0)end=start+stop;
      // Never split a surrogate pair across requests.
      if(end<raw.length && /[\uD800-\uDBFF]/.test(raw[end-1]))end--;
    }
    if(end<=start)throw new ApiFault('无法分段处理此楼层正文',422,'source_chunk_error');
    chunks.push(raw.slice(start,end));start=end;
    if(chunks.length>MAX_PARTS)throw new ApiFault('本楼层内容过于庞大，请拆成几个楼层再整理',422,'too_many_source_parts');
  }
  return chunks;
}

const MERGE_PROMPT=[
  '你是剧情记忆整理员。将同一楼层按时间顺序提取的连续分段摘要合并为一条连贯的剧情摘要。',
  '每一段都必须核对，保留开头、中间和结尾的关键行动、人物反应、角色关系与知情变化、物品状态、重要承诺、悬念和最终结果。',
  '分清事实、角色传闻、未完成计划及实际结果。不得创造新事件，不把未发生的事写成已发生。',
  '只输出合法 JSON 对象，唯一字段为 summary。尽量简洁，避免重复，不能遗漏最终结局。'
].join('\n');

function packSections(sections,limit=MERGE_INPUT){
  const groups=[],current=[];let count=0;
  for(const section of sections){
    const size=section.length+32;
    if(current.length && (count+size>limit || current.length>=6)){
      groups.push([...current]);current.length=0;count=0;
    }
    current.push(section);count+=size;
  }
  if(current.length)groups.push(current);
  return groups;
}
async function combineNarratives(sections,settings,ctx,signal){
  let current=sections.map(String);
  for(let depth=0;depth<8;depth++){
    if(current.length===1&&current[0].length<=8000)return current[0];
    const groups=packSections(current),next=[];
    for(const group of groups){
      if(signal?.aborted)throw new ApiFault('请求已取消',0,'cancelled');
      const source=group.map((s,i)=>'【连续片段 '+(i+1)+'】\n'+s).join('\n\n');
      const answer=await requestChat(settings.api,[
        {role:'system',content:MERGE_PROMPT},
        {role:'user',content:source}
      ],ctx,signal);
      // Long-floor merges use the same strict single-object parser as L0.
      // Never choose the first of several JSON samples as the real narrative.
      let parsed;
      try{parsed=parseL0Response(answer,settings);}
      catch(err){
        if(!(err instanceof ApiFault)||
          !['invalid_summary_json','invalid_summary_shape'].includes(err.code)||
          answer.length>16000||signal?.aborted)throw err;
        const fixed=await requestChat(settings.api,[
          {role:'system',content:'只修复 JSON 格式，不重新总结或新增事实。输出恰好一个合法 JSON 对象，唯一字段 summary，必须为原有摘要正文。'},
          {role:'user',content:'【待修复的合并摘要输出】\n'+answer}
        ],ctx,signal);
        parsed=parseL0Response(fixed,settings);
      }
      next.push(parsed.summary.trim());
    }
    if(next.length>=current.length && next.join('').length>=current.join('').length)
      throw new ApiFault('模型没有缩短合并摘要，请尝试调整模型输出设置',422,'unmerged_summary');
    current=next;
  }
  throw new ApiFault('长篇摘要未能压缩到适合保存的长度',422,'summary_merge_depth');
}

/** A floor is committed only after every piece and its merge have succeeded. */
export async function summarizeFloor(index,ctx,memory,settings,signal,options={}){
  const source=floorSource(ctx.chat,index);
  const [system,prefix]=buildSummaryMessages(index,ctx.chat,memory,settings,'');
  // The checkpoint contains only completed normalized parts and source offsets.
  // Hash the actual prompt prefix: unrelated later floors need not invalidate it.
  const signatureFor=api=>hashText(source)+':'+source.length+':'+hashText(JSON.stringify({
    api,extraction:settings.extraction,system:system.content,prefix:prefix.content
  }));
  const {timeout,timeoutSeconds,...channel}=settings.api;
  const signature=signatureFor(channel); // Transport time limits do not change completed content.
  const matchesSignature=saved=>{
    if(saved?.version===2)return saved.signature===signature;
    if(saved?.version!==1)return false;
    // v1 signed the entire channel with its old timeout field. Reuse only an exact legacy match.
    const previous=Object.fromEntries(Object.entries(settings.api).map(([key,value])=>
      key==='timeoutSeconds'?['timeout',value===SUMMARY_TIMEOUT_DEFAULT?90:value]:[key,value]));
    return saved.signature===signatureFor(previous);
  };
  let chunks=splitSource(source),results=[];
  const saved=options.resume;
  if(matchesSignature(saved)&&Array.isArray(saved.lengths)&&
    saved.lengths.length>1&&saved.lengths.length<=MAX_PARTS&&
    saved.lengths.every(n=>Number.isInteger(n)&&n>0)&&
    saved.lengths.reduce((n,x)=>n+x,0)===source.length&&
    Array.isArray(saved.results)&&saved.results.length<=saved.lengths.length&&
    saved.results.every(x=>x&&typeof x.summary==='string'&&x.delta&&
      ['items','scenes','characters','plans'].every(k=>Array.isArray(x.delta[k])))){
    let offset=0;
    chunks=saved.lengths.map(len=>{const part=source.slice(offset,offset+len);offset+=len;return part;});
    results=structuredClone(saved.results);
  }
  const checkpoint=async()=>{
    if(typeof options.onCheckpoint!=='function'||chunks.length<2||chunks.length>16)return;
    const value={version:2,signature,lengths:chunks.map(x=>x.length),
      results:structuredClone(results),updatedAt:Date.now()};
    // Bound chat metadata growth; oversized tasks still work without checkpoints.
    if(JSON.stringify(value).length<=120000)await options.onCheckpoint(value);
  };
  for(let i=results.length;i<chunks.length;i++){
    if(signal?.aborted)throw new ApiFault('请求已取消',0,'cancelled');
    const bridge=i?'【上一段末尾（仅供衔接，不要重复提取）】\n'+chunks[i-1].slice(-180)+'\n':'';
    const previous=results.length?'【已提取前段摘要（仅供衔接）】\n'+results.at(-1).summary.slice(-900)+'\n':'';
    const part=chunks.length===1?chunks[i]:
      '【本楼层原文 '+(i+1)+'/'+chunks.length+'，按顺序处理此段】\n'+bridge+previous+chunks[i];
    try{
      const messages=[{...system},{...prefix,content:prefix.content+part}];
      const raw=await requestChat(settings.api,messages,ctx,signal);
      let parsed;
      try{parsed=parseL0Response(raw,settings,{allowPartialArchives:true});}
      catch(err){
        // One targeted format-only retry. Never repair ambiguous multi-object output,
        // excessively large responses, upstream errors, or a cancelled request.
        if(!(err instanceof ApiFault)||
          !['invalid_summary_json','invalid_summary_shape'].includes(err.code)||
          raw.length>16000||signal?.aborted)throw err;
        const repaired=await requestChat(settings.api,repairL0Messages(raw,settings),ctx,signal);
        parsed=parseL0Response(repaired,settings,{allowPartialArchives:true});
      }
      results.push(normalizeDelta(parsed,chunks[i],settings.extraction,{strictArchives:true}));
      await checkpoint();
    }catch(err){
      // Only retry when the upstream clearly reports a context/payload-length issue.
      const sizeError=isCapacityFault(err);
      if(sizeError&&chunks[i].length>2000&&chunks.length<MAX_PARTS){
        const smaller=splitSource(chunks[i],Math.floor(chunks[i].length/2));
        if(smaller.length>1&&chunks.length-1+smaller.length<=MAX_PARTS){
          chunks.splice(i,1,...smaller);i--;continue;
        }
      }
      throw err;
    }
  }
  if(!results.length)throw new ApiFault('楼层正文为空',422,'empty_source');
  if(results.length===1 && results[0].summary.length<=8000)
    return {...results[0],sourceParts:null};
  const summary=await combineNarratives(results.map(item=>item.summary),settings,ctx,signal);
  const delta={items:[],scenes:[],characters:[],plans:[]};
  for(const result of results)for(const kind of Object.keys(delta))delta[kind].push(...result.delta[kind]);
  const lastNonempty=name=>results.map(result=>result[name]).filter(Boolean).at(-1)||'';
  return {summary,time:lastNonempty('time'),location:lastNonempty('location'),delta,
    sourceParts:results.map(result=>result.summary),
    ...(results.some(result=>result.archivesIncomplete)?{archivesIncomplete:true}:{})};
}

const CHAPTER_EXTRA_REQUESTS=24,CHAPTER_SPLIT_DEPTH=6;
const chapterSize=rows=>rows.reduce((total,row)=>total+row.summary.length+60+(row.time?.length||0),0);

function bisectChapter(rows){
  if(rows.length===1){
    const [row]=rows;
    if(row.summary.length<2000)return [];
    return splitSource(row.summary,Math.ceil(row.summary.length/2)).map((summary,i)=>
      [{...row,summary,time:i===0?row.time:undefined}]);
  }
  let split=1,weight=0;
  const target=chapterSize(rows)/2;
  for(let i=0;i<rows.length-1;i++){
    weight+=chapterSize([rows[i]]);split=i+1;
    if(weight>=target)break;
  }
  return [rows.slice(0,split),rows.slice(split)];
}

/** Multi-pass chapters preserve order. Only a verified capacity refusal allows a smaller retry. */
export async function summarizeChapter(rows,settings,kind,ctx,signal){
  let stage=rows.map(row=>({...row,summary:String(row.summary||'')}));
  let extra=0;
  async function summarizeBatch(batch,depth=0){
    if(signal?.aborted)throw new ApiFault('请求已取消',0,'cancelled');
    if(depth>0&&++extra>CHAPTER_EXTRA_REQUESTS)
      throw new ApiFault('已缩小批次仍无法完成分层压缩，请增加摘要模型的上下文容量',422,'chapter_capacity_limit');
    try{
      const answer=await requestChat(settings.api,buildChapterMessages(batch,settings,kind),ctx,signal);
      return [{summary:answer.trim()}];
    }catch(err){
      if(!isCapacityFault(err)||signal?.aborted)throw err;
      const smaller=depth<CHAPTER_SPLIT_DEPTH?bisectChapter(batch):[];
      if(smaller.length<2)
        throw new ApiFault('分层压缩的最小批次仍超出模型容量，请检查上下文或输出上限',422,'chapter_capacity_limit');
      const output=[];
      for(const piece of smaller)output.push(...await summarizeBatch(piece,depth+1));
      return output;
    }
  }
  for(let depth=0;depth<8;depth++){
    const total=chapterSize(stage);
    let next=[];
    if(total<=20000){
      next=await summarizeBatch(stage);
      if(next.length===1&&next[0].summary.length<=12000)return next[0].summary;
    }else{
      const parts=stage.flatMap(row=>splitSource((row.time?'('+row.time+') ':'')+row.summary,9000));
      for(const group of packSections(parts,12000))
        next.push(...await summarizeBatch(group.map(summary=>({summary}))));
    }
    if(depth>0&&next.length>=stage.length&&chapterSize(next)>=total)
      throw new ApiFault('分层总结没有缩短内容，请调整模型输出',422,'chapter_no_progress');
    stage=next;
  }
  throw new ApiFault('章节内容仍然过长，请检查模型输出',422,'chapter_merge_depth');
}
