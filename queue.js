import {chatScopeKey} from './chat-scope.js';
import {ApiFault} from './api.js';
import {countTokens} from './text-stats.js';
import {summarizeFloor,summarizeChapter} from './summary-workflow.js';
import {DEFAULT_SUMMARY_DELAY,peekMemory,readMemory,writeMemory,messageFingerprint,userFingerprint,taskForFloor,leafValid,hasHiddenSummarySource,commitLeaf,pendingFloors,automaticFloorIndices,hideReadyIndices,staleHiddenIndices,nextCompression,commitCompression,injectionTextWithinBudget} from './core.js';
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
// Task updates do not change archive data or its revision. Preserve leaf
// identities so derived-state checkpoints can still validate their prefix.
const copyTasks=memory=>({...memory,tasks:{...memory.tasks}});
// Archive writes replace data immutably. Only a tasks-only wrapper can reuse a
// coverage measurement; compare all other fields, not just the revision number.
function sameArchiveData(before,after){
  if(before===after)return true;
  const keys=Object.keys(before).filter(k=>k!=='tasks');
  return keys.length===Object.keys(after).filter(k=>k!=='tasks').length&&
    keys.every(k=>Object.hasOwn(after,k)&&before[k]===after[k]);
}
const BACKOFF_MS=[30000,120000,300000];
const isTransient=err=>err instanceof ApiFault&&
  (err.code==='network_error'||err.code==='timeout'||[429,500,502,503,504].includes(err.status));
export class SummaryQueue{
  constructor(getContext,getSettings,onChange,{verifyRestore,hostBudget}={}){
    this.getContext=getContext;this.getSettings=getSettings;this.onChange=onChange;this.verifyRestore=verifyRestore;this.hostBudget=hostBudget;
    this.jobs=[];this.busy=false;this.abort=null;this.chatKey='';
    this.activeJob=null;this.retryTimer=null;this.chapterRetryBusy=false;
  }
  get activeIndex(){return this.activeJob?.key===this.currentKey()&&!this.abort?.signal.aborted?this.activeJob.index:null;}
  currentKey(){return chatScopeKey(this.getContext());}
  cancel(notify=true){
    this.jobs=[];this.abort?.abort();
    if(this.retryTimer!==null)clearTimeout(this.retryTimer);
    this.retryTimer=null;this.chatKey=this.currentKey();
    if(notify)this.onChange?.();
  }
  enqueue(indices,automatic=false,trial=false,archiveRetry=false){
    const ctx=this.getContext();if(!ctx||!this.getSettings().enabled)return;
    const key=this.currentKey();if(!key)return;
    if(this.chatKey!==key)this.cancel();
    for(const index of indices){
      if(!Number.isInteger(index)||index<0||!messageFingerprint(ctx.chat?.[index]))continue;
      if(this.activeIndex===index&&this.busy)continue;
      if(!this.jobs.some(j=>j.index===index))this.jobs.push({index,key,automatic,trial,archiveRetry});
    }
    this.onChange?.();void this.drain();
  }
  retryArchives(index){this.enqueue([index],false,false,true);}
  enqueueTrial(index){this.enqueue([index],false,true);}
  enqueueMissing(limit=100){
    const ctx=this.getContext();if(!ctx)return;
    this.enqueue(pendingFloors(peekMemory(ctx),ctx.chat).slice(0,Math.max(1,limit)));
  }
  enqueueAutomatic(limit=100){
    const ctx=this.getContext(),cfg=this.getSettings();
    if(!ctx||!cfg.enabled||!cfg.autoSummary)return;
    this.enqueue(automaticFloorIndices(peekMemory(ctx),ctx.chat,cfg.summary?.delayFloors??DEFAULT_SUMMARY_DELAY).slice(0,Math.max(1,limit)),true);
  }
  /** Recover interrupted tasks without needing another message to be generated. */
  resume(){
    const ctx=this.getContext(),key=this.currentKey();
    if(!ctx||!key||!this.getSettings().enabled)return;
    if(this.chatKey!==key)this.cancel(false);
    const snapshot=peekMemory(ctx),pending=pendingFloors(snapshot,ctx.chat||[]);
    let memory=null;
    for(const i of pending){
      const task=taskForFloor(snapshot,ctx.chat,i);
      if(task?.status!=='running'||(this.busy&&this.activeIndex===i&&!this.abort?.signal.aborted))continue;
      memory??=copyTasks(snapshot);
      const automatic=Boolean(this.getSettings().autoSummary);
      memory.tasks[i]={...task,status:automatic?'cooldown':'failed',
        code:'interrupted',updatedAt:Date.now(),
        nextRetryAt:automatic?Date.now()+1000:null};
    }
    if(memory){writeMemory(ctx,memory);this.onChange?.();}
    this.enqueueAutomatic(5);
    this.armRetry();
  }
  armRetry(){
    if(this.retryTimer!==null)clearTimeout(this.retryTimer);
    this.retryTimer=null;
    const ctx=this.getContext(),cfg=this.getSettings(),key=this.currentKey();
    if(!ctx||!key||!cfg.enabled||!cfg.autoSummary)return;
    let due=Infinity;
    const memory=peekMemory(ctx),chat=ctx.chat||[];
    const eligible=automaticFloorIndices({...memory,tasks:{}},chat,cfg.summary?.delayFloors??DEFAULT_SUMMARY_DELAY);
    for(const i of eligible){
      const task=taskForFloor(memory,chat,i);
      if(task?.status==='cooldown'&&Number.isFinite(task.nextRetryAt))
        due=Math.min(due,task.nextRetryAt);
    }
    if(!Number.isFinite(due))return;
    this.retryTimer=setTimeout(()=>{
      this.retryTimer=null;
      if(key!==this.currentKey())return;
      const live=this.getContext(),snapshot=peekMemory(live);
      const dueItems=automaticFloorIndices(snapshot,live.chat||[],cfg.summary?.delayFloors??DEFAULT_SUMMARY_DELAY)
        .filter(i=>{const task=taskForFloor(snapshot,live.chat,i);
          return task?.status==='cooldown'&&Number(task.nextRetryAt)<=Date.now();})
        .slice(0,5);
      if(dueItems.length)this.enqueue(dueItems,true);
      if(!this.busy&&!this.chapterRetryBusy)this.armRetry();
    },Math.min(2147483647,Math.max(50,due-Date.now())));
    this.retryTimer.unref?.(); // Do not keep Node test runners alive.
  }
  async restoreStale(key=this.currentKey(),restoreAll=false,scope=null,coverage=null){
    if(this.restoring)return this.restoring;
    const task=async()=>{
      const ctx=this.getContext();
      const same=()=>{const live=this.getContext();return key===chatScopeKey(live)&&
        (!scope||(live?.chatMetadata===scope.metadata&&live?.chat===scope.chat));};
      if(!ctx||!same())return 0;
      const indices=restoreAll?(ctx.chat||[]).flatMap((msg,i)=>
        msg?.is_system&&msg.extra?.story_memory_hidden?[i]:[]):
        staleHiddenIndices(peekMemory(ctx),ctx.chat||[],coverage,this.getSettings());
      if(!indices.length)return 0;
      if(typeof ctx.saveChat!=='function'){
        if(restoreAll&&this.verifyRestore)throw Error('当前酒馆无法确认保存，请保留插件后重试恢复');
        return 0;
      }
      const changed=[];
      try{
        for(const index of indices){
          if(!same())throw Error('聊天已切换');
          const message=ctx.chat[index];
          if(!message?.is_system||!message.extra?.story_memory_hidden)continue;
          const beforeExtra=message.extra;
          message.extra={...beforeExtra};delete message.extra.story_memory_hidden;
          message.is_system=false;
          const element=typeof document==='undefined'?null:document.querySelector(`.mes[mesid="${index}"]`);
          const oldAttr=element?.getAttribute('is_system');
          if(element)element.setAttribute('is_system','false');
          changed.push({index,message,beforeExtra,element,oldAttr});
        }
        if(!changed.length)return 0;
        if(!same())throw Error('聊天已切换');
        await ctx.saveChat();
        if(restoreAll&&this.verifyRestore&&(!same()||!await this.verifyRestore(ctx,changed)||!same()))
          throw Error('恢复后的正文未能回读确认');
        this.onChange?.();
        return changed.length;
      }catch{
        for(const item of changed){
          item.message.is_system=true;
          item.message.extra=item.beforeExtra;
          if(item.element){
            if(item.oldAttr===null)item.element.removeAttribute('is_system');
            else item.element.setAttribute('is_system',item.oldAttr);
          }
        }
        this.onChange?.();
        if(restoreAll&&this.verifyRestore)
          throw Error('没有确认当前聊天的原文恢复已保存，请保留插件或重新启用后重试');
        return 0;
      }
    };
    this.restoring=task();
    try{return await this.restoring;}finally{this.restoring=null;}
  }
  /** Explicitly restore all previously hidden messages; summaries remain intact. */
  async restoreAllHidden({stopping=false}={}){
    if(!stopping&&this.getSettings().enabled&&this.getSettings().summary?.autoHide)
      throw Error('请先在设置中关闭「摘要完成后自动隐藏」');
    const ctx=this.getContext(),key=chatScopeKey(ctx);
    if(!key)return 0;
    const scope={metadata:ctx.chatMetadata,chat:ctx.chat};
    const hadHidden=scope.chat?.some(row=>row?.is_system&&row.extra?.story_memory_hidden);
    if(this.hiding)await this.hiding;
    // Never restore the destination chat if the user switched while we waited.
    while(this.restoring)await this.restoring;
    const live=this.getContext();
    if(key!==chatScopeKey(live)||scope.metadata!==live?.chatMetadata||scope.chat!==live?.chat){
      if(stopping&&hadHidden)
        throw Error('已切换聊天，原聊天的隐藏正文需要手动恢复');
      return 0;
    }
    return this.restoreStale(key,true,scope);
  }
  async preparedCoverage(ctx,cfg,memory){
    const usage={};
    if(!cfg.enabled)return new Set();
    await injectionTextWithinBudget(memory,ctx.chat,cfg,[],[],value=>countTokens(ctx,value),
      usage,ctx.name1,await this.hostBudget?.(ctx));
    return usage.coveredFloors||new Set();
  }
  async protectOriginals(ctx,coverage=null){
    const key=chatScopeKey(ctx),scope={metadata:ctx?.chatMetadata,chat:ctx?.chat};
    const matches=()=>{const live=this.getContext();return chatScopeKey(live)===key&&
      live?.chatMetadata===scope.metadata&&live?.chat===scope.chat;};
    if(!key||!matches()||!scope.chat?.some(row=>row?.is_system&&row.extra?.story_memory_hidden))return 0;
    while(this.hiding||this.restoring)await (this.hiding||this.restoring);
    if(!matches())return 0;
    if(!coverage){
      // Failed tasks do not alter coverage. Recheck one actual archive change
      // before ST filters messages; if it keeps changing, prefer our originals.
      coverage=new Set();
      for(let pass=0;pass<2;pass++){
        const cfg=this.getSettings(),memory=peekMemory(ctx);
        let checked;
        try{checked=await this.preparedCoverage(ctx,cfg,memory);}catch{/* Restore our originals. */}
        while(this.hiding||this.restoring)await (this.hiding||this.restoring);
        if(!matches())return 0;
        if(!checked)break;
        if(cfg===this.getSettings()&&sameArchiveData(memory,peekMemory(ctx))){coverage=checked;break;}
      }
    }
    // restoreStale rechecks live fingerprints; no await after the snapshot check.
    return this.restoreStale(key,false,scope,coverage);
  }
  async hideCompleted(key=this.currentKey()){
    if(this.hiding)return this.hiding;
    const task=async()=>{
      const ctx=this.getContext(),cfg=this.getSettings();
      if(!ctx||key!==this.currentKey()||!cfg.enabled||!cfg.summary?.autoHide)return 0;
      if(typeof ctx.saveChat!=='function'||this.restoring)return 0;
      const memory=peekMemory(ctx),chat=ctx.chat||[];
      if(!hideReadyIndices(memory,chat,cfg).length)return 0;
      let coverage;
      try{coverage=await this.preparedCoverage(ctx,cfg,memory);}catch{return 0;}
      const live=this.getContext();
      if(key!==this.currentKey()||live?.chatMetadata!==ctx.chatMetadata||live?.chat!==chat||
        cfg!==this.getSettings()||memory!==peekMemory(ctx)||this.restoring)return 0;
      const indices=hideReadyIndices(memory,chat,cfg,coverage);
      if(!indices.length)return 0;
      const changed=[];
      try{
        for(const index of indices){
          if(key!==this.currentKey())throw Error('聊天已切换');
          const message=ctx.chat[index];
          if(!message||message.is_system)continue;
          // Mark our excluded AI replies, preserving their swipe fingerprints.
          const beforeExtra=message.extra;
          message.extra={...(message.extra||{}),story_memory_hidden:true};
          message.is_system=true;
          const element=typeof document==='undefined'?null:document.querySelector(`.mes[mesid="${index}"]`);
          const oldAttr=element?.getAttribute('is_system');
          if(element)element.setAttribute('is_system','true');
          changed.push({message,beforeExtra,element,oldAttr});
        }
        if(!changed.length)return 0;
        await ctx.saveChat();
        this.hideError='';
        this.onChange?.();
        return changed.length;
      }catch{
        // Save failed or the user changed chats. Never silently leave excluded
        // messages in memory when their persisted chat state is uncertain.
        for(const item of changed){
          item.message.is_system=false;
          item.message.extra=item.beforeExtra;
          if(item.element){
            if(item.oldAttr===null)item.element.removeAttribute('is_system');
            else item.element.setAttribute('is_system',item.oldAttr);
          }
        }
        this.hideError='自动隐藏未保存，请检查当前聊天';
        this.onChange?.();
        return 0;
      }
    };
    this.hiding=task();
    try{return await this.hiding;}finally{this.hiding=null;}
  }
  async drain(){
    if(this.busy||this.chapterRetryBusy||!this.getSettings().enabled)return;
    this.busy=true;
    try{
      while(this.jobs.length){
        const job=this.jobs.shift();
        if(job.key!==this.currentKey())continue;
        this.activeJob=job;
        try{await this.summarize(job);}catch{}
        this.activeJob=null;
        this.onChange?.();
      }
    }finally{this.busy=false;this.activeJob=null;this.abort=null;this.armRetry();this.onChange?.();}
  }
  async summarize({index,key,automatic=false,trial=false,archiveRetry=false}){
    let ctx=this.getContext();
    if(!ctx||key!==this.currentKey())return;
    const fingerprint=messageFingerprint(ctx.chat?.[index]);
    const userFp=userFingerprint(ctx.chat,index);
    if(!fingerprint)return;
    let memory=peekMemory(ctx);
    const alreadyValid=leafValid(memory,ctx.chat,index);
    if(archiveRetry?(!alreadyValid||!memory.leaves[index].archivesIncomplete):
      alreadyValid||hasHiddenSummarySource(memory,ctx.chat,index))return;
    const settings=this.getSettings();
    const previous=taskForFloor(memory,ctx.chat,index);
    const autoRetries=automatic?Math.max(0,Number(previous?.autoRetries)||0):0;
    const attempts=automatic?Math.max(0,Number(previous?.attempts)||0):0;
    const controller=new AbortController();this.abort=controller;
    const maxRetries=trial||archiveRetry?0:Math.max(0,Math.min(2,Number(settings.summary?.retry)||0));
    for(let attempt=0;attempt<=maxRetries;attempt++){
      if(key!==this.currentKey()||controller.signal.aborted)return;
      const live=this.getContext();
      if(messageFingerprint(live?.chat?.[index])!==fingerprint||userFingerprint(live.chat,index)!==userFp)return;
      memory=copyTasks(peekMemory(live));
      const savedPart=taskForFloor(memory,ctx.chat,index)?.checkpoint;
      memory.tasks[index]={status:'running',attempts:attempts+attempt+1,
        autoRetries,updatedAt:Date.now(),fingerprint,userFingerprint:userFp,
        ...(savedPart?{checkpoint:savedPart}:{})};
      writeMemory(this.getContext(),memory);this.onChange?.();
      try{
        const parsed=await summarizeFloor(index,ctx,memory,settings,controller.signal,{
          resume:savedPart,
          onCheckpoint:async checkpoint=>{
            if(controller.signal.aborted||key!==this.currentKey())return;
            const liveCtx=this.getContext();
            if(messageFingerprint(liveCtx?.chat?.[index])!==fingerprint||
              userFingerprint(liveCtx.chat,index)!==userFp)return;
            const current=peekMemory(liveCtx),task=taskForFloor(current,liveCtx.chat,index);
            if(task?.status!=='running')return;
            const fresh=copyTasks(current);
            fresh.tasks[index]={...task,checkpoint};
            writeMemory(liveCtx,fresh);
          }
        });
        if(key!==this.currentKey()||controller.signal.aborted)return;
        ctx=this.getContext();
        if(messageFingerprint(ctx?.chat?.[index])!==fingerprint||userFingerprint(ctx.chat,index)!==userFp)return;
        if(archiveRetry&&parsed.archivesIncomplete){
          // Keep the first good summary and deltas until a full replacement succeeds.
          const retained=copyTasks(peekMemory(ctx));
          retained.tasks[index]={status:'failed',code:'archive_retry_incomplete',fingerprint,userFingerprint:userFp,updatedAt:Date.now()};
          writeMemory(ctx,retained);this.onChange?.();return;
        }
        memory=commitLeaf(peekMemory(ctx),index,fingerprint,parsed,userFp,true);
        writeMemory(ctx,memory);this.onChange?.();
        if(!trial){await this.hideCompleted(key);await this.maybeChapter(key);}
        return;
      }catch(err){
        if(key!==this.currentKey()||controller.signal.aborted)return;
        const live=this.getContext();
        if(messageFingerprint(live?.chat?.[index])!==fingerprint||userFingerprint(live.chat,index)!==userFp||err?.code==='invalid_summary_source')return;
        const retryable=isTransient(err);
        if(retryable&&attempt<maxRetries){await sleep(900*(attempt+1));continue;}
        const canRecover=!trial&&!archiveRetry&&(retryable||err?.code==='main_api_busy')&&settings.autoSummary&&autoRetries<BACKOFF_MS.length;
        memory=copyTasks(peekMemory(this.getContext()));
        const checkpoint=taskForFloor(memory,ctx.chat,index)?.checkpoint;
        memory.tasks[index]={status:canRecover?'cooldown':'failed',
          code:err instanceof ApiFault?err.code:'unknown',
          httpStatus:err instanceof ApiFault?err.status||null:null,
          ...(err instanceof ApiFault&&err.code==='timeout'&&err.timeoutSeconds
            ?{timeoutSeconds:err.timeoutSeconds,timeoutStage:err.timeoutStage}:{}),
          attempts:attempts+attempt+1,autoRetries:canRecover?autoRetries+1:autoRetries,
          updatedAt:Date.now(),fingerprint,userFingerprint:userFp,
          nextRetryAt:canRecover?Date.now()+BACKOFF_MS[autoRetries]:null,
          ...(checkpoint?{checkpoint}:{})};
        writeMemory(this.getContext(),memory);this.onChange?.();return;
      }
    }
  }
  async retryChapters(){
    if(!this.getSettings().enabled)throw Error('请先启用剧情记忆');
    if(this.busy||this.chapterRetryBusy)throw Error('正在整理楼层，请稍后重试分层压缩');
    const key=this.currentKey(),ctx=this.getContext();
    if(!ctx||!key)throw Error('请先打开聊天');
    if(this.chatKey!==key)this.cancel(false);
    this.chapterRetryBusy=true;
    try{
      const memory=readMemory(ctx);
      memory.chapterPauseUntil=0;
      delete memory.chapterError;
      writeMemory(ctx,memory);this.onChange?.();
      await this.maybeChapter(key);
      const current=this.getContext();
      return this.currentKey()===key&&Boolean(current)&&!peekMemory(current).chapterError;
    }finally{
      this.chapterRetryBusy=false;this.abort=null;
      if(this.jobs.length)void this.drain();
      else{this.armRetry();this.onChange?.();}
    }
  }
  async maybeChapter(key){
    const ctx=this.getContext(),cfg=this.getSettings();
    if(!ctx||!cfg.enabled||key!==this.currentKey())return;
    let memory=peekMemory(ctx);
    if(memory.chapterError?.code==='summary_output_truncated'||(memory.chapterPauseUntil||0)>Date.now())return;
    for(let count=0;count<5;count++){
      if(!this.getSettings().enabled||key!==this.currentKey())return;
      const current=this.getContext();
      const plan=nextCompression(peekMemory(current),current.chat,cfg);
      if(!plan)return;
      const controller=new AbortController();this.abort=controller;
      try{
        const kind=plan.level===1?'chapter':plan.level===2?'resummary2':'overview';
        const content=await summarizeChapter(plan.rows,cfg,kind,current,controller.signal);
        if(key!==this.currentKey()||controller.signal.aborted)return;
        const latest=this.getContext();
        memory=commitCompression(peekMemory(latest),latest.chat,plan,content);
        memory.chapterPauseUntil=0;delete memory.chapterError;
        writeMemory(latest,memory);this.onChange?.();
      }catch(error){
        if(key!==this.currentKey()||controller.signal.aborted)return;
        const latest=this.getContext(),snapshot=readMemory(latest);
        snapshot.chapterPauseUntil=Date.now()+10*60*1000;
        snapshot.chapterError={
          code:error instanceof ApiFault?error.code:'chapter_error',
          message:error instanceof ApiFault?error.message:'分层压缩未完成，请检查摘要模型及输出设置',
          updatedAt:Date.now()
        };
        writeMemory(latest,snapshot);this.onChange?.();
        return;
      }
    }
  }
}
