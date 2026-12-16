// Independent, dependency-free story memory model.
export const META_KEY = 'story_memory_v1';
export const SETTINGS_KEY = 'story_memory_settings_v1';

export const SUMMARY_TIMEOUT_DEFAULT=180;
export function summaryTimeoutSeconds(channel){
  const explicit=channel?.timeoutSeconds;
  // 90 was the old invisible default, stored even when users never chose it.
  const legacy=Number(channel?.timeout);
  const saved=Number(explicit??(legacy===90?undefined:legacy));
  return Number.isSafeInteger(saved)&&saved>0?saved:SUMMARY_TIMEOUT_DEFAULT;
}

export const DEFAULT_SUMMARY_DELAY=1;

export const ARCHIVE_LOOKUP_LIMITS=Object.freeze({
  maxQueries:Object.freeze({min:1,max:10,defaultValue:5}),
  maxCalls:Object.freeze({min:1,max:3,defaultValue:1}),
});

export function archiveLookupLimits(retrieval){
  return Object.fromEntries(Object.entries(ARCHIVE_LOOKUP_LIMITS).map(([name,{min,max,defaultValue}])=>{
    const value=retrieval?.[name];
    return [name,Number.isSafeInteger(value)&&value>=min&&value<=max?value:defaultValue];
  }));
}

export function defaultSettings() {
  return {
    enabled: true, autoSummary: true, api: {name:'摘要 API',mode:'main',url:'',key:'',model:'',headers:{},exclude:[],include:{},maxTokens:null,thinkLevel:'auto',timeoutSeconds:SUMMARY_TIMEOUT_DEFAULT,temperature:0},
    summary: {keepRecent:3,autoHide:true,delayFloors:DEFAULT_SUMMARY_DELAY,leafBatchThreshold:12,leafKeepRecent:3,resummaryThreshold:6,higherResummaryThreshold:3,retry:1},
    extraction: {items:true,scenes:true,characters:true,plans:true},
    injection: {inventory:true,scenes:true,characters:true,plans:true,budget:16000},
    retrieval: {enabled:true,maxHits:5,maxSources:3,modelLookup:false,...archiveLookupLimits()},
    prompts: {summary:'',summaryFull:'',chapter:'',resummary2:'',overview:''},
    vector: {enabled:false,url:'https://api.siliconflow.cn/v1',key:'',model:'BAAI/bge-m3',topK:5,threshold:0.35,rerankEnabled:false,rerankModel:'BAAI/bge-reranker-v2-m3',rerankCandidates:15}
  };
}
/** Fill missing defaults without replacing a saved switch choice. */
export function memorySettings(raw){
  const base=defaultSettings();
  if(!raw||typeof raw!=='object'||Array.isArray(raw))return base;
  const merged={...base,...raw,autoSummary:raw.autoSummary??base.autoSummary,
    summary:{...base.summary,...raw.summary}};
  for(const key of ['api','extraction','injection','vector','retrieval','prompts'])
    merged[key]={...base[key],...raw[key]};
  Object.assign(merged.retrieval,archiveLookupLimits(merged.retrieval));
  merged.api.timeoutSeconds=summaryTimeoutSeconds(raw.api);
  delete merged.api.timeout;
  delete merged.injection.retrieval;
  delete merged.injection.vector;
  return merged;
}
export function freshMemory() {
  return {version:1,leaves:{},chapters:[],skippedFloors:{},skippedPlans:[],entityAliases:{},entityCorrections:{},entityRemovals:{},manual:{summaries:[],items:[],scenes:[],characters:[],plans:[]},tasks:{},revision:0};
}
/** Read-only access to canonical data. Never mutate the returned object. */
export function peekMemory(ctx) {
  if (!ctx?.chatMetadata) return freshMemory();
  const existing=ctx.chatMetadata[META_KEY];
  if (!existing || existing.version!==1 || typeof existing.leaves!=='object') return freshMemory();
  return existing;
}
/** Editable snapshot. Writers operate on a clone before committing metadata. */
export function readMemory(ctx) {
  return structuredClone(peekMemory(ctx));
}
export function writeMemory(ctx,memory) {
  if(!ctx?.chatMetadata) throw Error('聊天尚未就绪');
  ctx.chatMetadata[META_KEY]=memory;
  ctx.saveMetadataDebounced?.();
}
export function hashText(text) {
  let h=2166136261;
  for(let i=0;i<text.length;i++){h^=text.charCodeAt(i);h=Math.imul(h,16777619);}
  return (h>>>0).toString(16).padStart(8,'0');
}
const messageFingerprints=new WeakMap();
function rawMessageFingerprint(message) {
  if(!message || message.is_user || (message.is_system&&!message.extra?.story_memory_hidden)) return '';
  const text=String(message.mes||''),swipe=String(message.swipe_id??0);
  const cached=messageFingerprints.get(message);
  if(cached?.text===text&&cached.swipe===swipe)return cached.fingerprint;
  const fingerprint=hashText(text+'|swipe='+swipe);
  messageFingerprints.set(message,{text,swipe,fingerprint});
  return fingerprint;
}
// A marker is valid only for the exact text and swipe seen during our tool call.
export function isArchivePreamble(message){
  const marker=message?.extra?.story_memory_tool_preamble;
  return typeof marker==='string'&&marker!==''&&marker===rawMessageFingerprint(message);
}
export function markArchivePreamble(message){
  const fingerprint=rawMessageFingerprint(message);
  if(fingerprint)(message.extra??={}).story_memory_tool_preamble=fingerprint;
}
export function messageFingerprint(message){
  return isArchivePreamble(message)?'':rawMessageFingerprint(message);
}
export function floorUserMessages(chat,index){
  const users=[];
  for(let j=index-1;j>=0;j--){
    const m=chat?.[j];
    if(isArchivePreamble(m)||(m?.is_system&&m.extra?.tool_invocations?.some?.(x=>x?.name==='story_memory_lookup')))continue;
    if(!m?.is_user || (m.is_system&&!m.extra?.story_memory_hidden))break;
    users.unshift(m);
  }
  return users;
}
export function userFingerprint(chat,index){
  return hashText(floorUserMessages(chat,index).map(m=>String(m.mes||'')).join('\u001f'));
}
export function leafValid(memory,chat,index){
  const leaf=memory.leaves?.[index];
  if(!leaf||leaf.fingerprint!==messageFingerprint(chat?.[index]))return false;
  return !leaf.userFingerprint||leaf.userFingerprint===userFingerprint(chat,index);
}
/** Return a task only while its saved source still matches the current chat. */
export function taskForFloor(memory,chat,index){
  const task=memory.tasks?.[index];
  if(!task)return null;
  if(task.fingerprint&&task.fingerprint!==messageFingerprint(chat?.[index]))return null;
  if(task.userFingerprint&&task.userFingerprint!==userFingerprint(chat,index))return null;
  return task;
}
export function pendingFloors(memory,chat) {
  const pending=[];
  for(let i=0;i<(chat?.length||0);i++){
    const m=chat[i],fingerprint=messageFingerprint(m);
    if(!fingerprint) continue;
    if(leafValid(memory,chat,i))continue;
    const skip=memory.skippedFloors?.[i];
    if(skip?.fingerprint===fingerprint&&skip.userFingerprint===userFingerprint(chat,i))continue;
    pending.push(i);
  }
  return pending;
}
/** Rebind metadata after a chat splice using message object identity, not text hashes.
 * Ambiguous or reconstructed source objects are dropped conservatively.
 */
export function rebaseDeletedMessages(memory,previousChat,chat){
  if(!Array.isArray(previousChat)||!Array.isArray(chat)||previousChat.length<=chat.length)return memory;
  const at=new Map();
  for(let i=0;i<chat.length;i++)if(chat[i]&&typeof chat[i]==='object')at.set(chat[i],i);
  const next={...memory,leaves:{},skippedFloors:{},chapters:[],tasks:{},skippedPlans:[],
    revision:(Number(memory.revision)||0)+1};
  const movedFloors=new Map();
  for(const [key,leaf] of Object.entries(memory.leaves||{})){
    const old=Number(key),index=at.get(previousChat[old]);
    if(!Number.isInteger(old)||!Number.isInteger(index)||!leaf||next.leaves[index])continue;
    if(leaf.fingerprint!==messageFingerprint(chat[index]))continue;
    if(leaf.userFingerprint&&leaf.userFingerprint!==userFingerprint(chat,index))continue;
    movedFloors.set(old,index);
    next.leaves[index]={...leaf,id:'floor:'+index,sourceIndex:index};
  }
  const moveEntityId=(kind,id)=>{
    const match=typeof id==='string'&&id.match(entityIdPattern);
    if(!match||match[1]!==kind)return null;
    const old=Number(match[2]);
    if(String(old)!==match[2])return null;
    const moved=movedFloors.get(old);
    return moved===undefined?null:kind+':'+moved+':'+match[3];
  };
  // Move only references to surviving source summaries. An older ID must not
  // attach to an unrelated occurrence that slid into the vacated floor.
  for(const leaf of Object.values(next.leaves)){
    if(!leaf.delta)continue;
    const delta={...leaf.delta};
    let changed=false;
    for(const kind of entityKinds){
      if(!Array.isArray(delta[kind])||!delta[kind].some(row=>row?.entity_id))continue;
      delta[kind]=delta[kind].flatMap(row=>{
        if(!row?.entity_id)return [row];
        const id=moveEntityId(kind,row.entity_id);
        if(!id){changed=true;return [];}
        if(id===row.entity_id)return [row];
        changed=true;return [{...row,entity_id:id}];
      });
    }
    if(changed)leaf.delta=delta;
  }
  next.entityRemovals=Object.fromEntries(entityKinds.flatMap(kind=>{
    const group=memory.entityRemovals?.[kind];
    if(!group)return [];
    return [[kind,Object.fromEntries(Object.entries(group).flatMap(([id,marker])=>{
      const moved=moveEntityId(kind,id);
      return moved&&removalApplies(marker,id,kind,memory,previousChat)&&
        removalApplies(marker,moved,kind,next,chat)?[[moved,marker]]:[];
    }))]];
  }));
  // A manual field remains valid as of the same point in the story on deletion
  // of its evidence floor: use the last surviving preceding summary boundary.
  const sourceBoundaries=[];
  let through=-1;
  if(Object.values(memory.entityCorrections||{}).some(group=>Object.keys(group||{}).length)){
    for(let old=0;old<previousChat.length;old++){
      if(movedFloors.has(old))through=movedFloors.get(old);
      sourceBoundaries.push(through);
    }
  }
  next.entityCorrections=Object.fromEntries(Object.entries(memory.entityCorrections||{}).map(([kind,group])=>
    [kind,Object.fromEntries(Object.entries(group||{}).flatMap(([id,correction])=>{
      const moved=moveEntityId(kind,id);
      if(!moved||!correction)return [];
      const sources=Object.fromEntries(Object.entries(correction.sources||{}).map(([field,old])=>
        [field,Number.isInteger(old)?(sourceBoundaries[old]??-1):old]));
      return [[moved,{...correction,sources}]];
    }))]));
  next.entityAliases=Object.fromEntries(Object.entries(memory.entityAliases||{}).map(([kind,group])=>
    [kind,Object.fromEntries(Object.entries(group||{}).flatMap(([name,rule])=>{
      if(!rule?.targetId)return [[name,rule]];
      const targetId=moveEntityId(kind,rule.targetId);
      return targetId?[[name,{...rule,targetId}]]:[];
    }))]));
  for(const [key,skip] of Object.entries(memory.skippedFloors||{})){
    const old=Number(key),index=at.get(previousChat[old]);
    if(!Number.isInteger(index)||!skip||next.skippedFloors[index])continue;
    if(skip.fingerprint!==messageFingerprint(chat[index])||
      skip.userFingerprint!==userFingerprint(chat,index))continue;
    next.skippedFloors[index]={...skip};
  }
  const kept=new Set();
  for(const chapter of memory.chapters||[]){
    if(!Array.isArray(chapter.children)||!chapter.children.length)continue;
    const children=chapter.children.map(id=>{
      if(!id.startsWith('floor:'))return id;
      const old=Number(id.slice(6));
      if(id!=='floor:'+old)return null;
      const index=movedFloors.get(old);
      return index===undefined?null:'floor:'+index;
    });
    if(children.some(id=>!id))continue;
    if(chapter.children.some((old,i)=>!old.startsWith('floor:')&&!kept.has(children[i])))continue;
    next.chapters.push({...chapter,children});kept.add(chapter.id);
  }
  return next;
}

const cleanString=(value,limit=3000)=>typeof value==='string'?value.trim().slice(0,limit):'';

/** Normalize explicit story timestamps without inventing an unknown date or time.
 * Ambiguous prose (such as "深夜") is kept unchanged.
 */
export function formatStoryTime(value) {
  const original=typeof value==='string'?value.trim().slice(0,100):'';
  if(!original)return '';
  const plain=original.replace(/[|｜\[\]]/g,' ').replace(/(?:星期|周)[一二三四五六日天]/g,' ')
    .replace(/\s+/g,' ').trim();
  const date=plain.match(/^(\d{4})[\/.\-年](\d{1,2})[\/.\-月](\d{1,2})日?(?:\s+|T)?(.*)$/);
  let remainder=plain, prefix='';
  if(date) {
    const y=Number(date[1]),m=Number(date[2]),d=Number(date[3]);
    const parsed=new Date(Date.UTC(y,m-1,d));
    if(parsed.getUTCFullYear()!==y||parsed.getUTCMonth()!==m-1||parsed.getUTCDate()!==d)return original;
    prefix=[String(y),String(m).padStart(2,'0'),String(d).padStart(2,'0')].join('/');
    remainder=date[4]?.trim()||'';
  }
  if(!remainder)return prefix||original;
  const clock=remainder.match(/^(\d{1,2}):(\d{2})(?:\s*(?:-|~|～|–|—|至)\s*(\d{1,2}):(\d{2}))?$/);
  if(!clock)return original;
  const h=Number(clock[1]),min=Number(clock[2]),h2=clock[3]===undefined?null:Number(clock[3]),min2=clock[4]===undefined?null:Number(clock[4]);
  if(h>23||min>59||(h2!==null&&(h2>23||min2>59)))return original;
  const pad=n=>String(n).padStart(2,'0');
  const time=pad(h)+':'+pad(min)+(h2===null?'':'–'+pad(h2)+':'+pad(min2));
  return (prefix?prefix+' · ':'')+time;
}
/** Show an explicitly stated date/time from a summary's opening when a model omitted time. */
export function leadingStoryTime(summary){
  const head=typeof summary==='string'?summary.trim().slice(0,100):'';
  if(!head)return '';
  // Do not infer the year, nor select later appointment times from the story body.
  const numerals='(?:[0-9]{1,2}|[零〇一二两三四五六七八九十廿卅]{1,4})';
  const date='(?:(?:[0-9]{4}|[零〇一二三四五六七八九]{4})年)?'+numerals+'月'+numerals+'日';
  const period='(?:凌晨|清晨|早晨|早上|上午|中午|下午|傍晚|晚上|夜里|深夜)';
  const clock='(?:'+period+'\\s*)?'+numerals+'[点时](?:'+numerals+'分|半)?';
  const matched=head.match(new RegExp('^('+date+'(?:\\s*'+clock+')?|'+clock+')(?=[，,。；;、\\s]|$)'));
  return matched?matched[1].replace(/\s+/g,' ').trim():'';
}
const archiveFields={
  items:['description','location','owner','status','quantity'],
  scenes:['description','location'],
  characters:['description','location','status','relationship','presence'],
  plans:['description','location','status','time','kind']
};
// Match only self-contained denials of knowledge, never general negative observation.
const bareKnowledgeDenial=/^(?:(?:这(?:两|几)项|这些|这件事|这事)[，, ]*)?(?:我[，, ]*)?(?:不知道|不知情|不清楚|(?:从来?)?(?:没|未)(?:听人提过|听说过))(?:[，, ]*(?:答不上来|说不清楚))?[。！!]?$/u;
function isBareKnowledgeDenial(quote){
  return bareKnowledgeDenial.test(quote.trim().replace(/^[“「『"'‘]+|[”」』"'’]+$/gu,''));
}
export function normalizeDelta(raw,sourceText='',enabledKinds=null,{strictArchives=false}={}) {
  if(!raw||typeof raw!=='object'||Array.isArray(raw))throw Error('摘要 JSON 必须是对象');
  const summary=typeof raw.summary==='string'?raw.summary.trim():'';
  if(!summary)throw Error('缺少 summary');
  if(summary.length>100000)throw Error('模型输出摘要异常冗长');
  const delta={items:[],scenes:[],characters:[],plans:[]};
  let archivesIncomplete=false;
  // Some models return state changes under delta/entities even when the prompt requests top-level arrays.
  // Prefer the explicit top-level field and normalize both formats through the same validation.
  const candidates=[raw,raw.delta,raw.entities,raw.state].filter(x=>x&&typeof x==='object'&&!Array.isArray(x));
  for(const kind of Object.keys(delta)){
    if(enabledKinds?.[kind]===false)continue;
    const values=candidates.find(x=>x[kind]!==undefined)?.[kind];
    if(values!==undefined&&!Array.isArray(values)){
      if(!strictArchives)throw Error(kind+' 必须为数组');
      archivesIncomplete=true;continue;
    }
    if(strictArchives&&values?.length>35)archivesIncomplete=true;
    for(const item of (values||[]).slice(0,35)){
      if(!item||typeof item!=='object'||Array.isArray(item)){if(strictArchives)archivesIncomplete=true;continue;}
      const op=['add','update','remove'].includes(item.op)?item.op:'update';
      const name=cleanString(item.name,120);
      if(!name||(strictArchives&&!['add','update','remove'].includes(item.op))){if(strictArchives)archivesIncomplete=true;continue;}
      const out={op,name};
      if(typeof item.entity_id==='string'&&entityIdPattern.test(item.entity_id))out.entity_id=item.entity_id;
      for(const key of ['description','location','owner','status','relationship','time','kind']) {
        if(strictArchives&&!archiveFields[kind].includes(key))continue;
        const value=cleanString(item[key],600);
        if(value&&(key!=='kind'||!strictArchives||['plan','suspense'].includes(value)))out[key]=value;
      }
      // Evidence is a contiguous quote from this turn, never an invented explanation.
      const evidence=cleanString(item.evidence,160);
      if((strictArchives&&!evidence)||(evidence&&sourceText&&!sourceText.includes(evidence))){if(strictArchives)archivesIncomplete=true;continue;}
      if(evidence)out.evidence=evidence;
      // Explicit field retirement must cite this turn; omission never means deletion.
      const removable=['description','location','owner','status','relationship','time','kind','presence'];
      if(evidence&&Array.isArray(item.clear_fields)){
        const cleared=[...new Set(item.clear_fields.filter(field=>removable.includes(field)&&(!strictArchives||archiveFields[kind].includes(field))))];
        if(cleared.length)out.clear_fields=cleared;
      }
      if(strictArchives&&kind==='characters'&&item.knowledge!==undefined&&(!Array.isArray(item.knowledge)||item.knowledge.length>12))archivesIncomplete=true;
      if(kind==='characters'&&Array.isArray(item.knowledge)){
        const entries=[];
        for(const note of item.knowledge.slice(0,12)){
          if(!note||typeof note!=='object'||(strictArchives&&Array.isArray(note))){if(strictArchives)archivesIncomplete=true;continue;}
          const fact=cleanString(note.fact,220),stance=cleanString(note.stance,20);
          const quote=cleanString(note.evidence,160);
          const knowledgeOp=note.op==='remove'?'remove':'upsert';
          if(!fact||!['knows','suspects','believes','hides'].includes(stance)||!quote||
            (sourceText&&!sourceText.includes(quote))){if(strictArchives)archivesIncomplete=true;continue;}
          // A bare denial cannot prove the speaker already knew the secret. A supported lie
          // needs the narrator's explicit confirmation (a longer affirmative quote), not a new label.
          if(strictArchives&&isBareKnowledgeDenial(quote)){
            if(stance==='hides'||knowledgeOp==='remove')archivesIncomplete=true;
            continue;
          }
          let provenance=['firsthand','secondhand','unknown'].includes(note.provenance)?note.provenance:'unknown';
          if(strictArchives&&provenance==='firsthand'&&['suspects','believes'].includes(stance))provenance='unknown';
          entries.push({fact,stance,provenance,op:knowledgeOp,...(quote?{evidence:quote}:{})});
        }
        if(entries.length)out.knowledge=entries;
      }
      if(kind==='characters'&&['present','absent','unknown'].includes(item.presence))out.presence=item.presence;
      if((!strictArchives||kind==='items')&&Number.isFinite(item.quantity)&&item.quantity>=0&&item.quantity<=1000000)out.quantity=item.quantity;
      delta[kind].push(out);
    }
  }
  return {summary,time:formatStoryTime(raw.time),location:cleanString(raw.location,180),delta,
    ...(archivesIncomplete?{archivesIncomplete:true}:{})};
}
export function commitLeaf(memory,index,fingerprint,data,userFp='',complete=false) {
  if(!Number.isInteger(index)||index<0||!fingerprint)throw Error('楼层标识无效');
  // Copy only touched containers: old event records are immutable once committed.
  const next={...memory,leaves:{...(memory.leaves||{})},tasks:{...(memory.tasks||{})},
    skippedFloors:{...(memory.skippedFloors||{})}};
  next.leaves[index]={id:'floor:'+index,sourceIndex:index,fingerprint,userFingerprint:userFp,summary:data.summary,
    time:data.time,location:data.location,delta:data.delta,sourceComplete:complete,
    ...(data.archivesIncomplete?{archivesIncomplete:true}:{}),
    ...(Array.isArray(data.sourceParts)&&data.sourceParts.length>1?{sourceParts:data.sourceParts}:{}),updatedAt:Date.now()};
  delete next.tasks[index];
  if(next.skippedFloors)delete next.skippedFloors[index];
  // Any changed leaf invalidates its ancestor compression chain, not other chapters.
  pruneDependentChapters(next,'floor:'+index);
  next.revision++;
  return next;
}

function pruneDependentChapters(memory,sourceId){
  const invalid=new Set([sourceId]);
  let count=-1;
  while(count!==invalid.size){
    count=invalid.size;
    for(const chapter of memory.chapters||[]){
      if(chapter.children?.some(id=>invalid.has(id)))invalid.add(chapter.id);
    }
  }
  memory.chapters=(memory.chapters||[]).filter(chapter=>!invalid.has(chapter.id));
}
export function editGeneratedLeaf(memory,chat,index,changes){
  if(!leafValid(memory,chat,index))throw Error('楼层内容已变化，请重新摘要');
  const previous=memory.leaves[index];
  const summary=cleanString(changes.summary,8000);
  if(!summary)throw Error('摘要正文不能为空');
  const next=commitLeaf(memory,index,previous.fingerprint,{
    summary,time:formatStoryTime(changes.time),location:cleanString(changes.location,180),
    delta:previous.delta,archivesIncomplete:previous.archivesIncomplete
  },previous.userFingerprint);
  next.leaves[index].edited=true;
  return next;
}
export function deleteGeneratedLeaf(memory,chat,index){
  if(!leafValid(memory,chat,index))throw Error('楼层摘要已经失效');
  const next={...memory,leaves:{...(memory.leaves||{})},
    skippedFloors:{...(memory.skippedFloors||{})}};
  const previous=next.leaves[index];
  delete next.leaves[index];
  pruneDependentChapters(next,'floor:'+index);
  next.skippedFloors??={};
  next.skippedFloors[index]={fingerprint:previous.fingerprint,userFingerprint:previous.userFingerprint||userFingerprint(chat,index)};
  next.revision++;return next;
}
export function resumeGeneratedFloor(memory,index){
  const next={...memory,skippedFloors:{...(memory.skippedFloors||{})}};
  if(!next.skippedFloors?.[index])throw Error('楼层未标记为跳过');
  delete next.skippedFloors[index];
  next.revision++;return next;
}
export function editGeneratedChapter(memory,chat,id,summary){
  const text=cleanString(summary,12000);
  if(!text)throw Error('总结正文不能为空');
  if(!validChapters(memory,chat).some(c=>c.id===id))throw Error('总结源已变化');
  const next=structuredClone(memory),chapter=next.chapters.find(c=>c.id===id);
  chapter.summary=text;chapter.updatedAt=Date.now();chapter.edited=true;
  // Higher-level conclusions were based on the previous text.
  const invalid=new Set([id]);let count=-1;
  while(count!==invalid.size){
    count=invalid.size;
    for(const c of next.chapters)if(c.id!==id&&c.children?.some(child=>invalid.has(child)))invalid.add(c.id);
  }
  next.chapters=next.chapters.filter(c=>c.id===id||!invalid.has(c.id));
  next.revision++;return next;
}
function planSignature(level,children){
  return level+'|'+children.join('|');
}
export function deleteGeneratedChapter(memory,chat,id){
  const original=validChapters(memory,chat).find(c=>c.id===id);
  if(!original)throw Error('总结源已变化');
  const next=structuredClone(memory);
  pruneDependentChapters(next,id);
  next.skippedPlans??=[];
  const signature=planSignature(original.level,original.children);
  if(!next.skippedPlans.includes(signature))next.skippedPlans.push(signature);
  next.skippedPlans=next.skippedPlans.slice(-100);
  next.revision++;return next;
}
export function addManual(memory,kind,entry) {
  if(!['summaries','items','scenes','characters','plans'].includes(kind))throw Error('未知记录类型');
  const text=cleanString(entry,12000);
  if(!text)throw Error('不能保存空白记录');
  const next=structuredClone(memory);
  next.manual[kind]??=[];
  next.manual[kind].push({id:'manual:'+Date.now()+':'+Math.random().toString(36).slice(2,8),text,updatedAt:Date.now()});
  next.revision++;
  return next;
}
export function editManual(memory,kind,id,text) {
  const next=structuredClone(memory),row=next.manual[kind]?.find(x=>x.id===id);
  if(!row)throw Error('记录不存在');
  row.text=cleanString(text,12000);
  if(!row.text)throw Error('记录不能为空');
  row.updatedAt=Date.now();next.revision++;return next;
}
export function removeManual(memory,kind,id){
  const next=structuredClone(memory),list=next.manual[kind];
  if(!Array.isArray(list))throw Error('未知记录类型');
  const position=list.findIndex(x=>x.id===id);
  if(position<0)throw Error('记录不存在');
  list.splice(position,1);next.revision++;return next;
}
export function validChapters(memory,chat,validFloors=null){
  const valid=new Set();
  const chapters=[];
  for(const c of memory.chapters||[]){
    if(!Array.isArray(c.children)||!c.children.length)continue;
    const okay=c.children.every(id=>{
      if(id.startsWith('floor:')){
        const index=Number(id.slice(6)),leaf=memory.leaves?.[index];
        return Boolean(leaf&&(validFloors?validFloors.has(index):leafValid(memory,chat,index)));
      }
      return valid.has(id);
    });
    if(okay){valid.add(c.id);chapters.push(c);}
  }
  return chapters;
}

const entityKinds=['items','scenes','characters','plans'];
const entityIdPattern=/^(items|scenes|characters|plans):(\d+):([a-f0-9]{8})$/;
export const entityNameKey=name=>String(name||'').normalize('NFKC').trim().toLocaleLowerCase().replace(/\s+/g,'');
function canonicalEntity(memory,kind,name){
  const rules=memory.entityAliases?.[kind]||{};
  let display=String(name||'').trim(),key=entityNameKey(display),steps=0,targetId=null;
  const seen=new Set();
  while(Object.hasOwn(rules,key)&&steps++<20&&!seen.has(key)){
    seen.add(key);
    const rule=rules[key],target=String(rule?.to||'').trim();
    const next=entityNameKey(target);
    if(!next||seen.has(next))break;
    if(typeof rule.targetId==='string')targetId=rule.targetId;
    display=target;key=next;
  }
  return {key,name:display,targetId,merged:seen.size>0};
}
function entityOrigin(kind,id){
  const match=typeof id==='string'&&id.match(entityIdPattern);
  if(!match||match[1]!==kind)return null;
  const index=Number(match[2]);
  return Number.isSafeInteger(index)&&String(index)===match[2]?index:null;
}
function removalApplies(marker,id,kind,memory,chat){
  const index=entityOrigin(kind,id);
  return index!==null&&Boolean(marker?.fingerprint)&&leafValid(memory,chat,index)&&
    marker.fingerprint===messageFingerprint(chat[index])&&marker.userFingerprint===userFingerprint(chat,index);
}
export function entityRemovalSignature(memory,chat){
  if(!memory.entityRemovals)return '';
  const valid=[];
  for(const kind of entityKinds)for(const [id,marker] of Object.entries(memory.entityRemovals[kind]||{})){
    if(removalApplies(marker,id,kind,memory,chat))valid.push(id);
  }
  return valid.sort().join('|');
}
/** Exclude one generated identity without changing any source or summary. */
export function setEntityRemoved(memory,chat,kind,id,removed){
  const index=entityOrigin(kind,id);
  if(index===null||!leafValid(memory,chat,index))throw Error('档案来源已变化，请重新打开');
  const state=deriveState(memory,chat);
  const rows=removed?state[kind]:state.removed?.[kind]||[];
  if(!rows.some(row=>!row.manual&&row.entity_id===id))throw Error('档案已变化，请重新打开');
  const group={...memory.entityRemovals?.[kind]};
  if(removed)group[id]={fingerprint:messageFingerprint(chat[index]),userFingerprint:userFingerprint(chat,index)};
  else delete group[id];
  return {...memory,entityRemovals:{...memory.entityRemovals,[kind]:group},revision:(Number(memory.revision)||0)+1};
}
export function exactArchiveCollisions(entry,rows){
  const names=new Set([entry.name,...(entry.aliases||[])].map(entityNameKey).filter(Boolean));
  return rows.filter(row=>!row.manual&&row.entity_id!==entry.entity_id&&
    [row.name,...(row.aliases||[])].some(name=>names.has(entityNameKey(name))));
}
/** Explicit alias mapping scoped to one chat and one category; never edits leaves. */
export function mergeEntities(memory,chat,kind,fromId,toId){
  if(!entityKinds.includes(kind))throw Error('未知实体类型');
  const rows=deriveState(memory,chat)[kind].filter(x=>!x.manual);
  const source=rows.find(x=>x.entity_id===fromId),target=rows.find(x=>x.entity_id===toId);
  if(!source||!target||source===target)throw Error('请选择两个不同的现有记录');
  // Corrections change display names, never the names stored in original deltas.
  // Replay without corrections to find the stable source/target canonical names.
  const rawRows=deriveState({...memory,entityCorrections:{}},chat)[kind];
  const rawSource=rawRows.find(x=>x.entity_id===fromId);
  const rawTarget=rawRows.find(x=>x.entity_id===toId);
  if(!rawSource||!rawTarget)throw Error('实体来源已变化，请重新打开');
  const from=entityNameKey(rawSource.name),to=entityNameKey(rawTarget.name);
  if(!from||!to||from===to)throw Error('记录名称相同');
  if(['__proto__','constructor','prototype'].includes(from)||['__proto__','constructor','prototype'].includes(to))throw Error('该名称不能建立合并规则');
  const next=structuredClone(memory);
  next.entityAliases??={};
  next.entityAliases[kind]??={};
  next.entityAliases[kind][from]={name:source.name,to:rawTarget.name,targetId:toId};
  next.revision++;return next;
}
export function unmergeEntity(memory,kind,fromName){
  if(!entityKinds.includes(kind))throw Error('未知实体类型');
  const rules=memory.entityAliases?.[kind]||{};
  const normalized=entityNameKey(fromName);
  const key=Object.hasOwn(rules,normalized)?normalized:
    Object.keys(rules).find(k=>entityNameKey(rules[k]?.name)===normalized);
  if(!key)throw Error('没有可撤销的合并规则');
  const next=structuredClone(memory);
  delete next.entityAliases[kind][key];
  next.revision++;return next;
}
const editableFields={
  items:['name','description','location','owner','status','quantity'],
  scenes:['name','description','location','status'],
  characters:['name','description','location','status','relationship','presence'],
  plans:['name','description','location','status','time']
};
/** User-confirmed field overrides belong to the same chat; source Delta remains immutable. */
export function correctEntity(memory,chat,kind,id,values,locks=null){
  if(!editableFields[kind]?.length)throw Error('未知实体类型');
  const entity=deriveState(memory,chat)[kind].find(x=>!x.manual&&x.entity_id===id);
  if(!entity)throw Error('实体已失效，请重新打开');
  const previous=memory.entityCorrections?.[kind]?.[id]||{};
  const lockState=locks===null?{...(previous.locks||{})}:Object.fromEntries(
    editableFields[kind].filter(field=>locks?.[field]===true).map(field=>[field,true]));
  const cleaned={};
  for(const field of editableFields[kind]){
    if(!Object.hasOwn(values||{},field))continue;
    const value=values[field];
    const unlockingUnchanged=previous.locks?.[field]===true&&!lockState[field]&&
      String(value??'')===String(previous.values?.[field]??'');
    // Unlocking an unchanged locked value always returns control to extraction,
    // even after a previous save reaffirmed the lock against newer plot facts.
    if(unlockingUnchanged)continue;
    if(field==='quantity'){
      if(value!==null&&value!==''){
        const n=Number(value);if(!Number.isInteger(n)||n<0||n>1e6)throw Error('数量应为非负整数');
        cleaned[field]=n;
      }else cleaned[field]=null;
    }else if(field==='presence'){
      if(!['present','absent','unknown'].includes(String(value)))throw Error('在场状态不合法');
      cleaned[field]=value;
    }else{
      if(typeof value!=='string'||value.length>600)throw Error('字段内容过长或不合法');
      if(field==='name'&&!value.trim())throw Error('名称不能为空');
      cleaned[field]=value.trim();
    }
  }
  // A lock with no submitted override captures the currently displayed value,
  // including an intentionally absent field (represented by null).
  for(const field of editableFields[kind]){
    if(lockState[field]&&!Object.hasOwn(cleaned,field))
      cleaned[field]=Object.hasOwn(entity,field)?entity[field]:null;
  }
  const sources=Object.fromEntries(Object.keys(cleaned).map(field=>
    [field,entity.fieldVersions?.[field]?.at(-1)?.validFromFloor??-1]));
  const old=memory.entityCorrections||{};
  const next={...memory,entityCorrections:{...old,[kind]:{...(old[kind]||{}),
    [id]:{values:cleaned,sources,locks:lockState,updatedAt:Date.now()}}},revision:(Number(memory.revision)||0)+1};
  return next;
}
export function clearEntityCorrection(memory,kind,id){
  if(!editableFields[kind])throw Error('未知实体类型');
  if(!memory.entityCorrections?.[kind]?.[id])return memory;
  const values={...memory.entityCorrections[kind]};delete values[id];
  return {...memory,entityCorrections:{...memory.entityCorrections,[kind]:values},revision:(Number(memory.revision)||0)+1};
}
// Shared by derivation and archive lookup; a correction is active per field.
function newerThanCorrection(entity,correction,field){
  const current=entity.fieldVersions?.[field]?.at(-1)?.validFromFloor??-1;
  const recorded=correction?.sources?.[field];
  return Number.isInteger(recorded)&&current>recorded;
}
export function activeEntityCorrection(memory,kind,entity,field){
  const correction=memory.entityCorrections?.[kind]?.[entity.entity_id];
  return correction?.values!=null&&Object.hasOwn(correction.values,field)&&
    (correction.locks?.[field]===true||!newerThanCorrection(entity,correction,field));
}
const STATE_CHECKPOINT_INTERVAL=128;
const stateCheckpointCache=new WeakMap();
function cloneStateEntity(entity){
  return {...entity,history:Array.isArray(entity.history)?[...entity.history]:entity.history};
}
function cloneStateMap(map){
  return new Map([...map].map(([key,value])=>[key,cloneStateEntity(value)]));
}
function makeStateCheckpoint(memory,isValid,floors,throughFloor,validCount,aliasKey,state){
  const prefix=[];
  for(const index of floors){
    if(index>throughFloor)break;
    prefix.push({index,ref:memory.leaves[index],valid:isValid(index)});
  }
  return {
    throughFloor,validCount,aliasKey,prefix,
    sections:Object.fromEntries(entityKinds.map(kind=>[kind,cloneStateMap(state.sections[kind])])),
    archived:Object.fromEntries(entityKinds.map(kind=>[kind,state.archived[kind].map(cloneStateEntity)])),
    ambiguities:Object.fromEntries(entityKinds.map(kind=>[kind,state.ambiguities[kind].slice()])),
    byId:Object.fromEntries(entityKinds.map(kind=>[kind,new Map(state.byId[kind])])),
    knownAliases:Object.fromEntries(entityKinds.map(kind=>[kind,new Map(state.knownAliases[kind])])),
    timeline:state.timeline.slice(),
    pendingMergeTargets:[...(state.pendingMergeTargets||[])]
  };
}
function checkpointMatches(checkpoint,memory,isValid,floors,aliasKey){
  if(checkpoint.aliasKey!==aliasKey)return false;
  let position=0;
  for(const index of floors){
    if(index>checkpoint.throughFloor)break;
    const previous=checkpoint.prefix[position++];
    if(!previous||previous.index!==index||previous.ref!==memory.leaves[index]||
      previous.valid!==isValid(index))return false;
  }
  return position===checkpoint.prefix.length;
}
function restoreStateCheckpoint(checkpoint){
  return {
    sections:Object.fromEntries(entityKinds.map(kind=>[kind,cloneStateMap(checkpoint.sections[kind])])),
    archived:Object.fromEntries(entityKinds.map(kind=>[kind,checkpoint.archived[kind].map(cloneStateEntity)])),
    ambiguities:Object.fromEntries(entityKinds.map(kind=>[kind,checkpoint.ambiguities[kind].slice()])),
    byId:Object.fromEntries(entityKinds.map(kind=>[kind,new Map(checkpoint.byId[kind])])),
    knownAliases:Object.fromEntries(entityKinds.map(kind=>[kind,new Map(checkpoint.knownAliases[kind])])),
    timeline:checkpoint.timeline.slice(),
    pendingMergeTargets:new Set(checkpoint.pendingMergeTargets||[])
  };
}
export function deriveState(memory,chat,validFloors=null) {
  const isValid=validFloors?index=>validFloors.has(index):index=>leafValid(memory,chat,index);
  const floors=Object.keys(memory.leaves||{}).map(Number).filter(Number.isSafeInteger).sort((a,b)=>a-b);
  const aliasKey=hashText(JSON.stringify(memory.entityAliases||{}));
  const cached=Array.isArray(chat)?stateCheckpointCache.get(chat):null;
  const previous=cached?.aliasKey===aliasKey?cached.checkpoints||[]:[];
  let checkpoint=null;
  for(let i=previous.length-1;i>=0;i--){
    if(checkpointMatches(previous[i],memory,isValid,floors,aliasKey)){checkpoint=previous[i];break;}
  }
  // A historical prefix read must not evict the newer chat's valid cache.
  const maxFloor=floors.at(-1)??-1;
  let checkpoints=previous.filter(x=>x.throughFloor>maxFloor||
    (checkpoint&&x.throughFloor<=checkpoint.throughFloor));
  const restored=checkpoint?restoreStateCheckpoint(checkpoint):null;
  const sections=restored?.sections||{items:new Map(),scenes:new Map(),characters:new Map(),plans:new Map()};
  const archived=restored?.archived||{items:[],scenes:[],characters:[],plans:[]};
  const ambiguities=restored?.ambiguities||{items:[],scenes:[],characters:[],plans:[]};
  const byId=restored?.byId||Object.fromEntries(entityKinds.map(kind=>[kind,new Map()]));
  const knownAliases=restored?.knownAliases||Object.fromEntries(entityKinds.map(kind=>[kind,new Map()]));
  const timeline=restored?.timeline||[];
  const pendingMergeTargets=restored?.pendingMergeTargets||new Set();
  let validCount=checkpoint?.validCount||0;
  for(const i of floors){
    if(checkpoint&&i<=checkpoint.throughFloor)continue;
    const entry=memory.leaves[i];
    if(!entry || !isValid(i))continue;
    timeline.push(entry);
    let floorText;
    const evidenceFor=quote=>!quote?'missing':(floorText??=[String(chat?.[i]?.mes||''),
      ...floorUserMessages(chat,i).map(m=>String(m.mes||''))].join('\n')).includes(quote)?'verified':'mismatch';
    for(const [kind,rows] of Object.entries(entry.delta||{})){
      const map=sections[kind];if(!map||!Array.isArray(rows))continue;
      for(let change of rows){
        const raw=entityNameKey(change.name);if(!raw)continue;
        const canonical=canonicalEntity(memory,kind,change.name);
        // Model-supplied IDs only resolve already established entities in this
        // category; unknown IDs never create new identity associations.
        const linked=change.entity_id&&byId[kind].get(change.entity_id);
        const named=map.get(canonical.key);
        if(change.entity_id&&!linked&&named&&named.entity_id!==change.entity_id){
          ambiguities[kind].push({name:change.name,sourceIndex:i,
            reason:'模型引用的实体 ID 与已有同名对象不同；未自动覆盖旧状态'});
          continue;
        }
        const key=linked||(map.has(canonical.key)?canonical.key:null)||knownAliases[kind].get(raw)||canonical.key;
        const old=map.get(key);
        const evidenceStatus=evidenceFor(change.evidence);
        const verifiedField=field=>old?.fieldVersions?.[field]?.at(-1)?.evidenceStatus==='verified';
        if(change.op==='remove'){
          if(old&&evidenceStatus!=='verified'&&Object.keys(old.fieldVersions||{}).some(verifiedField)){
            map.set(key,{...old,unverifiedFields:[...new Set([...(old.unverifiedFields||[]),'remove'])]});
            continue;
          }
          if(old){
            byId[kind].delete(old.entity_id);
            const history=[...(old.history||[]),{floor:i,op:'remove',evidence:change.evidence||'',fields:[]}];
            const fieldVersions=Object.fromEntries(Object.entries(old.fieldVersions||{}).map(([field,versions])=>
              [field,versions.map((version,n)=>n===versions.length-1&&version.validToFloor===null?
                {...version,validToFloor:i}:version)]));
            archived[kind].push({...old,history,fieldVersions,retiredAtFloor:i});
          }
          map.delete(key);
          continue;
        }
        const confirmedMerge=Boolean(old&&canonical.merged&&canonical.targetId===old.entity_id);
        const firstTargetAppearance=Boolean(old&&raw===key&&pendingMergeTargets.has(kind+':'+key));
        if(old&&change.op==='add'&&!linked&&!confirmedMerge&&!firstTargetAppearance){
          ambiguities[kind].push({name:change.name,sourceIndex:i,
            reason:'已有同名实体却再次声明新增；无法确定是新对象还是重复提取，已保留原状态'});
          continue;
        }
        if(firstTargetAppearance)pendingMergeTargets.delete(kind+':'+key);
        if(!old&&canonical.merged&&canonical.targetId)pendingMergeTargets.add(kind+':'+key);
        const entity_id=old?.entity_id||canonical.targetId||
          (kind+':'+i+':'+hashText(kind+'|'+key));
        const display=old?.name||canonical.name;
        const aliases=[...(old?.aliases||[])];
        if(raw!==entityNameKey(display)&&!aliases.some(x=>entityNameKey(x)===raw)&&aliases.length<12)
          aliases.push(change.name);
        const unverified=new Set(old?.unverifiedFields||[]);
        const blocked=[];
        if(old&&evidenceStatus!=='verified'){
          for(const field of Object.keys(change)){
            if(verifiedField(field)&&old[field]!==change[field])blocked.push(field);
          }
          const attemptedRetire=change.clear_fields||[];
          for(const field of attemptedRetire)if(verifiedField(field))blocked.push(field);
          if(blocked.length){
            change={...change};
            blocked.forEach(field=>{delete change[field];unverified.add(field);});
            if(attemptedRetire.length)change.clear_fields=attemptedRetire.filter(field=>!blocked.includes(field));
          }
        }else if(evidenceStatus==='verified'){
          for(const field of [...Object.keys(change),...(change.clear_fields||[])])unverified.delete(field);
          unverified.delete('remove');
        }
        const previousKnowledge=Array.isArray(old?.knowledge)?old.knowledge:[];
        const knowledge=new Map(previousKnowledge.map(x=>[entityNameKey(x.fact),x]));
        if(kind==='characters')for(const update of change.knowledge||[]){
          const id=entityNameKey(update.fact);
          if(update.op==='remove')knowledge.delete(id);
          else knowledge.set(id,{fact:update.fact,stance:update.stance,provenance:update.provenance||'unknown',evidence:update.evidence||'',sourceIndex:i});
        }
        const retire=change.clear_fields||[];
        const changedFields=Object.keys(change).filter(field=>
          !['op','name','entity_id','evidence','knowledge','clear_fields'].includes(field)&&
          (old?.[field]!==change[field]||(evidenceStatus==='verified'&&!verifiedField(field))));
        for(const field of retire)if(!changedFields.includes(field))changedFields.push(field);
        if(Array.isArray(change.knowledge)&&change.knowledge.length)changedFields.push('knowledge');
        if(old&&blocked.length&&!changedFields.length){
          map.set(key,{...old,unverifiedFields:[...unverified]});continue;
        }
        const fieldVersions={...(old?.fieldVersions||{})};
        for(const field of changedFields){
          const existing=fieldVersions[field]||[];
          const previous=existing.map((version,n)=>n===existing.length-1&&version.validToFloor===null?
            {...version,validToFloor:i}:version);
          fieldVersions[field]=retire.includes(field)?previous:[...previous,{
            value:field==='knowledge'?'已更新知情记录':change[field],
            validFromFloor:i,validToFloor:null,evidence:change.evidence||'',evidenceStatus}];
        }
        const history=old?.history||[];
        const nextHistory=!old||changedFields.length?
          [...history,{floor:i,op:old?'update':'add',evidence:change.evidence||'',fields:changedFields}]:history;
        const updated={...old,...change,name:display,entity_id,aliases,op:undefined,sourceIndex:i,history:nextHistory,fieldVersions,evidenceStatus,
          ...(kind==='characters'?{knowledge:[...knowledge.values()]}:{})};
        for(const field of retire)delete updated[field];
        delete updated.clear_fields;
        if(unverified.size)updated.unverifiedFields=[...unverified];
        else delete updated.unverifiedFields;
        map.set(key,updated);
        byId[kind].set(entity_id,key);
        if(raw!==key&&!map.has(raw))knownAliases[kind].set(raw,key);
      }
    }
    validCount++;
  }
  // Build one checkpoint at the latest completed 128-floor boundary. Avoid
  // copying the entire accumulated state at every intermediate boundary.
  if(validCount>=STATE_CHECKPOINT_INTERVAL&&
    (!checkpoint||validCount-checkpoint.validCount>=STATE_CHECKPOINT_INTERVAL)){
    const lastIndex=timeline.at(-1)?.sourceIndex;
    if(Number.isSafeInteger(lastIndex)){
      checkpoints=checkpoints.filter(x=>x.throughFloor!==lastIndex);
      checkpoints.push(makeStateCheckpoint(memory,isValid,floors,lastIndex,validCount,aliasKey,
        {sections,archived,ambiguities,byId,knownAliases,timeline,pendingMergeTargets}));
    }
  }
  // Bound memory usage to a few snapshots regardless of chat length.
  if(Array.isArray(chat))stateCheckpointCache.set(chat,{
    aliasKey,checkpoints:checkpoints.sort((a,b)=>a.throughFloor-b.throughFloor).slice(-4)
  });
  for(const kind of ['items','scenes','characters','plans']){
    for(const [key,baseEntity] of sections[kind]){
      const entity={...baseEntity};sections[kind].set(key,entity);
      const correction=memory.entityCorrections?.[kind]?.[entity.entity_id];
      if(correction?.values&&typeof correction.values==='object'){
        let applied=0,stale=0;const lockedFields=[],lockConflicts=[];
        for(const [field,value] of Object.entries(correction.values)){
          const sourceVersion=entity.fieldVersions?.[field]?.at(-1)?.validFromFloor??-1;
          const locked=correction.locks?.[field]===true;
          const newer=newerThanCorrection(entity,correction,field);
          if(locked&&newer&&!Object.is(entity[field]??null,value??null))
            lockConflicts.push({field,floor:sourceVersion,extracted:entity[field]??null});
          // Locked fields retain the user's confirmed value; unlocked corrections yield to newer evidence.
          if(!locked&&newer){stale++;continue;}
          if(value===null)delete entity[field];else entity[field]=value;
          applied++;if(locked)lockedFields.push(field);
        }
        entity.manualCorrection=Boolean(applied);
        entity.correctionStale=Boolean(stale);
        if(lockedFields.length)entity.lockedFields=lockedFields;
        if(lockConflicts.length)entity.lockConflicts=lockConflicts;
      }
    }
    for(const m of memory.manual?.[kind]||[]){
      // Manual notes do not silently overwrite AI-generated structured facts.
      sections[kind].set(m.id,{name:m.text,manual:true});
    }
  }
  const state=Object.fromEntries(Object.entries(sections).map(([k,v])=>[k,[...v.values()]]));
  const removed=Object.fromEntries(entityKinds.map(kind=>[kind,[]]));
  for(const kind of entityKinds){
    const group=memory.entityRemovals?.[kind];
    if(!group||!Object.keys(group).length)continue;
    const keep=row=>{
      if(row.manual||!removalApplies(group[row.entity_id],row.entity_id,kind,memory,chat))return true;
      removed[kind].push(row);
      return false;
    };
    state[kind]=state[kind].filter(keep);
    archived[kind]=archived[kind].filter(keep);
  }
  return {timeline,...state,archived,ambiguities,removed};
}
// Cache only derived injection state. Canonical chat metadata stays the source of truth.
// Every reuse rechecks current swipe/user fingerprints, so source edits invalidate it.
const injectionStateCache=new WeakMap();
function injectionState(memory,chat){
  const keys=Object.keys(memory.leaves||{}),old=injectionStateCache.get(memory);
  const manualKey=hashText(JSON.stringify(memory.manual||{})+'|'+JSON.stringify(memory.entityAliases||{})+'|'+entityRemovalSignature(memory,chat));
  if(old&&old.chat===chat&&old.revision===memory.revision&&old.keys.length===keys.length&&old.manualKey===manualKey){
    let same=true;
    for(let i=0;i<keys.length;i++){
      const key=keys[i];
      if(old.keys[i]!==key||old.refs[i]!==memory.leaves[key]||old.valid[i]!==leafValid(memory,chat,Number(key))){same=false;break;}
    }
    if(same)return old.state;
  }
  const state=deriveState(memory,chat);
  injectionStateCache.set(memory,{chat,revision:memory.revision,manualKey,keys,
    refs:keys.map(x=>memory.leaves[x]),valid:keys.map(x=>leafValid(memory,chat,Number(x))),state});
  return state;
}
// These signals are existing, confirmed state fields; no story-text guessing,
// remote classifier, new metadata, or additional request is introduced.
export const isClosedPlanStatus=status=>/^(?:已完成|完成|已解决|已结束|已关闭|已取消|取消|已放弃|已终止|已揭晓|done|completed|resolved|cancelled|canceled|closed)$/i.test(String(status||'').trim());

export function storyLocationState(state,memory,chat){
  const latest=state.timeline.at(-1)?.sourceIndex??-1;
  const user=chat.findLastIndex(m=>m?.is_user&&!m.is_system);
  // A skipped AI floor still exists in the story. Scan backwards to the most
  // recent unresolved reply, including a gap before a newer valid summary.
  const lastUnresolved=chat.findLastIndex((x,i)=>Boolean(messageFingerprint(x))&&!leafValid(memory,chat,i));
  const unprocessed=Math.max(lastUnresolved,user>latest?user:-1);
  const leaf=state.timeline.findLast(x=>String(x.location||'').trim());
  return {name:leaf?.location||'',confirmed:Boolean(leaf&&leaf.sourceIndex===latest&&unprocessed<=latest),unprocessed};
}

function rankedCurrentEntities(entries,kind,lastKnownLocation,personaName=''){
  const place=String(lastKnownLocation||'').replace(/\s+/g,'').trim();
  const normalize=x=>String(x||'').replace(/\s+/g,'').trim();
  const isCurrentScene=entity=>{
    const name=normalize(entity.name);
    return name.length>=2&&place&&
      (place===name||(name.length>=3&&place.includes(name)&&
        !/(?:外|附近|旁边|周边)$/.test(place.slice(place.indexOf(name)+name.length))));
  };
  const isHeld=entity=>{
    const owner=normalize(entity.owner),location=normalize(entity.location);
    const persona=normalize(personaName);
    const named=persona.length>0&&persona.length<=100;
    const carried=where=>['背包','行囊','物品栏','身上','口袋','手中','腰间']
      .some(place=>where===place||where==='的'+place);
    // Current ST persona is an exact identity, not a fuzzy character-name guess.
    return (named&&(owner===persona||
      (owner.startsWith(persona)&&carried(owner.slice(persona.length)))||
      (location.startsWith(persona)&&carried(location.slice(persona.length)))))||
      /^(?:主角|玩家|主人公|我|用户|\{\{user\}\})(?:的(?:背包|行囊|物品栏))?$/.test(owner)||
      /^(?:主角|玩家|主人公|我|用户|\{\{user\}\})(?:的)?(?:背包|行囊|物品栏|身上|口袋|手中|腰间)$/.test(location);
  };
  const importance=entity=>kind==='scenes'?Number(Boolean(isCurrentScene(entity))):
    kind==='items'?Number(Boolean(isHeld(entity))):kind==='characters'?Number(entity.presence==='present'):0;
  const lastUpdate=entity=>Number.isSafeInteger(entity.sourceIndex)?entity.sourceIndex:-1;
  // Low priority first: injection selects from the end (high priority first).
  return [...entries].sort((a,b)=>importance(a)-importance(b)||
    Number(Boolean(a.manual))-Number(Boolean(b.manual))||
    lastUpdate(a)-lastUpdate(b));
}

// Local, deterministic lookup only. Alias resolution must have one owner across
// all current records (even ones not allowed to be sent).
function normalizedMatchText(raw){
  return String(raw||'').normalize('NFKC').toLowerCase().trim().replace(/\s+/g,' ');
}
export function namedEntityMatcher(state,{minName=3}={}){
  const names=new Map();
  for(const kind of entityKinds){
    for(const entity of state[kind]||[]){
      if(entity.manual||!entity.entity_id)continue;
      for(const [i,raw] of [entity.name,...(entity.aliases||[])].entries()){
        const name=normalizedMatchText(raw);
        if([...name].length<(i?3:minName)||!/[\p{L}]/u.test(name))continue;
        if(!names.has(name))names.set(name,new Set());
        names.get(name).add(entity.entity_id);
      }
    }
  }
  return raw=>{
    const query=normalizedMatchText(raw),hits=[];
    const word=x=>/[a-z0-9_]/i.test(x||'');
    for(const [name,ids] of names){
      let pos=query.indexOf(name);
      while(pos>=0){
        const end=pos+name.length;
        if((!word(name[0])||!word(query[pos-1]))&&(!word(name.at(-1))||!word(query[end])))
          hits.push({pos,end,ids});
        pos=query.indexOf(name,pos+1);
      }
    }
    // A longer matching name blocks shorter overlapping names, including when
    // the longer one is ambiguous.
    hits.sort((a,b)=>(b.end-b.pos)-(a.end-a.pos)||a.pos-b.pos);
    const accepted=[],result=new Set();
    for(const hit of hits){
      if(accepted.some(x=>hit.pos<x.end&&hit.end>x.pos))continue;
      accepted.push(hit);
      if(hit.ids.size===1)for(const id of hit.ids)result.add(id);
    }
    return result;
  };
}
function recentEntityMatches(state,chat){
  const user=chat.findLastIndex(x=>x?.is_user&&!x.is_system);
  if(user<0||chat.slice(user+1).some(x=>x&&!x.is_user&&!x.is_system))return new Map();
  const previous=chat.slice(0,user).findLast(x=>x&&!x.is_system&&!x.is_user);
  const match=namedEntityMatcher(state),scores=new Map();
  for(const [raw,score] of [[previous?.mes,1],[chat[user]?.mes,2]]){
    for(const id of match(normalizedMatchText(raw).slice(score===2?-800:-500)))scores.set(id,score);
  }
  return scores;
}

export function injectionText(memory,chat,settings,vectorHits=[],historyHits=[],diagnostics=null,maxChars=null,personaName='') {
  const state=injectionState(memory,chat),cfg=settings.injection||{},sections=[];
  const add=(title,entries)=>{if(entries.length)sections.push({title,entries});};
  const note=text=>({text:String(text||'').trim(),identity:String(text||'').trim()});
  const entityLine=(entity,historical=false,kind='')=>{
    if(entity.manual)return note(entity.name);
    // Keep each JSON record intact. Internal source/identity IDs are not RP facts.
    const {entity_id,aliases,sourceIndex,op,evidence,knowledge,history,fieldVersions,evidenceStatus,identityStatus,manualCorrection,correctionStale,lockedFields,lockConflicts,unverifiedFields,retiredAtFloor,...publicState}=entity;
    if(Array.isArray(knowledge)&&knowledge.length)
      publicState.knowledge=knowledge.map(x=>({stance:x.stance,fact:x.fact,
        ...(x.provenance==='secondhand'?{来源:'转述信息，角色并非亲历'}:{})}));
    if(publicState.presence==='absent'){
      // Preserve identity and relationships but avoid leaking off-stage details as live state.
      delete publicState.description;
      delete publicState.location;
      if(!historical)publicState.在场='当前不在场；不能让此角色直接感知当前场景';
    }
    if(publicState.quantity===null)delete publicState.quantity;
    if(publicState.presence==='unknown')delete publicState.presence;
    if(historical){
      if(publicState.status!==undefined){
        publicState.记录时状态=publicState.status;
        delete publicState.status;
      }
      if(kind==='characters'&&publicState.presence){
        publicState.记录时在场=publicState.presence==='present'?'在场':'不在场';
        delete publicState.presence;
      }
      if(kind==='items'||kind==='scenes'||kind==='characters'){
        const fields=kind==='items'?[['owner','记录时持有者'],['location','记录时位置'],['quantity','记录时数量']]:
          [['location','记录时位置']];
        for(const [field,label] of fields){
          if(publicState[field]!==undefined){publicState[label]=publicState[field];delete publicState[field];}
        }
      }
      publicState.状态待核对=true;
    }
    const entry=note(JSON.stringify(publicState));
    if(entity.entity_id)entry.entityKey='entity:'+kind+':'+entity.entity_id;
    return entry;
  };
  const location=storyLocationState(state,memory,chat);
  const isStale=entity=>!entity.manual&&location.unprocessed>(entity.sourceIndex??-1);
  const groups=[
    ['characters','人物',cfg.characters,45],
    ['plans','计划与伏笔',cfg.plans!==false,25],
    ['items','物品',cfg.inventory,45],
    ['scenes','场景',cfg.scenes,45],
  ].filter(([, ,enabled])=>enabled).map(([kind,label,,limit])=>({
    kind,label,limit,entries:rankedCurrentEntities((state[kind]||[]).filter(x=>
      kind!=='plans'||x.manual||!isClosedPlanStatus(x.status)),kind,location.name,personaName)
  }));
  const scores=settings.retrieval?.enabled!==false?recentEntityMatches(state,chat):new Map();
  const promoted=groups.flatMap(({kind,entries,limit})=>entries.slice(0,Math.max(0,entries.length-limit)).filter(x=>scores.has(x.entity_id))
    .map(entity=>({kind,entity,score:scores.get(entity.entity_id)})))
    .sort((a,b)=>b.score-a.score||(b.entity.sourceIndex??-1)-(a.entity.sourceIndex??-1)).slice(0,8);
  const encode=(kind,entity)=>entityLine(entity,isStale(entity),kind);
  add('【人工补充记忆】',(memory.manual?.summaries||[]).slice(-12).map(x=>note(x.text)));
  add('【本轮提及的档案】',promoted.slice().reverse().map(({kind,entity})=>encode(kind,entity)));
  for(const {kind,label,entries,limit} of groups){
    const normal=entries.slice(-limit);
    if(kind==='plans'){
      add('【计划与伏笔】',normal.filter(x=>!isStale(x)).map(x=>encode(kind,x)));
      add('【历史计划（状态待核对，不代表当前待办；请以最新剧情为准）】',normal.filter(isStale).map(x=>encode(kind,x)));
    }else add('【'+label+'】',normal.map(x=>encode(kind,x)));
  }
  const allowedKinds=new Set(groups.map(x=>x.kind));
  const currentEntities=new Map(groups.flatMap(({kind,entries})=>entries.filter(x=>x.entity_id)
    .map(x=>['entity:'+kind+':'+x.entity_id,{kind,entity:x}])));
  const recallLines=hits=>hits.flatMap(hit=>{
    const key=String(hit.key||'');
    if(key.startsWith('entity:')){
      const record=currentEntities.get(key);
      // Reuse current validation and stale formatting instead of replaying
      // the search index's raw entity state as if it were live.
      return record?[encode(record.kind,record.entity)]:[];
    }
    const kind=key.match(/^manual:(items|scenes|characters|plans):/)?.[1];
    return !kind||allowedKinds.has(kind)?[note(hit.text)]:[];
  });
  if(settings.retrieval?.enabled!==false)add('【相关历史】',recallLines(historyHits));
  const chapters=validChapters(memory,chat);
  const nested=new Set(chapters.filter(c=>c.level>1).flatMap(c=>c.children||[]));
  const covered=new Set(chapters.flatMap(c=>c.children||[]));
  const keepStart=recentAiStart(chat,Math.max(0,Number(settings.summary?.keepRecent??6)));
  const visible=state.timeline.filter(leaf=>leaf.sourceIndex<keepStart&&!covered.has(leaf.id)).slice(-22);
  add('【剧情摘要】',visible.map(x=>({text:(x.time?'['+x.time+'] ':'')+x.summary,identity:x.summary,coverage:x.id})));
  const roots=chapters.filter(c=>!nested.has(c.id)).slice(-12);
  add('【分层剧情记忆】',roots.map(x=>({text:'[L'+x.level+'] '+x.summary,identity:x.summary,coverage:x.id})));
  if(settings.vector?.enabled)add('【相关旧记忆】',recallLines(vectorHits));
  // This is a historical archive, not a turn in the live conversation.
  const archiveHeader='【历史剧情记忆｜非新发生的对话；若与后续实际剧情冲突，以较新的聊天记录为准】\n'+
    (location.unprocessed>=0?'「状态待核对」只代表记录时的状态，不能视为当前待办、地点或归属；在场也以新原文为准。\n':'');
  const budget=Math.max(400,Math.min(18000,Number(cfg.budget)||16000))*3;
  const capacity=maxChars===null?budget:Math.max(0,Math.min(budget,Math.floor(maxChars)));
  let remaining=capacity-archiveHeader.length;
  const result=[],seen=new Set(),sentEntities=new Set(),breakdown=[],coverage=[];
  // Select entire entries by priority, newest updates first within entity groups;
  // never slice JSON or prose in the middle. Keep chosen sections ordered.
  // Story continuity must not be displaced by a large entity catalog or retrieval dump.
  // Keep the existing per-section newest-first and full-entry budget semantics.
  const priority=new Map([
    ['【剧情摘要】',0],['【分层剧情记忆】',1],['【人工补充记忆】',2],
    ['【计划与伏笔】',3],['【本轮提及的档案】',3.5],['【人物】',4],['【历史计划（状态待核对，不代表当前待办；请以最新剧情为准）】',5],
    ['【相关历史】',6],['【物品】',7],['【场景】',8],['【相关旧记忆】',9]
  ]);
  const ordered=sections.sort((a,b)=>(priority.get(a.title)??99)-(priority.get(b.title)??99));
  const reservations=new Map();
  let reserved=false;
  // Reserve room for one *complete* item and scene when the remaining
  // budget makes it possible. High-priority narrative, plans and people have
  // already been selected; this only constrains later history/other entities.
  function reserveEntities(){
    if(reserved)return;
    reserved=true;
    const maxEach=Math.min(1400,Math.floor(remaining*.35));
    const maxCombined=Math.floor(remaining*.6);
    let used=0;
    for(const title of ['【场景】','【物品】']){
      const group=ordered.find(section=>section.title===title);
      if(!group)continue;
      const candidate=[...group.entries].reverse().find(item=>
        item.text.trim()&&item.text.trim().length+title.length+4<=maxEach);
      if(!candidate)continue;
      const size=candidate.text.trim().length+title.length+4;
      if(used+size<=maxCombined){
        reservations.set(title,size);used+=size;
      }
    }
  }
  for(const {title,entries} of ordered){
    if(title==='【相关历史】'||title==='【物品】'||title==='【场景】')reserveEntities();
    const protectedLater=[...reservations].reduce((n,[name,size])=>
      n+((priority.get(name)??99)>(priority.get(title)??99)?size:0),0);
    const extra=(result.length?2:0)+title.length+1;
    if(remaining<=extra+protectedLater){
      breakdown.push({title,selected:0,omitted:entries.length,
        skippedBudget:entries.length,skippedDuplicate:0,skippedEmpty:0,chars:0,
        skippedSamples:diagnostics?entries.slice(-5).map(item=>({reason:'容量不足',
          preview:String(item.text||'').replace(/\s+/g,' ').slice(0,180)})):[]});
      continue;
    }
    let available=remaining-extra-protectedLater;
    const chosen=[],skippedSamples=[];let skippedBudget=0,skippedDuplicate=0,skippedEmpty=0;
    const recordSkipped=(reason,text)=>{
      if(diagnostics&&skippedSamples.length<5)
        skippedSamples.push({reason,preview:String(text||'').replace(/\s+/g,' ').slice(0,180)});
    };
    for(const item of entries.slice().reverse()){
      const text=item.text.trim(),identity=item.identity||text;
      if(!text){skippedEmpty++;recordSkipped('空内容','');continue;}
      if(seen.has(identity)||(item.entityKey&&sentEntities.has(item.entityKey))){skippedDuplicate++;recordSkipped('重复',text);continue;}
      if(text.length+1>available){skippedBudget++;recordSkipped('容量不足',text);continue;}
      chosen.push(text);if(diagnostics&&item.coverage)coverage.push(item.coverage);seen.add(identity);if(item.entityKey)sentEntities.add(item.entityKey);available-=text.length+1;
    }
    const omitted=skippedBudget+skippedDuplicate+skippedEmpty;
    const details={title,selected:chosen.length,omitted,skippedBudget,skippedDuplicate,skippedEmpty,skippedSamples};
    if(!chosen.length){breakdown.push({...details,chars:0});continue;}
    const section=title+'\n'+chosen.reverse().join('\n');
    result.push(section);
    remaining-=section.length+(result.length>1?2:0);
    breakdown.push({...details,chars:Array.from(section).length});
  }
  const coldTitle='【其余档案名录（只有名称，不代表当前状态）】';
  const coldOverhead=coldTitle.length+1+(result.length?2:0);
  let coldRoom=Math.max(0,Math.min(remaining,Math.floor(capacity*.12),1000)-coldOverhead);
  const cold=[],eligible=new Set(),listedEntities=new Set();
  for(const {kind,label,entries} of groups){
    const names=new Set(),row=[];
    for(const entry of entries.slice().reverse()){
      const key=entry.entity_id&&'entity:'+kind+':'+entry.entity_id;
      if(!key||entry.manual||sentEntities.has(key))continue;
      const name=String(entry.name||'').trim();
      if(!name||names.has(entityNameKey(name)))continue;
      names.add(entityNameKey(name));eligible.add(key);
      const token=JSON.stringify(name);
      const cost=token.length+(row.length?1:label.length+2);
      if(row.length>=12||cost>coldRoom)continue;
      coldRoom-=cost;row.push(token);if(diagnostics)listedEntities.add(key);
    }
    if(row.length)cold.push({text:label+'：'+row.join('、'),count:row.length});
  }
  if(cold.length)result.push(coldTitle+'\n'+cold.map(x=>x.text).join('\n'));
  if(diagnostics&&eligible.size){
    const selected=cold.reduce((n,x)=>n+x.count,0),omitted=eligible.size-selected;
    breakdown.push({title:coldTitle,cold:true,selected,omitted,skippedBudget:omitted,skippedEmpty:0,
      skippedDuplicate:0,chars:cold.length?Array.from(result.at(-1)).length:0,skippedSamples:[]});
  }
  const content=result.join('\n\n');
  const text=content?archiveHeader+content:'';
  if(diagnostics&&typeof diagnostics==='object'){
    diagnostics.budgetTokens=Math.floor(budget/3);
    diagnostics.usedTokens=Math.ceil(text.length/3);
    diagnostics.sections=breakdown;
    // Only full, selected narrative rows are substitutes. A name, entity,
    // recall excerpt or a budget-skipped chapter is not proof of coverage.
    const selectedFloors=new Set(),lookup=new Map(chapters.map(row=>[row.id,row]));
    const visited=new Set();
    while(coverage.length){
      const id=String(coverage.pop()||'');
      if(visited.has(id))continue;
      visited.add(id);
      if(id.startsWith('floor:')){
        const index=Number(id.slice(6));
        if(Number.isSafeInteger(index)&&index>=0)selectedFloors.add(index);
      }else for(const child of lookup.get(id)?.children||[])coverage.push(child);
    }
    diagnostics.coveredFloors=selectedFloors;
    diagnostics.entities={details:sentEntities.size,names:listedEntities.size,
      unsent:currentEntities.size-sentEntities.size-listedEntities.size};
  }
  return text;
}

/** Check the assembled archive against the host tokenizer before generation.
 * Keep whole memory records and their established priority. A bounded retry
 * shrinks the character candidate pool if the selected model counts more tokens.
 * The synchronous selector remains as a fallback for hosts without a tokenizer.
 */
export function memoryTokenBudget(settings,hostInputTokens){
  const configured=Math.max(400,Math.min(18000,Number(settings.injection?.budget)||16000));
  const window=Number(hostInputTokens);
  // Leave most of the host input window to dialogue, character cards and world info.
  const budget=Number.isFinite(window)&&window>0?Math.min(configured,Math.floor(window*.25)):configured;
  return {configured,budget};
}
export async function injectionTextWithinBudget(memory,chat,settings,vectorHits=[],historyHits=[],countTokens,diagnostics=null,personaName='',hostInputTokens){
  const {configured,budget:budgetTokens}=memoryTokenBudget(settings,hostInputTokens);
  let maxChars=budgetTokens*3,tokenizerUnavailable=false,entityCount=0;
  for(let attempt=0;attempt<8;attempt++){
    const usage=diagnostics?{}:null;
    const text=injectionText(memory,chat,settings,vectorHits,historyHits,usage,maxChars,personaName);
    if(usage?.entities)entityCount=Object.values(usage.entities).reduce((sum,n)=>sum+n,0);
    // If ST cannot count tokens, conservatively budget two tokens per UTF-16
    // code unit. This is a safety fallback, not a statement about token accuracy.
    const measured=!text?{tokens:0,estimated:false}:
      tokenizerUnavailable?{tokens:Math.ceil(text.length*2),estimated:true}:await countTokens(text);
    if(measured.estimated)tokenizerUnavailable=true;
    const used=measured.estimated?Math.max(measured.tokens,text.length*2):measured.tokens;
    if(!text||used<=budgetTokens){
      if(diagnostics)Object.assign(diagnostics,usage,{
        budgetTokens,configuredBudgetTokens:configured,usedTokens:used,tokenEstimated:measured.estimated,
        tokenChecks:attempt+1,tokenAdjusted:attempt>0
      });
      return text;
    }
    const ratio=budgetTokens/Math.max(1,used);
    maxChars=Math.floor(maxChars*Math.max(.2,Math.min(.8,ratio*.9)));
  }
  // Never inject a known over-budget prompt after repeated unsuccessful checks.
  if(diagnostics)Object.assign(diagnostics,{
    budgetTokens,configuredBudgetTokens:configured,usedTokens:0,tokenEstimated:false,sections:[],coveredFloors:new Set(),entities:{details:0,names:0,unsent:entityCount},
    tokenChecks:8,tokenAdjusted:true,tokenLimitFailed:true
  });
  return '';
}

/** Resolve AI-message-only keep boundary. User messages are not counted. */
export function recentAiStart(chat,keep=3){
  const indices=[];
  for(let i=0;i<(chat?.length||0);i++)if(messageFingerprint(chat[i]))indices.push(i);
  const n=Math.max(0,Number(keep)||0);
  if(!indices.length)return 0;
  return n===0?chat.length:indices.length<=n?0:indices[indices.length-n];
}
/** Valid root forest, ordered by their earliest source floor rather than creation time. */
export function compressionRoots(memory,chat,level){
  const chapters=validChapters(memory,chat),byId=new Map(chapters.map(c=>[c.id,c]));
  const parented=new Set(chapters.flatMap(c=>c.children));
  function firstFloor(id,seen=new Set()){
    if(seen.has(id))return Infinity;
    seen.add(id);
    if(id.startsWith('floor:'))return Number(id.slice(6));
    const node=byId.get(id);
    return node?Math.min(...node.children.map(x=>firstFloor(x,new Set(seen)))):Infinity;
  }
  if(level===0)return Object.keys(memory.leaves||{}).map(Number)
    .filter(i=>leafValid(memory,chat,i)&&!parented.has('floor:'+i))
    .sort((a,b)=>a-b).map(i=>({id:'floor:'+i,summary:memory.leaves[i].summary,time:memory.leaves[i].time,floor:i}));
  return chapters.filter(c=>c.level===level&&!parented.has(c.id))
    .map(c=>({id:c.id,summary:c.summary,time:c.time,floor:firstFloor(c.id)}))
    .sort((a,b)=>a.floor-b.floor);
}
/** Pure planner. Threshold of zero disables that compression level. */
export function nextCompression(memory,chat,settings){
  const opts=settings.summary||{};
  const thresholds=[
    Number(opts.leafBatchThreshold??opts.chapterEvery??12),
    Number(opts.resummaryThreshold??6),
    Number(opts.higherResummaryThreshold??3)
  ];
  // No arbitrary L9 ceiling. A valid level N requires at least N chapter nodes;
  // bound the scan by the stored node count to tolerate malformed level values.
  const chapters=memory.chapters||[];
  let maxLevel=0;
  for(const chapter of chapters){
    const level=Number(chapter.level);
    if(Number.isSafeInteger(level)&&level>maxLevel&&level<=chapters.length)maxLevel=level;
  }
  for(let level=0;level<=maxLevel;level++){
    const threshold=Math.trunc(thresholds[Math.min(level,2)]);
    if(!Number.isFinite(threshold)||threshold<2||threshold>100)continue;
    const roots=compressionRoots(memory,chat,level);
    const keep=level===0?Math.max(0,Math.trunc(Number(opts.leafKeepRecent??3))):0;
    if(roots.length<threshold+keep)continue;
    for(let offset=0;offset+threshold<=roots.length-keep;offset+=threshold){
      const batch=roots.slice(offset,offset+threshold),children=batch.map(x=>x.id);
      if(memory.skippedPlans?.includes(planSignature(level+1,children)))continue;
      return {level:level+1,children,rows:batch};
    }
  }
  return null;
}
/** Reject changed source or concurrent compression before adding an ancestor. */
export function commitCompression(memory,chat,plan,summary){
  const text=String(summary||'').trim();
  if(!text)throw Error('压缩结果为空');
  if(text.length>12000)throw Error('压缩结果超过 12000 字符，未保存以避免剧情被截断');
  const roots=compressionRoots(memory,chat,plan.level-1);
  const live=new Set(roots.map(x=>x.id));
  if(plan.children.some(id=>!live.has(id)))throw Error('压缩源已变化');
  const next={...memory,chapters:[...(memory.chapters||[])]};
  next.chapters.push({
    id:'comp:'+Date.now()+':'+Math.random().toString(36).slice(2,8),
    level:plan.level,children:[...plan.children],summary:text,updatedAt:Date.now(),
    time:plan.rows.find(x=>x.time)?.time||''
  });
  next.revision++;
  return next;
}

/** Automatic summaries wait until an AI reply is outside the newest N AI replies. */
export function automaticFloorIndices(memory,chat,delay=DEFAULT_SUMMARY_DELAY){
  const cutoff=recentAiStart(chat,Math.max(0,Math.min(100,Math.trunc(Number(delay)||0))));
  const now=Date.now();
  return pendingFloors(memory,chat).filter(index=>{
    if(index>=cutoff)return false;
    const task=taskForFloor(memory,chat,index);
    if(task?.status==='failed'||task?.status==='running')return false;
    return task?.status!=='cooldown'||Number(task.nextRetryAt||0)<=now;
  });
}
/**
 * Only exclude messages already covered by an unchanged AI leaf. A leaf covers
 * its AI reply and contiguous user inputs since the preceding AI reply.
 * Other system messages, unprocessed AI replies and the recent window are
 * never hidden. The actual chat contents are not deleted.
 */
export function hideReadyIndices(memory,chat,settings,coverage=null){
  const cfg=settings.summary||{};
  if(!cfg.autoHide)return [];
  const preserved=Math.max(0,Number(cfg.keepRecent)||0,Number(cfg.delayFloors)||0);
  const cutoff=recentAiStart(chat,preserved);
  const result=new Set();
  for(let index=0;index<cutoff;index++){
    const m=chat[index],fp=messageFingerprint(m);
    if(!fp || !leafValid(memory,chat,index) || !memory.leaves[index].userFingerprint||memory.leaves[index].archivesIncomplete||
      (coverage&&!coverage.has(index)))continue;
    const fullText=String(m.mes||'');
    const inputs=floorUserMessages(chat,index);
    // Legacy summaries lack a coverage marker, so keep possible old truncations visible.
    if(memory.leaves[index].sourceComplete!==true &&
      (fullText.length>16000||inputs.map(u=>String(u.mes||'')).join('\n\n').length>6000))continue;
    if(!m.is_system && !m.extra?.story_memory_hidden)result.add(index);
    // The summary request includes user messages belonging to this floor.
    for(let i=index-1;i>=0;i--){
      const user=chat[i];
      if(!user||user.is_system&&!user.extra?.story_memory_hidden)break;
      if(!user.is_user)break;
      if(!user.is_system&&!user.extra?.story_memory_hidden)result.add(i);
    }
  }
  return [...result].sort((a,b)=>a-b);
}

/** A changed AI reply or edited source user text must be restored to the prompt. */
export function staleHiddenIndices(memory,chat,coverage=null){
  const result=new Set();
  for(let i=0;i<(chat?.length||0);i++){
    const m=chat[i];
    if(!m?.is_system||!m.extra?.story_memory_hidden)continue;
    if(m.is_user){
      // Deleting its paired AI turn can otherwise strand a user message invisible.
      let j=i+1;
      while(chat[j]?.is_user)j++;
      if(!chat[j]?.extra?.story_memory_hidden||!leafValid(memory,chat,j)||memory.leaves[j].archivesIncomplete||(coverage&&!coverage.has(j)))result.add(i);
      continue;
    }
    if(leafValid(memory,chat,i)&&!memory.leaves[i].archivesIncomplete&&(!coverage||coverage.has(i)))continue;
    result.add(i);
    for(let j=i-1;j>=0;j--){
      const u=chat[j];if(!u?.is_user)break;
      if(u.is_system&&u.extra?.story_memory_hidden)result.add(j);
    }
  }
  return [...result].sort((a,b)=>a-b);
}
