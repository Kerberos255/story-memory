import {knowledgePreviewRoles,knowledgePreviewRows} from './knowledge-preview.js';
import {chatScopeKey} from './chat-scope.js';
import {ARCHIVE_LOG_LIMIT} from './archive-log.js';
import {ARCHIVE_LOOKUP_LIMITS,archiveLookupLimits,archiveBudgetShare,DEFAULT_SUMMARY_DELAY,defaultSettings,summaryTimeoutSeconds,SUMMARY_TIMEOUT_DEFAULT,entityNameKey,formatStoryTime,leadingStoryTime,messageFingerprint,userFingerprint,floorUserMessages,deriveState,archiveCollisionLookup,storyLocationState,injectionText,injectionTextWithinBudget,storedSummaryView} from './core.js';
import {createPendingPanel,pendingGroups} from './pending-ui.js';
import {characterCount,countTokens} from './text-stats.js';
import {DEFAULT_SUMMARY_PROMPT,DEFAULT_CHAPTER_PROMPT,DEFAULT_RESUMMARY2_PROMPT,DEFAULT_OVERVIEW_PROMPT,effectiveSummaryPrompt,composeL0Prompt,parseHeaderLines} from './api.js';

import {createExtraParametersEditor} from './extra-parameters-ui.js';
import {chevronIcon} from './ui-chevron.js';

const NAV=[['summaries','摘要','book'],['items','物品','package'],['scenes','场景','pin'],
  ['characters','角色','users'],['plans','计划','target'],['settings','设置','sliders']];
const ICONS={
  book:['M4 19.5A2.5 2.5 0 0 1 6.5 17H20','M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2Z','M8 7h8','M8 11h6'],
  package:['m12 3 9 5-9 5-9-5 9-5Z','M3 8v8l9 5 9-5V8','M12 13v8'],
  pin:['M20 10c0 5-8 11-8 11S4 15 4 10a8 8 0 1 1 16 0Z','M12 10h.01'],
  users:['M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2','M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8Z','M22 21v-2a4 4 0 0 0-3-3.87','M16 3.13a4 4 0 0 1 0 7.75'],
  sliders:['M4 7h16','M4 17h16','M9 4v6','M15 14v6'],
  target:['M20 12a8 8 0 1 1-16 0 8 8 0 0 1 16 0Z','M16 12a4 4 0 1 1-8 0 4 4 0 0 1 8 0Z','M12 10v4','M10 12h4'],
  moon:['M20.5 13A8.5 8.5 0 0 1 11 3.5 8.5 8.5 0 1 0 20.5 13Z'],
  sun:['M12 2v2','M12 20v2','M4.93 4.93l1.42 1.42','m17.65 17.65 1.42 1.42','M2 12h2','M20 12h2','m6.35 17.65-1.42 1.42','m19.07 4.93-1.42 1.42','M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8Z'],
  x:['M18 6 6 18','M6 6l12 12'],
  plus:['M12 5v14','M5 12h14'],
  arrow:['M7 17 17 7','M8 7h9v9'],
  pencil:['M12 20h9','M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5Z'],
  trash:['M3 6h18','M8 6V4h8v2','M6 6l1 15h10l1-15','M10 10v7','M14 10v7'],
  check:['M20 6 9 17l-5-5'],
  refresh:['M20 7v5h-5','M4.9 10a7.5 7.5 0 0 1 12.4-4.5L20 9','M4 17v-5h5','M19.1 14a7.5 7.5 0 0 1-12.4 4.5L4 15']
};
const el=(tag,cls,text)=>{
  const result=document.createElement(tag);
  if(cls)result.className=cls;
  if(text!==undefined)result.textContent=String(text);
  return result;
};
const svg=(name)=>{
  if(name==='chevron')return chevronIcon();
  const xmlns='http://www.w3.org/2000/svg',element=document.createElementNS(xmlns,'svg');
  element.setAttribute('viewBox','0 0 24 24');element.setAttribute('aria-hidden','true');
  element.setAttribute('fill','none');element.setAttribute('stroke','currentColor');
  element.setAttribute('stroke-width','1.75');element.setAttribute('stroke-linecap','round');
  element.setAttribute('stroke-linejoin','round');
  for(const d of ICONS[name]||[]){
    const p=document.createElementNS(xmlns,'path');p.setAttribute('d',d);element.append(p);
  }
  return element;
};
function button(label,onClick,cls='sm-btn'){
  const b=el('button',cls,label);b.type='button';b.addEventListener('click',onClick);return b;
}
let fieldHelpId=0;
function fieldWithHelp(title,input,help){
  const wrap=el('div','sm-field'),description=el('small','sm-help',help);
  description.id='sm-field-help-'+(++fieldHelpId);
  input.setAttribute('aria-label',title);
  input.setAttribute('aria-describedby',description.id);
  wrap.append(el('span','sm-field-label',title),input,description);
  return wrap;
}
function field(title,value,type='text',help=''){
  const input=el('input','sm-input');input.type=type;input.value=String(value??'');
  if(type==='number')input.addEventListener('input',()=>input.setAttribute('aria-invalid','false'));
  if(help)return {wrapper:fieldWithHelp(title,input,help),input};
  const wrap=el('label','sm-field');
  wrap.append(el('span','sm-field-label',title),input);
  return {wrapper:wrap,input};
}
let switchHelpId=0;
function switchRow(title,checked,help=''){
  const wrapper=el('div','sm-switch-row'),copy=el('span','sm-switch-copy');
  copy.append(el('strong','',title));
  const control=el('label','sm-switch'),input=el('input');
  input.type='checkbox';input.checked=Boolean(checked);
  input.setAttribute('aria-label',title);
  if(help){
    const description=el('small','sm-help',help);
    description.id='sm-switch-help-'+(++switchHelpId);
    input.setAttribute('aria-describedby',description.id);
    copy.append(description);
  }
  control.append(input,el('span','sm-switch-track'));
  wrapper.append(copy,control);return {wrapper,input,copy};
}
function textArea(value='',rows=4,placeholder=''){
  const area=el('textarea','sm-textarea');area.value=value;area.rows=rows;area.placeholder=placeholder;return area;
}
function sectionTitle(title,description=''){
  const holder=el('div','sm-subheading');
  holder.append(el('h3','',title));
  if(description)holder.append(el('p','',description));return holder;
}

/** Two compact counters shared by prompt and injection previews. */
function textStats(){
  const wrap=el('div','sm-preview-stats'),token=el('strong','sm-preview-stat-value','计算中…');
  const chars=el('strong','sm-preview-stat-value','0');
  for(const [label,value] of [['Token（约）',token],['字符数',chars]]){
    const item=el('div','sm-preview-stat');
    item.append(el('span','sm-preview-stat-label',label),value);wrap.append(item);
  }
  return {wrap,token,chars};
}

// Numeric fields should enforce the same range in the UI and saved settings.
function settingNumber(input,label,min,max,{integer=true,optional=false,fallback,fallbackEdits}={}){
  const raw=String(input.value??'').trim(),value=Number(raw);
  if(optional&&raw===''){input.setAttribute('aria-invalid','false');return null;}
  if(raw===''||!Number.isFinite(value)||(integer&&!Number.isSafeInteger(value))||value<min||value>max){
    if(fallback!==undefined){fallbackEdits?.set(input,fallback);return fallback;}
    input.setAttribute('aria-invalid','true');input.focus?.();
    throw Error(max===Infinity?label+'须为正整数':label+'须为 '+min+' 到 '+max+' 的'+(integer?'整数':'数字'));
  }
  input.setAttribute('aria-invalid','false');
  return value;
}

function settingsFormSnapshot(root){
  const entries=[];
  const visit=node=>{
    if(node?.getAttribute?.('data-sm-extra-editor')==='')return;
    const tag=String(node?.tagName||node?.tag||'').toLowerCase();
    const aria=node?.getAttribute?.('aria-label')||node?.attrs?.['aria-label'];
    if(['input','textarea','select'].includes(tag)&&aria!=='选择摘要模型'){
      entries.push([tag,node.type==='checkbox'?'checked':String(node.type||''),
        node.type==='checkbox'?Boolean(node.checked):String(node.value??'')]);
    }
    for(const child of node?.children||[])visit(child);
  };
  visit(root);
  return JSON.stringify(entries);
}
const chapterLabel=level=>level===1?'章节回顾':level===2?'阶段回顾':'长期回顾';

export function mountUI(api){
  const host=el('div');host.id='story-memory-host';host.style.display='contents';document.body.append(host);
  const shadow=host.attachShadow({mode:'open'}),style=el('link');
  style.rel='stylesheet';style.href=new URL('./style.css',import.meta.url).href;shadow.append(style);
  const dialog=el('dialog','sm-dialog');dialog.setAttribute('aria-label','剧情记忆');shadow.append(dialog);
  const top=el('header','sm-topbar'),mark=el('div','sm-brand-mark','✦'),brand=el('div','sm-brand');
  brand.append(mark,el('span','sm-brand-name','剧情记忆'));
  const topActions=el('div','sm-top-actions');
  const themeButton=button('',()=>toggleTheme(),'sm-icon-button'),close=button('',()=>open(false),'sm-icon-button');
  themeButton.setAttribute('data-testid','theme-toggle');
  close.append(svg('x'));close.setAttribute('aria-label','关闭');close.title='关闭';
  topActions.append(themeButton,close);top.append(brand,topActions);
  const layout=el('div','sm-layout'),nav=el('nav','sm-nav'),body=el('main','sm-content');
  layout.append(nav,body);dialog.append(top,layout);
  let active=false,page='summaries',notice='',settingsOpen=new Set(),vectorStatusField=null;
  let syncArchiveLookupStatus=()=>{};
  const updateArchiveLookupStatus=()=>{if(active&&page==='settings')syncArchiveLookupStatus();};
  const openDetails=new Set(),entityTabs=new Map();
  let showCompletedMetrics=false,timelineSearchTimer=null;
  let dirtyEditor=false,settingsDraft=null,settingsReadDirty=()=>false;
  let timelineView='floor',timelineQuery='';
  const cursors={floor:{},chapter:{}};
  const collectionLimits=new Map(),collectionQueries=new Map();
  let removedPage=null;
  const expandedRemoved=new Set();
  let renderedNavPage=null,scheduledRefresh=null;
  const pendingView={expanded:'failed',all:false,limit:40};
  // Queue progress must not replace an in-progress form or destroy nested dialogs.
  body.addEventListener('input',e=>{
    const tag=String(e.target?.tagName||e.target?.tag||'').toLowerCase();
    if(['textarea','input','select'].includes(tag)&&e.target?.type!=='search')dirtyEditor=true;
  });
  let saveToast=null,saveToastTimer=null;
  let theme='dark';
  try{theme=localStorage.getItem('story-memory-theme')==='light'?'light':'dark';}catch{}
  const updateTheme=()=>{
    dialog.dataset.theme=theme;
    themeButton.replaceChildren(svg(theme==='dark'?'sun':'moon'));
    const label=theme==='dark'?'切换到明亮主题':'切换到暗色主题';
    themeButton.setAttribute('aria-label',label);themeButton.title=label;
  };
  const toggleTheme=()=>{
    theme=theme==='dark'?'light':'dark';
    try{localStorage.setItem('story-memory-theme',theme);}catch{}
    updateTheme();
  };
  updateTheme();
  function clearSaveToast(){
    if(saveToastTimer!==null){clearTimeout(saveToastTimer);saveToastTimer=null;}
    saveToast?.remove();saveToast=null;
  }
  const showNotice=(message)=>{
    clearSaveToast();
    notice=String(message||'');
    if(!active)return;
    const old=body.querySelector('.sm-notice');if(old)old.remove();
    if(notice){const toast=el('div','sm-notice',notice);body.prepend(toast);}
  };
  function showSaveSuccess(message='设置已保存'){
    if(!active)return;
    clearSaveToast();notice='';
    body.querySelector('.sm-notice')?.remove();
    const toast=el('div','sm-save-toast');
    toast.setAttribute('role','status');toast.setAttribute('aria-live','polite');
    const mark=el('span','sm-save-toast-mark');mark.append(svg('check'));
    toast.append(mark,el('span','sm-save-toast-text',message));
    dialog.append(toast);saveToast=toast;
    saveToastTimer=setTimeout(()=>{if(saveToast===toast)clearSaveToast();},2000);
  }
  function confirmLeaveSettings(){
    if(page!=='settings'||!settingsReadDirty())return true;
    return typeof globalThis.window?.confirm==='function'&&
      globalThis.window.confirm('设置有尚未保存的修改，离开将丢弃这些修改。确定放弃吗？');
  }
  dialog.addEventListener('cancel',e=>{e.preventDefault();if(recordOverlay)closeRecordModal();else open(false);});
  dialog.addEventListener('click',e=>{
    if(e.target!==dialog)return;
    const rect=dialog.getBoundingClientRect();
    if(e.clientX<rect.left||e.clientX>rect.right||e.clientY<rect.top||e.clientY>rect.bottom){
      if(recordOverlay)closeRecordModal();else open(false);
    }
  });
  function open(value=true){
    if(value){
      active=true;if(!dialog.open)dialog.showModal();
      dirtyEditor=false;render();close.focus();
    }else{
      if(!confirmLeaveSettings())return;
      clearSaveToast();closeRecordModal(false);
      settingsDraft=null;settingsReadDirty=()=>false;
      active=false;dirtyEditor=false;if(dialog.open)dialog.close();
      if(scheduledRefresh!==null){globalThis.cancelAnimationFrame?.(scheduledRefresh);scheduledRefresh=null;}
      body.replaceChildren();nav.replaceChildren();renderedNavPage=null;
      api.onClose?.();
    }
  }
  function title(text,subtitle='',action=null){
    const header=el('div','sm-page-heading'),caption=el('div','sm-page-title');
    caption.append(el('h2','',text));
    if(subtitle)caption.append(el('p','',subtitle));
    header.append(caption);
    if(action)header.append(action);
    body.append(header);
  }
  function emptyState(icon,titleText,description){
    const box=el('div','sm-empty');
    const mark=el('span','sm-empty-icon');mark.append(svg(icon));
    box.append(mark,el('strong','',titleText),el('p','',description));body.append(box);
  }
  // Keep generated summaries read-only in the timeline. Edit/delete are
  // separate dialogs layered over the existing SillyTavern extension dialog.
  let recordOverlay=null,recordReturnFocus=null,refreshLog=null;
  function closeRecordModal(refocus=true){
    if(!recordOverlay)return;
    recordOverlay.remove();recordOverlay=null;refreshLog=null;
    layout.inert=false;top.inert=false;
    const target=recordReturnFocus;recordReturnFocus=null;
    if(refocus)target?.focus?.();
  }
  function openRecordModal(entry,type,mode,trigger){
    closeRecordModal(false);
    recordReturnFocus=trigger||null;
    const isFloor=type==='floor',isDelete=mode==='delete';
    const overlay=el('div','sm-record-modal-overlay');
    recordOverlay=overlay;
    const panel=el('section','sm-record-modal');
    panel.setAttribute('role','dialog');
    panel.setAttribute('aria-modal','true');
    const modalTitle=el('h3','sm-record-modal-title',
      (isDelete?'删除':'编辑')+(isFloor?' #'+entry.sourceIndex+' 楼摘要':' '+chapterLabel(entry.level)));
    modalTitle.id='sm-record-modal-heading';
    panel.setAttribute('aria-labelledby',modalTitle.id);
    const head=el('div','sm-record-modal-head');
    const x=button('',()=>closeRecordModal(),'sm-record-modal-close');
    x.append(svg('x'));x.setAttribute('aria-label','关闭弹窗');
    head.append(modalTitle,x);
    const content=el('div','sm-record-modal-body');
    const footer=el('div','sm-record-modal-footer');
    const cancel=button('取消',()=>closeRecordModal(),'sm-btn');
    const action=isDelete?button('确认删除',()=>{
      try{
        if(isFloor)api.deleteLeaf(entry.sourceIndex);
        else api.deleteChapter(entry.id);
        closeRecordModal(false);render();showNotice('摘要已删除');
      }catch(e){error.textContent=e?.message||'删除失败';}
    },'sm-btn sm-record-modal-danger'):button('保存修改',()=>{
      if(!editor.value.trim()){error.textContent='摘要正文不能为空';editor.focus?.();return;}
      try{
        if(isFloor)api.editLeaf(entry.sourceIndex,{summary:editor.value,time:time.input.value,location:place.input.value});
        else api.editChapter(entry.id,editor.value);
        closeRecordModal(false);render();showNotice('修改已保存');
      }catch(e){error.textContent=e?.message||'保存失败';}
    },'sm-btn sm-btn-primary');
    const error=el('p','sm-record-modal-error');
    error.setAttribute('role','alert');
    let editor=null,time=null,place=null;
    if(isDelete){
      content.append(el('p','sm-record-modal-warning','确定删除这条摘要吗？'));
      content.append(el('p','sm-record-modal-explain',isFloor
        ?'将删除此楼层摘要及其提取的物品、场景、角色等状态变化，并使依赖它的上层回顾失效。'
        :'依赖它的上层回顾将失效，下层内容保留；相同的分层组合不会自动再生成。'));
      content.append(el('p','sm-record-modal-safe','原始聊天不会删除。'+(isFloor?'该楼不会自动生成摘要，可在「已删除／跳过的摘要」中手动重新摘要。':'')));
    }else{
      const summaryField=el('label','sm-field');
      summaryField.append(el('span','sm-field-label','剧情摘要'));
      editor=textArea(entry.summary,6,'输入整理后的剧情摘要…');
      editor.setAttribute('aria-label',isFloor?'编辑楼层摘要':'编辑分层回顾');
      summaryField.append(editor);content.append(summaryField);
      if(isFloor){
        const fields=el('div','sm-grid sm-record-modal-fields');
        time=field('故事时间',formatStoryTime(entry.time||'')||leadingStoryTime(entry.summary),'text');
        place=field('地点',entry.location||'');
        fields.append(time.wrapper,place.wrapper);
        content.append(fields);
        content.append(el('p','sm-record-modal-help','修改正文不改变已提取的状态，但会使依赖它的上层回顾失效。'));
      }
    }
    content.append(error);
    footer.append(cancel,action);panel.append(head,content,footer);overlay.append(panel);dialog.append(overlay);
    layout.inert=true;top.inert=true;
    overlay.addEventListener('click',e=>{if(e.target===overlay)closeRecordModal();});
    overlay.addEventListener('keydown',e=>{
      if(e.key==='Escape'){e.preventDefault();e.stopPropagation?.();closeRecordModal();return;}
      trapFocus(panel,e);
    });
    (isDelete?cancel:editor)?.focus?.();
  }
  function openSourceModal(entry,type,trigger){
    closeRecordModal(false);
    recordReturnFocus=trigger||null;
    const overlay=el('div','sm-record-modal-overlay'),panel=el('section','sm-record-modal sm-source-modal');
    recordOverlay=overlay;
    panel.setAttribute('role','dialog');panel.setAttribute('aria-modal','true');
    const header=el('div','sm-record-modal-head');
    const title=el('h3','sm-record-modal-title','剧情原文');
    title.id='sm-story-source-heading';panel.setAttribute('aria-labelledby',title.id);
    const close=button('',()=>closeRecordModal(),'sm-record-modal-close');
    close.append(svg('x'));close.setAttribute('aria-label','关闭');header.append(title,close);
    const content=el('div','sm-record-modal-body');
    const key=type==='floor'?'floor:'+entry.sourceIndex:entry.id;
    let shown=0;
    const footer=el('div','sm-record-modal-footer');
    const more=button('加载更多',()=>appendSourcePage(),'sm-btn');
    function appendSourcePage(){
      const records=api.sourcePreview?.(api.context(),api.memory(),key,6,shown)||[];
      const page=records.slice(0,5);
      if(!shown&&!page.length)content.append(el('p','sm-help','没有找到可查看的原文。'));
      for(const item of page){
        const label=el('p','sm-field-label','#'+item.index);
        const text=textArea(item.text,8);text.readOnly=true;
        content.append(label,text);
      }
      shown+=page.length;
      more.hidden=records.length<=5;
    }
    footer.append(more,button('关闭',()=>closeRecordModal(),'sm-btn sm-btn-primary'));
    appendSourcePage();
    panel.append(header,content,footer);overlay.append(panel);dialog.append(overlay);
    layout.inert=true;top.inert=true;
    overlay.addEventListener('click',e=>{if(e.target===overlay)closeRecordModal();});
    overlay.addEventListener('keydown',e=>{
      if(e.key==='Escape'){e.preventDefault();e.stopPropagation?.();closeRecordModal();return;}
      trapFocus(panel,e);
    });
    close.focus?.();
  }
  function rememberDetails(node,key){
    if(!key)return node;
    node.open=openDetails.has(key);
    node.addEventListener('toggle',()=>{
      // Detaching a details node can queue a stale toggle event.
      if(node.isConnected===false)return;
      if(node.open){
        openDetails.delete(key);openDetails.add(key);
        if(openDetails.size>240)openDetails.delete(openDetails.values().next().value);
      }else openDetails.delete(key);
    });
    return node;
  }
  function focusableIn(panel){
    return [...panel.querySelectorAll('button, input, textarea, select, summary, a[href], [tabindex]')]
      .filter(node=>!node.disabled&&!node.hidden&&node.getAttribute?.('tabindex')!=='-1'&&
        !node.closest?.('[hidden], [inert]')&&
        (typeof node.getClientRects!=='function'||node.getClientRects().length>0));
  }
  function trapFocus(panel,event){
    if(event.key!=='Tab')return;
    const nodes=focusableIn(panel);
    if(!nodes.length){event.preventDefault();return;}
    const first=nodes[0],last=nodes[nodes.length-1];
    const current=event.target;
    if(event.shiftKey&&(current===first||!nodes.includes(current))){
      event.preventDefault();last.focus?.();
    }else if(!event.shiftKey&&(current===last||!nodes.includes(current))){
      event.preventDefault();first.focus?.();
    }
  }
  const hiddenSourceTag=[{label:'原文已隐藏 · 不发送'}];
  const floorLabels=indices=>{
    const sorted=[...new Set(indices)].sort((a,b)=>a-b),labels=[];
    for(let i=0;i<sorted.length;){
      const first=sorted[i];let last=first;
      while(sorted[++i]===last+1)last=sorted[i];
      labels.push('#'+first+(first===last?'':'–#'+last));
    }
    return labels.join('、');
  };
  function recordCards(heading,entries,extract,type=null,detailFactory=null,options={}){
    if(!entries.length)return;
    const target=options.container||body,scope=options.scope||type||heading;
    if(!options.hideHeading)target.append(sectionTitle(heading));
    const list=el('div','sm-record-list'+(options.timeline?' is-timeline':'')+(options.inventory?' is-inventory':''));
    if(options.inventory){
      const labels=el('div','sm-inventory-head');
      labels.setAttribute('aria-hidden','true');
      labels.append(el('span','','名称'),el('span','','归属 · 位置'),el('span','','状态'));
      list.append(labels);
    }
    for(const entry of entries){
      const value=extract(entry);
      const key=scope==='floor'?'floor:'+entry.sourceIndex:
        scope+':'+(entry.entity_id||entry.id||entry.sourceIndex);
      const details=rememberDetails(el('details','sm-record'),key);
      details.setAttribute('data-record-key',key);
      if(value.level)details.setAttribute('data-level',String(value.level));
      const head=el('summary','sm-record-head');
      const headingCopy=el('span','sm-record-heading');
      const titleRow=el('span','sm-record-title-row');
      if(value.level)titleRow.append(el('span','sm-level-tag is-l'+Math.min(3,value.level),'L'+value.level));
      titleRow.append(el('span','sm-record-label',value.title));
      if(value.tags?.length){
        const badges=el('span','sm-card-chips');
        for(const item of value.tags.slice(0,3)){
          const chip=el('span','sm-meta-chip'+(item.tone?' is-'+item.tone:''),item.label);
          badges.append(chip);
        }
        titleRow.append(badges);
      }
      headingCopy.append(titleRow);
      if(value.subtitle)headingCopy.append(el('small','sm-record-subtitle',value.subtitle));
      if(value.secondary)headingCopy.append(el('small','sm-record-subtitle sm-collection-secondary',value.secondary));
      head.append(headingCopy);
      if(options.inventory){
        const place=el('span','sm-inventory-place'+(value.place?'':' is-empty'),value.place||'');
        if(!value.place)place.setAttribute('aria-hidden','true');
        head.append(place);
      }
      if(value.status){
        const done=/^(?:已完成|完成|已解决|已关闭|已取消|已放弃|done|completed|resolved|closed|cancelled)$/i.test(String(value.status).trim());
        head.append(el('span','sm-record-status'+(done?' is-complete':''),value.status));
      }
      if(options.inventory&&!value.status){
        const dash=el('span','sm-inventory-empty-status','—');dash.setAttribute('aria-hidden','true');head.append(dash);
      }
      head.append(svg('chevron'));
      if(options.timeline||options.collection||scope==='chapter')head.setAttribute('data-reading-focus',key);
      details.append(head);
      if(value.sourceQuote){
        const source=el('div','sm-plan-source');
        source.append(el('span','sm-entity-fact-label','剧情原文 · #'+value.sourceQuote.floor),
          el('blockquote','sm-plan-quote',value.sourceQuote.text));
        details.append(source);
      }
      if(value.description||(!value.omitEmptyDescription&&!value.facts?.length)){
        if(value.earlierDescription)details.append(el('span','sm-plan-earlier','早期记录'));
        details.append(el('p','sm-record-text',value.description||'暂无详情'));
      }
      if(value.facts?.length){
        const facts=el('div','sm-entity-facts');
        for(const [label,content] of value.facts){
          if(content===undefined||content===null||content==='')continue;
          const fact=el('span','sm-entity-fact');
          fact.append(el('span','sm-entity-fact-label',label+'：'),el('span','sm-entity-fact-value',content));
          facts.append(fact);
        }
        if(facts.children.length)details.append(facts);
      }
      if(value.knowledge?.length){
        const wrap=el('div','sm-knowledge-wrap');
        wrap.append(el('span','sm-knowledge-title','知情边界'));
        const list=el('ul','sm-knowledge-list');
        for(const k of value.knowledge){
          const label={knows:'知道',suspects:'怀疑',believes:'相信',hides:'隐瞒'}[k.stance]||'未分类';
          const row=el('li','sm-knowledge-row');
          const chip=el('span','sm-knowledge-badge',label);
          chip.setAttribute('data-stance',k.stance||'unknown');
          const content=el('span','sm-knowledge-content',k.fact);
          if(k.provenance==='secondhand')content.append(el('small','sm-knowledge-origin','转述'));
          if(k.stance==='believes')content.append(el('small','sm-knowledge-origin','未证实'));
          row.append(chip,content);list.append(row);
        }
        wrap.append(list);details.append(wrap);
      }
      if(value.meta)details.append(el('p','sm-record-state',value.meta));
      if(detailFactory){
        // Most entity cards stay closed. Avoid constructing correction forms,
        // merge pickers and history panels until their details are requested.
        if(options.lazyDetails){
          let hydrated=false;
          const hydrate=()=>{
            if(hydrated||!details.open)return;
            hydrated=true;
            const extra=detailFactory(entry);if(extra)details.append(extra);
          };
          details.addEventListener('toggle',hydrate);
          if(details.open)hydrate();
        }else{
          const extra=detailFactory(entry);if(extra)details.append(extra);
        }
      }
      if(type&&!value.readOnly){
        const actions=el('div','sm-record-actions');
        const edit=button('编辑',()=>openRecordModal(entry,type,'edit',edit),'sm-btn sm-record-edit-button');
        const remove=button('删除',()=>openRecordModal(entry,type,'delete',remove),'sm-btn sm-record-delete-button');
        edit.setAttribute('aria-label','编辑摘要');
        remove.setAttribute('aria-label','删除摘要');
        const source=button('查看原文',()=>openSourceModal(entry,type,source),'sm-btn');
        actions.append(source,edit,remove);details.append(actions);
      }
      list.append(details);
    }
    target.append(list);
  }
  function manualList(kind,entries){
    if(!entries?.length)return;
    body.append(sectionTitle('手动记录'));
    const list=el('div','sm-record-list');
    for(const entry of entries){
      const card=rememberDetails(el('details','sm-record'),'manual:'+kind+':'+entry.id),header=el('summary','sm-record-head');
      header.append(el('span','sm-record-label',entry.text.slice(0,84)),svg('chevron'));
      const editor=textArea(entry.text,4),actions=el('div','sm-row-actions');
      actions.append(button('删除',()=>{
        if(!window.confirm('确定删除这条记录？'))return;
        try{api.removeManual(kind,entry.id);showNotice('已删除');}catch(e){showNotice(e.message);}
      },'sm-btn sm-btn-danger'));
      actions.append(button('保存修改',()=>{
        try{api.editManual(kind,entry.id,editor.value);showNotice('修改已保存');}catch(e){showNotice(e.message);}
      },'sm-btn sm-btn-primary'));
      const inner=el('div','sm-record-edit');inner.append(editor,actions);
      card.append(header,inner);list.append(card);
    }
    body.append(list);
  }
  function manualInput(kind){
    const details=rememberDetails(el('details','sm-manual'),'manual-input:'+kind),head=el('summary','sm-manual-head');
    const left=el('span','sm-manual-title');left.append(svg('plus'),el('span','', '添加记忆'));
    head.append(left,svg('chevron'));details.append(head);
    const area=textArea('',4,'写下需要长期保留的信息…');
    const actionRow=el('div','sm-row-actions'),file=el('input','sm-file');
    file.type='file';file.accept='.txt,.md,text/plain,text/markdown';
    file.addEventListener('change',async()=>{
      const f=file.files?.[0];if(!f)return;
      if(f.size>12000){showNotice('单条记录不能超过 12 KB');return;}
      try{area.value=await f.text();}catch{showNotice('文件读取失败');}
    });
    actionRow.append(file,button('保存记录',()=>{
      try{api.addManual(kind,area.value);showNotice('已保存到当前聊天');}
      catch(e){showNotice(e.message);}
    },'sm-btn sm-btn-primary'));
    const content=el('div','sm-manual-content');content.append(area,actionRow);details.append(content);body.append(details);
  }
  function renderSummary(){
    const ctx=api.context(),mem=api.memory(),cfg=api.settings(),chat=ctx?.chat||[];
    const {timeline,chapters,excludedFloors,excludedChapters}=storedSummaryView(mem,chat);
    const status=pendingGroups(mem,chat,cfg);
    status.complete=timeline.length;
    const busy=Boolean(api.queue.busy||api.queue.chapterRetryBusy);
    const first=!cfg.autoSummary&&!status.complete&&cfg.enabled;
    const action=button(busy?'正在整理':'批量生成摘要',()=>api.queue.enqueueMissing(80),first?'sm-btn':'sm-btn sm-btn-primary');
    action.disabled=busy||!cfg.enabled;
    title('剧情摘要','时间线、章节与重要事件',action);
    if(first&&typeof api.queue.enqueueTrial==='function'){
      const floor=status.pending.at(-1);
      const card=el('section','sm-first-trial');
      const text=el('div','sm-first-trial-copy');
      text.append(el('strong','','首次摘要'));
      const hint=el('p','sm-help');
      if(floor===undefined){
        hint.textContent='有可整理的 AI 回复后，即可生成摘要。';
      }else{
        const route=cfg.api?.mode==='custom'?'独立副 API':'主 API';
        hint.append('使用'+route+' 为最近待处理的 AI ',
          el('span','sm-first-trial-floor','回复 #'+floor),' 生成摘要，不会隐藏原文。');
      }
      text.append(hint);
      const trial=button('生成单条摘要',()=>api.queue.enqueueTrial(floor),'sm-btn sm-btn-primary');
      trial.disabled=busy||floor===undefined;
      card.append(text,trial);body.append(card);
    }
    const fullyDone=status.complete>0&&!status.pending.length&&!busy&&!mem.chapterError;
    const compact=fullyDone&&!showCompletedMetrics;
    if(compact){
      const strip=el('div','sm-status-strip');
      strip.append(el('span','sm-status-dot'),el('strong','',status.complete+' 楼剧情已完成摘要'),
        el('span','sm-status-pill','分层回顾 '+chapters.length+' 段'));
      strip.append(button('展开进度',()=>{
        showCompletedMetrics=true;render();
      },'sm-btn sm-btn-sm'));
      body.append(strip);
    }else if(!status.pending.length){
      const metrics=el('div','sm-metrics');
      for(const [count,label] of [[status.complete,'已摘要'],[status.groups.ready.length,'可自动整理'],
        [status.groups.delay.length,'延迟中'],[chapters.length,'已压缩']]){
        const item=el('div','sm-metric');
        item.append(el('span','sm-metric-number',count),el('span','sm-metric-label',label));metrics.append(item);
      }
      body.append(metrics);
    }
    if(mem.chapterError){
      const alert=el('div','sm-chapter-warning');
      alert.setAttribute('role','alert');
      const reason=el('p','sm-help','分层压缩暂停：'+String(mem.chapterError.message||'请检查摘要模型')+
        '。已有摘要仍然保留。');
      const retry=button('重试分层压缩',async()=>{
        retry.disabled=true;retry.textContent='正在重试…';
        try{
          const ok=await api.queue.retryChapters();
          render();showNotice(ok?'分层压缩已重新检查':'分层压缩仍未完成，请查看错误原因');
        }catch(e){retry.disabled=false;retry.textContent='重试分层压缩';showNotice(e.message||'重试失败');}
      },'sm-btn sm-btn-sm');
      retry.disabled=busy||!cfg.enabled;
      alert.append(reason,retry);body.append(alert);
    }
    const hidden=(ctx?.chat||[]).filter(msg=>msg?.is_system&&msg.extra?.story_memory_hidden).length;
    if(hidden&&(!cfg.summary?.autoHide||!cfg.enabled)){
      const bar=el('div','sm-hidden-restore');
      const explanation=el('p','sm-help','有 '+hidden+' 条原文曾被自动隐藏。恢复只改变聊天中的隐藏标记，不删除摘要。');
      const restore=button('恢复已隐藏正文',async()=>{
        if(!window.confirm('确定恢复 '+hidden+' 条已隐藏的原文吗？\n\n原文将重新参与酒馆上下文计算，长篇聊天可能增加 Token 占用。'))return;
        restore.disabled=true;restore.textContent='正在恢复…';
        try{
          const count=await api.queue.restoreAllHidden();
          render();showNotice('已恢复 '+count+' 条原文；摘要和实体记忆仍保留');
        }catch(e){restore.disabled=false;restore.textContent='恢复已隐藏正文';showNotice(e.message||'恢复失败');}
      },'sm-btn sm-btn-sm');
      bar.append(explanation,restore);body.append(bar);
    }
    if(!compact){
      body.append(createPendingPanel({
        memory:mem,chat:ctx?.chat||[],config:cfg,queue:api.queue,state:pendingView,
        summary:status,chapterCount:chapters.length,rerender:render,notice:showNotice
      }));
      if(fullyDone)body.append(button('收起进度',()=>{
        showCompletedMetrics=false;render();
      },'sm-btn sm-btn-sm sm-collapse-progress'));
    }
    const floors=timeline.slice().reverse(),chapterRows=chapters.slice().reverse();
    const toolbar=el('div','sm-timeline-views'),queryRow=el('div','sm-timeline-search');
    toolbar.setAttribute('role','group');toolbar.setAttribute('aria-label','摘要浏览方式');
    const query=el('input','sm-input');query.type='search';query.placeholder='搜剧情，或输入 #楼层号';
    query.value=timelineQuery;query.setAttribute('aria-label','搜索剧情时间线');
    const timelineRegion=el('div','sm-timeline-region');
    const keyOf=(item,mode)=>mode==='floor'?item.sourceIndex:item.id;
    const refreshTimeline=(focusTarget=null)=>{
      const mode=timelineView,isFloor=mode==='floor',cursor=cursors[mode],size=isFloor?20:10;
      const term=isFloor?timelineQuery.toLocaleLowerCase():'';
      const exact=term.match(/^#([0-9]+)$/);
      const rows=isFloor?(term?floors.filter(e=>exact?e.sourceIndex===Number(exact[1]):
        [e.summary,e.time,e.location].some(x=>String(x||'').toLocaleLowerCase().includes(term))):floors):chapterRows;
      const keys=rows.map(e=>keyOf(e,mode));
      // Remember the visible page, not its ordinal. A new head does not move older pages.
      let start=0;
      if(cursor.keys){
        start=keys.indexOf(cursor.keys[0]);
        if(start<0){
          const index=new Map(keys.map((key,i)=>[key,i]));
          start=cursor.keys.map(key=>index.get(key)).find(i=>i!==undefined)??Math.max(0,Math.min(cursor.offset,keys.length-size));
        }
      }
      if(start===0)cursor.keys=null;
      if(!term&&cursor.seen!==undefined){
        const ahead=keys.indexOf(cursor.seen);
        if(ahead>0)cursor.hasNew=true;
      }
      if(!cursor.keys){
        cursor.seen=keys[0];cursor.hasNew=false;
      }else{
        cursor.keys=keys.slice(start,start+size);cursor.offset=start;
        // Empty after pruning: allow the next nonempty render to follow the newest records.
        if(!cursor.keys.length)cursor.keys=null;
      }
      timelineRegion.replaceChildren();
      queryRow.hidden=!isFloor;
      timelineRegion.setAttribute('aria-label',isFloor?'剧情时间线':'分层回顾');
      for(const [k,control] of viewControls)control.setAttribute('aria-pressed',String(k===mode));
      const visible=rows.slice(start,start+size);
      if(isFloor){
        recordCards('剧情时间线',visible,e=>{
          const hidden=excludedFloors.get(e.sourceIndex);
          return {
            title:'#'+e.sourceIndex,tags:hidden?hiddenSourceTag:null,readOnly:Boolean(hidden),
            subtitle:[
              ['时间',formatStoryTime(e.time)||leadingStoryTime(e.summary)],
              ['地点',e.location]
            ].filter(([,value])=>Boolean(value)).map(([label,value])=>label+'：'+value).join('  ·  '),
            description:e.summary,
            meta:(hidden?'隐藏的原文：'+floorLabels(hidden)+' · ':'')+
              '本楼层更新：物品 '+(e.delta?.items?.length||0)+' · 场景 '+(e.delta?.scenes?.length||0)+
              ' · 角色 '+(e.delta?.characters?.length||0)+' · 计划 '+(e.delta?.plans?.length||0)
          };
        },'floor',null,{container:timelineRegion,timeline:true,scope:'floor',hideHeading:true});
      }else{
        recordCards('分层回顾',visible,c=>{
          const hidden=excludedChapters.get(c.id);
          return {
            title:chapterLabel(c.level),subtitle:c.children.length+' 段 · '+String(c.summary||'').split(/\r?\n/,1)[0].slice(0,45),
            description:c.summary,level:c.level,tags:hidden?hiddenSourceTag:null,readOnly:Boolean(hidden),
            meta:hidden?'隐藏的原文：'+floorLabels(hidden):''
          };
        },'chapter',null,{container:timelineRegion,scope:'chapter',hideHeading:true});
      }
      if(!visible.length&&(!isFloor||term)){
        const requested=exact?Number(exact[1]):null;
        const msg=requested===null?null:ctx?.chat?.[requested];
        timelineRegion.append(el('p','sm-help',!isFloor?'还没有分层回顾。':messageFingerprint(msg)
          ?'#'+requested+' 没有可显示的摘要，可查看整理进度或已删除／跳过的摘要。':'未找到匹配的剧情摘要。'));
      }
      if(rows.length>size||start>0){
        const pager=el('div','sm-timeline-pager');
        const move=(offset,nextFocus)=>{
          cursor.keys=offset?keys.slice(offset,offset+size):null;
          cursor.offset=offset;refreshTimeline(nextFocus);
        };
        const newer=button('较新',()=>move(Math.max(0,start-size),'newer'),'sm-btn sm-btn-sm');
        const older=button('更早',()=>move(start+size,'older'),'sm-btn sm-btn-sm');
        const latest=button('回到最新',()=>move(0,'newer'),'sm-btn sm-btn-sm');
        newer.disabled=start===0;older.disabled=start+size>=rows.length;
        const status=el('span','sm-timeline-count',(start+1)+'–'+(start+visible.length)+' / '+rows.length);
        status.setAttribute('role','status');status.tabIndex=-1;
        for(const [id,control] of [['newer',newer],['older',older],['latest',latest],['page-status',status]])
          control.setAttribute('data-reading-focus',id);
        pager.append(newer,status,older);
        if(start>0&&!term)pager.append(latest);
        if(cursor.hasNew&&!term)pager.append(el('span','sm-help','有新记录'));
        timelineRegion.prepend(pager);
        if(focusTarget)(focusTarget==='older'&&!older.disabled?older:focusTarget==='newer'&&!newer.disabled?newer:status).focus?.();
      }
    };
    const viewControls=[['floor','剧情时间线'],['chapter','分层回顾']].map(([mode,label])=>{
      const control=button(label,()=>{timelineView=mode;refreshTimeline();},'sm-btn sm-btn-sm');
      control.setAttribute('data-reading-focus','view-'+mode);
      toolbar.append(control);return [mode,control];
    });
    const captureQuery=()=>{
      const value=query.value.trim();
      if(value!==timelineQuery){
        timelineQuery=value;cursors.floor={};
        if(/^#[0-9]+$/.test(value))openDetails.add('floor:'+Number(value.slice(1)));
      }
    };
    const applyQuery=(focus=false)=>{
      if(timelineSearchTimer!==null){clearTimeout(timelineSearchTimer);timelineSearchTimer=null;}
      captureQuery();
      if(focus)openDetails.add('floor:'+Number(timelineQuery.slice(1)));
      refreshTimeline();
      if(focus)timelineRegion.querySelector('summary')?.focus?.();
    };
    query.addEventListener('input',()=>{
      captureQuery();
      if(timelineSearchTimer!==null)clearTimeout(timelineSearchTimer);
      timelineSearchTimer=setTimeout(()=>{timelineSearchTimer=null;
        if(query.isConnected!==false)refreshTimeline();
      },150);
    });
    query.addEventListener('keydown',e=>{if(e.key==='Enter'){e.preventDefault();applyQuery(/^#[0-9]+$/.test(query.value.trim()));}});
    queryRow.append(query,button('搜索',()=>applyQuery(/^#[0-9]+$/.test(query.value.trim())),'sm-btn'));
    queryRow.append(button('清空',()=>{query.value='';applyQuery();query.focus?.();},'sm-btn'));
    body.append(toolbar,queryRow,timelineRegion);refreshTimeline();
    const incomplete=timeline.filter(e=>e.archivesIncomplete&&!excludedFloors.has(e.sourceIndex));
    if(incomplete.length){
      const panel=el('div','sm-pending-box'),heading=el('div','sm-pending-heading'),row=el('div','sm-pills');
      heading.append(el('strong','','档案未完整整理'),el('span','sm-pending-count',incomplete.length+' 楼'));
      const help=el('p','sm-help','摘要已保留，原文未隐藏。可重新整理对应楼层。');
      for(const entry of incomplete){
        const i=entry.sourceIndex,busy=api.queue.activeIndex===i||api.queue.jobs?.some(job=>job.index===i);
        const retry=button('#'+i+' · '+(busy?'整理中':'重新整理'),()=>api.queue.retryArchives(i),'sm-pill');
        retry.disabled=!cfg.enabled||busy;
        row.append(retry);
      }
      panel.append(heading,help,row);
      const latest=incomplete.map(e=>[e.sourceIndex,mem.tasks?.[e.sourceIndex]])
        .filter(([,task])=>task?.status==='failed').sort((a,b)=>(b[1].updatedAt||0)-(a[1].updatedAt||0))[0];
      if(latest)panel.append(el('p','sm-help', '#'+latest[0]+(latest[1].code==='archive_retry_incomplete'?' 未补齐，已保留原结果。':' 重新整理失败，已保留原结果。')));
      body.append(panel);
    }
    const skipped=Object.keys(mem.skippedFloors||{}).map(Number).filter(i=>
      mem.skippedFloors[i]?.fingerprint===messageFingerprint(ctx?.chat?.[i])&&
      mem.skippedFloors[i]?.userFingerprint===userFingerprint(ctx.chat,i)).sort((a,b)=>a-b);
    if(skipped.length){
      const panel=el('div','sm-pending-box'),heading=el('div','sm-pending-heading');
      heading.append(el('strong','','已删除／跳过的摘要'),el('span','sm-pending-count',skipped.length+' 楼'));
      const row=el('div','sm-pills');
      for(const i of skipped){
        const retry=button('#'+i+' · 重新摘要',()=>{
          if(!api.settings().enabled)return;
          try{api.resumeLeaf(i);api.queue.enqueue([i]);showNotice('已重新加入摘要队列');}
          catch(e){showNotice(e.message||'恢复失败');}
        },'sm-pill');
        retry.disabled=!cfg.enabled;
        if(retry.disabled)retry.title='请先启用剧情记忆';
        row.append(retry);
      }
      panel.append(heading,row);body.append(panel);
    }
    manualList('summaries',mem.manual.summaries);
    if(!timeline.length&&!mem.manual.summaries.length)emptyState('book','还没有剧情摘要',cfg.enabled
      ?'有可整理的楼层后，可点「批量生成摘要」，也可手动添加记忆。':'启用剧情记忆后可整理楼层。');
    manualInput('summaries');
  }
  function disclosureHeading(label){
    const head=el('summary','sm-entity-history-heading');
    head.append(el('span','',label),svg('chevron'));
    return head;
  }
  function mergeRecordLabels(entries){
    const seen=new Set(),duplicates=new Set();
    for(const entry of entries){
      const key=entityNameKey(entry.name);
      if(seen.has(key))duplicates.add(key);
      seen.add(key);
    }
    return entry=>{
      if(!duplicates.has(entityNameKey(entry.name)))return entry.name;
      const floor=entry.history?.[0]?.floor??entry.sourceIndex;
      const label=[Number.isSafeInteger(floor)?'#'+floor:'',entry.owner||entry.location||''].filter(Boolean).join(' · ');
      return label?entry.name+'（'+label.slice(0,60)+'）':entry.name;
    };
  }
  function entityMergeControl(kind,entry,entries,aliases){
    if(entries.length<2&&!aliases.length)return null;
    const panel=el('div','sm-entity-panel-content');
    const inside=el('div','sm-entity-merge-content');
    if(entries.length>1){
      inside.append(el('p','sm-entity-hint','确认两条记录属于同一实体后再合并；不会修改原始摘要。'));
      const controls=el('div','sm-entity-controls');
      const picker=el('select','sm-input sm-select');
      picker.setAttribute('aria-label','合并到哪条记录');
      const blank=el('option','','选择同一实体…');blank.value='';picker.append(blank);
      const recordLabel=mergeRecordLabels(entries);
      for(const other of entries){
        if(other.entity_id===entry.entity_id)continue;
        const option=el('option','',recordLabel(other));option.value=other.entity_id;picker.append(option);
      }
      const merge=button('合并到所选记录',()=>{
        if(!picker.value)return showNotice('请先选择目标记录');
        const target=entries.find(x=>x.entity_id===picker.value);
        if(!target)return showNotice('目标实体已变化，请重新打开页面');
        if(!window.confirm('确定将「'+entry.name+'」识别为「'+target.name+'」的同一实体吗？\n合并仅影响当前聊天的记忆呈现，不会删除原始摘要，可撤销。'))return;
        try{api.mergeEntity(kind,entry.entity_id,target.entity_id);showNotice('已合并同一实体');}
        catch(e){showNotice(e?.message||'合并失败');}
      },'sm-btn');
      controls.append(picker,merge);inside.append(controls);
    }
    if(aliases.length){
      const aliasBox=el('div','sm-entity-aliases');
      aliasBox.append(el('small','sm-help','合并记录'));
      for(const rule of aliases){
        const row=el('div','sm-entity-alias');
        row.append(el('span','',(rule.label??rule.name)+(rule.inactive?'（当前分支未生效）':'')));
        row.append(button('撤销合并',()=>{
          try{api.unmergeAlias(kind,rule.key||rule.name);showNotice('已撤销合并');}
          catch(e){showNotice(e?.message||'撤销失败');}
        },'sm-btn'));
        aliasBox.append(row);
      }
      inside.append(aliasBox);
    }
    panel.append(inside);
    return panel;
  }
  function entityHistoryDetails(entry,inline=false){
    const history=entry.history||[];
    if(!history.length)return el('span');
    const wrap=el(inline?'div':'details',inline?'sm-entity-panel-content':'sm-entity-history');
    if(!inline)wrap.append(disclosureHeading('变更记录 · '+history.length+' 条'));
    const list=el('div','sm-entity-history-list');
    for(const event of history.slice(-12).reverse()){
      const row=el('div','sm-entity-history-row');
      const operation=event.op==='add'?'登记':event.op==='remove'?'移除':'更新';
      row.append(el('strong','', '#'+event.floor+' · '+operation+
        (event.fields?.length?' · '+event.fields.join('、'):'')));
      if(event.evidence)row.append(el('small','', '原文依据：'+event.evidence));
      else if(event.op!=='remove')row.append(el('small','','无可核对引文 · 建议人工确认'));
      list.append(row);
    }
    wrap.append(list);
    const versions=Object.entries(entry.fieldVersions||{});
    if(versions.length){
      const window=el('div','sm-entity-version-list');
      for(const [field,items] of versions){
        const last=items.at(-1);if(!last)continue;
        window.append(el('small','',field+'：#'+last.validFromFloor+' → '+
          (last.validToFloor===null?'当前':'#'+last.validToFloor)+
          (last.evidenceStatus==='verified'?' · 有原文依据':' · 待核对')));
      }
      wrap.append(window);
    }
    return wrap;
  }
  function entityCorrection(kind,entry){
    const fields={items:['name','description','location','owner','status','quantity'],
      scenes:['name','description','location','status'],
      characters:['name','description','location','status','relationship','presence'],
      plans:['name','description','location','status','time']}[kind]||[];
    const labels={name:'名称',description:'说明',location:'位置',owner:'归属',status:'状态',
      quantity:'数量',relationship:'关系',presence:'在场状态',time:'故事时间'};
    const panel=el('div','sm-entity-panel-content');
    const content=el('div','sm-entity-correction-content');
    content.append(el('p','sm-help','来源有效时，锁定值不随新剧情更新。改写或删除来源后，相关纠错可能不再生效。'));
    if(entry.lockConflicts?.length){
      const names=entry.lockConflicts.map(x=>(labels[x.field]||x.field)+'（#'+x.floor+'）').join('、');
      content.append(el('p','sm-help sm-lock-conflict','新剧情与锁定字段不一致：'+names+'。请核对后决定保留锁定值，或解除锁定使用最新提取结果。'));
    }
    const grid=el('div','sm-entity-correction-fields'),inputs={},locks={};
    for(const fieldName of fields){
      const row=el('div','sm-field sm-correction-field'),heading=el('div','sm-correction-field-heading');
      heading.append(el('span','sm-field-label',labels[fieldName]));
      const lockLabel=el('label','sm-lock-field');
      const lock=el('input','sm-lock-checkbox');lock.type='checkbox';
      lock.checked=Boolean(entry.lockedFields?.includes(fieldName));
      lock.setAttribute('aria-label',entry.name+' · 锁定'+labels[fieldName]);
      lockLabel.append(lock,el('span','','锁定'));
      locks[fieldName]=lock;heading.append(lockLabel);row.append(heading);
      let input;
      if(fieldName==='presence'){
        input=el('select','sm-input sm-select');
        for(const [value,label] of [['unknown','未记录'],['present','在场'],['absent','不在场']]){
          const option=el('option','',label);option.value=value;input.append(option);
        }
        input.value=entry[fieldName]||'unknown';
      }else{
        input=el('input','sm-input');input.type=fieldName==='quantity'?'number':'text';
        input.value=String(entry[fieldName]??'');
        if(fieldName==='quantity')input.min='0';
      }
      input.setAttribute('aria-label',entry.name+' · '+labels[fieldName]);
      inputs[fieldName]=input;row.append(input);grid.append(row);
    }
    const actions=el('div','sm-row-actions');
    actions.append(button('保存纠错',()=>{
      try{api.correctEntity(kind,entry.entity_id,
        Object.fromEntries(Object.entries(inputs).map(([k,v])=>[k,v.value])),
        Object.fromEntries(Object.entries(locks).map(([k,v])=>[k,v.checked])));
        dirtyEditor=false;render();showNotice('已更新当前状态');}
      catch(e){showNotice(e.message||'保存失败');}
    },'sm-btn sm-btn-primary'));
    if(entry.manualCorrection||entry.correctionStale)actions.append(button('恢复提取值',()=>{
      try{api.clearEntityCorrection(kind,entry.entity_id);dirtyEditor=false;render();showNotice('已恢复提取值');}
      catch(e){showNotice(e.message||'恢复失败');}
    },'sm-btn'));
    content.append(grid,actions);panel.append(content);
    return panel;
  }
  function entityDrawer(kind,entry,entries,rules){
    const aliases=rules.filter(([,rule])=>rule.targetId?rule.targetId===entry.entity_id:
      entityNameKey(rule.to)===entityNameKey(entry.name)).map(([key,rule])=>({...rule,key}));
    const id=kind+':'+entry.entity_id;
    const sections=[
      ['history','变更记录 · '+(entry.history?.length||0),Boolean(entry.history?.length),()=>entityHistoryDetails(entry,true)],
      ['correction','人工纠错'+(entry.lockedFields?.length?' · 已锁 '+entry.lockedFields.length:
        entry.correctionStale?' · 有未生效项':entry.manualCorrection?' · 已生效':''),true,()=>entityCorrection(kind,entry)],
      ['merge','合并称呼',entries.length>=2||aliases.length>0,()=>entityMergeControl(kind,entry,entries,aliases)]
    ].filter(([, ,enabled])=>enabled);
    const root=el('div','sm-entity-drawer-root'),tabs=el('div','sm-entity-tabs');
    tabs.setAttribute('role','tablist');tabs.setAttribute('aria-label',entry.name+' · 详情选项');
    const panels=el('div','sm-entity-drawers'),controls=[];
    let selected=entityTabs.get(id)||'';
    const update=()=>{
      for(const control of controls){
        const on=selected===control.name;
        control.tab.className='sm-entity-tab'+(on?' is-active':'');
        control.tab.setAttribute('aria-selected',String(on));
        control.panel.hidden=!on;
        if(on&&!control.loaded){
          const content=control.create();if(content)control.panel.append(content);
          control.loaded=true;
        }
      }
    };
    for(const [name,label,,create] of sections){
      const tab=button(label,()=>{
        selected=selected===name?'':name;
        entityTabs.delete(id);entityTabs.set(id,selected);
        if(entityTabs.size>240)entityTabs.delete(entityTabs.keys().next().value);
        update();
      },'sm-entity-tab');
      tab.setAttribute('role','tab');tab.setAttribute('aria-label',label);
      const panel=el('div','sm-entity-drawer');panel.setAttribute('role','tabpanel');
      tabs.append(tab);panels.append(panel);controls.push({name,tab,panel,create,loaded:false});
    }
    update();root.append(tabs,panels);
    if(api.setEntityRemoved)root.append(button('移出档案',()=>{
      try{api.setEntityRemoved(kind,entry.entity_id,true);showNotice('已移出，可在「已移出」恢复。');}
      catch(e){showNotice(e.message||'未能移出档案');}
    },'sm-btn sm-btn-text sm-remove-entry'));
    return root;
  }
  function renderRemovedCollection(kind,heading,state){
    const rows=[...(state.removed?.[kind]||[])].reverse();
    const back=button('返回'+heading,()=>{removedPage=null;render();body.scrollTop=0;
      body.querySelector('.sm-open-removed')?.focus();},'sm-btn sm-btn-text');
    body.classList.add('sm-show-removed');
    title('已移出',heading+' · '+rows.length+' 条',back);
    const list=el('section','sm-removed-list');body.append(list);
    const findCollisions=archiveCollisionLookup([...(state[kind]||[]),...(state.archived?.[kind]||[])]);
    const key='removed:'+kind;
    const paint=()=>{
      list.replaceChildren();
      const limit=collectionLimits.get(key)||30;
      for(const entry of rows.slice(0,limit)){
        const row=el('div','sm-removed-row');row.dataset.entryId=entry.entity_id;
        const copy=el('div','sm-removed-copy');
        copy.append(el('strong','',entry.name));
        const collisions=findCollisions(entry);
        let compare;
        if(collisions.length){
          compare=el('details','sm-removed-compare');compare.open=expandedRemoved.has(entry.entity_id);
          compare.append(el('summary','','有同名记录'));
          const facts=el('ul','sm-removed-facts');
          for(const [i,record] of [entry,...collisions].entries()){
            const floor=Number(record.entity_id.split(':')[1]);
            const note=[Number.isSafeInteger(floor)?'来源 #'+floor:'',record.owner,record.location].filter(Boolean).join(' · ');
            const otherName=i>0&&entityNameKey(record.name)!==entityNameKey(entry.name)?record.name:'';
            facts.append(el('li','',(i===0?'本条：':'同名：')+[otherName,note].filter(Boolean).join(' · ')));
          }
          compare.append(facts);compare.addEventListener('toggle',()=>{
            if(compare.open)expandedRemoved.add(entry.entity_id);else expandedRemoved.delete(entry.entity_id);
          });
        }
        const restore=button('恢复',()=>{
          try{api.setEntityRemoved(kind,entry.entity_id,false);expandedRemoved.delete(entry.entity_id);
            showNotice('已恢复「'+entry.name+'」');
            (body.querySelector('.sm-restore-entry')||body.querySelector('.sm-page-heading button'))?.focus({preventScroll:true});}
          catch(e){showNotice(e.message||'未能恢复档案');}
        },'sm-btn sm-restore-entry');
        restore.setAttribute('aria-label','恢复「'+entry.name+'」');
        row.append(copy,restore);if(compare)row.append(compare);list.append(row);
      }
      if(rows.length>limit)list.append(button('加载更多（还有 '+(rows.length-limit)+' 条）',()=>{
        collectionLimits.set(key,limit+30);paint();
        list.querySelectorAll('.sm-restore-entry')[limit]?.focus();
      },'sm-btn sm-btn-text'));
      if(!rows.length)list.append(el('p','sm-help','暂无已移出的档案。'));
    };
    paint();
  }
  function renderCollection(kind,heading,caption){
    const ctx=api.context(),mem=api.memory(),chat=ctx?.chat||[],state=deriveState(mem,chat);
    if(removedPage===kind){renderRemovedCollection(kind,heading,state);return;}
    const removedCount=state.removed?.[kind]?.length||0;
    title(heading,caption,removedCount?button('已移出 · '+removedCount,()=>{
      removedPage=kind;render();body.scrollTop=0;body.querySelector('.sm-page-heading button')?.focus();
    },'sm-btn sm-btn-text sm-open-removed'):null);
    const location=storyLocationState(state,mem,chat);
    const sceneMatch=kind==='scenes'&&location.name&&
      (state.scenes||[]).find(x=>!x.manual&&entityNameKey(x.name)===entityNameKey(location.name));
    const entries=(state[kind]||[]).filter(x=>!x.manual).sort((a,b)=>{
      if(sceneMatch){const rank=Number(b===sceneMatch)-Number(a===sceneMatch);if(rank)return rank;}
      if(kind==='plans'||kind==='characters')return (b.sourceIndex??-1)-(a.sourceIndex??-1);
      return 0;
    });
    const activeAliasKeys=new Set(state.activeAliasKeys?.[kind]||[]);
    const aliasEntries=Object.entries(mem.entityAliases?.[kind]||{}).filter(([,rule])=>rule);
    const aliasCounts=new Map();
    for(const [,rule] of aliasEntries){
      const name=entityNameKey(rule.name);
      aliasCounts.set(name,(aliasCounts.get(name)||0)+1);
    }
    const rules=aliasEntries.map(([key,rule])=>{
      const sourceFloor=rule.sourceId?.split(':')[1];
      const label=sourceFloor!==undefined&&aliasCounts.get(entityNameKey(rule.name))>1?
        rule.name+'（#'+sourceFloor+'）':rule.name;
      return [key,{...rule,label,inactive:!activeAliasKeys.has(key)}];
    });
    const join=(...values)=>[...new Set(values.filter(Boolean))].join(' · ');
    const extract=x=>{
      const knowledge=new Map();
      if(kind==='characters')for(const k of x.knowledge||[]){
        // Only collapse typographic duplicates. Paraphrases can carry distinct clues.
        const fact=k.fact.normalize('NFKC').trim().replace(/[。.!！]+$/u,'').trim();
        const key=JSON.stringify([k.stance,k.provenance,fact]);
        if(!knowledge.has(key)||(knowledge.get(key).sourceIndex??-1)<=(k.sourceIndex??-1))knowledge.set(key,k);
      }
      const planVersion=kind==='plans'&&x.fieldVersions?.status?.at(-1);
      const planSource=planVersion&&x.status&&planVersion.value===x.status&&
        planVersion.evidenceStatus==='verified'&&planVersion.evidence?
        {floor:planVersion.validFromFloor,text:planVersion.evidence}:null;
      const descriptionFloor=x.fieldVersions?.description?.at(-1)?.validFromFloor;
      const statusInDetails=kind!=='plans'&&x.status&&
        ![x.description,x.owner,x.location,join(x.owner,x.location),x.relationship].includes(x.status);
      let sourceQuote=planSource;
      if(kind==='scenes'&&!x.description&&!statusInDetails&&!x.time){
        for(const {floor,evidence} of (x.history||[]).slice(-12).reverse()){
          if(!evidence||!Number.isSafeInteger(floor))continue;
          const source=[chat[floor],...floorUserMessages(chat,floor)].map(m=>m?.mes||'').join('\n');
          if(source.includes(evidence)){sourceQuote={floor,text:evidence};break;}
        }
      }
      const label=x.lockConflicts?.length?'⚠ 锁定冲突':x.unverifiedFields?.length?'无据变更未采纳':
        x.lockedFields?.length?'已锁定 '+x.lockedFields.length+' 项':'';
      const knownScene=x===sceneMatch,showLocation=kind!=='scenes'||entityNameKey(x.location)!==entityNameKey(x.name);
      const stale=location.unprocessed>(x.sourceIndex??-1);
      return {
        title:x.name,status:kind==='plans'?'':x.status||'',description:x.description||'',
        omitEmptyDescription:true,sourceQuote,
        earlierDescription:Boolean(planSource&&Number.isInteger(descriptionFloor)&&descriptionFloor<planSource.floor),
        subtitle:x.correctionStale?'部分纠错未生效':x.manualCorrection?'人工确认过的记录':'',
        place:kind==='items'?join(x.owner,x.location):'',
        secondary:kind==='plans'?join(x.time,x.location):
          kind==='characters'?join(x.relationship,x.location):kind==='scenes'&&showLocation?x.location:'',
        tags:[
          ...(kind==='items'&&Number.isFinite(x.quantity)?[{label:'×'+x.quantity,tone:'quantity'}]:[]),
          ...(kind==='plans'&&x.kind==='suspense'?[{label:'伏笔',tone:'suspense'}]:[]),
          ...(kind==='characters'&&x.presence==='present'?[{label:stale?'记录在场':'在场',tone:stale?'':'present'}]:
            kind==='characters'&&x.presence==='absent'?[{label:stale?'记录不在场':'不在场'}]:[]),
          ...(knowledge.size?[{label:'知情 '+knowledge.size}]:[]),
          ...(knownScene?[{label:location.confirmed?'当前所在':'最近已知地点',tone:location.confirmed?'present':''}]:[]),
          ...(label?[{label,tone:x.lockConflicts?.length||x.unverifiedFields?.length?'conflict':''}]:[])
        ],
        knowledge:[...knowledge.values()],
        facts:[...(statusInDetails?[['状态',x.status]]:[]),...(kind!=='plans'&&x.time?[['时间',x.time]]:[])]
      };
    };
    const options={scope:'entity:'+kind,lazyDetails:true,collection:true,inventory:kind==='items'};
    const archived=(state.archived?.[kind]||[]).slice().reverse();
    const results=el('section','sm-collection-results');
    const toolbar=el('div','sm-collection-search');
    const input=el('input','sm-input');input.type='search';input.maxLength=160;
    input.placeholder='搜名称、别名或说明';input.setAttribute('aria-label','搜索'+heading+'档案');input.setAttribute('data-collection-search',kind);
    input.value=collectionQueries.get(kind)||'';
    const count=el('p','sm-collection-count');count.setAttribute('aria-live','polite');
    const clear=button('清空',()=>{input.value='';search();input.focus?.();},'sm-btn sm-btn-text');
    toolbar.append(input,clear,count);
    if(entries.length||archived.length)body.append(toolbar);
    body.append(results);
    const normalize=value=>String(value||'').normalize('NFKC').toLowerCase().trim();
    const aliasesById=new Map(),aliasesByName=new Map();
    for(const [,rule] of rules){
      if(rule.inactive)continue;
      const map=rule.targetId?aliasesById:aliasesByName;
      const key=rule.targetId||entityNameKey(rule.to);
      if(!map.has(key))map.set(key,[]);
      map.get(key).push(rule.name);
    }
    let index;
    const buildIndex=()=>new Map([...entries,...archived].map(row=>[row,[
      row.name,...(row.aliases||[]),row.description,
      ...(aliasesById.get(row.entity_id)||[]),...(aliasesByName.get(entityNameKey(row.name))||[])
    ].map(normalize).join(' ')]));
    let searchesActive=60,searchesArchived=30;
    const paint=()=>{
      const query=normalize(input.value),terms=query?query.split(/\s+/):[];
      if(terms.length)index??=buildIndex();
      const matches=row=>terms.every(token=>index.get(row).includes(token));
      const activeRows=terms.length?entries.filter(matches):entries;
      const archivedRows=terms.length?archived.filter(matches):archived;
      const activeLimit=terms.length?searchesActive:collectionLimits.get(kind)||60;
      const archiveKey='archived:'+kind;
      const archiveLimit=terms.length?searchesArchived:collectionLimits.get(archiveKey)||30;
      const visible=activeRows.slice(0,activeLimit);
      clear.hidden=!input.value;
      count.textContent=terms.length
        ?'找到 '+(activeRows.length+archivedRows.length)+' 条 · 含 '+archivedRows.length+' 条归档':'';
      results.replaceChildren();
      recordCards(heading,visible,extract,null,x=>entityDrawer(kind,x,entries,rules),
        {...options,hideHeading:true,container:results});
      if(activeRows.length>activeLimit)results.append(button('加载更多'+heading+'（还有 '+(activeRows.length-activeLimit)+' 条）',()=>{
        if(terms.length)searchesActive+=60;else collectionLimits.set(kind,activeLimit+60);
        paint();
      },'sm-btn sm-btn-text'));
      recordCards('已归档'+heading,archivedRows.slice(0,archiveLimit),x=>({title:x.name,
        subtitle:'归档于 #'+x.retiredAtFloor,
        description:x.description||'这条状态已被后续剧情移除；完整来源仍保存在楼层摘要中。'
      }),null,entityHistoryDetails,{scope:'archive:'+kind,lazyDetails:true,container:results});
      if(archivedRows.length>archiveLimit)results.append(button('加载更多归档（还有 '+(archivedRows.length-archiveLimit)+' 条）',()=>{
        if(terms.length)searchesArchived+=30;else collectionLimits.set(archiveKey,archiveLimit+30);
        paint();
      },'sm-btn sm-btn-text'));
      if(terms.length&&!activeRows.length&&!archivedRows.length)
        results.append(el('p','sm-help sm-collection-no-match','没有匹配的档案，试试其他名字或关键词。'));
    };
    const search=()=>{
      collectionQueries.set(kind,input.value);
      searchesActive=60;searchesArchived=30;paint();
    };
    input.addEventListener('input',event=>{if(!event.isComposing)search();});
    input.addEventListener('compositionend',search);
    paint();
    const warnings=state.ambiguities?.[kind]||[];
    if(warnings.length){
      const notice=el('details','sm-entity-history sm-entity-ambiguity');
      notice.append(el('summary','sm-entity-history-heading','待核对的同名身份 · '+warnings.length+' 条'));
      for(const issue of warnings.slice(-15))notice.append(el('p','sm-help',
        '#'+issue.sourceIndex+' · '+issue.name+'：'+issue.reason));
      body.append(notice);
    }
    const aliases=rules.map(([key,rule])=>({...rule,key}));
    if(entries.length>=2||aliases.length){
      const panel=el('details','sm-manual sm-entity-merge-panel');
      const heading=el('summary','sm-manual-head');
      const label=el('span','sm-manual-title');
      label.append(el('span','','合并同一实体的不同称呼'));
      heading.append(label,svg('chevron'));
      const inside=el('div','sm-manual-content');
      inside.append(el('p','sm-help','确认是同一对象后再合并，之后可以撤销。'));
      if(entries.length>=2){
        const pair=el('div','sm-fields-grid');
        const recordLabel=mergeRecordLabels(entries);
        function entityPicker(titleText){
          const field=el('label','sm-field');
          field.append(el('span','sm-field-label',titleText));
          const picker=el('select','sm-input sm-select');
          const empty=el('option','','请选择…');empty.value='';picker.append(empty);
          for(const row of entries){
            const choice=el('option','',recordLabel(row));choice.value=row.entity_id;picker.append(choice);
          }
          field.append(picker);return {field,picker};
        }
        const from=entityPicker('重复名称'),to=entityPicker('保留的名称');
        from.picker.setAttribute('aria-label','待合并的实体');
        to.picker.setAttribute('aria-label','合并到实体');
        pair.append(from.field,to.field);inside.append(pair);
        inside.append(button('确认合并',()=>{
          if(!from.picker.value||!to.picker.value||from.picker.value===to.picker.value){
            showNotice('请选择两个不同的记录');return;
          }
          const source=entries.find(x=>x.entity_id===from.picker.value);
          const target=entries.find(x=>x.entity_id===to.picker.value);
          if(!source||!target)return;
          if(!window.confirm('确认「'+source.name+'」与「'+target.name+'」指同一实体？合并后以「'+target.name+'」显示，可随时撤销。'))return;
          try{api.mergeEntity(kind,source.entity_id,target.entity_id);showNotice('已合并重复记录');}
          catch(e){showNotice(e.message||'合并失败');}
        },'sm-btn sm-btn-primary sm-entity-merge-confirm'));
      }
      if(aliases.length){
        const ruleList=el('div','sm-entity-alias-list');
        for(const rule of aliases){
          const line=el('div','sm-entity-alias-row');
          line.append(el('span','',(rule.label??rule.name)+' → '+rule.to+(rule.inactive?'（当前分支未生效）':'')));
          line.append(button('撤销合并',()=>{
            try{api.unmergeAlias(kind,rule.key||rule.name);showNotice('已撤销合并');}
            catch(e){showNotice(e.message||'撤销失败');}
          },'sm-btn'));
          ruleList.append(line);
        }
        inside.append(ruleList);
      }
      panel.append(heading,inside);body.append(panel);
    }
    const manual=mem.manual?.[kind]||[];
    manualList(kind,manual);
    if(!entries.length&&!manual.length)emptyState(kind==='plans'?'target':'package',
      '暂无'+heading+'记录','从剧情提取后会显示在这里，也可以手动添加。');
    manualInput(kind);
  }
  function accordion(id,label,description,children){
    const details=el('details','sm-accordion');
    details.open=settingsOpen.has(id);
    const summary=el('summary','sm-accordion-head'),copy=el('span','sm-accordion-copy');
    copy.append(el('strong','',label));
    if(description)copy.append(el('small','',description));
    summary.append(copy,svg('chevron'));
    const content=el('div','sm-accordion-body');content.append(...children);
    details.append(summary,content);
    details.addEventListener('toggle',()=>{if(details.open)settingsOpen.add(id);else settingsOpen.delete(id);});
    return details;
  }
  function grid(...elements){const row=el('div','sm-fields-grid');row.append(...elements);return row;}
  function updateVectorStatus(){
    if(!vectorStatusField)return;
    const info=api.vectorStatus?.();
    if(!info){vectorStatusField.textContent='索引状态：未连接';return;}
    if(!info.enabled)vectorStatusField.textContent='索引状态：语义检索未启用';
    else if(info.error)vectorStatusField.textContent='索引失败：'+String(info.error).slice(0,120)+'；可点击更新索引重试';
    else if(info.busy)vectorStatusField.textContent='索引状态：后台更新中…';
    else if(info.pending)vectorStatusField.textContent='索引状态：等待后台更新';
    else vectorStatusField.textContent='索引状态：已完成本轮同步'+(info.lastCount?' · 最近更新 '+info.lastCount+' 条':'');
  }
  function renderSettings(){
    let cfg=settingsDraft||api.settings();
    title('设置','管理摘要渠道、记忆整理和召回方式');
    const box=el('section','sm-settings'),main=el('div','sm-setting-global');
    const enabled=switchRow('启用剧情记忆',cfg.enabled,'关闭并保存后，停止整理和发送记忆，恢复当前聊天中由插件隐藏的正文。');
    main.append(enabled.wrapper);box.append(main);

    const modeWrap=el('div','sm-field'),modeLabel=el('label','sm-field-label','摘要使用的 API');
    const mode=el('select','sm-input sm-select');
    for(const [value,caption] of [['main','跟随主 API'],['custom','独立副 API']]){
      const option=el('option','',caption);option.value=value;mode.append(option);
    }
    mode.value=cfg.api.mode==='custom'?'custom':'main';
    mode.id='sm-summary-api-mode';modeLabel.htmlFor=mode.id;
    const modeTip=el('span','sm-help','摘要所需的剧情片段由酒馆发送给当前主 API。');
    modeTip.id='sm-summary-api-main-tip';
    modeWrap.append(modeLabel,mode,modeTip);
    const apiUrl=field('API 地址',cfg.api.url,'url');
    const apiKey=field('API 密钥',cfg.api.key||'','password');
    apiKey.input.autocomplete='new-password';
    const modelWrap=el('div','sm-field'),modelLabel=el('label','sm-field-label','模型');
    const modelLine=el('div','sm-model-line'),modelInput=el('input','sm-input');
    modelInput.type='text';modelInput.id='sm-summary-model';modelLabel.htmlFor=modelInput.id;modelInput.value=cfg.api.model||'';modelInput.placeholder='填写模型 ID 或刷新获取';
    const modelPicker=el('select','sm-input sm-select');
    modelPicker.hidden=true;modelPicker.setAttribute('aria-label','选择摘要模型');
    const refreshLabel='刷新模型列表';
    let modelRequest;
    const setModelRefreshBusy=busy=>{
      refreshModels.disabled=busy;
      refreshModels.title=busy?'正在获取模型列表':refreshLabel;
      if(busy)refreshModels.setAttribute('aria-busy','true');
      else refreshModels.removeAttribute('aria-busy');
    };
    const clearModelChoices=()=>{
      modelRequest?.abort();modelRequest=null;
      setModelRefreshBusy(false);
      modelPicker.hidden=true;modelInput.hidden=false;
    };
    const refreshModels=button('',async()=>{
      if(refreshModels.disabled)return;
      const request=new AbortController();
      modelRequest=request;setModelRefreshBusy(true);
      const fields=()=>[apiUrl.input.value,apiKey.input.value,extraEditor.headerSnapshot()];
      const values=fields(),[url,key]=values;
      const isCurrent=()=>modelRequest===request&&mode.value==='custom'&&
        refreshModels.isConnected!==false&&fields().every((value,i)=>value===values[i]);
      try{
        const found=await api.fetchSummaryModels({url,key,headers:parseHeaderLines(extraEditor.readHeaderText())},request.signal);
        if(!isCurrent())return;
        if(!found.length){showNotice('模型列表为空，可手动填写模型 ID');return;}
        modelPicker.replaceChildren();
        const placeholder=el('option','', '选择模型…');placeholder.value='';modelPicker.append(placeholder);
        for(const id of found){const option=el('option','',id);option.value=id;modelPicker.append(option);}
        const manual=el('option','','手动输入模型 ID');manual.value='__manual__';modelPicker.append(manual);
        modelPicker.value=found.includes(modelInput.value)?modelInput.value:'';
        modelPicker.hidden=false;modelInput.hidden=true;
        showNotice('已获取 '+found.length+' 个模型，请选择');
      }catch(e){if(isCurrent())showNotice(e.message||'获取模型列表失败');}
      finally{if(modelRequest===request){modelRequest=null;setModelRefreshBusy(false);}}
    },'sm-btn sm-refresh-models');
    refreshModels.append(svg('refresh'));
    refreshModels.title=refreshLabel;refreshModels.setAttribute('aria-label',refreshLabel);
    modelPicker.addEventListener('change',()=>{
      if(modelPicker.value&&modelPicker.value!=='__manual__')modelInput.value=modelPicker.value;
      modelPicker.hidden=true;modelInput.hidden=false;
    });
    modelLine.append(modelInput,modelPicker,refreshModels);modelWrap.append(modelLabel,modelLine);
    const temp=field('温度',cfg.api.temperature,'number');
    temp.input.min='0';temp.input.max='2';temp.input.step='any';
    const thinking=el('select','sm-input sm-select');
    for(const [value,label] of [['auto','Auto'],['low','Low'],['medium','Medium'],['high','High'],['max','Max']]){
      const option=el('option','',label);option.value=value;thinking.append(option);
    }
    thinking.value=['auto','low','medium','high','max'].includes(cfg.api.thinkLevel)?cfg.api.thinkLevel:'auto';
    const thinkingWrap=fieldWithHelp('Think 等级',thinking,'Auto 使用默认等级；手动选择须模型支持。');
    const max=field('输出上限（可选）',cfg.api.maxTokens??'','number',
      '留空沿用酒馆或服务商的设置；摘要被截断时再填写。');
    max.input.placeholder='自动';max.input.max='65536';max.input.min='256';
    const wait=field('等待时间（秒）',summaryTimeoutSeconds(cfg.api),'number',
      '单次请求，默认 '+SUMMARY_TIMEOUT_DEFAULT+' 秒。');
    wait.input.min='1';
    const tuning=grid(temp.wrapper,thinkingWrap,max.wrapper,wait.wrapper);
    tuning.className+=' sm-api-tuning-grid';
    const customFields=el('div','sm-form-stack');
    customFields.append(apiUrl.wrapper,apiKey.wrapper,modelWrap);

    const extraEditor=createExtraParametersEditor(cfg.api,{el,button,svg,textArea,sectionTitle},{
      onEdit:()=>updateSaveBar(),onHeaderEdit:clearModelChoices,
    });
    const extra=extraEditor.root;

    const updateMode=()=>{
      const custom=mode.value==='custom';
      if(!custom)clearModelChoices();
      customFields.hidden=!custom;modeTip.hidden=custom;extra.hidden=!custom;
      if(custom)mode.removeAttribute('aria-describedby');
      else mode.setAttribute('aria-describedby',modeTip.id);
      temp.wrapper.hidden=!custom;thinkingWrap.hidden=!custom;wait.wrapper.hidden=!custom;
      tuning.classList.toggle('sm-api-tuning-main',!custom);
    };
    for(const control of [apiUrl.input,apiKey.input])control.addEventListener('input',clearModelChoices);
    mode.addEventListener('change',updateMode);updateMode();
    box.append(accordion('api','摘要 API','选择跟随主 API，或配置独立摘要模型',[
      modeWrap,customFields,tuning,extra
    ]));

    const auto=switchRow('自动摘要',cfg.autoSummary,'按延迟楼层自动整理剧情');
    const hide=switchRow('摘要完成后自动隐藏',cfg.summary.autoHide??false,
      '只隐藏已有摘要或回顾完整替代的旧正文。近期正文和无法替代的原文会保留。');
    const recent=field('保留正文',cfg.summary.keepRecent,'number');
    const delay=field('延迟摘要',cfg.summary.delayFloors??DEFAULT_SUMMARY_DELAY,'number');
    recent.input.min='0';recent.input.max='50';delay.input.min='0';delay.input.max='50';
    recent.input.setAttribute('aria-label','保留正文（AI 楼层）');
    delay.input.setAttribute('aria-label','延迟摘要（AI 楼层）');
    const autoPanel=el('section','sm-summary-panel');
    const summaryControl=(toggle,entry,labelText,description)=>{
      const group=el('div','sm-summary-options');
      const card=el('div','sm-summary-number-card');
      const label=el('div','sm-summary-number-copy');
      label.append(el('strong','',labelText),el('small','',description));
      const inputWrap=el('div','sm-summary-input'),unit=el('span','sm-summary-unit','楼');
      inputWrap.append(entry.input,unit);card.append(label,inputWrap);
      group.append(toggle.wrapper,card);
      autoPanel.append(group);
      return card;
    };
    const delayCard=summaryControl(auto,delay,'延迟摘要','最近 AI 楼层暂不摘要');
    summaryControl(hide,recent,'保留正文','自动隐藏时保留最近 N 楼原文');
    const updateAuto=()=>{
      delay.input.disabled=!auto.input.checked;
      delayCard.classList?.toggle('is-disabled',!auto.input.checked);
    };
    auto.input.addEventListener('change',updateAuto);
    updateAuto();

    function levelSetting(level,name,description,value){
      const panel=el('div','sm-level-cell');
      const heading=el('div','sm-level-heading');
      heading.append(el('span','sm-level-badge',level),el('strong','',name));
      const lower=el('div','sm-level-bottom');
      lower.append(el('small','',description));
      const control=el('label','sm-level-input');
      control.setAttribute('aria-label',name+'触发阈值');
      const input=el('input');input.type='number';input.min='0';input.max='100';
      input.value=String(value);input.setAttribute('aria-label',name+'触发阈值');
      input.addEventListener('input',()=>input.setAttribute('aria-invalid','false'));
      control.append(input,el('span','','条'));
      lower.append(control);
      panel.append(heading,lower);
      return {panel,input};
    }
    const leafBatch=levelSetting('L1','章节回顾','合并楼层摘要',cfg.summary.leafBatchThreshold??cfg.summary.chapterEvery??12);
    const second=levelSetting('L2','阶段回顾','合并章节回顾',cfg.summary.resummaryThreshold??6);
    const higher=levelSetting('L3+','长期回顾','浓缩长期主线',cfg.summary.higherResummaryThreshold??3);
    const leafKeep=field('暂不合并的楼层摘要',cfg.summary.leafKeepRecent??3,'number');
    leafKeep.input.min='0';leafKeep.input.max='50';
    const compression=el('section','sm-summary-panel');
    const compHead=el('div','sm-summary-head');
    compHead.append(el('strong','','分层压缩'));
    const pipeline=el('div','sm-level-path');
    for(const [index,token] of ['L0 楼层摘要','L1 章节回顾','L2 阶段回顾','L3+ 长期回顾'].entries()){
      const step=el('span');
      if(index)step.append(el('span','sm-level-arrow','→'));
      step.append(el('span','',token));pipeline.append(step);
    }
    const levelStrip=el('div','sm-level-strip');
    levelStrip.append(leafBatch.panel,second.panel,higher.panel);
    const keepRow=el('div','sm-level-keep');
    const keepLabel=el('div','sm-level-keep-copy');
    keepLabel.append(el('strong','','暂不合并的楼层摘要'),
      el('small','','最近几条楼层摘要暂不并入章节回顾。'));
    keepRow.append(keepLabel);
    const keepControl=el('label','sm-level-input');
    keepControl.setAttribute('aria-label','暂不合并的楼层摘要');
    keepControl.append(leafKeep.input,el('span','','条'));
    keepRow.append(keepControl);
    compHead.append(pipeline);
    compression.append(compHead,levelStrip,keepRow);

    const retries=field('网络失败重试次数',cfg.summary.retry,'number');
    retries.input.min='0';retries.input.max='2';retries.input.step='1';
    const retryRow=el('div','sm-summary-retry'),retryCopy=el('div','sm-summary-retry-copy');
    retryCopy.append(el('strong','','网络失败重试次数'),
      el('small','','设为 0 时，本次任务不追加重试。'));
    const retryControl=el('label','sm-level-input');
    retryControl.setAttribute('aria-label','网络失败重试次数');
    retryControl.append(retries.input,el('span','','次'));
    retryRow.append(retryCopy,retryControl);
    const summaryStack=el('div','sm-summary-stack');
    summaryStack.append(autoPanel,compression,retryRow);
    box.append(accordion('summary','摘要设置','自动摘要、楼层隐藏与分层压缩',[summaryStack]));

    const flags=[['inventory','物品状态'],['scenes','场景地点'],
      ['characters','人物档案'],['plans','计划与伏笔']]
      .map(([key,label])=>[key,switchRow(label,cfg.injection[key]??(key==='plans'))]);
    const flagGroup=el('div','sm-switch-grid');
    flagGroup.append(...flags.map(([,x])=>x.wrapper));
    const budget=field('记忆长度上限（约 Tokens）',cfg.injection.budget,'number',
      '默认 16,000 Tokens，只限制每轮发送的剧情记忆。');
    budget.input.min='400';budget.input.max='18000';budget.input.step='1';
    const shareLabel='档案预算占比';
    const share=field(shareLabel+'（%）',archiveBudgetShare(cfg.injection),'number','优先发送相关档案。');
    share.input.min='0';share.input.max='100';share.input.step='1';
    const archiveEnabled=()=>flags.some(([,row])=>row.input.checked);
    const updateShare=()=>{
      const active=archiveEnabled(),raw=String(share.input.value).trim(),percent=Number(raw);
      const total=Number(budget.input.value);
      share.input.disabled=!active;
      share.wrapper.classList.toggle('is-disabled',!active);
      share.wrapper.children[2].textContent=!active?'开启任一档案类别后可配置。':
        !raw||!Number.isSafeInteger(percent)||percent<0||percent>100?'输入 0 到 100 的整数。':
        percent===0?'不额外预留空间，档案仍可发送。':
        (Number.isSafeInteger(total)&&total>=400&&total<=18000
          ?'约 '+Math.floor(total*percent/100).toLocaleString('zh-CN')+' Tokens 优先给相关档案，余量留给剧情。'
          :'优先给相关档案，余量留给剧情。');
    };
    for(const input of [budget.input,share.input])input.addEventListener('input',updateShare);
    for(const [,row] of flags)row.input.addEventListener('change',updateShare);
    updateShare();
    const previewButton=button('预览发送内容',()=>{
      let budgetValue,recentValue,shareValue;
      try{
        budgetValue=settingNumber(budget.input,'记忆长度上限',400,18000);
        shareValue=archiveEnabled()?settingNumber(share.input,shareLabel,0,100):archiveBudgetShare(cfg.injection);
        recentValue=settingNumber(recent.input,'保留正文',0,50);
      }
      catch(e){showNotice(e.message);return;}
      const previewCfg=structuredClone(cfg);
      previewCfg.enabled=enabled.input.checked;
      previewCfg.summary.keepRecent=recentValue;
      for(const [key,value] of flags)previewCfg.injection[key]=value.input.checked;
      previewCfg.injection.budget=budgetValue;
      previewCfg.injection.archiveShare=shareValue;
      previewCfg.retrieval={...previewCfg.retrieval,enabled:retrievalEnabled.input.checked,
        maxHits:Math.max(1,Math.min(10,Number(recallCount.input.value)||5)),
        maxSources:Math.max(0,Math.min(5,Number(sourceCount.input.value)||0))};
      openInjectionPreview(previewButton,previewCfg);
    },'sm-btn');
    const injectionPanel=accordion('inject','记忆发送','设置发送类别、长度上限与预览',[
      flagGroup,grid(budget.wrapper,share.wrapper),previewButton
    ]);

    const retrievalEnabled=switchRow('启用历史检索',cfg.retrieval?.enabled!==false,
      '开启后，相关历史会随聊天发给主模型。');
    const recallCount=field('最多参考记忆',cfg.retrieval?.maxHits??5,'number');
    recallCount.input.min='1';recallCount.input.max='10';
    const sourceCount=field('最多补充原文',cfg.retrieval?.maxSources??3,'number');
    sourceCount.input.min='0';sourceCount.input.max='5';
    const historyCountFields=grid(recallCount.wrapper,sourceCount.wrapper);
    const updateHistoryFields=()=>{
      const disabled=!retrievalEnabled.input.checked;
      historyCountFields.hidden=disabled;
      recallCount.input.disabled=disabled;
      sourceCount.input.disabled=disabled;
    };
    retrievalEnabled.input.addEventListener('change',updateHistoryFields);
    updateHistoryFields();
    const vector=switchRow('启用语义检索',cfg.vector.enabled,
      '开启后用向量模型召回并发送相关记忆给主模型。');
    const vectorUrl=field('Embedding API 地址',cfg.vector.url||'https://api.siliconflow.cn/v1','url');
    const vectorKey=field('Embedding API 密钥',cfg.vector.key||'','password');
    vectorKey.input.autocomplete='new-password';
    const vectorModel=field('Embedding 模型',cfg.vector.model);
    const topK=field('召回数量 Top-K',cfg.vector.topK,'number');
    const threshold=field('相似度阈值',cfg.vector.threshold,'number');
    threshold.input.min='0';threshold.input.max='1';threshold.input.step='any';
    const rerank=switchRow('启用重排（Rerank）',cfg.vector.rerankEnabled??false,
      '先通过向量筛选候选，再用专用重排模型排序；失败自动回退向量结果');
    const rerankModel=field('重排模型',cfg.vector.rerankModel||'BAAI/bge-reranker-v2-m3');
    const rerankCount=field('重排候选数',cfg.vector.rerankCandidates??15,'number');
    rerankCount.input.min='2';rerankCount.input.max='30';
    const vectorHelp=el('p','sm-help','向量和重排共用 API 地址与密钥。开启语义检索后，摘要、实体和章节将后台分批增量索引；旧聊天首次建立索引可能需要一段时间，不会阻塞正文。下方按钮可立即补齐当前聊天索引。');
    const vectorStatus=el('p','sm-help sm-vector-index-status');
    vectorStatus.setAttribute('role','status');
    vectorStatusField=vectorStatus;updateVectorStatus();
    const vectorActions=el('div','sm-row-actions');
    vectorActions.append(button('更新当前聊天索引',async()=>{
      showNotice('正在更新向量索引…');
      try{const count=await api.indexNow();showNotice('已更新 '+count+' 条记忆');}
      catch(e){showNotice(e?.message||'索引失败，请检查 API 与跨域设置');}
    },'sm-btn'));
    const rerankFields=grid(rerankModel.wrapper,rerankCount.wrapper);
    rerankFields.hidden=!rerank.input.checked;
    rerank.input.addEventListener('change',()=>{rerankFields.hidden=!rerank.input.checked;});
    const rerankSection=el('div','sm-vector-rerank');
    rerankSection.append(rerank.wrapper,rerankFields);
    const historySection=el('section','sm-memory-search-section');
    historySection.append(retrievalEnabled.wrapper,historyCountFields);

    const semanticSection=el('section','sm-memory-search-section');
    semanticSection.append(vector.wrapper);

    const retrievalConfig=(title,subtitle,...contents)=>{
      const details=el('details','sm-memory-retrieval-config');
      const head=el('summary','sm-memory-retrieval-config-head');
      const copy=el('span','sm-memory-retrieval-config-copy');
      copy.append(el('strong','',title),el('small','',subtitle));
      head.append(copy,svg('chevron'));
      const body=el('div','sm-memory-retrieval-config-body');
      body.append(...contents);details.append(head,body);
      return details;
    };
    const vectorConfig=retrievalConfig('向量模型配置','Embedding API、模型与重排参数',
      vectorUrl.wrapper,vectorKey.wrapper,vectorModel.wrapper,
      grid(topK.wrapper,threshold.wrapper),rerankSection,vectorHelp,vectorStatus,vectorActions);
    const syncVectorConfig=()=>{vectorConfig.hidden=!vector.input.checked;};
    vector.input.addEventListener('change',syncVectorConfig);
    syncVectorConfig();
    semanticSection.append(vectorConfig);

    const lookupSection=el('section','sm-memory-search-section');
    const modelLookup=switchRow('启用工具检索',cfg.retrieval?.modelLookup===true,
      'AI 可按需调用工具查档案和摘要。请在酒馆开启「函数调用」，并使用支持工具调用的模型和 API。');
    const lookupCost=el('small','sm-help','只有 AI 用到查档时，才会多发一次主模型请求。');
    lookupCost.id='sm-tool-lookup-cost';
    const lookupStatus=el('small','sm-help sm-tool-lookup-status');
    lookupStatus.id='sm-tool-lookup-status';lookupStatus.setAttribute('role','status');
    modelLookup.copy.append(lookupCost,lookupStatus);
    modelLookup.input.setAttribute('aria-describedby',
      modelLookup.input.getAttribute('aria-describedby')+' '+lookupCost.id+' '+lookupStatus.id);
    const lookupAvailability=()=>api.archiveLookupAvailability?.()??'ready';
    const lookupBlockNotice={
      'host-disabled':'请先在酒馆的「AI 回复配置」中启用函数调用。',
      'group':'工具检索目前仅支持单聊。',
      'unsupported':'当前主模型或 API 通道不支持工具调用。',
      'host-unavailable':'暂时无法确认酒馆的工具调用状态。'
    };
    syncArchiveLookupStatus=()=>{
      const state=lookupAvailability(),wasSaved=api.settings().retrieval?.modelLookup===true;
      modelLookup.input.disabled=state!=='ready';
      if(state!=='ready'&&!wasSaved)modelLookup.input.checked=false;
      const prefix=wasSaved&&state!=='ready'?'工具检索已暂停。':'';
      const text=state==='ready'?'':prefix+(lookupBlockNotice[state]||lookupBlockNotice['host-unavailable']);
      lookupStatus.hidden=!text;
      if(lookupStatus.textContent!==text)lookupStatus.textContent=text;
      syncLookupConfig();
    };
    const lookupLimits=archiveLookupLimits(cfg.retrieval);
    const lookupQueries=field('单次最多查询项数',lookupLimits.maxQueries,'number');
    const lookupCalls=field('每条回复最多调用次数',lookupLimits.maxCalls,'number');
    for(const [control,key] of [[lookupQueries,'maxQueries'],[lookupCalls,'maxCalls']]){
      control.input.min=String(ARCHIVE_LOOKUP_LIMITS[key].min);
      control.input.max=String(ARCHIVE_LOOKUP_LIMITS[key].max);
      control.input.step='1';
    }
    const lookupConfig=retrievalConfig('工具检索配置','设置单次查询项数和每条回复的调用上限',
      grid(lookupQueries.wrapper,lookupCalls.wrapper));
    const logButton=button('查看检索记录',()=>openArchiveLog(logButton),'sm-btn sm-btn-text sm-log-open');
    const syncLookupConfig=()=>{lookupConfig.hidden=logButton.hidden=!modelLookup.input.checked;};
    modelLookup.input.addEventListener('change',syncLookupConfig);
    syncArchiveLookupStatus();
    lookupSection.append(modelLookup.wrapper,lookupConfig,logButton);
    box.append(accordion('retrieval','记忆检索','找回与当前剧情相关的旧信息',[
      historySection,semanticSection,lookupSection
    ]));
    box.append(injectionPanel);

    const extractionSwitches=[['items','提取物品'],['scenes','提取场景'],
      ['characters','提取人物'],['plans','提取计划']]
      .map(([key,label])=>[key,switchRow(label,cfg.extraction?.[key]!==false)]);
    const extractionPanel=el('section','sm-extraction-panel');
    const extractionHeading=el('div','sm-memory-search-heading');
    extractionHeading.append(el('strong','','实体提取'),
      el('small','','关闭后不再新增或更新此类档案，已有档案不变。发送范围在「记忆发送」中设置。'));
    const extractionGrid=el('div','sm-switch-grid sm-extraction-grid');
    extractionGrid.append(...extractionSwitches.map(([,row])=>row.wrapper));
    extractionPanel.append(extractionHeading,extractionGrid);

    const promptConfigs=[
      {key:'summaryFull',name:'楼层摘要与状态提取',desc:'整理本轮剧情，并按所选类别更新档案。',def:DEFAULT_SUMMARY_PROMPT,initial:effectiveSummaryPrompt(cfg)},
      {key:'chapter',name:'章节回顾（L1）',desc:'将楼层摘要整理为章节',def:DEFAULT_CHAPTER_PROMPT,initial:cfg.prompts.chapter||DEFAULT_CHAPTER_PROMPT},
      {key:'resummary2',name:'阶段回顾（L2）',desc:'进一步融合多条章节回顾',def:DEFAULT_RESUMMARY2_PROMPT,initial:cfg.prompts.resummary2||DEFAULT_RESUMMARY2_PROMPT},
      {key:'overview',name:'长期回顾（L3+）',desc:'持续压缩旧剧情，保留长期主线',def:DEFAULT_OVERVIEW_PROMPT,initial:cfg.prompts.overview||DEFAULT_OVERVIEW_PROMPT}
    ];
    const promptEditors=new Map(),promptSections=[extractionPanel];
    for(const spec of promptConfigs){
      const group=el('details','sm-prompt-group'),head=el('summary','sm-prompt-head');
      const label=el('span','sm-prompt-title');
      label.append(el('strong','',spec.name),el('small','',spec.desc));
      head.append(label,svg('chevron'));
      const promptArea=textArea(spec.initial,11);
      promptArea.classList?.add('sm-prompt-textarea');
      const toolbar=el('div','sm-prompt-toolbar');
      toolbar.append(el('small','sm-help','编辑后点击页面底部「保存设置」生效'));
      const promptActions=el('div','sm-prompt-actions');
      promptActions.append(button('恢复默认',()=>{promptArea.value=spec.def;},'sm-btn'));
      if(spec.key==='summaryFull'){
        const preview=button('预览最终提示词',()=>{
          const draft=structuredClone(cfg);
          draft.prompts.summaryFull=promptArea.value.trim();
          draft.extraction={...draft.extraction};
          for(const [key,row] of extractionSwitches)draft.extraction[key]=row.input.checked;
          openL0PromptPreview(preview,composeL0Prompt(draft));
        },'sm-btn');
        promptActions.append(preview);
      }
      toolbar.append(promptActions);
      const content=el('div','sm-prompt-content');content.append(promptArea,toolbar);
      group.append(head,content);promptSections.push(group);
      promptEditors.set(spec.key,promptArea);
    }
    box.append(accordion('prompts','提示配置','自定义楼层摘要与分层回顾提示词',promptSections));

    let draftNote=null;
    const saveBar=el('div','sm-settings-save'),save=button('保存设置',()=>{
      try{
        const next=structuredClone(cfg),fallbackEdits=new Map();
        const readEnabled=(active,control,label,min,max,saved,options={})=>
          settingNumber(control.input,label,min,max,{...options,fallback:active?undefined:saved,fallbackEdits});
        next.enabled=enabled.input.checked;next.autoSummary=auto.input.checked;
        next.api.mode=mode.value==='main'?'main':'custom';
        next.api.url=apiUrl.input.value.trim();next.api.key=apiKey.input.value.trim();
        next.api.model=modelInput.value.trim();
        next.api.temperature=readEnabled(next.api.mode==='custom',temp,'温度',0,2,cfg.api.temperature,{integer:false});
        next.api.thinkLevel=thinking.value;
        const savedOutput=cfg.api.maxTokens==null?'':String(cfg.api.maxTokens);
        next.api.maxTokens=next.api.mode==='custom'||String(max.input.value).trim()!==savedOutput
          ?settingNumber(max.input,'输出上限',256,65536,{optional:true}):cfg.api.maxTokens;
        next.api.timeoutSeconds=readEnabled(next.api.mode==='custom',wait,'等待时间',1,Infinity,
          summaryTimeoutSeconds(settingsDraft?.api??api.settings().api));
        if(next.api.mode==='custom')Object.assign(next.api,extraEditor.read());
        else{
          const savedApi=(settingsDraft??api.settings()).api;
          for(const key of ['include','exclude','headers'])next.api[key]=structuredClone(savedApi[key]);
        }
        next.summary.keepRecent=settingNumber(recent.input,'保留正文',0,50);
        next.summary.delayFloors=readEnabled(next.autoSummary,delay,'延迟摘要',0,50,
          cfg.summary.delayFloors??DEFAULT_SUMMARY_DELAY);
        next.summary.autoHide=hide.input.checked;
        next.summary.leafBatchThreshold=settingNumber(leafBatch.input,'L1 压缩阈值',0,100);
        next.summary.leafKeepRecent=settingNumber(leafKeep.input,'暂不合并的楼层摘要',0,50);
        next.summary.resummaryThreshold=settingNumber(second.input,'L2 压缩阈值',0,100);
        next.summary.higherResummaryThreshold=settingNumber(higher.input,'L3+ 压缩阈值',0,100);
        delete next.summary.chapterEvery;
        delete next.summary.maxInputChars;
        next.summary.retry=settingNumber(retries.input,'网络失败重试次数',0,2);
        next.extraction={...next.extraction};
        for(const [key,row] of extractionSwitches)next.extraction[key]=row.input.checked;
        next.injection.budget=settingNumber(budget.input,'记忆长度上限',400,18000);
        next.injection.archiveShare=readEnabled(archiveEnabled(),share,shareLabel,0,100,archiveBudgetShare(cfg.injection));
        for(const [key,value] of flags)next.injection[key]=value.input.checked;
        delete next.injection.summary;
        delete next.injection.retrieval;
        delete next.injection.vector;
        const lookupReady=lookupAvailability()==='ready',savedLookupLimits=archiveLookupLimits(cfg.retrieval);
        const lookupEnabled=lookupReady?modelLookup.input.checked:api.settings().retrieval?.modelLookup===true;
        const historyEnabled=retrievalEnabled.input.checked,vectorEnabled=vector.input.checked;
        next.retrieval={enabled:historyEnabled,modelLookup:lookupEnabled,
          maxQueries:readEnabled(lookupReady&&lookupEnabled,lookupQueries,'单次最多查询项数',
            ARCHIVE_LOOKUP_LIMITS.maxQueries.min,ARCHIVE_LOOKUP_LIMITS.maxQueries.max,savedLookupLimits.maxQueries),
          maxCalls:readEnabled(lookupReady&&lookupEnabled,lookupCalls,'每条回复最多调用次数',
            ARCHIVE_LOOKUP_LIMITS.maxCalls.min,ARCHIVE_LOOKUP_LIMITS.maxCalls.max,savedLookupLimits.maxCalls),
          maxHits:readEnabled(historyEnabled,recallCount,'最多参考记忆',1,10,cfg.retrieval.maxHits??5),
          maxSources:readEnabled(historyEnabled,sourceCount,'最多补充原文',0,5,cfg.retrieval.maxSources??3)};
        next.vector.enabled=vectorEnabled;
        next.vector.url=vectorUrl.input.value.trim();
        next.vector.key=vectorKey.input.value.trim();
        next.vector.model=vectorModel.input.value.trim();
        next.vector.topK=readEnabled(vectorEnabled,topK,'召回数量 Top-K',1,10,cfg.vector.topK);
        next.vector.threshold=readEnabled(vectorEnabled,threshold,'相似度阈值',0,1,cfg.vector.threshold,{integer:false});
        next.vector.rerankEnabled=rerank.input.checked;
        next.vector.rerankModel=rerankModel.input.value.trim()||'BAAI/bge-reranker-v2-m3';
        next.vector.rerankCandidates=readEnabled(vectorEnabled&&next.vector.rerankEnabled,
          rerankCount,'重排候选数',2,30,cfg.vector.rerankCandidates??15);
        next.prompts.summaryFull=promptEditors.get('summaryFull').value.trim();
        next.prompts.summary='';
        next.prompts.chapter=promptEditors.get('chapter').value.trim();
        next.prompts.resummary2=promptEditors.get('resummary2').value.trim();
        next.prompts.overview=promptEditors.get('overview').value.trim();
        // Unmodified defaults stay empty in settings, so later default improvements apply.
        for(const [key,defaultText] of [['summaryFull',DEFAULT_SUMMARY_PROMPT],['chapter',DEFAULT_CHAPTER_PROMPT],
          ['resummary2',DEFAULT_RESUMMARY2_PROMPT],['overview',DEFAULT_OVERVIEW_PROMPT]]){
          if(next.prompts[key]===defaultText)next.prompts[key]='';
        }
        delete next.api.secretId;delete next.vector.source;
        api.saveSettings(next);
        // Only replace invalid hidden drafts after every validation and the save succeed.
        for(const [input,value] of fallbackEdits){
          input.value=String(value);input.setAttribute('aria-invalid','false');
        }
        syncArchiveLookupStatus();
        cfg=next;settingsDraft=null;settingsBaseline=settingsFormSnapshot(box);
        if(next.api.mode==='custom')extraBaseline=extraEditor.snapshot();
        dirtyEditor=false;
        draftNote?.remove();draftNote=null;updateSaveBar();
        showSaveSuccess();
      }catch(e){showNotice('保存失败：'+e.message);}
    },'sm-btn sm-btn-primary');
    const reset=button('恢复默认',()=>{
      const ask=window.confirm(
        '要将设置恢复为默认草稿吗？\n\n点击「保存设置」后才会生效；API 连接信息与已保存的剧情记忆不会删除。'
      );
      if(!ask)return;
      try{
        const defaults=defaultSettings(), saved=api.settings();
        defaults.api={
          ...defaults.api,
          mode:saved.api.mode||defaults.api.mode,
          url:saved.api.url||'',key:saved.api.key||'',model:saved.api.model||'',
          headers:structuredClone(saved.api.headers||{}),
          exclude:[...(saved.api.exclude||[])],
          include:structuredClone(saved.api.include||{})
        };
        defaults.vector={
          ...defaults.vector,
          url:saved.vector.url||defaults.vector.url,
          key:saved.vector.key||'',
          model:defaults.vector.model
        };
        settingsDraft=defaults;
        render();
      }catch(e){showNotice('恢复失败：'+e.message);}
    },'sm-btn');
    reset.setAttribute('data-testid','reset-settings');
    if(settingsDraft){draftNote=el('p','sm-settings-draft-note','已填入默认设置，点击「保存设置」后才会生效。');box.append(draftNote);}
    const saveState=el('span','sm-settings-save-status','所有修改已保存');
    saveBar.append(saveState,reset,save);box.append(saveBar);body.append(box);
    let settingsBaseline=settingsFormSnapshot(box),extraBaseline=extraEditor.snapshot();
    const formChanged=()=>Boolean(settingsDraft)||settingsFormSnapshot(box)!==settingsBaseline;
    const extraChanged=()=>extraEditor.snapshot()!==extraBaseline;
    settingsReadDirty=()=>formChanged()||extraChanged();
    function updateSaveBar(){
      const formDirty=formChanged(),changed=formDirty||extraChanged();
      saveBar.classList.toggle('is-dirty',changed);
      saveState.textContent=!changed?'所有修改已保存':mode.value==='main'&&!formDirty
        ?'● 副 API 附加参数未保存':'● 有未保存修改';
    }
    box.addEventListener('input',updateSaveBar);
    box.addEventListener('change',updateSaveBar);
    updateSaveBar();
  }
  function readOnlyDialog(trigger,label,id,modifier){
    clearSaveToast();closeRecordModal(false);recordReturnFocus=trigger;
    const overlay=el('div','sm-record-modal-overlay'),panel=el('section','sm-record-modal '+modifier);
    recordOverlay=overlay;
    panel.setAttribute('role','dialog');panel.setAttribute('aria-modal','true');
    const heading=el('h3','sm-record-modal-title',label);
    heading.id=id;panel.setAttribute('aria-labelledby',id);
    const header=el('div','sm-record-modal-head'),close=button('',()=>closeRecordModal(),'sm-record-modal-close');
    close.append(svg('x'));close.setAttribute('aria-label','关闭弹窗');header.append(heading,close);
    const content=el('div','sm-record-modal-body'),footer=el('div','sm-record-modal-footer');
    footer.append(button('关闭',()=>closeRecordModal(),'sm-btn sm-btn-primary'));
    panel.append(header,content,footer);overlay.append(panel);dialog.append(overlay);
    layout.inert=true;top.inert=true;
    overlay.addEventListener('click',e=>{if(e.target===overlay)closeRecordModal();});
    overlay.addEventListener('keydown',e=>{
      if(e.key==='Escape'){e.preventDefault();e.stopPropagation?.();closeRecordModal();return;}
      trapFocus(panel,e);
    });
    close.focus?.();
    return {overlay,content,footer};
  }
  function openL0PromptPreview(trigger,prompt){
    const {overlay,content}=readOnlyDialog(trigger,'最终提示词预览','sm-l0-preview-heading','sm-preview-modal');
    const stats=textStats();stats.chars.textContent=characterCount(prompt).toLocaleString();
    content.append(el('p','sm-help','仅预览 L0 摘要 API 的系统提示词，不发送请求；按当前草稿开关生成，包含固定输出协议。Token 按酒馆当前主模型分词器统计，独立摘要 API 可能不同。'),stats.wrap);
    void countTokens(api.context(),prompt).then(result=>{
      if(recordOverlay===overlay)stats.token.textContent=result.tokens.toLocaleString()+(result.estimated?'（粗略估算）':'');
    });
    const area=textArea(prompt,18);area.readOnly=true;area.setAttribute('aria-label','最终 L0 提示词');
    content.append(area);
  }
  function openArchiveLog(trigger){
    const {overlay,content}=readOnlyDialog(trigger,'工具检索记录','sm-tool-log-heading','sm-tool-log');
    const scope=()=>api.archiveLogScopeId?.()??chatScopeKey(api.context());
    const openedFor=scope(),expanded=new Set();
    const list=el('div','sm-log-list'),help=el('p','sm-help');
    content.append(help,list);
    function draw(){
      if(recordOverlay!==overlay)return;
      if(openedFor!==scope()){closeRecordModal(false);return;}
      const snapshot=api.readArchiveLog?.()??{rows:[],mode:'page',waiting:false};
      const rows=snapshot.rows.slice().reverse();
      help.textContent=snapshot.mode==='browser'
        ?'每个聊天保留最近 '+ARCHIVE_LOG_LIMIT+' 次调用，仅保存在此浏览器。'
        :'无法保存到浏览器；本页暂存最近 '+ARCHIVE_LOG_LIMIT+' 次调用，刷新后不保留。';
      const groups=new Map(),fragment=el('div','sm-log-groups');
      for(const row of rows){
        if(!groups.has(row.turn))groups.set(row.turn,[]);
        groups.get(row.turn).push(row);
      }
      for(const [turn,entries] of groups){
        const group=el('section','sm-log-group'),first=entries[0];
        const time=new Date(first.at);
        const groupLabel=Number.isSafeInteger(first.floor)&&first.floor>=0?'回应 #'+first.floor+' 楼':'本轮回复';
        group.append(el('h4','sm-log-heading',groupLabel+' · '+time.toLocaleDateString('zh-CN')));
        for(const entry of entries){
          const id=turn+':'+entry.n,details=el('details','sm-log-call'),summary=el('summary','sm-log-summary');
          const clock=new Date(entry.at).toLocaleTimeString('zh-CN',{hour12:false});
          const left=el('span','sm-log-copy');
          left.append(el('small','','第 '+entry.n+' 次调用 · '+clock),el('strong','',entry.queries.join('；')));
          summary.append(left,el('span','sm-log-status',entry.status),svg('chevron'));
          details.append(summary);
          const drawResult=()=>{
            if(details.children.length>1)return;
            const body=el('div','sm-log-return');
            if(entry.note)body.append(el('small','sm-help',entry.note));
            let data;
            try{data=JSON.parse(entry.reply);}catch{}
            for(const row of data?.结果??[]){
              const item=el('div','sm-log-hit'),v=row.结果;
              item.append(el('strong','',row.查询));
              if(typeof v==='string')item.append(el('p','',v));
              else if(v?.摘要片段)item.append(el('p','',v.摘要片段));
              else if(v&&typeof v==='object'){
                const fields=Object.entries(v).filter(([_k,field])=>field&&typeof field==='object'&&Object.hasOwn(field,'值'));
                item.append(el('p','',fields.map(([k,f])=>k+'：'+f.值).join('；')||[v.类别,v.名称].filter(Boolean).join(' · ')));
              }
              const history=row.历史状态;
              if(v?.档案状态==='仅有历史')item.append(el('p','','仅有历史'+
                (Number.isSafeInteger(v.记录结束楼层)?' · #'+v.记录结束楼层+' 楼结束记录':'')));
              if(Array.isArray(history?.记录)){
                const list=el('div','sm-log-history');
                const range=history.来源楼层范围;
                list.append(el('strong','','历史状态'+(Array.isArray(range)?' · #'+range[0]+(range[0]===range[1]?'':'–'+range[1]):'')));
                for(const record of history.记录)
                  list.append(el('p','','#'+record.来源楼层+' · '+record.字段+'：'+record.值));
                if(history.下一段)list.append(el('small','sm-help','还有更早的记录'));
                if(!history.记录.length)list.append(el('p','',history.提示||'此范围没有更多历史记录。'));
                item.append(list);
              }
              body.append(item);
            }
            if(data?.提示||!data)body.append(el('p','sm-log-message',data?.提示||entry.reply||'未保留返回原文。'));
            if(entry.reply&&data){
              const raw=el('details','sm-log-raw');
              raw.append(disclosureHeading('查看返回原文'),el('pre','',entry.reply));
              body.append(raw);
            }
            details.append(body);
          };
          if(expanded.has(id)){details.open=true;drawResult();}
          details.addEventListener('toggle',()=>{
            if(details.isConnected===false)return;
            if(details.open){expanded.add(id);drawResult();}else expanded.delete(id);
          });
          group.append(details);
        }
        fragment.append(group);
      }
      if(!rows.length)fragment.append(el('p','sm-log-empty',snapshot.waiting?'正在读取记录…':'当前聊天暂无工具检索记录。'));
      list.replaceChildren(fragment);
    }
    api.loadArchiveLog?.();draw();refreshLog=draw;
  }
  function characterKnowledgeDisclosure(){
    const panel=el('details','sm-injection-raw sm-knowledge-preview');
    panel.append(disclosureHeading('角色知情记录'));
    const inside=el('div','sm-knowledge-preview-content');
    panel.append(inside);
    panel.addEventListener('toggle',()=>{
      if(!panel.open||inside.childElementCount)return;
      const ctx=api.context(),chat=ctx?.chat||[];
      const roles=knowledgePreviewRoles(deriveState(api.memory(),chat));
      if(!roles.length){
        inside.append(el('p','sm-knowledge-preview-empty','暂无角色档案。'));
        return;
      }
      const picker=el('select','sm-input sm-select');
      picker.id='sm-knowledge-role';
      picker.setAttribute('aria-label','选择角色');
      const placeholder=el('option','','选择角色');placeholder.value='';placeholder.disabled=true;
      picker.append(placeholder);
      for(const {id,name,ambiguous} of roles){
        const opt=el('option','',name+(ambiguous?'（身份有冲突）':''));
        opt.value=id;picker.append(opt);
      }
      picker.value='';
      const results=el('div','sm-knowledge-preview-results');
      const status=el('p','sm-knowledge-preview-empty');status.setAttribute('role','status');
      const list=el('ul','sm-knowledge-preview-list');
      const chunkSize=12;
      let rows=[],visible=0;
      const more=button('显示更多',()=>appendRows(),'sm-btn sm-btn-sm');
      more.hidden=true;
      function appendRows(){
        for(const row of rows.slice(visible,visible+chunkSize)){
          const item=el('li','sm-knowledge-preview-row');
          const meta=[row.stance,...(row.stance==='听说'?[]:[row.source]),
            ...(row.floor===null?[]:['#'+row.floor]),...(row.verified?[]:['未找到原文依据'])];
          item.append(el('p','',row.fact),el('span','sm-record-state',meta.join(' · ')));
          list.append(item);
        }
        visible+=chunkSize;
        more.hidden=visible>=rows.length;
        if(more.hidden&&shadow.activeElement===more)status.focus();
      }
      status.tabIndex=-1;
      picker.addEventListener('change',()=>{
        const selected=roles.find(role=>role.id===picker.value);
        rows=knowledgePreviewRows(selected,chat);
        visible=0;list.replaceChildren();
        status.textContent=selected?.ambiguous?'同名角色身份有冲突，请在角色档案中区分。':
          rows.length?'已记录 '+rows.length+' 条':'暂无知情记录。';
        appendRows();
      });
      results.append(status,list,more);
      inside.append(picker,results);
    });
    return panel;
  }
  function openInjectionPreview(trigger,previewSettings=null){
    clearSaveToast();closeRecordModal(false);
    recordReturnFocus=trigger||null;
    const ctx=api.context(),memory=api.memory(),cfg=previewSettings||api.settings();
    const canSimulate=cfg.enabled!==false;
    const savedEnabled=api.settings().enabled!==false;
    const recalled=canSimulate&&cfg.retrieval?.enabled!==false?api.previewHistory?.(ctx,memory,cfg)||[]:[];
    const usage={};
    const result=canSimulate?injectionText(memory,ctx?.chat||[],cfg,[],recalled,usage,null,ctx?.name1||''):'';
    const snapshot=api.lastInjection?.();
    const hasSnapshot=Boolean(snapshot?.chatKey&&snapshot.chatKey===chatScopeKey(ctx));
    const overlay=el('div','sm-record-modal-overlay');
    const panel=el('section','sm-record-modal sm-preview-modal sm-injection-modal');
    recordOverlay=overlay;
    panel.setAttribute('role','dialog');panel.setAttribute('aria-modal','true');
    const heading=el('h3','sm-record-modal-title','记忆发送预览');
    heading.id='sm-injection-preview-heading';
    panel.setAttribute('aria-labelledby',heading.id);
    const header=el('div','sm-record-modal-head');
    const close=button('',()=>closeRecordModal(),'sm-record-modal-close');
    close.append(svg('x'));close.setAttribute('aria-label','关闭弹窗');
    header.append(heading,close);
    const content=el('div','sm-record-modal-body');
    const explanation=el('p','sm-help','');
    const textarea=textArea(result||'当前没有需要发送的记忆。',10);
    textarea.readOnly=true;textarea.setAttribute('aria-label','发送预览内容');
    const raw=el('details','sm-injection-raw');
    const rawHeading=disclosureHeading('查看本次记忆文本');
    raw.append(rawHeading,textarea);
    const metrics=el('div','sm-injection-metrics');
    const metricLabel=el('p','sm-injection-metric-label');
    const figures=[
      ['details','带详情'],
      ['names','仅带名称'],
      ['unsent','未带入'],
    ].map(([key,caption])=>{
      const item=el('div','sm-injection-metric'),value=el('strong','','—'),label=el('span');
      item.append(value,label);metrics.append(item);label.textContent=caption;return {key,value};
    });
    const budget=el('p','sm-preview-counter');
    const archiveNote=el('p','sm-help');
    const breakdown=el('details','sm-injection-breakdown');
    const breakdownTitle=el('span','','按类别查看');
    const breakdownHead=el('summary','sm-entity-history-heading');
    breakdownHead.append(breakdownTitle,svg('chevron'));
    const rows=el('div','sm-injection-breakdown-list');
    breakdown.append(breakdownHead,rows);
    const excluded=el('details','sm-injection-breakdown sm-injection-hidden-sources');
    const excludedHead=disclosureHeading('');
    const excludedContent=el('div','sm-injection-breakdown-list');
    excluded.append(excludedHead,excludedContent);
    content.append(explanation,metricLabel,metrics,budget,archiveNote,breakdown,excluded,raw,characterKnowledgeDisclosure());
    let showSnapshot=false,simulated=result,previewEpoch=0,previewReady=false,previewFailed=false;
    const update=()=>{
      const epoch=++previewEpoch;
      const value=String(showSnapshot?snapshot?.text||'':simulated||'');
      const report=showSnapshot?snapshot?.usage:previewReady?usage:null;
      const disabled=!showSnapshot&&!canSimulate;
      explanation.textContent=showSnapshot?'上轮提交给酒馆的剧情记忆，不含聊天等其他内容。':canSimulate
        ?'当前设置预览':savedEnabled
          ?'停用尚未保存。保存后才会停止发送记忆。':'剧情记忆已停用。';
      heading.textContent=showSnapshot?'上轮发送记录':'记忆发送预览';
      rawHeading.children[0].textContent=showSnapshot?'查看上轮记忆文本':'查看本次记忆文本';
      const previewUnavailable=!showSnapshot&&(previewFailed||report?.tokenLimitFailed);
      textarea.value=previewUnavailable?'暂无法预览发送内容。':value||(disabled?'剧情记忆已停用。':'当前没有需要发送的记忆。');
      textarea.scrollTop=0;
      metricLabel.hidden=metrics.hidden=!report?.entities;
      metricLabel.textContent='档案统计';
      for(const {key,value} of figures)
        value.textContent=report?.entities?.[key]?.toLocaleString()??'—';
      budget.textContent=disabled?'已停用':
        report?.tokenLimitFailed?(showSnapshot?'上轮未发送记忆：超出可用长度。':'暂无法预览发送内容：超出可用长度。'):
        report?'记忆用量：'+(report.tokenEstimated?'约 ':'')+report.usedTokens.toLocaleString()+' / '+
          report.budgetTokens.toLocaleString()+' Tokens · '+characterCount(value).toLocaleString()+' 字符':
        !showSnapshot&&previewFailed?'暂无法预览发送内容：未能计算长度。':
        '正在计算记忆长度…';
      const archivePriority=report?.archivePriority;
      archiveNote.hidden=disabled||report?.tokenLimitFailed||!archivePriority?.share;
      if(!archiveNote.hidden){
        const quota=Math.floor(report.budgetTokens*archivePriority.share/100).toLocaleString('zh-CN');
        archiveNote.textContent='档案优先额度：约 '+quota+' Tokens · 优先选入 '+archivePriority.selected+' 条相关档案';
      }
      if(!disabled&&report&&!report.tokenLimitFailed){
        if(report.budgetTokens<report.configuredBudgetTokens)
          budget.append(' ',el('span','sm-preview-counter-note','· 已为酒馆正文留空间'));
        if(report.tokenAdjusted)
          budget.append(' ',el('span','sm-preview-counter-note','· 已按预算重新筛选'));
      }
      if(showSnapshot&&!report)void countTokens(ctx,value).then(measured=>{
        if(recordOverlay!==overlay||epoch!==previewEpoch)return;
        budget.textContent='记忆用量：'+(measured.estimated?'约 ':'')+measured.tokens.toLocaleString()+
          ' Tokens · '+characterCount(value).toLocaleString()+' 字符';
      });
      const hiddenSources=!showSnapshot&&!disabled?storedSummaryView(memory,ctx?.chat||[]):null;
      const hiddenCount=hiddenSources?.excludedFloors.size||0;
      const hiddenChapterCount=hiddenSources?.excludedChapters.size||0;
      excluded.hidden=!hiddenCount;
      if(hiddenCount){
        excludedHead.children[0].textContent='因原文隐藏未发送 · '+hiddenCount+' 条摘要';
        const detail=text=>el('div','sm-injection-breakdown-row',text);
        excludedContent.replaceChildren(detail('隐藏的原文：'+
          floorLabels([...hiddenSources.excludedFloors.values()].flat())));
        if(hiddenChapterCount)excludedContent.append(detail('受影响的分层回顾：'+hiddenChapterCount+' 段'));
      }
      const sections=report?.sections||[];
      breakdown.hidden=!sections.length;
      breakdownTitle.textContent='按类别查看 · '+sections.length+' 类';
      rows.replaceChildren();
      for(const section of sections){
        const row=el('div','sm-injection-breakdown-row');
        const details=[
          section.selected+(section.cold?' 项只发送名称':showSnapshot?' 条已发送':' 条已选'),
          section.chars.toLocaleString()+' 字符',
          ...(section.skippedBudget?[section.cold?'名录未列 '+section.skippedBudget+' 条':'容量不足 '+section.skippedBudget+' 条']:[]),
          ...(section.skippedDuplicate?['重复 '+section.skippedDuplicate+' 条']:[]),
          ...(section.skippedEmpty?['空记录 '+section.skippedEmpty+' 条']:[])
        ];
        const title=section.title.replace(/[【】]/g,'');
        const displayTitle=title.startsWith('历史计划（')?'历史计划':title;
        row.append(el('span','',displayTitle),el('span','',details.join(' · ')));
        const samples=section.skippedSamples||[];
        if(samples.length){
          const examples=el('details','sm-injection-skipped');
          examples.append(el('summary','sm-injection-skipped-head',
            '查看跳过示例 · '+samples.length+' 条'+(section.omitted>samples.length?'（仅展示部分）':'')));
          for(const sample of samples)
            examples.append(el('p','sm-injection-skipped-row',sample.reason+' · '+(sample.preview||'无文本')));
          row.append(examples);
        }
        rows.append(row);
      }
    };
    update();
    const footer=el('div','sm-record-modal-footer');
    if(hasSnapshot){
      const toggle=button('查看上轮发送记录',()=>{
        showSnapshot=!showSnapshot;
        toggle.textContent=showSnapshot?'返回当前设置预览':'查看上轮发送记录';
        update();
      },'sm-btn');
      footer.append(toggle);
    }
    const done=button('关闭',()=>closeRecordModal(),'sm-btn sm-btn-primary');
    footer.append(done);
    panel.append(header,content,footer);overlay.append(panel);dialog.append(overlay);
    layout.inert=true;top.inert=true;
    overlay.addEventListener('click',e=>{if(e.target===overlay)closeRecordModal();});
    overlay.addEventListener('keydown',e=>{
      if(e.key==='Escape'){e.preventDefault();e.stopPropagation?.();closeRecordModal();return;}
      trapFocus(panel,e);
    });
    if(canSimulate)void Promise.resolve(api.hostBudget?.(ctx)??ctx?.maxContext).then(budget=>
      injectionTextWithinBudget(memory,ctx?.chat||[],cfg,[],recalled,
        value=>countTokens(ctx,value),usage,ctx?.name1||'',budget)).then(value=>{
      if(recordOverlay!==overlay||typeof document==='undefined')return;
      simulated=value;previewReady=true;update();
    }).catch(()=>{
      if(recordOverlay!==overlay||typeof document==='undefined')return;
      previewFailed=true;update();
    });
    close.focus?.();
  }
  function render(){
    if(!active)return;
    vectorStatusField=null;
    clearSaveToast();closeRecordModal(false);
    if(timelineSearchTimer!==null){clearTimeout(timelineSearchTimer);timelineSearchTimer=null;}
    const focusedSearch=page==='summaries'&&
      shadow.activeElement?.getAttribute?.('aria-label')==='搜索剧情时间线';
    const focusedCollection=shadow.activeElement?.getAttribute?.('data-collection-search')===page;
    const selection=focusedSearch||focusedCollection?shadow.activeElement.selectionStart:null;
    const focusedRecord=page==='summaries'?shadow.activeElement?.getAttribute?.('data-reading-focus'):null;
    const preservedScroll=body.scrollTop;
    body.classList.remove('sm-show-removed');body.replaceChildren();dirtyEditor=false;
    if(renderedNavPage!==page){
      nav.replaceChildren();renderedNavPage=page;
      for(const [name,label,icon] of NAV){
      const item=button('',()=>{
        if(page===name||!confirmLeaveSettings())return;
        settingsDraft=null;settingsReadDirty=()=>false;
        page=name;removedPage=null;notice='';render();body.scrollTop=0;
      },'sm-nav-item'+(page===name?' is-current':''));
        item.append(svg(icon),el('span','',label));item.setAttribute('aria-current',page===name?'page':'false');nav.append(item);
      }
    }
    if(page==='summaries')renderSummary();
    else if(page==='items')renderCollection('items','物品','重要物件和持有状态');
    else if(page==='scenes')renderCollection('scenes','场景','地点与环境记录');
    else if(page==='characters')renderCollection('characters','角色','人物档案及关系变化');
    else if(page==='plans')renderCollection('plans','计划','任务、约定与剧情伏笔');
    else if(page==='settings')renderSettings();
    if(notice)showNotice(notice);
    body.scrollTop=preservedScroll;
    if(focusedSearch||focusedCollection){
      const search=body.querySelector(focusedCollection?'[data-collection-search]':'[aria-label="搜索剧情时间线"]');
      search?.focus?.();
      if(Number.isInteger(selection))search?.setSelectionRange?.(selection,selection);
    }else if(focusedRecord){
      const nodes=[...body.querySelectorAll('[data-reading-focus]')];
      const target=nodes.find(node=>node.getAttribute('data-reading-focus')===focusedRecord&&!node.disabled);
      (target||nodes.find(node=>node.getAttribute('data-reading-focus')==='view-'+timelineView))?.focus?.({preventScroll:true});
    }
  }
  return {open,updateVectorStatus,updateArchiveLookupStatus,
    updateArchiveLog(){
      const draw=refreshLog;
      if(draw)globalThis.requestAnimationFrame?.(()=>{if(refreshLog===draw)draw();});
    },
    getRefreshBlockReason(){
      if(!active)return null;
      if(page==='settings'&&(settingsDraft||settingsReadDirty()))
        return '剧情记忆设置有未保存的修改';
      if(recordOverlay||dirtyEditor)return '剧情记忆仍有正在编辑的内容';
      return '剧情记忆面板仍然打开';
    },
    showFailures(){
    page='summaries';pendingView.expanded='failed';pendingView.all=false;open(true);
  },resetChatView(){
    closeRecordModal(false);
    timelineView='floor';timelineQuery='';cursors.floor={};cursors.chapter={};dirtyEditor=false;
    openDetails.clear();entityTabs.clear();showCompletedMetrics=false;
    if(timelineSearchTimer!==null){clearTimeout(timelineSearchTimer);timelineSearchTimer=null;}
    pendingView.expanded='failed';pendingView.all=false;pendingView.limit=40;
    collectionLimits.clear();collectionQueries.clear();removedPage=null;expandedRemoved.clear();
  },refresh(force=false){
    // Coalesce bursts of queue state changes into one paint; no form or modal
    // is replaced while its editor is active. Explicit user edits stay immediate.
    if(!active||page==='settings'||(!force&&(recordOverlay||dirtyEditor)))return;
    if(force){
      if(scheduledRefresh!==null){globalThis.cancelAnimationFrame?.(scheduledRefresh);scheduledRefresh=null;}
      render();return;
    }
    if(scheduledRefresh!==null)return;
    if(typeof globalThis.requestAnimationFrame!=='function'){render();return;}
    scheduledRefresh=globalThis.requestAnimationFrame(()=>{
      scheduledRefresh=null;
      if(active&&page!=='settings'&&!recordOverlay&&!dirtyEditor)render();
    });
  },report:showNotice};
}
