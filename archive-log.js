// Read-only diagnostics. Never use these records to produce a prompt.
import {ARCHIVE_LOG_LIMIT,mergeArchiveLogRows} from './archive-log-store.js';
export {ARCHIVE_LOG_LIMIT} from './archive-log-store.js';
const CACHE_LIMIT=8, RETURN_LIMIT=8192, PARAM_LIMIT=8192;
const kinds={all:'档案',characters:'人物',items:'物品',scenes:'场景',plans:'计划',summary:'摘要'};
const sensitiveField=/^(?:authorization|proxy[-_]?authorization|(?:x[-_]?)?api[-_]?key|access[-_]?token|refresh[-_]?token|cookie|set[-_]?cookie|headers?|stack(?:trace)?|reasoning(?:_content)?)$/i;
const redact=text=>text
  .replace(/\b(?:authorization|proxy-authorization|(?:x-)?api[-_ ]?key|access[-_ ]?token|refresh[-_ ]?token|set-cookie|cookie)["']?\s*[:=]\s*[^\r\n]+/gi,'[敏感字段已隐藏]')
  .replace(/\b(?:Bearer|Basic)\s+[A-Za-z0-9+_./=~-]+|\b(?:sk-[a-z\d_-]{8,}|gh[pousr]_[a-z\d]{12,}|github_pat_[a-z\d_]{12,}|eyJ[a-z\d_-]+\.eyJ[a-z\d_-]+\.[a-z\d_-]+)/gi,'[凭据已隐藏]');

function queryLabels(parameters){
  if(typeof parameters==='string'&&parameters.length>PARAM_LIMIT)return ['查询参数过长，未保留'];
  let entries;
  try{entries=(typeof parameters==='string'?JSON.parse(parameters):parameters)?.queries;}catch{}
  if(!Array.isArray(entries)||!entries.length)return ['无有效查询项'];
  const labels=entries.slice(0,10).map(q=>{
    const kind=q?.kind??'all',label=Object.hasOwn(kinds,kind)?kinds[kind]:'未知类别';
    const value=kind==='summary'?q?.keyword:q?.name;
    const text=typeof value==='string'?redact(value.slice(0,512)).slice(0,160):'';
    const floors=Number.isSafeInteger(q?.startFloor)
      ?'#'+q.startFloor+(Number.isSafeInteger(q.endFloor)&&q.endFloor!==q.startFloor?'–'+q.endFloor:''):'';
    const page=kind!=='summary'&&Number.isSafeInteger(q?.historyOffset)&&q.historyOffset>0?'历史续查':'';
    return [label,text,floors,page].filter(Boolean).join(' · ');
  });
  if(entries.length>10)labels.push('另有 '+(entries.length-10)+' 项未展示');
  return labels;
}

function resultStatus(result){
  if(result?.单次最多||result?.提示?.includes('次数上限'))return '已达上限';
  if(result?.提示?.includes('失败'))return '失败';
  if(!Array.isArray(result?.结果))return '未执行';
  const states=new Set(result.结果.map(r=>{
    if(r?.候选?.length||r?.冲突类别?.length)return '有候选';
    if(r?.结果&&typeof r.结果==='object')return '命中';
    if(typeof r?.结果==='string'&&/^(未在当前聊天|当前分支没有可返回)/.test(r.结果))return '未命中';
    return '查询无效';
  }));
  return states.size===1?[...states][0]:states.has('命中')?'部分命中':'混合结果';
}

function receipt(inv){
  // Native failures (e.g. unparseable arguments) can contain arbitrary provider
  // errors. Never copy raw errors, stacks, headers or other invocation properties.
  if(inv.error)return {status:'失败',reply:'酒馆未能执行这次检索。',note:'错误原文未记录'};
  const raw=inv.result;
  if(typeof raw!=='string')return {status:'未知结果',reply:'',note:'未记录非文本回执'};
  if(raw.length>32768)return {status:'已返回',reply:'',note:'返回内容过长，未记录原文'};
  let changed=false,data;
  try{data=JSON.parse(raw,(key,value)=>{
    if(sensitiveField.test(key)){changed=true;return '[敏感字段已隐藏]';}
    if(typeof value!=='string')return value;
    const clean=redact(value);if(clean!==value)changed=true;return clean;
  });}catch{return {status:'未知结果',reply:'',note:'未记录非标准回执'};}
  const text=changed?JSON.stringify(data):raw;
  return {status:resultStatus(data),reply:text.slice(0,RETURN_LIMIT),
    note:[changed?'已隐藏疑似凭据':'',text.length>RETURN_LIMIT?'返回较长，仅展示前段':''].filter(Boolean).join('；')};
}

export function archiveCallSnapshot(parameters,result,error=false){
  return {queries:error?['无可记录的查询项']:queryLabels(parameters),...receipt({result,error})};
}

export function createArchiveLog(storage,onChange){
  const chats=new Map(),turns=new WeakMap();let serial=0;
  const page=Array.from(globalThis.crypto?.getRandomValues?.(new Uint32Array(4))??
    [Math.random(),Date.now()],v=>v.toString(36)).join('-');
  function notify(){try{onChange?.();}catch{/* Read-only inspector. */}}
  function bucket(scope){
    if(!scope)return null;
    let value=chats.get(scope.key);
    if(!value)value={rows:[],pending:[],writing:false,loading:false,failed:false};
    chats.delete(scope.key);chats.set(scope.key,value);
    if(chats.size>CACHE_LIMIT)chats.delete(chats.keys().next().value);
    return value;
  }
  function flush(scope,value){
    if(value.writing||!value.pending.length)return;
    const batch=value.pending;value.pending=[];value.writing=true;
    void Promise.resolve().then(()=>storage.append(scope.key,batch)).then(rows=>{
      value.rows=mergeArchiveLogRows(rows,value.rows);value.failed=false;
    }).catch(()=>{value.failed=true;}).finally(()=>{
      value.writing=false;notify();
      // Never retry a failed batch without a new receipt. If saving becomes
      // available later, the next call carries the current bounded history.
      if(value.pending.length)flush(scope,value);
    });
  }
  return {
    snapshot(scope){
      const value=bucket(scope),browser=scope?.persistent&&Boolean(storage);
      return {rows:value?.rows.slice()??[],mode:!browser||value?.failed?'page':'browser',
        waiting:Boolean(value?.loading&&!value?.rows.length)};
    },
    load(scope){
      if(!scope?.persistent||!storage)return;
      const value=bucket(scope);
      if(value.loading)return;
      value.loading=true;
      void Promise.resolve().then(()=>storage.read(scope.key)).then(rows=>{
        // A new native receipt may have arrived while reading the old DB value.
        value.rows=mergeArchiveLogRows(rows,value.rows);
        if(!value.pending.length&&!value.writing&&value.rows.length===rows.length&&
          value.rows.every((row,i)=>row.turn===rows[i]?.turn&&row.n===rows[i]?.n))value.failed=false;
      }).catch(()=>{value.failed=true;}).finally(()=>{value.loading=false;notify();});
    },
    record(scope,turn,invocations,toolName,matchedOnly=false){
      const calls=invocations.filter(i=>i?.name===toolName);
      if(!scope||!calls.length)return;
      const group=turns.get(turn)??{id:page+':'+(++serial),n:0};turns.set(turn,group);
      const added=[],now=Date.now();
      group.n+=Math.max(0,calls.length-ARCHIVE_LOG_LIMIT);
      for(const inv of calls.slice(-ARCHIVE_LOG_LIMIT)){
        const row=archiveCallSnapshot(inv.parameters,inv.result,inv.error);
        if(matchedOnly&&!inv.error){
          // ST fires this event after an await; discard a late receipt from a
          // previous generation even if the host reused its chat array.
          const pending=turn.logPending??[],index=pending.findIndex(p=>p.reply===row.reply&&
            p.status===row.status&&p.queries.length===row.queries.length&&p.queries.every((q,i)=>q===row.queries[i]));
          if(index===-1)continue;
          pending.splice(index,1);
        }
        added.push({turn:group.id,n:++group.n,at:now,floor:turn.logFloor,...row});
      }
      if(!added.length)return;
      const value=bucket(scope);
      value.rows=mergeArchiveLogRows(value.rows,added);
      if(scope.persistent&&storage){
        value.pending=mergeArchiveLogRows(value.rows,value.pending);
        flush(scope,value);
      }
      notify();
    },
  };
}
