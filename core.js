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

export const DEFAULT_ARCHIVE_BUDGET_SHARE=15;
export function archiveBudgetShare(injection){
  const value=injection?.archiveShare;
  return Number.isSafeInteger(value)&&value>=0&&value<=100?value:DEFAULT_ARCHIVE_BUDGET_SHARE;
}

export function defaultSettings() {
  return {
    enabled: true, autoSummary: true, api: {name:'摘要 API',mode:'main',url:'',key:'',model:'',headers:{},exclude:[],include:{},maxTokens:null,thinkLevel:'auto',timeoutSeconds:SUMMARY_TIMEOUT_DEFAULT,temperature:0},
    summary: {keepRecent:3,autoHide:true,delayFloors:DEFAULT_SUMMARY_DELAY,leafBatchThreshold:12,leafKeepRecent:3,resummaryThreshold:6,higherResummaryThreshold:3,retry:1},
    extraction: {items:true,scenes:true,characters:true,plans:true},
    injection: {inventory:true,scenes:true,characters:true,plans:true,budget:16000,archiveShare:DEFAULT_ARCHIVE_BUDGET_SHARE},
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
  merged.injection.archiveShare=archiveBudgetShare(merged.injection);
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
const externallyHidden=message=>Boolean(message?.is_system&&!message.extra?.story_memory_hidden);
// Storage identity describes the source text and swipe, not model visibility.
function sourceMessageFingerprint(message) {
  if(!message||message.is_user)return '';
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
  return typeof marker==='string'&&marker!==''&&marker===sourceMessageFingerprint(message);
}
export function markArchivePreamble(message){
  if(externallyHidden(message))return;
  const fingerprint=sourceMessageFingerprint(message);
  if(fingerprint)(message.extra??={}).story_memory_tool_preamble=fingerprint;
}
// ST stores reasoning separately from mes. Empty or invisible placeholder
// text is not a narrative floor. Do not infer intent from nonempty prose.
export function hasStoryBody(message){
  return Boolean(message&&!message.is_user&&typeof message.mes==='string'&&
    /[^\s\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/u.test(message.mes));
}
export function messageFingerprint(message){
  return !hasStoryBody(message)||externallyHidden(message)||isArchivePreamble(message)?'':sourceMessageFingerprint(message);
}
// Only a verified archive preamble or a host receipt containing the archive
// invocation connects the turn across an auxiliary row. Never hide the row itself.
function isArchiveReceipt(message){
  const invocations=message?.extra?.tool_invocations;
  return Boolean(message?.is_system&&!message.is_user&&Array.isArray(invocations)&&
    invocations.some(row=>row?.name==='story_memory_lookup'));
}
function isArchiveTurnAuxiliary(message){
  return isArchivePreamble(message)||isArchiveReceipt(message);
}
// ST retains empty AI rows when reasoning is present. A following lookup
// receipt proves the intermediate phase even without the live preamble marker.
// Never bridge arbitrary standalone blank replies or externally hidden rows.
function isBlankArchivePreamble(chat,index){
  const row=chat?.[index];
  return Boolean(row&&!row.is_user&&!externallyHidden(row)&&!row.extra?.tool_invocations&&
    (row.mes==null||typeof row.mes==='string')&&!hasStoryBody(row)&&isArchiveReceipt(chat[index+1]));
}
function floorUserIndices(chat,index,includeHidden=false,bridgeBlank=true){
  const indices=[];
  for(let j=index-1;j>=0;j--){
    const m=chat?.[j];
    if(isArchiveTurnAuxiliary(m)||(bridgeBlank&&isBlankArchivePreamble(chat,j)))continue;
    if(!m?.is_user||(!includeHidden&&externallyHidden(m)))break;
    indices.push(j);
  }
  return indices.reverse();
}
export function floorUserMessages(chat,index){
  return floorUserIndices(chat,index).map(i=>chat[i]);
}
const fingerprintInputs=(chat,indices)=>hashText(indices.map(i=>String(chat[i].mes||'')).join('\u001f'));
export function userFingerprint(chat,index){
  return fingerprintInputs(chat,floorUserIndices(chat,index));
}
// A completed summary made before blank-preamble pairing covered only
// legacy inputs. Retain it without hiding newly paired user inputs.
function legacyFloorInputs(record,chat,index){
  if(!record?.userFingerprint)return null;
  const current=floorUserIndices(chat,index);
  const legacy=floorUserIndices(chat,index,false,false);
  return current.length!==legacy.length&&record.userFingerprint===fingerprintInputs(chat,legacy)?legacy:null;
}
export function leafValid(memory,chat,index){
  const leaf=memory.leaves?.[index],fingerprint=messageFingerprint(chat?.[index]);
  if(!leaf||!fingerprint||leaf.fingerprint!==fingerprint)return false;
  const hiddenInput=floorUserIndices(chat,index,true).some(i=>externallyHidden(chat[i]));
  return leaf.userFingerprint?leaf.userFingerprint===userFingerprint(chat,index)||
    (!hiddenInput&&legacyFloorInputs(leaf,chat,index)!==null):!hiddenInput;
}
/** Null means stale; otherwise the exact hidden rows that contributed to a stored record.
 * Only use this for retaining local records, not as eligibility for any model request.
 */
function storedFloorSource(record,chat,index){
  const message=chat?.[index];
  if(!record?.fingerprint||record.fingerprint!==sourceMessageFingerprint(message)||isArchivePreamble(message))return null;
  const hidden=externallyHidden(message)?[index]:[];
  const matchInputs=bridgeBlank=>{
    const visibleInputs=floorUserIndices(chat,index,false,bridgeBlank);
    if(record.userFingerprint&&record.userFingerprint===fingerprintInputs(chat,visibleInputs))return hidden;
    const allInputs=floorUserIndices(chat,index,true,bridgeBlank);
    const hiddenInputs=allInputs.filter(i=>externallyHidden(chat[i]));
    if(!record.userFingerprint)return hiddenInputs.concat(hidden);
    // A saved summary can only have used a suffix of the consecutive inputs.
    if(!hiddenInputs.length)return null;
    const firstHiddenEnd=allInputs.length-visibleInputs.length;
    for(let start=0;start<firstHiddenEnd;start++){
      if(fingerprintInputs(chat,allInputs.slice(start))===record.userFingerprint)
        return hiddenInputs.filter(i=>i>=allInputs[start]).concat(hidden);
    }
    return null;
  };
  const current=matchInputs(true);
  if(current!==null)return current;
  const legacy=matchInputs(false);
  if(legacy===null)return null;
  // Preserve old records locally without changing their saved fingerprints.
  return [...new Set([...legacy,...floorUserIndices(chat,index,true).filter(i=>externallyHidden(chat[i]))])];
}
export function hasHiddenSummarySource(memory,chat,index){
  return Boolean(storedFloorSource(memory.leaves?.[index],chat,index)?.length);
}
/** Return a task only while its saved source still matches the current chat. */
export function taskForFloor(memory,chat,index){
  const task=memory.tasks?.[index];
  const fingerprint=messageFingerprint(chat?.[index]);
  if(!task||!fingerprint)return null;
  if(task.fingerprint&&task.fingerprint!==fingerprint)return null;
  if(task.userFingerprint&&task.userFingerprint!==userFingerprint(chat,index))return null;
  return task;
}
export function pendingFloors(memory,chat) {
  const pending=[];
  for(let i=0;i<(chat?.length||0);i++){
    const m=chat[i],fingerprint=messageFingerprint(m);
    if(!fingerprint) continue;
    if(leafValid(memory,chat,i)||hasHiddenSummarySource(memory,chat,i))continue;
    const skip=memory.skippedFloors?.[i];
    if(skip&&storedFloorSource(skip,chat,i)!==null)continue;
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
    if(storedFloorSource(leaf,chat,index)===null)continue;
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
      return moved&&memory.leaves[entityOrigin(kind,id)]&&
        storedFloorSource(marker,previousChat,entityOrigin(kind,id))!==null&&
        storedFloorSource(marker,chat,entityOrigin(kind,moved))!==null?[[moved,marker]]:[];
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
      const sourceBindings={...correction.sourceBindings};
      const sources=Object.fromEntries(Object.entries(correction.sources||{}).map(([field,old])=>{
        const binding=sourceBindings[field];
        if(binding){
          const floor=movedFloors.get(old);
          if(binding.deleted||floor===undefined){
            sourceBindings[field]={...binding,deleted:true};
            return [field,-1];
          }
          return [field,floor];
        }
        // Unbound records keep the historical compatibility behavior.
        return [field,Number.isInteger(old)?(sourceBoundaries[old]??-1):old];
      }));
      return [[moved,{...correction,sources,...(correction.sourceBindings?{sourceBindings}:{})}]];
    }))]));
  const legacyOrigins=new Map();
  next.entityAliases=Object.fromEntries(Object.entries(memory.entityAliases||{}).map(([kind,group])=>
    [kind,Object.fromEntries(Object.entries(group||{}).flatMap(([name,rule])=>{
      if(!rule?.targetId)return [[name,rule]];
      const targetId=moveEntityId(kind,rule.targetId);
      if(!targetId)return [];
      const sourceName=entityNameKey(rule.sourceName||name);
      if(!rule.sourceId&&!rule.sourceBinding){
        if(!legacyOrigins.has(kind))legacyOrigins.set(kind,legacyAliasOrigins(memory,kind));
        const origins=legacyOrigins.get(kind);
        if(!origins.get(sourceName)?.hasRows)return [[name,{...rule,targetId}]];
        const oldSource=legacyAliasSource(origins,kind,sourceName);
        const sourceId=oldSource&&moveEntityId(kind,oldSource);
        const floor=entityOrigin(kind,oldSource);
        const leaf=memory.leaves[floor];
        const sourceBinding=sourceId?{
          ...entityBinding(leaf,previousChat,floor),
          ...(leaf?.userFingerprint?{userFingerprint:leaf.userFingerprint}:{})
        }:{deleted:true};
        return [[name,{...rule,targetId,...(sourceId?{sourceId}:{}),sourceBinding}]];
      }
      const sourceId=rule.sourceId?moveEntityId(kind,rule.sourceId):null;
      return !rule.sourceId||sourceId?
        [[name===rule.sourceId?sourceId:name,{...rule,targetId,...(sourceId?{sourceId}:{})}]]:[];
    }))]));
  for(const [key,skip] of Object.entries(memory.skippedFloors||{})){
    const old=Number(key),index=at.get(previousChat[old]);
    if(!Number.isInteger(index)||!skip||next.skippedFloors[index])continue;
    if(storedFloorSource(skip,chat,index)===null)continue;
    next.skippedFloors[index]={...skip};
  }
  const kept=new Set();
  const movedChild=id=>{
    if(!id.startsWith('floor:'))return kept.has(id)?id:null;
    const old=Number(id.slice(6)),moved=movedFloors.get(old);
    return id==='floor:'+old&&moved!==undefined?'floor:'+moved:null;
  };
  for(const chapter of memory.chapters||[]){
    if(!Array.isArray(chapter.children)||!chapter.children.length)continue;
    const children=chapter.children.map(movedChild);
    if(children.some(id=>!id))continue;
    next.chapters.push({...chapter,children});kept.add(chapter.id);
  }
  // Skips are stored as level plus immediate child IDs. Preserve them only
  // when every source survived this splice; don't reassign a reused floor ID.
  const survivingSkips=new Set();
  for(const signature of memory.skippedPlans||[]){
    if(typeof signature!=='string')continue;
    const [level,...ids]=signature.split('|');
    if(!/^[1-9]\d*$/.test(level)||!ids.length)continue;
    const children=ids.map(movedChild);
    if(children.every(Boolean))survivingSkips.add(planSignature(level,children));
  }
  next.skippedPlans=[...survivingSkips];
  return next;
}

const cleanString=(value,limit=3000)=>typeof value==='string'?value.trim().slice(0,limit):'';

/** Normalize explicit story timestamps without inventing an unknown date or time.
 * Ambiguous prose (such as "深夜") is kept unchanged.
 */
export function formatStoryTime(value) {
  const original=cleanString(value,100);
  return normalizedStoryTime(original)||original;
}
function normalizedStoryTime(original){
  if(!original)return '';
  const plain=original.replace(/[|｜\[\]]/g,' ').replace(/(?:星期|周)[一二三四五六日天]/g,' ')
    .replace(/\s+/g,' ').trim();
  const date=plain.match(/^(\d{4})[\/.\-年](\d{1,2})[\/.\-月](\d{1,2})日?(?:\s+|T)?(.*)$/);
  let remainder=plain, prefix='';
  if(date) {
    const y=Number(date[1]),m=Number(date[2]),d=Number(date[3]);
    const parsed=new Date(Date.UTC(y,m-1,d));
    if(parsed.getUTCFullYear()!==y||parsed.getUTCMonth()!==m-1||parsed.getUTCDate()!==d)return '';
    prefix=[String(y),String(m).padStart(2,'0'),String(d).padStart(2,'0')].join('/');
    remainder=date[4]?.trim()||'';
  }
  if(!remainder)return prefix;
  const clock=remainder.match(/^(\d{1,2}):(\d{2})(?:\s*(?:-|~|～|–|—|至)\s*(\d{1,2}):(\d{2}))?$/);
  if(!clock)return '';
  const h=Number(clock[1]),min=Number(clock[2]),h2=clock[3]===undefined?null:Number(clock[3]),min2=clock[4]===undefined?null:Number(clock[4]);
  if(h>23||min>59||(h2!==null&&(h2>23||min2>59)))return '';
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
  preserveLegacyEntityBindings(memory,next,index);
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
    delta:previous.delta,archivesIncomplete:previous.archivesIncomplete,sourceParts:previous.sourceParts
  },previous.userFingerprint,previous.sourceComplete===true);
  next.leaves[index].edited=true;
  return next;
}
export function deleteGeneratedLeaf(memory,chat,index){
  if(!leafValid(memory,chat,index))throw Error('楼层摘要已经失效');
  const next={...memory,leaves:{...(memory.leaves||{})},
    skippedFloors:{...(memory.skippedFloors||{})}};
  const previous=next.leaves[index];
  delete next.leaves[index];
  preserveLegacyEntityBindings(memory,next,index);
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

/** Local timeline/preview data only. Never use these rows for model recall. */
export function storedSummaryView(memory,chat){
  const timeline=[],validFloors=new Set(),excludedFloors=new Map(),excludedChapters=new Map();
  const floors=Object.keys(memory.leaves||{}).map(Number).filter(Number.isSafeInteger).sort((a,b)=>a-b);
  for(const index of floors){
    // Keep legacy empty-source records on disk, not in the floor view.
    if(!hasStoryBody(chat[index]))continue;
    const leaf=memory.leaves[index],hidden=storedFloorSource(leaf,chat,index);
    if(hidden===null)continue;
    timeline.push(leaf);validFloors.add(index);
    if(hidden.length)excludedFloors.set(index,hidden);
  }
  const chapters=validChapters(memory,chat,validFloors);
  if(excludedFloors.size)for(const chapter of chapters){
    const affected=new Set();
    for(const child of chapter.children){
      const hidden=child.startsWith('floor:')?excludedFloors.get(Number(child.slice(6))):excludedChapters.get(child);
      if(hidden)for(const row of hidden)affected.add(row);
    }
    if(affected.size)excludedChapters.set(chapter.id,[...affected].sort((a,b)=>a-b));
  }
  return {timeline,chapters,excludedFloors,excludedChapters};
}

const entityKinds=['items','scenes','characters','plans'];
const entityIdPattern=/^(items|scenes|characters|plans):(\d+):([a-f0-9]{8})$/;
export const entityNameKey=name=>String(name||'').normalize('NFKC').trim().toLocaleLowerCase().replace(/\s+/g,'');
// An edge only redirects a known source identity, never a name.
function resolveEntityMerge(edges,id){
  let edge=edges.get(id);
  if(!edge)return null;
  const seen=new Set();
  while(edge){
    if(seen.has(id))return null;
    seen.add(id);id=edge.targetId;
    const next=edges.get(id);
    if(!next)return edge;
    edge=next;
  }
  return null;
}
function entityOrigin(kind,id){
  const match=typeof id==='string'&&id.match(entityIdPattern);
  if(!match||match[1]!==kind)return null;
  const index=Number(match[2]);
  return Number.isSafeInteger(index)&&String(index)===match[2]?index:null;
}
// IDs intentionally remain stable for existing installations. A separate
// origin binding prevents an index/name reused by a different swipe from
// inheriting manual work; a verified surviving line tolerates small edits.
const generationKey=value=>value instanceof Date&&Number.isFinite(value.valueOf())?value.toISOString():String(value??'');
function entityBinding(leaf,chat,index,evidence=''){
  if(!leaf?.fingerprint)return null;
  const msg=chat[index];
  const verified=Boolean(evidence)&&String(msg?.mes||'').includes(evidence);
  const started=generationKey(msg?.gen_started),sent=generationKey(msg?.send_date);
  const generation=started?['gen_started',started]:sent?['send_date',sent]:null;
  return {fingerprint:leaf.fingerprint,userFingerprint:chat[index]?userFingerprint(chat,index):leaf.userFingerprint||'',
    ...(verified?{evidence,swipe:String(msg?.swipe_id??0),...(generation?{generation}:{})}:{})};
}
function bindingMatches(binding,leaf,chat,index){
  if(!binding)return true;
  if(binding.deleted||!leaf||(binding.userFingerprint&&binding.userFingerprint!==userFingerprint(chat,index)))return false;
  if(binding.fingerprint===leaf.fingerprint)return true;
  // Only assistant evidence can independently anchor an edited response.
  // The same paired prompt on a new response does not establish identity.
  const msg=chat?.[index],generation=binding.generation;
  return Boolean(binding.evidence)&&binding.swipe===String(msg?.swipe_id??0)&&
    (!generation||generation[1]===generationKey(msg?.[generation[0]]))&&
    String(msg?.mes||'').includes(binding.evidence);
}
function hasEntityOrigin(memory,kind,id,name,isValid){
  const index=entityOrigin(kind,id);
  if(index===null||!isValid(index)||id!==kind+':'+index+':'+hashText(kind+'|'+name))return false;
  return memory.leaves[index]?.delta?.[kind]?.some(row=>row.op!=='remove'&&entityNameKey(row.name)===name);
}
// For older name-keyed rules without a source ID, accept only a single
// surviving original extraction. Never guess which namesake was selected.
function legacyAliasOrigins(memory,kind){
  const records=memory.entityAliases?.[kind]||{};
  const origins=new Map();
  for(const [key,rule] of Object.entries(records)){
    if(rule?.targetId&&!rule.sourceId&&!rule.sourceBinding?.deleted){
      const name=entityNameKey(rule.sourceName||key);
      if(name)origins.set(name,{hasRows:false,sourceFloor:null,ambiguous:false});
    }
  }
  if(!origins.size)return origins;
  for(const [floor,leaf] of Object.entries(memory.leaves||{})){
    for(const row of leaf?.delta?.[kind]||[]){
      const origin=origins.get(entityNameKey(row.name));
      if(!origin||origin.ambiguous)continue;
      origin.hasRows=true;
      if(origin.sourceFloor!==null&&origin.sourceFloor!==floor&&row.op!=='update')origin.ambiguous=true;
      if(origin.sourceFloor===null&&row.op!=='remove')origin.sourceFloor=floor;
    }
  }
  return origins;
}
function legacyAliasSource(origins,kind,name){
  const record=origins.get(name);
  return record?.sourceFloor!=null&&!record.ambiguous?
    kind+':'+Number(record.sourceFloor)+':'+hashText(kind+'|'+name):null;
}
function applicableEntityAliases(memory,chat,isValid){
  return Object.fromEntries(entityKinds.map(kind=>{
    const records=Object.entries(memory.entityAliases?.[kind]||{}),edges=new Map(),readOnly=[];
    let legacyOrigins;
    for(const [key,rule] of records){
      if(rule?.sourceBinding?.deleted)continue;
      const target=entityOrigin(kind,rule?.targetId);
      if(target===null||!hasEntityOrigin(memory,kind,rule.targetId,entityNameKey(rule.to),isValid)||
        !bindingMatches(rule.targetBinding,memory.leaves[target],chat,target))continue;
      const sourceName=entityNameKey(rule.sourceName||key);
      const origins=rule.sourceId?null:(legacyOrigins??=legacyAliasOrigins(memory,kind));
      const sourceId=rule.sourceId||legacyAliasSource(origins,kind,sourceName);
      const source=entityOrigin(kind,sourceId);
      if(source===null&&!rule.sourceId&&!rule.sourceBinding&&
        !origins?.get(sourceName)?.hasRows){
        // A legacy synonym with no source record is searchable, but never
        // routes writes or identifies a newly extracted object by itself.
        readOnly.push({...rule,key});continue;
      }
      if(source===null||!hasEntityOrigin(memory,kind,sourceId,sourceName,isValid)||
        !bindingMatches(rule.sourceBinding,memory.leaves[source],chat,source))continue;
      edges.set(sourceId,{...rule,key,sourceId});
    }
    // Imported rules can be malformed. Disable cycles and paths into them.
    const invalid=[...edges.keys()].filter(id=>!resolveEntityMerge(edges,id));
    invalid.forEach(id=>edges.delete(id));
    return [kind,{edges,readOnly}];
  }));
}
// Existing saved records did not have bindings. Capture the known pre-edit
// leaf before replacing it, never infer the old branch from the replacement.
function preserveLegacyEntityBindings(memory,next,index){
  const leaf=memory.leaves?.[index],replacement=next.leaves[index];
  if(!leaf||(replacement&&leaf.fingerprint===replacement.fingerprint&&
    !(leaf.userFingerprint&&leaf.userFingerprint!==replacement.userFingerprint)))return;
  const binding=entityBinding(leaf,[],index);
  for(const kind of entityKinds){
    for(const [id,entry] of Object.entries(memory.entityCorrections?.[kind]||{})){
      let changed=false,origin=entry.binding;
      if(!origin&&entityOrigin(kind,id)===index){origin=binding;changed=true;}
      const sourceBindings={...entry.sourceBindings};
      for(const [field,floor] of Object.entries(entry.sources||{})){
        if(floor===index&&!sourceBindings[field]){sourceBindings[field]=binding;changed=true;}
      }
      if(!changed)continue;
      next.entityCorrections={...next.entityCorrections,[kind]:{...next.entityCorrections?.[kind],
        [id]:{...entry,binding:origin,sourceBindings}}};
    }
    let legacyOrigins;
    for(const [name,rule] of Object.entries(memory.entityAliases?.[kind]||{})){
      if(!rule)continue;
      let {sourceId,sourceBinding,targetBinding}=rule;
      if(!targetBinding&&entityOrigin(kind,rule.targetId)===index)targetBinding=binding;
      if(!sourceBinding){
        if(sourceId&&entityOrigin(kind,sourceId)===index)sourceBinding=binding;
        else if(!sourceId){
          const sourceName=entityNameKey(rule.sourceName||name);
          if((leaf.delta?.[kind]||[]).some(row=>entityNameKey(row.name)===sourceName)){
            const legacyId=legacyAliasSource(legacyOrigins??=legacyAliasOrigins(memory,kind),kind,sourceName);
            if(entityOrigin(kind,legacyId)===index){sourceId=legacyId;sourceBinding=binding;}
            // Ambiguous before the edit must not become unique because of it.
            else if(!legacyId)sourceBinding={deleted:true};
          }
        }
      }
      if(sourceId===rule.sourceId&&sourceBinding===rule.sourceBinding&&targetBinding===rule.targetBinding)continue;
      next.entityAliases={...next.entityAliases,[kind]:{...next.entityAliases?.[kind],
        [name]:{...rule,sourceId,sourceBinding,targetBinding}}};
    }
  }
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
const archiveCollisionNames=entry=>new Set([entry.name,...(entry.aliases||[])].map(entityNameKey).filter(Boolean));
export function archiveCollisionLookup(rows){
  const names=new Map();
  rows.forEach((row,index)=>{
    if(row.manual)return;
    for(const name of archiveCollisionNames(row)){
      let matches=names.get(name);
      if(!matches)names.set(name,matches=[]);
      matches.push(index);
    }
  });
  return entry=>{
    const matches=new Set();
    for(const name of archiveCollisionNames(entry))
      for(const index of names.get(name)||[])
        if(rows[index].entity_id!==entry.entity_id)matches.add(index);
    return [...matches].sort((a,b)=>a-b).map(index=>rows[index]);
  };
}
export const exactArchiveCollisions=(entry,rows)=>archiveCollisionLookup(rows)(entry);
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
  if(!from||!to)throw Error('记录名称无效');
  if(['__proto__','constructor','prototype'].includes(from)||['__proto__','constructor','prototype'].includes(to))throw Error('该名称不能建立合并规则');
  const next=structuredClone(memory);
  next.entityAliases??={};
  next.entityAliases[kind]??={};
  const bound=(id,row)=>{
    const floor=entityOrigin(kind,id);
    return entityBinding(memory.leaves[floor],chat,floor,row.history?.find(event=>event.floor===floor)?.evidence);
  };
  for(const [key,rule] of Object.entries(next.entityAliases[kind])){
    if(rule.sourceId===fromId||(!rule.sourceId&&key===from&&
      legacyAliasSource(legacyAliasOrigins(memory,kind),kind,from)===fromId))delete next.entityAliases[kind][key];
  }
  next.entityAliases[kind][fromId]={name:source.name,sourceName:rawSource.name,to:rawTarget.name,targetId:toId,sourceId:fromId,
    sourceBinding:bound(fromId,rawSource),targetBinding:bound(toId,rawTarget)};
  next.revision++;return next;
}
export function unmergeEntity(memory,kind,fromName){
  if(!entityKinds.includes(kind))throw Error('未知实体类型');
  const rules=memory.entityAliases?.[kind]||{};
  const normalized=entityNameKey(fromName);
  if(!normalized)throw Error('没有可撤销的合并规则');
  const matches=Object.hasOwn(rules,fromName)?[fromName]:
    Object.hasOwn(rules,normalized)?[normalized]:
      Object.keys(rules).filter(k=>[rules[k]?.name,rules[k]?.sourceName].some(n=>entityNameKey(n)===normalized));
  if(matches.length>1)throw Error('有多条同名合并，请选择具体记录');
  const [key]=matches;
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
  const origin=entityOrigin(kind,id);
  const saved=memory.entityCorrections?.[kind]?.[id]||{};
  const previous=bindingMatches(saved.binding,memory.leaves[origin],chat,origin)?saved:{};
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
  const sources=Object.fromEntries(Object.keys(cleaned).map(field=>{
    const version=entity.fieldVersions?.[field]?.at(-1);
    return [field,version?.validToFloor??version?.validFromFloor??entity.sourceIndex??origin??-1];
  }));
  const sourceBindings=Object.fromEntries(Object.keys(cleaned).flatMap(field=>{
    const floor=sources[field],version=entity.fieldVersions?.[field]?.at(-1);
    const evidence=version?.validToFloor===null?version.evidence:
      entity.history?.findLast(event=>event.floor===floor)?.evidence;
    const binding=entityBinding(memory.leaves[floor],chat,floor,evidence);
    return binding?[[field,{...binding,value:version?.validToFloor===null?version.value??null:null}]]:[];
  }));
  const binding=entityBinding(memory.leaves[origin],chat,origin,
    entity.history?.find(event=>event.floor===origin)?.evidence);
  const old=memory.entityCorrections||{};
  const next={...memory,entityCorrections:{...old,[kind]:{...(old[kind]||{}),
    [id]:{values:cleaned,sources,sourceBindings,binding,locks:lockState,updatedAt:Date.now()}}},revision:(Number(memory.revision)||0)+1};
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
  return entity.appliedCorrectionFields?.includes(field)===true;
}
// Require direct, narrow positive evidence that this is another physical
// item. Owner/location differences alone can be ordinary movement.
function explicitlyAnotherItem(change){
  const quote=entityNameKey(change.evidence),name=entityNameKey(change.name);
  if(!quote||!name)return false;
  // The distinction must qualify the item name, not a different person or
  // object elsewhere in the same sentence.
  const beforeName=quote.split(name).slice(0,-1);
  // Only a short adjectival phrase immediately before the name is accepted.
  // An intervening person/action can introduce a transfer of the old item.
  return beforeName.some(prefix=>/(?:另(?:有|一|外一)?|第[二三四五六七八九十2-9])(?:[张件把枚本份条颗块支台](?:同名|[^人把将给被拿放交在这那的，。；、：]{1,6}的)?|个(?:同名)?)$|(?:another|asecond|thesecond)(?:same-named)?$/.test(prefix));
}
function clearlyDistinctItem(change,old){
  if(!explicitlyAnotherItem(change))return false;
  const quote=entityNameKey(change.evidence);
  return ['owner','location'].some(field=>{
    const version=old.fieldVersions?.[field]?.at(-1);
    if(version?.evidenceStatus!=='verified'||version.validToFloor!==null)return false;
    const value=entityNameKey(change[field]),previous=entityNameKey(version.value);
    return Boolean(value&&previous&&value!==previous&&quote.includes(value));
  });
}
// An unlinked namesake can only be updated by information already
// verified on that candidate, repeated independently in this new quote.
function matchingItemIdentity(change,old){
  const quote=entityNameKey(change.evidence);
  if(![old.name,...(old.aliases||[])].some(name=>{
    const key=entityNameKey(name);
    return key&&quote.includes(key);
  }))return false;
  return ['owner','location'].some(field=>{
    const version=old.fieldVersions?.[field]?.at(-1);
    const value=entityNameKey(change[field]);
    return version?.evidenceStatus==='verified'&&version.validToFloor===null&&value&&
      entityNameKey(version.value)===value&&quote.includes(value);
  });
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
    timeline:state.timeline.slice(),
    pendingMergeTargets:[...(state.pendingMergeTargets||[])],
    nameCandidates:Object.fromEntries(entityKinds.map(kind=>[kind,new Map([...state.nameCandidates[kind]]
      .map(([name,keys])=>[name,new Set(keys)]))]))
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
    timeline:checkpoint.timeline.slice(),
    pendingMergeTargets:new Set(checkpoint.pendingMergeTargets||[]),
    nameCandidates:Object.fromEntries(entityKinds.map(kind=>[kind,new Map([...checkpoint.nameCandidates[kind]]
      .map(([name,keys])=>[name,new Set(keys)]))]))
  };
}
export function deriveState(memory,chat,validFloors=null) {
  const isValid=validFloors?index=>validFloors.has(index):index=>leafValid(memory,chat,index);
  const floors=Object.keys(memory.leaves||{}).map(Number).filter(Number.isSafeInteger).sort((a,b)=>a-b);
  const applicableAliases=applicableEntityAliases(memory,chat,isValid);
  const aliasKey=JSON.stringify(memory.entityAliases||{})+'|'+JSON.stringify(
    entityKinds.map(kind=>[...applicableAliases[kind].edges].map(([id,rule])=>[id,rule.key])));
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
  const timeline=restored?.timeline||[];
  const pendingMergeTargets=restored?.pendingMergeTargets||new Set();
  const nameCandidates=restored?.nameCandidates||Object.fromEntries(entityKinds.map(kind=>[kind,new Map()]));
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
      for(const [position,initialChange] of rows.entries()){
        let change=initialChange;
        const raw=entityNameKey(change.name);if(!raw)continue;
        const index=nameCandidates[kind],edges=applicableAliases[kind].edges;
        const originId=kind+':'+i+':'+hashText(kind+'|'+raw);
        const evidenceStatus=evidenceFor(change.evidence);
        const matches=index.get(raw);
        const originKey=byId[kind].get(originId);
        // An update to an existing namesake cannot also be the creation row
        // of a different object first mentioned later in this same reply.
        const canCreateOrigin=!change.entity_id&&change.op!=='remove'&&
          (!matches?.size||change.op==='add');
        const merge=resolveEntityMerge(edges,change.entity_id||(canCreateOrigin?originId:null));
        const firstTarget=Boolean(canCreateOrigin&&originKey&&pendingMergeTargets.has(kind+':'+originKey));
        // An earlier source can write to its target before the target's own
        // floor. Reserve a slot under the target ID, not its display name.
        const existingTarget=merge&&byId[kind].get(merge.targetId);
        const targetFloor=merge?entityOrigin(kind,merge.targetId):null;
        const targetAhead=merge&&!existingTarget&&(targetFloor>i||(targetFloor===i&&
          !archived[kind].some(entity=>entity.entity_id===merge.targetId)&&
          rows.some((row,n)=>n>position&&row.op!=='remove'&&!row.entity_id&&
            entityNameKey(row.name)===entityNameKey(merge.to))));
        if(merge&&!existingTarget&&!targetAhead){
          if(change.op!=='remove')ambiguities[kind].push({name:change.name,sourceIndex:i,
            reason:'合并目标已不在当前档案；未自动重建'});
          continue;
        }
        const targetKey=merge?(existingTarget??'\0'+merge.targetId):null;
        const linked=change.entity_id&&byId[kind].get(change.entity_id);
        let key=targetKey||(firstTarget?originKey:null)||linked;
        if(!key&&matches?.size){
          if(change.entity_id){
            ambiguities[kind].push({name:change.name,sourceIndex:i,
              reason:'模型引用的实体 ID 与已有同名对象不同；未自动覆盖旧状态'});
            continue;
          }
          if(change.op==='add'){
            if(kind==='items'&&evidenceStatus==='verified'&&[...matches].every(candidate=>{
              const old=map.get(candidate);
              return old.history?.[0]?.floor!==i&&clearlyDistinctItem(change,old);
            }))key=raw+'\0'+i;
            else{
              ambiguities[kind].push({name:change.name,sourceIndex:i,
                reason:'已有同名实体却再次声明新增；无法确定是新对象还是重复提取，已保留原状态'});
              continue;
            }
          }else if(matches.size===1)key=matches.values().next().value;
          else{
            const identified=evidenceStatus==='verified'&&kind==='items'?
              [...matches].filter(candidate=>matchingItemIdentity(change,map.get(candidate))):[];
            if(identified.length===1)key=identified[0];
            else{
              ambiguities[kind].push({name:change.name,sourceIndex:i,
                reason:'存在多个同名对象；请按档案来源区分，未自动修改'});
              continue;
            }
          }
        }
        key||=raw;
        const old=map.get(key);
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
          if(old)for(const name of archiveCollisionNames(old)){
            const keys=index.get(name);
            if(keys?.delete(key)&&!keys.size)index.delete(name);
          }
          map.delete(key);pendingMergeTargets.delete(kind+':'+key);
          continue;
        }
        if(firstTarget&&key===originKey)pendingMergeTargets.delete(kind+':'+key);
        if(!old&&targetAhead)pendingMergeTargets.add(kind+':'+key);
        const entity_id=old?.entity_id||merge?.targetId||originId;
        const display=old?.name||merge?.to||change.name;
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
        // Register actual input names, including aliases. Reserve the target's
        // own name until its source is replayed, so an earlier unrelated
        // namesake does not accidentally update the placeholder.
        const displayKey=entityNameKey(display);
        const aliasNames=aliases.map(entityNameKey);
        if(raw===displayKey||!pendingMergeTargets.has(kind+':'+key))aliasNames.push(displayKey);
        for(const name of new Set(aliasNames)){
          if(!index.has(name))index.set(name,new Set());
          index.get(name).add(key);
        }
      }
    }
    validCount++;
  }
  const lastSource=timeline.at(-1)?.sourceIndex??-1;
  // Preserve the fuller cache only for an explicit shortened view whose
  // later source actually still exists. A real rewind must be able to warm
  // a new cache, even when its full validated floor set is supplied.
  const cachedEnd=cached?.lastSource??-1;
  const keepsFuller=validFloors!==null&&cachedEnd>lastSource&&
    cachedEnd<chat?.length&&leafValid(memory,chat,cachedEnd);
  if(Array.isArray(chat)&&!keepsFuller){
    // One checkpoint per sufficiently large advance, not one clone per floor.
    if(validCount>=STATE_CHECKPOINT_INTERVAL&&
      (!checkpoint||validCount-checkpoint.validCount>=STATE_CHECKPOINT_INTERVAL)){
      const lastIndex=timeline.at(-1)?.sourceIndex;
      if(Number.isSafeInteger(lastIndex)){
        checkpoints=checkpoints.filter(x=>x.throughFloor!==lastIndex);
        checkpoints.push(makeStateCheckpoint(memory,isValid,floors,lastIndex,validCount,aliasKey,
          {sections,archived,ambiguities,byId,timeline,pendingMergeTargets,nameCandidates}));
      }
    }
    stateCheckpointCache.set(chat,{
      aliasKey,lastSource,checkpoints:checkpoints.sort((a,b)=>a.throughFloor-b.throughFloor).slice(-4)
    });
  }
  for(const kind of ['items','scenes','characters','plans']){
    const readAliases=new Map();
    for(const rule of applicableAliases[kind].readOnly){
      if(!readAliases.has(rule.targetId))readAliases.set(rule.targetId,[]);
      readAliases.get(rule.targetId).push(rule.name||rule.key);
    }
    const withReadableAliases=base=>{
      const aliases=readAliases.get(base.entity_id);
      return aliases?{...base,aliases:[...new Set([...(base.aliases||[]),...aliases])]}:base;
    };
    for(const [key,baseEntity] of sections[kind]){
      const entity={...withReadableAliases(baseEntity)};
      sections[kind].set(key,entity);
      const correction=memory.entityCorrections?.[kind]?.[entity.entity_id];
      if(correction?.values&&typeof correction.values==='object'){
        const origin=entityOrigin(kind,entity.entity_id);
        if(!bindingMatches(correction.binding,memory.leaves[origin],chat,origin))continue;
        let stale=0;const appliedFields=[],lockedFields=[],lockConflicts=[],archiveCorrectionSources={};
        for(const [field,value] of Object.entries(correction.values)){
          const sourceVersion=entity.fieldVersions?.[field]?.at(-1)?.validFromFloor??-1;
          const fieldBinding=correction.sourceBindings?.[field];
          const boundFloor=correction.sources?.[field];
          const fieldLeaf=memory.leaves[boundFloor];
          const fieldSourceChanged=fieldBinding!=null&&(fieldBinding.deleted||!isValid(boundFloor)||
            !bindingMatches(fieldBinding,fieldLeaf,chat,boundFloor)||
            (fieldBinding.fingerprint!==fieldLeaf?.fingerprint&&Object.hasOwn(fieldBinding,'value')&&
              !Object.is(fieldBinding.value,entity.fieldVersions?.[field]?.findLast(version=>
                version.validFromFloor<=boundFloor&&(version.validToFloor===null||version.validToFloor>boundFloor))?.value??null)));
          const locked=correction.locks?.[field]===true;
          const newer=newerThanCorrection(entity,correction,field);
          if(fieldSourceChanged){stale++;continue;}
          if(Number.isSafeInteger(boundFloor)&&boundFloor>=0&&isValid(boundFloor))archiveCorrectionSources[field]=boundFloor;
          if(locked&&newer&&!Object.is(entity[field]??null,value??null))
            lockConflicts.push({field,floor:sourceVersion,extracted:entity[field]??null});
          // Locked fields retain the user's confirmed value; unlocked corrections yield to newer evidence.
          if(!locked&&newer){stale++;continue;}
          if(value===null)delete entity[field];else entity[field]=value;
          appliedFields.push(field);if(locked)lockedFields.push(field);
        }
        // Read-only evidence for the lookup tool. Not part of saved memory,
        // editable fields, prompts or the regular archive card.
        if(Object.keys(archiveCorrectionSources).length)
          Object.defineProperty(entity,'archiveCorrectionSources',{value:archiveCorrectionSources});
        entity.manualCorrection=appliedFields.length>0;
        if(appliedFields.length)Object.defineProperty(entity,'appliedCorrectionFields',{value:appliedFields});
        entity.correctionStale=Boolean(stale);
        if(lockedFields.length)entity.lockedFields=lockedFields;
        if(lockConflicts.length)entity.lockConflicts=lockConflicts;
      }
    }
    if(readAliases.size)archived[kind]=archived[kind].map(withReadableAliases);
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
    const withheldIds=new Set(),withheldNames=new Set();
    for(const [id,marker] of Object.entries(group)){
      const floor=entityOrigin(kind,id),leaf=memory.leaves[floor];
      if(floor===null||!Array.isArray(leaf?.delta?.[kind])||!storedFloorSource(marker,chat,floor)?.length)continue;
      // A hidden but unchanged removed origin does not become a different
      // identity just because ordinary replay can only see its later updates.
      // Withhold an unresolved namesake until the normal identity is visible.
      withheldIds.add(id);
      for(const change of leaf.delta[kind]){
        const name=entityNameKey(change.name);
        if(name&&id===kind+':'+floor+':'+hashText(kind+'|'+name))withheldNames.add(name);
      }
    }
    const keep=row=>{
      if(row.manual)return true;
      if(removalApplies(group[row.entity_id],row.entity_id,kind,memory,chat)){
        removed[kind].push(row);return false;
      }
      if(withheldIds.size){
        const names=archiveCollisionNames(row),floor=entityOrigin(kind,row.entity_id);
        const origin=Array.isArray(memory.leaves[floor]?.delta?.[kind])?memory.leaves[floor].delta[kind]:[];
        if(withheldIds.has(row.entity_id)||
          origin.some(change=>withheldIds.has(change.entity_id)&&names.has(entityNameKey(change.name))))return false;
        if([...names].some(name=>withheldNames.has(name))){
          // A real independent namesake still wins when its own visible source
          // explicitly distinguishes another physical item. Do not trust a
          // bare repeated 'add' or rebind the removed identity by name.
          const text=isValid(floor)?[chat[floor],...floorUserMessages(chat,floor)].map(message=>String(message?.mes||'')).join('\n'):'';
          const distinct=kind==='items'&&origin.some(change=>change.op==='add'&&
            names.has(entityNameKey(change.name))&&explicitlyAnotherItem(change)&&text.includes(change.evidence));
          if(!distinct)return false;
        }
      }
      return true;
    };
    state[kind]=state[kind].filter(keep);
    archived[kind]=archived[kind].filter(keep);
  }
  return {timeline,...state,archived,ambiguities,removed,activeAliasKeys:
    Object.fromEntries(entityKinds.map(kind=>[kind,[...applicableAliases[kind].edges.values(),
      ...applicableAliases[kind].readOnly].map(rule=>rule.key)]))};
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

function currentEntityImportance(kind,lastKnownLocation,personaName=''){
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
  switch(kind){
    case 'scenes':return isCurrentScene;
    case 'items':return isHeld;
    case 'characters':return entity=>entity.presence==='present';
    default:return ()=>false;
  }
}

function rankedCurrentEntities(entries,importance){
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

const leafSection='【剧情摘要】',chapterSection='【分层剧情记忆】';
const sourceOrder=(a,b)=>a.start-b.start||a.end-b.end;
export function injectionText(memory,chat,settings,vectorHits=[],historyHits=[],diagnostics=null,maxChars=null,personaName='') {
  const state=injectionState(memory,chat),cfg=settings.injection||{},sections=[];
  const share=archiveBudgetShare(cfg);
  const add=(title,entries)=>{if(entries.length)sections.push({title,entries,selected:new Set()});};
  const note=text=>({text:String(text||'').trim(),identity:String(text||'').trim()});
  const entityLine=(entity,historical=false,kind='')=>{
    if(entity.manual)return {...note(entity.name),archiveKind:kind};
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
    const hasDetail=Object.keys(publicState).some(key=>key!=='name'&&key!=='kind');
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
    const entry={...note(JSON.stringify(publicState)),archiveKind:kind};
    if(entity.entity_id){
      entry.entityKey='entity:'+kind+':'+entity.entity_id;
      if(share&&hasDetail){
        entry.relevance=relevance(kind,entity,entry.entityKey);
        entry.updated=entity.sourceIndex??-1;
      }
    }
    return entry;
  };
  const location=storyLocationState(state,memory,chat);
  const isStale=entity=>!entity.manual&&location.unprocessed>(entity.sourceIndex??-1);
  const groups=[
    ['characters','人物',cfg.characters,45],
    ['plans','计划与伏笔',cfg.plans!==false,25],
    ['items','物品',cfg.inventory,45],
    ['scenes','场景',cfg.scenes,45],
  ].filter(([, ,enabled])=>enabled).map(([kind,label,,limit])=>{
    const importance=currentEntityImportance(kind,location.name,personaName);
    return {kind,label,limit,importance,entries:rankedCurrentEntities((state[kind]||[]).filter(x=>
      kind!=='plans'||x.manual||!isClosedPlanStatus(x.status)),importance)};
  });
  const allowedKinds=new Map(groups.map(x=>[x.kind,x.importance]));
  const scores=groups.length&&(share||settings.retrieval?.enabled!==false)?recentEntityMatches(state,chat):new Map();
  const recalledKeys=new Set(share?[
    ...(settings.retrieval?.enabled!==false?historyHits:[]),...(settings.vector?.enabled?vectorHits:[])
  ].map(hit=>hit.key):[]);
  const latestArchiveFloors=new Set(state.timeline.slice(-3).map(leaf=>leaf.sourceIndex));
  function relevance(kind,entity,key){
    const mention=scores.get(entity.entity_id);
    if(mention)return mention+3;
    if(recalledKeys.has(key))return 3;
    const current=allowedKinds.get(kind)?.(entity);
    // An unrelated profile update is not a new sighting of a character.
    const source=kind==='characters'?(entity.fieldVersions?.presence?.at(-1)?.validFromFloor??entity.sourceIndex):entity.sourceIndex;
    return (kind==='plans'?latestArchiveFloors.has(source):
      current&&(kind!=='characters'||latestArchiveFloors.has(source)))?1:0;
  }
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
  const currentEntities=new Map(groups.flatMap(({kind,entries})=>entries.filter(x=>x.entity_id)
    .map(x=>['entity:'+kind+':'+x.entity_id,{kind,entity:x}])));
  const chapters=validChapters(memory,chat);
  const {spans,parented}=chapterSourceForest(chapters);
  const chapterIds=new Set((memory.chapters||[]).map(chapter=>chapter.id));
  const recallLines=hits=>hits.flatMap(hit=>{
    const key=String(hit.key||'');
    // Recall may have finished before a native /hide, which does not change
    // the memory revision. Recheck eligibility at the actual send boundary.
    const floor=key.match(/^(?:floor|source):(\d+)$/);
    if(floor&&!leafValid(memory,chat,Number(floor[1])))return [];
    if((/^(?:comp|chapter):/.test(key)||hit.kind==='chapter'||chapterIds.has(key))&&!spans.has(key))return [];
    if(key.startsWith('entity:')){
      const record=currentEntities.get(key);
      // Reuse current validation and stale formatting instead of replaying
      // the search index's raw entity state as if it were live.
      return record?[encode(record.kind,record.entity)]:[];
    }
    const kind=key.match(/^manual:(items|scenes|characters|plans):/)?.[1];
    return !kind||allowedKinds.has(kind)?[{...note(hit.text),archiveKind:kind}]:[];
  });
  if(settings.retrieval?.enabled!==false)add('【相关历史】',recallLines(historyHits));
  const keepStart=recentAiStart(chat,Math.max(0,Number(settings.summary?.keepRecent??6)));
  const visible=state.timeline.filter(leaf=>leaf.sourceIndex<keepStart&&!parented.has(leaf.id)).slice(-22);
  add(leafSection,visible.map(x=>({text:(x.time?'['+x.time+'] ':'')+x.summary,identity:x.summary,coverage:x.id,
    start:x.sourceIndex,end:x.sourceIndex})));
  // Rank by the sources, not the commit date: a rebuilt old chapter can be the newest write.
  const roots=[...spans.values()].filter(row=>!parented.has(row.chapter.id))
    .sort(sourceOrder).slice(-12);
  add(chapterSection,roots.map(row=>{
    const {chapter,start,end,level}=row, floors='#'+start+(end!==start?'–#'+end:'');
    const time=chapterStoryTime(memory,spans,row);
    return {text:'[L'+level+'｜'+floors+(time?'｜'+time:'')+'] '+chapter.summary,
      identity:chapter.summary,coverage:chapter.id,start,end};
  }));
  if(settings.vector?.enabled)add('【相关旧记忆】',recallLines(vectorHits));
  // This is a historical archive, not a turn in the live conversation.
  const archiveHeader='【历史剧情记忆｜非新发生的对话；若与后续实际剧情冲突，以较新的聊天记录为准】\n'+
    (location.unprocessed>=0?'「状态待核对」只代表记录时的状态，不能视为当前待办、地点或归属；在场也以新原文为准。\n':'');
  const budget=Math.max(400,Math.min(18000,Number(cfg.budget)||16000))*3;
  const capacity=maxChars===null?budget:Math.max(0,Math.min(budget,Math.floor(maxChars)));
  let remaining=capacity-archiveHeader.length;
  const result=[],seen=new Set(),sentEntities=new Set(),breakdown=[],coverage=[];
  const narrative=[],sentBlocks=new Set();
  let narrativeIndex=-1,protectedDetails=0;
  const priority=[
    leafSection,chapterSection,'【人工补充记忆】','【计划与伏笔】','【本轮提及的档案】','【人物】',
    '【历史计划（状态待核对，不代表当前待办；请以最新剧情为准）】','【相关历史】','【物品】','【场景】','【相关旧记忆】'
  ];
  const ordered=sections.sort((a,b)=>priority.indexOf(a.title)-priority.indexOf(b.title));
  const byTitle=new Map(ordered.map(section=>[section.title,section]));
  const storyTitle=title=>title===chapterSection?leafSection:title;
  const duplicate=(item,text)=>seen.has(item.identity||text)||(item.entityKey&&sentEntities.has(item.entityKey));
  // Section overheads are charged once regardless of the phase that selects the
  // first row. Both story strata use the same final header.
  function admit(section,item,room=remaining){
    const text=item.text.trim(),header=storyTitle(section.title);
    if(!text||duplicate(item,text))return 0;
    const cost=text.length+(sentBlocks.has(header)?1:header.length+1+(sentBlocks.size?2:0));
    if(cost>remaining||cost>room)return 0;
    section.selected.add(item);sentBlocks.add(header);seen.add(item.identity||text);remaining-=cost;
    if(item.entityKey)sentEntities.add(item.entityKey);
    if(diagnostics&&item.coverage)coverage.push(item.coverage);
    return cost;
  }
  function fill(section,{last=Infinity,keep=()=>true,leave=0}={}){
    if(!section)return;
    const {entries,selected}=section;
    for(let i=entries.length-1;i>=Math.max(0,entries.length-last);i--){
      const item=entries[i];
      if(!selected.has(item)&&keep(item))admit(section,item,remaining-leave);
    }
  }
  if(share>0){
    // Always protect the newest three eligible L0s before opening any reserve.
    fill(byTitle.get(leafSection),{last:3});
    let room=Math.floor(capacity*share/100);
    const candidates=new Map();
    for(const section of ordered)for(const item of section.entries){
      if(item.relevance&&!candidates.has(item.entityKey))candidates.set(item.entityKey,{section,item});
    }
    const ranked=[...candidates.values()].sort((a,b)=>b.item.relevance-a.item.relevance||b.item.updated-a.item.updated);
    const kinds=new Set();
    const protect=(candidate,limit=room)=>{
      const {item,section}=candidate,cost=admit(section,item,limit);
      if(!cost)return false;
      room=Math.max(0,room-cost);protectedDetails++;kinds.add(item.archiveKind);
      return true;
    };
    // A direct mention from the current turn comes before category balance.
    for(const row of ranked)if(row.item.relevance===5)protect(row);
    // A whole detail may exceed its allocation. Borrow for
    // one relevant row only, once the newest summaries have already fitted.
    if(!protectedDetails)ranked.some(row=>row.item.relevance===5&&protect(row,remaining));
    for(const row of ranked)if(row.item.relevance===4)protect(row);
    for(const row of ranked)if(!kinds.has(row.item.archiveKind))protect(row);
    for(const row of ranked)protect(row);
    if(!protectedDetails)ranked.some(row=>protect(row,remaining));

    // No empty reservation is held. Historical prose uses the remaining space
    // first; unprotected archive details and the name list can fill leftover room.
    for(const title of [leafSection,chapterSection,'【人工补充记忆】','【相关历史】','【相关旧记忆】'])
      fill(byTitle.get(title),{keep:item=>!item.archiveKind});
    for(const {section,item} of ranked)admit(section,item);
    for(const section of ordered)fill(section);
  }else{
    // 0% keeps the previous ordering, including its fallback for one item and
    // one scene after narrative, plans and characters have been considered.
    for(const section of ordered){
      if(priority.indexOf(section.title)<priority.indexOf('【相关历史】'))fill(section);
    }
    const reservations=new Map();
    const maxEach=Math.min(1400,Math.floor(remaining*.35)),maxCombined=Math.floor(remaining*.6);
    let reserved=0;
    for(const title of ['【场景】','【物品】']){
      const candidate=byTitle.get(title)?.entries.findLast(item=>
        item.text.trim()&&item.text.trim().length+title.length+4<=maxEach);
      if(!candidate)continue;
      const size=candidate.text.trim().length+title.length+4;
      if(reserved+size<=maxCombined){reservations.set(title,size);reserved+=size;}
    }
    for(const section of ordered){
      const rank=priority.indexOf(section.title);
      if(rank<priority.indexOf('【相关历史】'))continue;
      const leave=[...reservations].reduce((n,[name,size])=>n+(priority.indexOf(name)>rank?size:0),0);
      fill(section,{leave});
    }
  }

  // Emit the existing section layout, not the selection order. L0 and chapters
  // share one chronological stream, with separate preview diagnostics.
  for(const {title,entries,selected} of ordered){
    const story=storyTitle(title)===leafSection,continuation=story&&narrativeIndex>=0,chosen=[];
    let skippedBudget=0,skippedDuplicate=0,skippedEmpty=0;
    const skippedSamples=[];
    for(const item of entries){
      const text=item.text.trim();
      if(selected.has(item)){chosen.push(text);if(story)narrative.push(item);continue;}
      if(!diagnostics)continue;
      let reason;
      if(!text){skippedEmpty++;reason='空内容';}
      else if(duplicate(item,text)){skippedDuplicate++;reason='重复';}
      else{skippedBudget++;reason='容量不足';}
      if(skippedSamples.length<5)skippedSamples.push({reason,preview:text.replace(/\s+/g,' ').slice(0,180)});
    }
    const part=chosen.length?(continuation?'\n':storyTitle(title)+'\n')+chosen.join('\n'):'';
    if(part&&!continuation){
      if(story)narrativeIndex=result.length;
      result.push(part);
    }
    if(diagnostics)breakdown.push({title,selected:chosen.length,omitted:skippedBudget+skippedDuplicate+skippedEmpty,
      skippedBudget,skippedDuplicate,skippedEmpty,skippedSamples,chars:Array.from(part).length});
  }
  if(narrativeIndex>=0)result[narrativeIndex]=leafSection+'\n'+narrative.sort(sourceOrder).map(x=>x.text.trim()).join('\n');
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
    diagnostics.archivePriority=groups.length?{share,selected:protectedDetails}:null;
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
export const externalVisibilitySignature=chat=>{
  const hidden=[];
  for(let i=0;i<(chat?.length||0);i++)if(externallyHidden(chat[i]))hidden.push(i);
  return hidden.join(',');
};
export async function injectionTextWithinBudget(memory,chat,settings,vectorHits=[],historyHits=[],countTokens,diagnostics=null,personaName='',hostInputTokens){
  const {configured,budget:budgetTokens}=memoryTokenBudget(settings,hostInputTokens);
  let maxChars=budgetTokens*3,tokenizerUnavailable=false,entityCount=0;
  for(let attempt=0;attempt<8;attempt++){
    const usage=diagnostics?{}:null,visibility=externalVisibilitySignature(chat);
    const text=injectionText(memory,chat,settings,vectorHits,historyHits,usage,maxChars,personaName);
    if(usage?.entities)entityCount=Object.values(usage.entities).reduce((sum,n)=>sum+n,0);
    // If ST cannot count tokens, conservatively budget two tokens per UTF-16
    // code unit. This is a safety fallback, not a statement about token accuracy.
    const measured=!text?{tokens:0,estimated:false}:
      tokenizerUnavailable?{tokens:Math.ceil(text.length*2),estimated:true}:await countTokens(text);
    if(measured.estimated)tokenizerUnavailable=true;
    if(text&&visibility!==externalVisibilitySignature(chat))continue;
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
// validChapters supplies children before parents. Share source bounds with the
// compressor; do not expand every ancestor into a second copy of all its floors.
function chapterSourceForest(chapters){
  const spans=new Map(),parented=new Set();
  for(const chapter of chapters){
    let start=Infinity,end=-Infinity,depth=1;
    for(const id of chapter.children){
      parented.add(id);
      if(id.startsWith('floor:')){
        const floor=Number(id.slice(6));
        start=Math.min(start,floor);end=Math.max(end,floor);
      }else{
        const child=spans.get(id);
        start=Math.min(start,child.start);end=Math.max(end,child.end);
        depth=Math.max(depth,child.level+1);
      }
    }
    const level=Number.isSafeInteger(chapter.level)&&chapter.level>0?chapter.level:depth;
    spans.set(chapter.id,{chapter,start,end,level});
  }
  return {spans,parented};
}
// Only structured leaf time is evidence. The old chapter.time is just the first
// nonempty child time; prose, vague clocks and metadata update times are not endpoints.
const datedLeaves=new WeakMap();
function datedLeaf(memory,floor){
  const leaf=memory.leaves[floor];
  if(!leaf?.time)return null;
  const cached=datedLeaves.get(leaf);
  if(cached?.raw===leaf.time)return cached.stamp;
  const normalized=normalizedStoryTime(cleanString(leaf.time,100).replace(/\s*·\s*/,' '));
  const parts=/^(\d{4}\/\d{2}\/\d{2})(?: · (\d{2}:\d{2})(?:–(\d{2}:\d{2}))?)?$/.exec(normalized);
  const stamp=parts?{day:parts[1],from:parts[2]||'',to:parts[3]||parts[2]||''}:null;
  datedLeaves.set(leaf,{raw:leaf.time,stamp});
  return stamp;
}
const dateClock=(day,clock)=>day+(clock?' · '+clock:'');
function chapterStoryTime(memory,spans,{chapter,start,end}){
  const first=datedLeaf(memory,start),last=start===end?first:datedLeaf(memory,end);
  if(!first&&!last)return '';
  // Only inspect shortlisted roots. Legacy/rebuilt child arrays need not be in
  // story order; follow exact references (never visit every floor in the interval).
  const stack=[chapter.id],seen=new Set(),floors=[];
  while(stack.length){
    const id=stack.pop();
    if(seen.has(id))continue;
    seen.add(id);
    if(id.startsWith('floor:'))floors.push(Number(id.slice(6)));
    else for(const child of spans.get(id).chapter.children)stack.push(child);
  }
  let previousDay='',previousClock='';
  for(const floor of floors.sort((a,b)=>a-b)){
    const t=floor===start?first:floor===end?last:datedLeaf(memory,floor);
    if(!t)continue;
    if(t.day<previousDay||t.to<t.from||(t.day===previousDay&&t.from&&t.from<previousClock))return '';
    if(t.day!==previousDay||t.to)previousClock=t.to;
    previousDay=t.day;
  }
  if(!last)return '起于 '+dateClock(first.day,first.from);
  if(!first)return '截至 '+dateClock(last.day,last.to);
  if(first.day===last.day){
    if(!first.from||!last.to)return first.day;
    return dateClock(first.day,first.from)+(first.from===last.to?'':'–'+last.to);
  }
  const endDay=first.day.slice(0,4)===last.day.slice(0,4)?last.day.slice(5):last.day;
  return dateClock(first.day,first.from)+' → '+dateClock(endDay,last.to);
}
function compressionForest(memory,chat){
  const chapters=validChapters(memory,chat);
  // Hidden sources keep their existing hierarchy, but are never submitted for
  // compression. Do not build duplicate chapters from their visible siblings.
  const stored=chapters.length===(memory.chapters?.length||0)?null:storedSummaryView(memory,chat);
  const {spans,parented}=chapterSourceForest(stored?.chapters??chapters),byLevel=new Map();
  for(const {chapter,start} of spans.values()){
    if(parented.has(chapter.id)||stored?.excludedChapters.has(chapter.id))continue;
    const group=byLevel.get(chapter.level)||[];
    group.push({id:chapter.id,summary:chapter.summary,time:chapter.time,floor:start});
    byLevel.set(chapter.level,group);
  }
  return {parented,byLevel};
}
function rootsAtLevel(memory,chat,level,forest){
  const {parented,byLevel}=forest;
  if(level===0)return Object.keys(memory.leaves||{}).map(Number)
    .filter(i=>!parented.has('floor:'+i)&&leafValid(memory,chat,i))
    .sort((a,b)=>a-b).map(i=>({id:'floor:'+i,summary:memory.leaves[i].summary,time:memory.leaves[i].time,floor:i}));
  return (byLevel.get(level)||[]).sort((a,b)=>a.floor-b.floor);
}
/** Valid root forest, ordered by their earliest source floor rather than creation time. */
export function compressionRoots(memory,chat,level){
  return rootsAtLevel(memory,chat,level,compressionForest(memory,chat));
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
  let forest;
  for(let level=0;level<=maxLevel;level++){
    const threshold=Math.trunc(thresholds[Math.min(level,2)]);
    if(!Number.isFinite(threshold)||threshold<2||threshold>100)continue;
    const roots=rootsAtLevel(memory,chat,level,forest??=compressionForest(memory,chat));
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
function hideCutoff(chat,settings){
  const cfg=settings.summary||{};
  const autoDelay=settings.autoSummary===false?0:Number(cfg.delayFloors)||0;
  return recentAiStart(chat,Math.max(0,Number(cfg.keepRecent)||0,autoDelay));
}
function hasHideCoverage(memory,chat,index,coverage,inputs){
  const leaf=memory.leaves?.[index];
  if(!messageFingerprint(chat[index])||!leaf?.userFingerprint||leaf.archivesIncomplete||
    (coverage&&!coverage.has(index))||!leafValid(memory,chat,index))return false;
  // Legacy summaries lack a coverage marker, so keep possible old truncations visible.
  return leaf.sourceComplete===true||(String(chat[index].mes||'').length<=16000&&
    inputs.map(i=>String(chat[i].mes||'')).join('\n\n').length<=6000);
}
const pluginHidden=message=>Boolean(message?.is_system&&message.extra?.story_memory_hidden);
const mayAutoHide=message=>!message.is_system&&!message.extra?.story_memory_hidden;
/**
 * Only exclude unchanged originals covered by the selected memory and older
 * than the protected window. Do not hide tool rows or user/system-marked rows.
 */
export function hideReadyIndices(memory,chat,settings,coverage=null){
  if(!settings.summary?.autoHide)return [];
  const cutoff=hideCutoff(chat,settings);
  const result=new Set();
  for(let index=0;index<cutoff;index++){
    const message=chat[index];
    if(!messageFingerprint(message)||(!mayAutoHide(message)&&!pluginHidden(message)))continue;
    const inputs=legacyFloorInputs(memory.leaves?.[index],chat,index)??floorUserIndices(chat,index);
    if(!hasHideCoverage(memory,chat,index,coverage,inputs))continue;
    if(mayAutoHide(message))result.add(index);
    for(const i of inputs)if(mayAutoHide(chat[i]))result.add(i);
  }
  return [...result].sort((a,b)=>a-b);
}

/** Restore hidden originals with stale/incomplete coverage, including the recent window. */
export function staleHiddenIndices(memory,chat,coverage=null,settings=null){
  const cutoff=settings?hideCutoff(chat,settings):chat?.length||0;
  const keepHidden=new Set();
  for(let index=0;index<cutoff;index++){
    if(chat[index]?.is_user||!pluginHidden(chat[index]))continue;
    const inputs=legacyFloorInputs(memory.leaves?.[index],chat,index)??floorUserIndices(chat,index);
    if(!hasHideCoverage(memory,chat,index,coverage,inputs))continue;
    keepHidden.add(index);
    for(const i of inputs)if(pluginHidden(chat[i]))keepHidden.add(i);
  }
  return (chat||[]).flatMap((message,i)=>pluginHidden(message)&&!keepHidden.has(i)?[i]:[]);
}
