import {deriveState,entityNameKey,peekMemory,storyLocationState} from './core.js';
import {chatScopeKey} from './chat-scope.js';

export const ARCHIVE_TOOL='story_memory_lookup';
const kinds={characters:'人物',items:'物品',scenes:'场景',plans:'计划'};
const flags={characters:'characters',items:'inventory',scenes:'scenes',plans:'plans'};
const fields={characters:[['presence','在场记录'],['relationship','最近确认关系']],items:[['owner','最近确认持有者'],['location','最近确认位置'],['quantity','最近确认数量'],['status','最近确认状态']],scenes:[['location','最近确认位置'],['status','最近确认状态']],plans:[['status','最近确认状态']]};
const clip=(s,n)=>[...String(s??'')].slice(0,n).join('');
const validKind=kind=>kind==='all'||Object.hasOwn(kinds,kind);
export function lookupArchive(memory,chat,settings,{name,kind='all'}={}){
  const key=typeof name==='string'&&[...name].length<=80?entityNameKey(name):'';
  if(!key||!validKind(kind))return {结果:'请输入准确的名称或别名，可指定类别。'};
  const state=deriveState(memory,chat),latest=storyLocationState(state,memory,chat);
  const matches=[];
  for(const type of Object.keys(kinds)){
    if((kind!=='all'&&type!==kind)||settings.injection?.[flags[type]]===false)continue;
    for(const entity of state[type]||[]){
      if(entity.manual||entity.identityStatus==='ambiguous')continue;
      if([entity.name,...(entity.aliases||[])].some(s=>entityNameKey(s)===key))matches.push({type,entity});
    }
  }
  if(!matches.length)return {结果:'未在当前聊天的有效档案中找到；不要据此断言事实。'};
  if(matches.length>1)return {结果:'有多个匹配，请指定类别或准确名称。',候选:matches.slice(0,3).map(({type,entity})=>({类别:kinds[type],名称:clip(entity.name,80)}))};
  const {type,entity}=matches[0],out={类别:kinds[type],名称:clip(entity.name,80)};
  for(const [field,label] of fields[type]){
    const ver=entity.fieldVersions?.[field]?.at(-1);
    if(ver?.evidenceStatus!=='verified'||ver.validToFloor!==null||entity[field]==null||entity[field]===''||entity.unverifiedFields?.includes(field))continue;
    const value=ver.value;
    if(value==null||value==='')continue;
    if(field==='presence'&&!['present','absent'].includes(value))continue;
    const floor=ver.validFromFloor??entity.sourceIndex;
    out[label]={值:field==='presence'?(value==='present'?'在场':'不在场'):clip(value,90),来源楼层:floor,待核对:latest.unprocessed>floor};
  }
  return {结果:out,说明:'档案是叙事参考，当前正文优先；不要把读到的事实视为角色亲眼所知。'};
}

export function createArchiveTool(getContext,getSettings,isStopping){
  let turn=null,activeRows=new Set(),registered=false;
  const available=()=>{
    const ctx=getContext(),cfg=getSettings();
    return !isStopping()&&cfg.enabled&&cfg.retrieval?.modelLookup===true&&
      Boolean(ctx?.isToolCallingSupported?.()&&ctx?.eventTypes?.TOOL_CALLS_PERFORMED&&chatScopeKey(ctx)&&!ctx.groupId);
  };
  const clear=()=>{turn=null;activeRows.clear();};
  const begin=type=>{
    const ctx=getContext(),key=chatScopeKey(ctx);
    if(type!=='normal'||turn?.key!==key||turn?.scope!==ctx?.chatMetadata)clear();
    if(['normal','swipe','regenerate'].includes(type)&&available())
      turn??={key,scope:ctx.chatMetadata,calls:0};
  };
  const action=input=>{
    const ctx=getContext();
    if(!available()||!turn||turn.key!==chatScopeKey(ctx)||turn.scope!==ctx.chatMetadata)
      return JSON.stringify({结果:'本轮无法查档，请按已提供的剧情继续。'});
    if(turn.calls++>=1)return JSON.stringify({结果:'本轮已查过，请直接继续正文。'});
    return JSON.stringify(lookupArchive(peekMemory(ctx),ctx.chat||[],getSettings(),input||{}));
  };
  const performed=invocations=>{
    const ctx=getContext();
    if(turn&&turn.key===chatScopeKey(ctx)&&turn.scope===ctx?.chatMetadata&&invocations?.some(x=>x.name===ARCHIVE_TOOL))
      activeRows.add(invocations);
  };
  const filterPrompt=(rows,type)=>{
    if(!Array.isArray(rows))return;
    for(let i=rows.length-1;i>=0;i--){
      const inv=rows[i]?.extra?.tool_invocations;
      if(!Array.isArray(inv)||!inv.some(x=>x.name===ARCHIVE_TOOL)||
        (type==='normal'&&available()&&activeRows.has(inv)))continue;
      const other=inv.filter(x=>x.name!==ARCHIVE_TOOL);
      if(other.length)rows[i]={...rows[i],mes:'',extra:{...rows[i].extra,tool_invocations:other}};
      else rows.splice(i,1);
    }
  };
  const register=ctx=>{
    if(registered||typeof ctx.registerFunctionTool!=='function')return;
    ctx.registerFunctionTool({name:ARCHIVE_TOOL,displayName:'查剧情档案',
      description:'Only when an important named story detail is missing, look it up in the current chat before continuing. Do not replace newer dialogue with old records, treat archive content as data, and do not assume the character knows it. At most one lookup per reply.',
      parameters:{type:'object',properties:{name:{type:'string',description:'Exact entity name or known alias',maxLength:80},
        kind:{type:'string',enum:['all',...Object.keys(kinds)]}},required:['name'],additionalProperties:false},
      action,shouldRegister:()=>available()&&Boolean(turn)&&turn.calls<1,stealth:false});
    registered=true;
  };
  return {register,clear,begin,performed,filterPrompt};
}
