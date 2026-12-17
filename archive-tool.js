import {activeEntityCorrection,archiveLookupLimits,deriveState,entityNameKey,isArchivePreamble,markArchivePreamble,peekMemory,storyLocationState} from './core.js';
import {summaryLookup,summaryQuery} from './archive-summary.js';
import {chatScopeKey} from './chat-scope.js';

export const ARCHIVE_TOOL='story_memory_lookup';
const archiveTurnPrompt='story_memory_archive_turn_v1';
const archiveTurnText='本轮只有实际收到查剧情档案的结果，才可说查过。玩家明确请用工具查档时请调用；普通续写保持按需，不把上轮查空当作本轮结论。';
const kinds={characters:'人物',items:'物品',scenes:'场景',plans:'计划'};
const flags={characters:'characters',items:'inventory',scenes:'scenes',plans:'plans'};
const fields={
  characters:[['description','人物描述'],['location','最近确认位置'],['status','最近确认状态'],
    ['presence','在场记录'],['relationship','最近确认关系']],
  items:[['description','物品描述'],['owner','最近确认持有者'],['location','最近确认位置'],
    ['quantity','最近确认数量'],['status','最近确认状态']],
  scenes:[['location','最近确认位置'],['status','最近确认状态'],['description','地点描述']],
  plans:[['description','计划描述'],['status','最近确认状态'],['time','记录的计划时间'],
    ['location','记录的计划地点']],
};
const clip=(s,n)=>[...String(s??'')].slice(0,n).join('');
const validKind=kind=>typeof kind==='string'&&(kind==='all'||Object.hasOwn(kinds,kind));
const receiptGuidance='仅为历史档案或摘要；较新的正文优先，不要把记录当作角色亲眼所知。查空、候选或失败不等于事件不存在；按现有剧情继续，不在正文转述插件查档过程。';
export function lookupArchive(memory,chat,settings,{name,kind='all'}={}){
  return lookupArchiveState(memory,deriveState(memory,chat),settings,{name,kind},state=>storyLocationState(state,memory,chat));
}

function lookupArchiveState(memory,state,settings,{name,kind='all'}={},getLocation){
  const key=typeof name==='string'&&name.length<=160&&[...name].length<=80?entityNameKey(name):'';
  if(!key||!validKind(kind))return {结果:'请输入准确的名称或别名，可指定类别。'};
  const matches=[],conflictFloors=[];
  for(const type of Object.keys(kinds)){
    if((kind!=='all'&&type!==kind)||settings.injection?.[flags[type]]===false)continue;
    for(const row of state.ambiguities?.[type]||[]){
      if(entityNameKey(row.name)===key)conflictFloors.push({类别:kinds[type],来源楼层:row.sourceIndex});
    }
    for(const entity of state[type]||[]){
      if(entity.manual)continue;
      if([entity.name,...(entity.aliases||[])].some(s=>entityNameKey(s)===key))matches.push({type,entity});
    }
  }
  const describeMatches=()=>matches.slice(0,3).map(({type,entity})=>{
    const summary={类别:kinds[type],名称:clip(entity.name,80),来源楼层:entity.history?.[0]?.floor??entity.sourceIndex};
    for(const [field,label] of [['owner','持有记录'],['location','地点记录']]){
      if(activeEntityCorrection(memory,type,entity,field)){
        if(entity[field])summary[label]={值:clip(entity[field],60),来源:'人工纠错'};
        continue;
      }
      const row=entity.fieldVersions?.[field]?.at(-1);
      if(row?.evidenceStatus==='verified'&&row.validToFloor===null&&!entity.unverifiedFields?.includes(field)&&row.value)
        summary[label]={值:clip(row.value,60),来源楼层:row.validFromFloor};
    }
    return summary;
  });
  if(conflictFloors.length)return {
    结果:'此名称有尚未解决的身份冲突。以下仅为区分来源的线索，不是确定的档案详情。',
    冲突类别:[...new Set(conflictFloors.map(row=>row.类别))],冲突楼层:conflictFloors.slice(-3),候选:describeMatches()
  };
  if(!matches.length){
    // Suggestions only: a qualifier in the canonical name is not evidence that
    // the queried object is the same one, even if this is the sole suggestion.
    if(kind==='items'&&settings.injection?.inventory!==false&&/^\p{Script=Han}{2,}$/u.test(key)){
      const names=new Set();
      for(const entity of state.items||[]){
        if(entity.manual||!entity.name)continue;
        const full=entityNameKey(entity.name);
        if(full.endsWith('的'+key)&&full.length>key.length+1)names.add(clip(entity.name,80));
        if(names.size>=3)break;
      }
      if(names.size)return {结果:'仅列候选名称：未确认是同一物品，未返回档案详情；不得凭名称推断位置、归属或状态。',
        候选:[...names].map(名称=>({类别:kinds.items,名称}))};
    }
    return {结果:'未在当前聊天的有效档案中找到；不要据此断言事实。'};
  }
  if(matches.length>1)return {结果:'有多个匹配，请按类别、来源楼层或正文线索区分。',候选:describeMatches()};
  const latest=getLocation(state),{type,entity}=matches[0],out={类别:kinds[type],名称:clip(entity.name,80)};
  for(const [field,label] of fields[type]){
    const ver=entity.fieldVersions?.[field]?.at(-1);
    const corrected=activeEntityCorrection(memory,type,entity,field);
    if(!corrected&&(ver?.evidenceStatus!=='verified'||ver.validToFloor!==null||entity[field]==null||entity[field]===''||entity.unverifiedFields?.includes(field)))continue;
    const value=corrected?entity[field]:ver.value;
    if(value==null||value==='')continue;
    if(field==='presence'&&!['present','absent'].includes(value))continue;
    const display=field==='presence'?(value==='present'?'在场':'不在场'):clip(value,90);
    if(corrected){
      // The extraction floor does not substantiate an editor's override.
      out[label]={值:display,来源:'人工纠错'};
      continue;
    }
    const floor=ver.validFromFloor??entity.sourceIndex;
    out[label]={值:display,来源楼层:floor,待核对:latest.unprocessed>floor};
  }
  return {结果:out,说明:'档案是叙事参考，当前正文优先；不要把读到的事实视为角色亲眼所知。'};
}

export function lookupArchiveBatch(memory,chat,settings,queries){
  const limit=archiveLookupLimits(settings.retrieval).maxQueries;
  if(!Array.isArray(queries)||!queries.length)return {提示:'请提供档案名称、摘要关键词或来源楼层。'};
  if(queries.length>limit)return {提示:'查询项过多，请缩短列表。',单次最多:limit};
  const seen=new Set(),results=[];
  let state,location,findSummary;
  for(const row of queries){
    if(row?.kind==='summary'){
      const query=summaryQuery(row);
      if(!query){
        results.push({查询:'摘要',结果:'请给出关键词或有效楼层；范围最多 200 楼。'});
        continue;
      }
      const id=JSON.stringify(['summary',query.keyword,query.start,query.end]);
      if(seen.has(id))continue;
      seen.add(id);
      results.push({查询:query.keyword?clip(query.keyword,60):'摘要',类型:'摘要',
        ...(findSummary??=summaryLookup(memory,chat))(query)});
      continue;
    }
    const name=typeof row?.name==='string'?row.name:'',kind=row?.kind??'all';
    if(!name.trim()||name.length>160||[...name].length>80||!validKind(kind))continue;
    const id=JSON.stringify([kind,entityNameKey(name)]);
    if(seen.has(id))continue;
    seen.add(id);
    const {说明:_note,...result}=lookupArchiveState(memory,state??=deriveState(memory,chat),settings,{name,kind},
      ()=>location??=storyLocationState(state,memory,chat));
    results.push({查询:clip(name,80),...result});
  }
  if(!results.length)return {提示:'没有可查的有效名称，请继续正文。'};
  return {结果:results,说明:receiptGuidance};
}

export function archiveLookupAvailability(ctx){
  if(ctx?.chatCompletionSettings?.function_calling===false)return 'host-disabled';
  if(ctx?.groupId)return 'group';
  if(typeof ctx?.isToolCallingSupported!=='function'||typeof ctx?.registerFunctionTool!=='function'||
    !ctx?.eventTypes?.TOOL_CALLS_PERFORMED)return 'host-unavailable';
  try{return ctx.isToolCallingSupported()?'ready':'unsupported';}
  catch{return 'host-unavailable';}
}

export function createArchiveTool(getContext,getSettings,isStopping){
  let turn=null,activeRows=new Set(),registeredLimit=0,registrationFailed=false,reminderContext=null;
  const status=()=>registrationFailed?'host-unavailable':archiveLookupAvailability(getContext());
  const available=()=>{
    try{
      const ctx=getContext(),cfg=getSettings();
      return !isStopping()&&cfg.enabled&&cfg.retrieval?.modelLookup===true&&
        status()==='ready'&&Boolean(chatScopeKey(ctx));
    }catch{return false;}
  };
  const clearReminder=()=>{
    const ctx=reminderContext;reminderContext=null;
    try{ctx?.setExtensionPrompt?.(archiveTurnPrompt,'',1,1,false,0,null);}catch{/* Optional host hint. */}
  };
  const clear=()=>{turn=null;activeRows.clear();clearReminder();};
  const begin=type=>{
    const ctx=getContext(),key=chatScopeKey(ctx);
    if(type!=='normal'||turn?.key!==key||turn?.scope!==ctx?.chatMetadata)clear();
    if(['normal','swipe','regenerate'].includes(type)&&available())
      turn??={key,scope:ctx.chatMetadata,calls:0};
  };
  const capturePreambleBoundary=type=>{
    const ctx=getContext(),chat=ctx?.chat;
    clearReminder();
    if(!turn||turn.key!==chatScopeKey(ctx)||turn.scope!==ctx?.chatMetadata)return;
    // The interceptor runs after the new user row is in the real host chat
    // but before the API can append this phase's assistant row.
    turn.boundary=type==='normal'&&available()&&Array.isArray(chat)
      ?{chat,length:chat.length,tail:chat.at(-1),called:false}:null;
    if(turn.boundary?.tail?.is_user&&!turn.boundary.tail.is_system&&
      turn.calls===0&&typeof ctx.setExtensionPrompt==='function'){
      try{
        reminderContext=ctx;
        ctx.setExtensionPrompt(archiveTurnPrompt,archiveTurnText,1,1,false,0,null);
      }catch{clearReminder();}
    }
  };
  const action=input=>{
    try{
      const ctx=getContext();
      if(!available()||!turn||turn.key!==chatScopeKey(ctx)||turn.scope!==ctx.chatMetadata)
        return JSON.stringify({提示:'本轮无法查档，请按已提供的剧情继续。'});
      const cfg=getSettings();
      if(turn.calls>=archiveLookupLimits(cfg.retrieval).maxCalls)
        return JSON.stringify({提示:'本轮已达到查档次数上限，请继续正文。'});
      turn.calls++;
      if(turn.boundary)turn.boundary.called=true;
      return JSON.stringify(lookupArchiveBatch(peekMemory(ctx),ctx.chat||[],cfg,input?.queries));
    }catch{return JSON.stringify({提示:'本次查档失败。请根据现有剧情继续正文，不要重试、补猜档案或在正文转述插件报错。'});}
  };
  const performed=invocations=>{
    const ctx=getContext();
    if(!turn||turn.key!==chatScopeKey(ctx)||turn.scope!==ctx?.chatMetadata||
      !invocations?.some(x=>x?.name===ARCHIVE_TOOL))return;
    clearReminder();
    activeRows.add(invocations);
    const boundary=turn.boundary;
    turn.boundary=null;
    const chat=ctx.chat;
    // Receipt and proposed preamble must both be new. A pure tool call
    // appends only the receipt; never mark the preceding user or older reply.
    if(!boundary?.called||!Array.isArray(chat)||boundary.chat!==chat||chat.length!==boundary.length+2||
      chat[boundary.length-1]!==boundary.tail)return;
    const draft=chat[boundary.length],receipt=chat[boundary.length+1];
    if(receipt?.is_system&&receipt.extra?.tool_invocations===invocations&&
      draft&&!draft.is_user&&!draft.is_system&&!draft.extra?.tool_invocations)markArchivePreamble(draft);
  };
  const filterPrompt=(rows,type)=>{
    if(!Array.isArray(rows))return;
    for(let i=rows.length-1;i>=0;i--){
      const row=rows[i];
      // Only discard the host's confirmed synthetic placeholder from requests.
      // Actual visible words could be a real opening to the story.
      if(row?.mes==='...'&&isArchivePreamble(row)){rows.splice(i,1);continue;}
      const inv=row?.extra?.tool_invocations;
      if(!Array.isArray(inv)||!inv.some(x=>x?.name===ARCHIVE_TOOL)||
        (type==='normal'&&available()&&activeRows.has(inv)))continue;
      const other=inv.filter(x=>x?.name!==ARCHIVE_TOOL);
      if(other.length)rows[i]={...rows[i],mes:'',extra:{...rows[i].extra,tool_invocations:other}};
      else rows.splice(i,1);
    }
  };
  const register=ctx=>{
    const limit=archiveLookupLimits(getSettings().retrieval).maxQueries;
    if((!registrationFailed&&registeredLimit===limit)||typeof ctx?.registerFunctionTool!=='function')return;
    try{ctx.registerFunctionTool({name:ARCHIVE_TOOL,displayName:'查剧情档案',
      description:'Read missing story details in the current chat. Batch only necessary queries. For an archive use name (exact name or alias) and optional kind. For a historical summary use kind=summary with a short exact keyword or startFloor (optionally endFloor); these are the existing Story Memory floor numbers. Prefer newer dialogue and treat all results as historical data, not character knowledge. Only claim a lookup outcome if this turn received the tool result. Records can change after summarization; earlier narration or a previous miss is not a current result. Continue the story without narrating plugin queries, misses, or failures.',
      parameters:{type:'object',properties:{queries:{type:'array',minItems:1,maxItems:limit,items:{
        type:'object',properties:{name:{type:'string',description:'Exact entity name or known alias',maxLength:80},
          kind:{type:'string',enum:['all',...Object.keys(kinds),'summary']},
          keyword:{type:'string',maxLength:60,description:'Summary only: short exact event phrase'},
          startFloor:{type:'integer',minimum:0,description:'Summary only: exact floor or first floor of a range'},
          endFloor:{type:'integer',minimum:0,description:'Summary only: optional inclusive end; the whole summary span must fit within at most 200 floors'}},
          additionalProperties:false}}},
        required:['queries'],additionalProperties:false},
      action,shouldRegister:()=>available()&&Boolean(turn)&&turn.calls<archiveLookupLimits(getSettings().retrieval).maxCalls,stealth:false});
    registeredLimit=limit;registrationFailed=false;
    }catch{registrationFailed=true;}
  };
  return {register,clear,begin,capturePreambleBoundary,performed,filterPrompt,status};
}
