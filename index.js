import {createArchiveTool} from './archive-tool.js';
import {createBrowserArchiveLogStore} from './archive-log-store.js';
import {chatScopeKey} from './chat-scope.js';
import {memorySettings,staleHiddenIndices,SETTINGS_KEY,META_KEY,peekMemory,writeMemory,addManual,editManual,removeManual,editGeneratedLeaf,deleteGeneratedLeaf,resumeGeneratedFloor,editGeneratedChapter,deleteGeneratedChapter,mergeEntities,unmergeEntity,rebaseDeletedMessages,correctEntity,clearEntityCorrection,setEntityRemoved,injectionTextWithinBudget} from './core.js';
import {countTokens} from './text-stats.js';
import {SummaryQueue} from './queue.js';
import {listSummaryModels} from './api.js';
import {recall} from './vector-local.js';
import {recallWithDeadline} from './recall-deadline.js';
import {VectorIndexScheduler} from './vector-index-scheduler.js';
import {recallHistory,sourcePreview} from './retrieval-local.js';
import {mountUI} from './ui.js';
import {SummaryFailureNotifier,actionableSummaryFailures} from './notifications.js';
import {refreshAfterInstallOrUpdate,verifyRestoredChat} from './lifecycle.js';
import {ensureStoryMemoryEntry} from './toolbar.js';
import {SPRESET_COMPAT_BUNDLE} from './spreset-compat.js';
import {createGlobalCompatImporter} from './spreset-script-manager.js';
// Pure private ST extension. No external scripts, analytics or dependencies.
let ui,queue,vectorIndexer,failureNotifier,lastChat='',settings;
let lastIndexedRevisionKey='';
let lastInjection={chatKey:'',text:'',at:0};
let installedInjectionScope=null;
let lastGenerationInjection=null;
let knownChatMessages=[];
let injectionRevision=0,hostStopping=false;
let generationInjectionRevision=0;
function rememberChatMessages(){knownChatMessages=[...(getContext()?.chat||[])];}
const getContext=()=>{try{return window.SillyTavern?.getContext?.()||null;}catch{return null;}};
let hostIsGenerating=null;
const compatImporter=createGlobalCompatImporter({bundle:SPRESET_COMPAT_BUNDLE,getContext,
  canWrite:()=>{try{return !hostStopping&&typeof hostIsGenerating==='function'&&!hostIsGenerating();}catch{return false;}},
  notify:result=>{
    if(result.status==='imported')globalThis.toastr?.info?.('已导入全局脚本，默认关闭；使用 SPreset 时可在酒馆助手中启用。','SPreset 兼容补丁');
    else if(result.status==='updated')globalThis.toastr?.info?.('已更新全局兼容脚本，保留原来的启用状态。','SPreset 兼容补丁');
    else if(['write-failed','readback-mismatch','readback-failed'].includes(result.status))globalThis.toastr?.warning?.('无法确认兼容脚本已保存，未标记完成。下次加载会重新检查。','SPreset 兼容补丁');
    else if(result.status==='conflict')globalThis.toastr?.warning?.('检测到同名、重复或已修改的兼容脚本，未自动覆盖。','SPreset 兼容补丁');
  }});
let accountHost;
const archiveTool=createArchiveTool(getContext,getSettings,()=>hostStopping,{
  storage:createBrowserArchiveLogStore(),readHost:()=>accountHost,onChange:()=>ui?.updateArchiveLog?.()
});
function getSettings(){
  return settings??=memorySettings(getContext()?.extensionSettings?.[SETTINGS_KEY]);
}
// The wrapper exported by ST 1.13.x is named getMaxContextSize; in newer ST
// getMaxPromptTokens is the exact generation allowance before other extensions.
async function hostInputBudget(ctx){
  try{
    const host=await import('/script.js');
    const read=host.getMaxPromptTokens||host.getMaxContextSize;
    const n=typeof read==='function'?Number(read()):0;
    if(Number.isFinite(n)&&n>0)return n;
  }catch{/* Unit tests and embedded hosts may not expose the wrapper. */}
  const fallback=Number(ctx?.maxContext);
  return Number.isFinite(fallback)&&fallback>0?fallback:undefined;
}
function warnRestore(error){
  globalThis.toastr?.warning?.(error?.message||'请重新启用插件后恢复已隐藏正文','剧情记忆 · 正文恢复');
}
function restoreForStop(){
  const worker=queue||new SummaryQueue(getContext,()=>({enabled:false}),null,{verifyRestore:verifyRestoredChat});
  worker.cancel(false);
  return worker.restoreAllHidden({stopping:true}).catch(warnRestore);
}
function saveSettings(next){
  const ctx=getContext();if(!ctx?.extensionSettings)throw Error('SillyTavern 设置未就绪');
  const stopping=getSettings().enabled&&next.enabled===false;
  const previousLookup=getSettings().retrieval?.modelLookup===true;
  settings=structuredClone(next);
  archiveTool.register(ctx);
  if(!previousLookup&&archiveTool.status()!=='ready')settings.retrieval.modelLookup=false;
  delete settings.injection.retrieval;
  delete settings.injection.vector;
  ctx.extensionSettings[SETTINGS_KEY]=settings;ctx.saveSettingsDebounced?.();
  if(!settings.enabled)queue?.cancel(false);
  if(!settings.enabled||settings.retrieval?.modelLookup!==true)archiveTool.clear();
  if(vectorIndexer){
    vectorIndexer.cancel();
    lastIndexedRevisionKey='';
    vectorIndexer.schedule();
  }
  inject();
  if(stopping)void restoreForStop();
  else{
    void queue?.protectOriginals(ctx).catch(()=>{});
    queue?.resume();
  }
}
function inject(preserveCurrent=false){
  const ctx=getContext();
  if(!ctx?.setExtensionPrompt)return;
  const chatKey=chatScopeKey(ctx),cfg=getSettings();
  const scope=ctx.chatMetadata;
  // Only a queue refresh in the same chat can retain previously checked content.
  // Settings, message edits and chat switches immediately invalidate old injection.
  const preserve=preserveCurrent&&!hostStopping&&cfg.enabled&&chatKey&&scope&&
    chatKey===lastInjection.chatKey&&scope===installedInjectionScope;
  const revision=++injectionRevision;
  // IN_CHAT=1, depth=10000 inserts at the start of trimmed chat history.
  if(!preserve){
    ctx.setExtensionPrompt('story_memory_injection_v1','',1,10000,false,0,null);
    lastInjection={chatKey,text:'',at:Date.now()};
    installedInjectionScope=scope;
  }
  if(hostStopping||!cfg.enabled)return;
  void hostInputBudget(ctx).then(budget=>injectionTextWithinBudget(peekMemory(ctx),ctx.chat,cfg,[],[],
    text=>countTokens(ctx,text),null,ctx.name1,budget)).then(text=>{
    const live=getContext();
    if(revision!==injectionRevision||chatKey!==chatScopeKey(live)||scope!==live?.chatMetadata)return;
    ctx.setExtensionPrompt('story_memory_injection_v1',text,1,10000,false,0,null);
    lastInjection={chatKey,text,at:Date.now()};
    installedInjectionScope=scope;
  }).catch(()=>{/* A tokenizer failure must never inject an unchecked archive. */});
}
async function injectForGeneration(ctx,cfg,hits,historyHits,memory,isCurrent,budget,abort){
  if(!ctx?.setExtensionPrompt||!isCurrent())return false;
  let usage,text,safe=false;
  for(let pass=0;pass<2;pass++){
    usage={};
    text=await injectionTextWithinBudget(
      memory,ctx.chat,cfg,hits,historyHits,value=>countTokens(ctx,value),usage,ctx.name1,budget);
    if(!isCurrent())return false;
    const live=peekMemory(ctx);
    if(live.revision===memory.revision){
      // Rare: optional recall displaced a hidden floor's full summary. Try
      // the checked no-recall plan rather than cancelling an ordinary send.
      safe=!staleHiddenIndices(live,ctx.chat,usage.coveredFloors,cfg).length;
      if(safe||pass||(!hits.length&&!historyHits.length))break;
    }else if(pass)throw Error('记忆在生成前持续发生变化');
    // A completed leaf/chapter can change the archive during tokenization.
    // Rebuild once from live state; never reuse search hits from an older view.
    memory=live;hits=[];historyHits=[];
  }
  if(!safe){
    // ST already filtered its live message array before interceptors. Don't
    // reinsert raw text and bypass formatter/regex; safely abort this rare race.
    abort?.(true);
    await queue?.protectOriginals(ctx,usage.coveredFloors).catch(()=>{});
    if(isCurrent())globalThis.toastr?.warning?.('记忆预算或来源刚变化，请重试生成；如仍有隐藏原文，可在摘要页恢复。','剧情记忆');
    return false;
  }
  ctx.setExtensionPrompt('story_memory_injection_v1',text,1,10000,false,0,null);
  lastInjection={chatKey:chatScopeKey(ctx),text,at:Date.now()};
  installedInjectionScope=ctx.chatMetadata;
  lastGenerationInjection={...lastInjection,usage};
  return true;
}
function scheduleVectorWhenChanged(force=false){
  const ctx=getContext(),chatKey=chatScopeKey(ctx);if(hostStopping||!chatKey||!vectorIndexer)return;
  const memory=peekMemory(ctx);
  const key=JSON.stringify([chatKey,memory.revision]);
  if(force||key!==lastIndexedRevisionKey){
    lastIndexedRevisionKey=key;
    vectorIndexer.schedule();
  }
}
function afterQueueChanged(){
  scheduleVectorWhenChanged();
  refreshQueueInjection();
  ui?.refresh();refreshButtonStatus();
  if(!queue?.busy)notifyFailures();
}
// Task-only writes retain the memory revision. They update progress, not the prompt.
let lastQueueInjection=null;
function refreshQueueInjection(){
  // The host reads the installed prompt after interceptors return.
  // Keep the foreground write protected until the generation ends or stops.
  if(generationInjectionRevision&&generationInjectionRevision===injectionRevision)return;
  const ctx=getContext(),scope=ctx?.chatMetadata;
  const chatKey=chatScopeKey(ctx),revision=peekMemory(ctx).revision;
  const prev=lastQueueInjection;
  if(!prev||prev.scope!==scope||prev.chatKey!==chatKey||prev.revision!==revision){
    lastQueueInjection={scope,chatKey,revision};
    inject(true);
  }
}
function releaseGenerationInjection(){
  if(!generationInjectionRevision)return;
  generationInjectionRevision=0;
  refreshQueueInjection();
}
function afterMemoryChanged(){
  scheduleVectorWhenChanged(true);
  inject();ui?.refresh(true);refreshButtonStatus();
  // Capture cancellation before the async restore: drain can clear its
  // controller while saving the restored messages.
  const interrupted=queue?.abort?.signal.aborted, ctx=getContext();
  const key=chatScopeKey(ctx), scope=ctx?.chatMetadata;
  void queue?.restoreStale().catch(()=>{}).finally(()=>{
    const live=getContext();
    if(interrupted&&key===chatScopeKey(live)&&scope===live?.chatMetadata)queue.resume();
  });
}
function afterSourceChanged(eventName){
  // Edits, swipe changes and deletions invalidate any in-flight extraction or chapter job.
  queue?.cancel(false);
  vectorIndexer?.cancel();
  const ctx=getContext();
  if(eventName==='MESSAGE_DELETED'&&ctx?.chat&&knownChatMessages.length>ctx.chat.length){
    const before=peekMemory(ctx),rebound=rebaseDeletedMessages(before,knownChatMessages,ctx.chat);
    if(rebound!==before)writeMemory(ctx,rebound);
  }
  rememberChatMessages();
  scheduleVectorWhenChanged(true);
  inject();ui?.refresh();refreshButtonStatus();
  void queue?.restoreStale().catch(()=>{}).finally(()=>queue?.resume());
}
function add(kind,text){
  const ctx=getContext();if(!ctx?.getCurrentChatId?.())throw Error('请先打开聊天');
  const next=addManual(peekMemory(ctx),kind,text);writeMemory(ctx,next);afterMemoryChanged();
}
function edit(kind,id,text){
  const ctx=getContext();if(!ctx)throw Error('聊天未就绪');
  writeMemory(ctx,editManual(peekMemory(ctx),kind,id,text));afterMemoryChanged();
}
function remove(kind,id){
  const ctx=getContext();if(!ctx)throw Error('聊天未就绪');
  writeMemory(ctx,removeManual(peekMemory(ctx),kind,id));afterMemoryChanged();
}
function editLeaf(index,changes){
  const ctx=getContext();if(!ctx?.getCurrentChatId?.())throw Error('请先打开聊天');
  queue.cancel(false);
  writeMemory(ctx,editGeneratedLeaf(peekMemory(ctx),ctx.chat,index,changes));afterMemoryChanged();
}
function deleteLeaf(index){
  const ctx=getContext();if(!ctx?.getCurrentChatId?.())throw Error('请先打开聊天');
  queue.cancel(false);
  writeMemory(ctx,deleteGeneratedLeaf(peekMemory(ctx),ctx.chat,index));afterMemoryChanged();
}
function resumeLeaf(index){
  const ctx=getContext();if(!ctx?.getCurrentChatId?.())throw Error('请先打开聊天');
  writeMemory(ctx,resumeGeneratedFloor(peekMemory(ctx),index));afterMemoryChanged();
}
function editChapter(id,summary){
  const ctx=getContext();if(!ctx?.getCurrentChatId?.())throw Error('请先打开聊天');
  queue.cancel(false);
  writeMemory(ctx,editGeneratedChapter(peekMemory(ctx),ctx.chat,id,summary));afterMemoryChanged();
}
function deleteChapter(id){
  const ctx=getContext();if(!ctx?.getCurrentChatId?.())throw Error('请先打开聊天');
  queue.cancel(false);
  writeMemory(ctx,deleteGeneratedChapter(peekMemory(ctx),ctx.chat,id));afterMemoryChanged();
}
function mergeEntity(kind,fromId,toId){
  const ctx=getContext();if(!ctx?.getCurrentChatId?.())throw Error('请先打开聊天');
  queue.cancel(false);
  writeMemory(ctx,mergeEntities(peekMemory(ctx),ctx.chat,kind,fromId,toId));afterMemoryChanged();
}
function unmergeAlias(kind,fromName){
  const ctx=getContext();if(!ctx?.getCurrentChatId?.())throw Error('请先打开聊天');
  queue.cancel(false);
  writeMemory(ctx,unmergeEntity(peekMemory(ctx),kind,fromName));afterMemoryChanged();
}
function saveEntityCorrection(kind,id,values,locks=null){
  const ctx=getContext();if(!ctx?.getCurrentChatId?.())throw Error('聊天未就绪');
  queue.cancel(false);
  writeMemory(ctx,correctEntity(peekMemory(ctx),ctx.chat,kind,id,values,locks));afterMemoryChanged();
}
function removeEntityCorrection(kind,id){
  const ctx=getContext();if(!ctx?.getCurrentChatId?.())throw Error('聊天未就绪');
  writeMemory(ctx,clearEntityCorrection(peekMemory(ctx),kind,id));afterMemoryChanged();
}
function changeEntityRemoval(kind,id,removed){
  const ctx=getContext();if(!ctx?.getCurrentChatId?.())throw Error('聊天未就绪');
  const before=peekMemory(ctx),next=setEntityRemoved(before,ctx.chat,kind,id,removed);
  queue.cancel(false);
  writeMemory(ctx,next);afterMemoryChanged();
}
async function fetchSummaryModels(config,signal){
  return listSummaryModels(getContext(),config,signal);
}
async function indexNow(){
  if(!vectorIndexer)throw Error('记忆索引未就绪');
  return vectorIndexer.rebuild();
}
async function onGeneration(key,scope){
  const current=()=>{
    const live=getContext();
    return key&&chatScopeKey(live)===key&&live?.chatMetadata===scope;
  };
  if(hostStopping||!getSettings().enabled||!current()||!getContext()?.chat?.length)return;
  await queue.restoreStale(key);
  if(hostStopping||!getSettings().enabled||!current())return;
  await queue.hideCompleted(key);
  // Limit automatic catch-up work and never let a delayed task switch chat.
  if(current()&&getSettings().autoSummary)queue.enqueueAutomatic(5);
}
const skipsRecall=type=>['quiet','impersonate','continue'].includes(String(type||'').toLowerCase());
async function generateInterceptor(_chat,_contextSize,_abort,type){
  try{
    const generationType=String(type||'normal').toLowerCase();
    archiveTool.capturePreambleBoundary(generationType);
    archiveTool.filterPrompt(_chat,generationType);
  }catch{/* Tool cleanup must not interrupt ordinary generation. */}
  if(hostStopping||String(type||'').toLowerCase()==='quiet')return;
  const ctx=getContext(),cfg=getSettings();
  if(!cfg.enabled||!ctx)return;
  const key=chatScopeKey(ctx),scope=ctx.chatMetadata,memory=peekMemory(ctx);
  const revision=++injectionRevision;
  generationInjectionRevision=revision;
  const isCurrent=()=>{
    const live=getContext();
    return revision===injectionRevision&&revision===generationInjectionRevision&&
      key===chatScopeKey(live)&&scope===live?.chatMetadata;
  };
  let installed=false;
  try{
    const latestUser=[...(ctx.chat||[])].reverse().find(x=>x?.is_user&&!x?.is_system);
    const query=String(latestUser?.mes||'');
    let vectors=[];
    if(!skipsRecall(type)&&cfg.vector.enabled&&query.trim()){
      // A slow embedding/rerank API must not stall the next story response.
      // Keep cosine hits if the optional rerank stalls; keywords otherwise continue.
      vectors=await recallWithDeadline((signal,keepFallback)=>recall(ctx,memory,cfg,query,signal,keepFallback));
    }
    if(!isCurrent())return;
    const current=getContext();
    if(latestUser&&!current?.chat?.includes(latestUser))return;
    const activeMemory=current?.chatMetadata?.[META_KEY]===memory?memory:peekMemory(current);
    // An async recall can finish after a correction, deletion, or archival change.
    if(activeMemory.revision!==memory.revision)vectors=[];
    let history=[];
    if(!skipsRecall(type)&&cfg.retrieval?.enabled!==false){
      try{
        history=recallHistory(current,activeMemory,query,vectors,
          cfg.retrieval.maxHits,cfg.retrieval.maxSources??3);
      }catch{/* Damaged indexes must not affect roleplay. */}
    }
    installed=await injectForGeneration(current,cfg,cfg.retrieval?.enabled!==false?[]:vectors,history,activeMemory,isCurrent,
      Number(_contextSize)>0?Number(_contextSize):await hostInputBudget(current),_abort);
  }catch{
    if(isCurrent()){
      ctx.setExtensionPrompt?.('story_memory_injection_v1','',1,10000,false,0,null);
      if(ctx.chat?.some(row=>row?.is_system&&row.extra?.story_memory_hidden)){
        _abort?.(true);
        await queue?.protectOriginals(ctx,new Set()).catch(()=>{});
        globalThis.toastr?.warning?.('暂时无法核对记忆与隐藏原文，请重试生成。','剧情记忆');
      }
    }
  }finally{
    if(!installed&&generationInjectionRevision===revision)releaseGenerationInjection();
  }
}
// Extension lifecycle hooks: allow the host manager, but protect active work.
function refreshBlockReason(){
  if(queue?.busy||queue?.chapterRetryBusy)return '剧情记忆正在整理摘要';
  if(queue?.restoring||queue?.hiding)return '剧情记忆正在同步聊天正文';
  if(vectorIndexer?.status()?.busy)return '剧情记忆正在更新向量索引';
  return ui?.getRefreshBlockReason?.()||null;
}
export function storyMemoryOnInstall(){
  compatImporter.invalidate();
  return refreshAfterInstallOrUpdate('安装',{getExtensionBlockReason:refreshBlockReason});
}
export function storyMemoryOnUpdate(){
  compatImporter.invalidate();
  return refreshAfterInstallOrUpdate('更新',{getExtensionBlockReason:refreshBlockReason});
}
export async function storyMemoryOnDisable(){
  compatImporter.stop();
  if(!hostStopping){
    hostStopping=true;
    archiveTool.clear();
    vectorIndexer?.cancel();
    inject();
  }
  await restoreForStop();
}
export const storyMemoryOnDelete=storyMemoryOnDisable;
// SillyTavern calls this by manifest name during user generation.
globalThis.storyMemoryGenerationInterceptor=generateInterceptor;
function notifyFailures(){
  const ctx=getContext();
  if(ctx&&!queue?.busy&&!queue?.chapterRetryBusy)failureNotifier?.notify(ctx,peekMemory(ctx),globalThis.toastr);
}
function refreshButtonStatus(){
  const entry=typeof document==='undefined'?null:document.getElementById('story-memory-open');
  if(!entry)return;
  const ctx=getContext();
  const busy=queue?.busy||queue?.chapterRetryBusy;
  const failed=busy?0:actionableSummaryFailures(ctx,peekMemory(ctx)).length;
  const label=busy?'✦ 剧情记忆 · 整理中':failed?'✦ 剧情记忆 · '+failed+' 项失败':'✦ 剧情记忆';
  const title=failed?'有整理失败的楼层，点击查看':'打开剧情记忆';
  if(entry.textContent!==label)entry.textContent=label;
  if(entry.title!==title)entry.title=title;
}
let mountedEntry=null,mountedHolder=null;
function ensureButton(){
  const entry=ensureStoryMemoryEntry(document,()=>ui?.open());
  const holder=entry?.parentElement;
  if(entry&&(entry!==mountedEntry||holder!==mountedHolder))refreshButtonStatus();
  mountedEntry=entry;mountedHolder=holder;
}
function init(){
  if(hostStopping)return true;
  const ctx=getContext();
  if(!ctx?.eventSource||!ctx?.chatMetadata||!ctx?.extensionSettings)return false;
  getSettings();
  // Install/update hooks may still reference the previous module. Reconcile
  // only in the newly loaded page, once per checked bundle, with bounded retry.
  void import('/script.js').then(host=>{hostIsGenerating=host.isGenerating;compatImporter.start();},
    ()=>compatImporter.start());
  // Same native module already used by ST: no account API request or credentials.
  // Hosts that cannot expose a verified profile keep diagnostics in memory only.
  void import('/scripts/user.js').then(host=>{accountHost=host;ui?.updateArchiveLog?.();}).catch(()=>{});
  archiveTool.register(ctx);
  if(ctx.eventTypes.TOOL_CALLS_PERFORMED)ctx.eventSource.on(ctx.eventTypes.TOOL_CALLS_PERFORMED,invocations=>{try{archiveTool.performed(invocations);}catch{/* No extra side effects on the host chain. */}});
  vectorIndexer=new VectorIndexScheduler(getContext,getSettings,undefined,
    {onStatus:()=>ui?.updateVectorStatus?.()});
  queue=new SummaryQueue(getContext,()=>hostStopping?{enabled:false}:getSettings(),afterQueueChanged,
    {verifyRestore:verifyRestoredChat,hostBudget:hostInputBudget});
  ui=mountUI({archiveLogScopeId:archiveTool.logScopeId,readArchiveLog:archiveTool.readLog,loadArchiveLog:archiveTool.loadLog,archiveLookupAvailability:archiveTool.status,context:getContext,memory:()=>peekMemory(getContext()),settings:getSettings,saveSettings,
    addManual:add,editManual:edit,removeManual:remove,
    correctEntity:saveEntityCorrection,clearEntityCorrection:removeEntityCorrection,setEntityRemoved:changeEntityRemoval,
    lastInjection:()=>lastGenerationInjection,hostBudget:hostInputBudget,vectorStatus:()=>vectorIndexer.status(),
    editLeaf,deleteLeaf,resumeLeaf,editChapter,deleteChapter,mergeEntity,unmergeAlias,queue,indexNow,fetchSummaryModels,
    previewHistory:(ctx,memory,previewCfg)=>{
      const settings=previewCfg||getSettings();
      const query=[...(ctx.chat||[])].reverse().find(x=>x?.is_user&&!x?.is_system)?.mes||'';
      return recallHistory(ctx,memory,query,[],settings.retrieval?.maxHits||5,
        settings.retrieval?.maxSources??3);
    },
    sourcePreview:(ctx,memory,key,limit,offset)=>sourcePreview(ctx,memory,key,limit,offset)});
  for(const name of ['SETTINGS_UPDATED','CHATCOMPLETION_MODEL_CHANGED','MAIN_API_CHANGED']){
    if(ctx.eventTypes[name])ctx.eventSource.on(ctx.eventTypes[name],()=>ui?.updateArchiveLookupStatus?.());
  }
  failureNotifier=new SummaryFailureNotifier(()=>ui?.showFailures?.());
  lastChat=chatScopeKey(ctx);
  rememberChatMessages();
  const onChatChanged=()=>{
    if(hostStopping)return;
    const live=getContext(),now=chatScopeKey(live);
    if(now!==lastChat){
      archiveTool.clear();
      lastChat=now;lastGenerationInjection=null;
      queue.cancel(false);vectorIndexer.cancel();lastIndexedRevisionKey='';ui?.resetChatView?.();
    }
    rememberChatMessages();scheduleVectorWhenChanged();inject();ui?.refresh();ui?.updateArchiveLog?.();refreshButtonStatus();
    void queue.protectOriginals(live).catch(()=>{}).finally(()=>{
      if(now===chatScopeKey(getContext())){queue.resume();notifyFailures();}
    });
  };
  ctx.eventSource.on(ctx.eventTypes.CHAT_CHANGED,onChatChanged);
  ctx.eventSource.on(ctx.eventTypes.GENERATION_ENDED,()=>{
    archiveTool.clear();
    releaseGenerationInjection();
    rememberChatMessages();
    // Short delay lets the host finish persisting the final AI message.
    const live=getContext(), key=chatScopeKey(live), scope=live?.chatMetadata;
    setTimeout(()=>void onGeneration(key,scope),500);
  });
  if(ctx.eventTypes.GENERATION_STOPPED)ctx.eventSource.on(ctx.eventTypes.GENERATION_STOPPED,()=>{archiveTool.clear();releaseGenerationInjection();});
  if(ctx.eventTypes.GENERATION_STARTED)ctx.eventSource.on(ctx.eventTypes.GENERATION_STARTED,async(type,_options,dryRun)=>{
    if(dryRun||hostStopping||String(type||'').toLowerCase()==='quiet')return;
    try{archiveTool.begin(String(type||'normal').toLowerCase());}catch{archiveTool.clear();}
    releaseGenerationInjection();
    // Await recovery before the host filters hidden messages out of the prompt.
    await queue.protectOriginals(getContext()).catch(()=>{});
  });
  for(const name of ['MESSAGE_SENT','MESSAGE_RECEIVED']){
    if(ctx.eventTypes[name])ctx.eventSource.on(ctx.eventTypes[name],rememberChatMessages);
  }
  for(const name of ['MESSAGE_SWIPED','MESSAGE_EDITED','MESSAGE_UPDATED','MESSAGE_DELETED','MESSAGE_SWIPE_DELETED']){
    if(ctx.eventTypes[name])ctx.eventSource.on(ctx.eventTypes[name],()=>afterSourceChanged(name));
  }
  ensureButton();inject();scheduleVectorWhenChanged(true);
  void queue.protectOriginals(ctx).catch(()=>{}).finally(()=>{queue.resume();notifyFailures();});
  // Only rescan the button if the host replaces its quick reply strip.
  let observer=null;
  const attach=()=>{
    const form=document.getElementById('send_form');
    if(!form)return false;
    observer?.disconnect();
    observer=new MutationObserver(()=>ensureButton());
    observer.observe(form,{childList:true,subtree:true});ensureButton();return true;
  };
  attach();
  let tries=0;const timer=setInterval(()=>{
    ensureButton();
    if(!observer)attach();
    if(++tries>60)clearInterval(timer);
  },1000);
  window.addEventListener('pagehide',()=>{
    compatImporter.stop();
    archiveTool.clear();
    queue.cancel();vectorIndexer.cancel();observer?.disconnect();clearInterval(timer);
    ++injectionRevision;
    getContext()?.setExtensionPrompt?.('story_memory_injection_v1','',1,10000,false,0,null);
  });
  return true;
}
function boot(){
  let tries=0;
  const timer=setInterval(()=>{if(init()||++tries>40)clearInterval(timer);},500);
}
if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',boot,{once:true});
else boot();
