import {DEFAULT_SUMMARY_DELAY,pendingFloors,automaticFloorIndices,leafValid,taskForFloor} from './core.js';

import {chevronIcon} from './ui-chevron.js';

const element=(tag,cls,text)=>{
  const node=document.createElement(tag);
  if(cls)node.className=cls;
  if(text!==undefined)node.textContent=String(text);
  return node;
};
const button=(text,onClick,cls='sm-btn')=>{
  const b=element('button',cls,text);b.type='button';b.addEventListener('click',onClick);return b;
};
const ERRORS={
  network_error:'网络连接失败',timeout:'API 请求超时',interrupted:'上次整理任务被中断',
  upstream_http_400:'请求参数错误',upstream_http_401:'API 认证失败',
  upstream_http_403:'API 拒绝访问',upstream_http_404:'API 地址或模型不存在',
  upstream_http_429:'请求频率受限',
  invalid_json:'摘要返回格式不正确',invalid_summary_json:'摘要返回格式不正确',
  invalid_summary_shape:'摘要缺少必要字段或字段格式不正确',
  multiple_summary_json:'模型返回了多份摘要，未保存',
  empty_response:'模型没有返回内容',
  summary_output_truncated:'摘要达到输出上限。请提高上限，或在支持的副 API 中关闭思考后重试',
  context_length_exceeded:'请求超出模型的上下文上限',
  request_too_large:'摘要请求过大',
  upstream_rejected:'摘要服务拒绝了请求',
  invalid_api_response:'摘要服务返回了无法读取的响应',
  main_api_busy:'上一条主 API 请求仍在酒馆运行，请等它结束后重试',
  main_api_error:'主 API 生成失败，请检查连接和提示词'
};
export function describeTaskError(task){
  const code=String(task?.code||'');
  if(code==='timeout'&&Number.isInteger(task.timeoutSeconds)){
    const stage=task.timeoutStage==='body'?'读取响应':'等待响应';
    return '副 API '+stage+'超时（'+task.timeoutSeconds+' 秒）';
  }
  if(Object.hasOwn(ERRORS,code))return ERRORS[code];
  if(/^upstream_http_5\d\d$/.test(code))return 'API 服务暂时不可用';
  return code?'错误代码：'+code:'未记录错误原因';
}
export function pendingGroups(memory,chat,config){
  const pending=pendingFloors(memory,chat);
  const eligible=new Set(automaticFloorIndices({...memory,tasks:{}},chat,config.summary?.delayFloors??DEFAULT_SUMMARY_DELAY));
  const groups={failed:[],cooldown:[],running:[],ready:[],delay:[]};
  for(const i of pending){
    const task=taskForFloor(memory,chat,i);
    if(task?.status==='failed')groups.failed.push(i);
    else if(task?.status==='cooldown')groups.cooldown.push(i);
    else if(task?.status==='running')groups.running.push(i);
    else if(!eligible.has(i))groups.delay.push(i);
    else groups.ready.push(i);
  }
  return {groups,pending,complete:chat.reduce((n,_,i)=>n+(leafValid(memory,chat,i)?1:0),0)};
}
export function createPendingPanel({memory,chat,config,queue,state,summary,chapterCount,rerender,notice}){
  const {groups:baseGroups,pending,complete}=summary||pendingGroups(memory,chat,config);
  const pendingSet=new Set(pending), running=new Set(baseGroups.running), queued=new Map();
  for(const {index} of queue?.jobs||[]){
    if(pendingSet.has(index)&&!running.has(index)&&!queued.has(index))queued.set(index,queued.size+1);
  }
  const groups={...baseGroups,running:[...running,...queued.keys()]};
  if(queued.size){
    for(const kind of ['failed','cooldown','ready','delay']){
      groups[kind]=groups[kind].filter(i=>!queued.has(i));
    }
  }
  const total=complete+pending.length;
  const panel=element('section','sm-progress-panel');
  panel.setAttribute('data-testid','summary-progress');
  const head=element('div','sm-progress-heading'),left=element('div','sm-progress-heading-left');
  left.append(element('strong','','整理进度'),
    element('span','sm-progress-caption',!config.enabled?'剧情记忆已停用':config.autoSummary?'自动整理已开启':'自动整理已关闭'));
  head.append(left);
  if(queue?.busy||queue?.chapterRetryBusy)head.append(element('span','sm-progress-active','正在整理'));
  panel.append(head);
  if(!total){panel.append(element('p','sm-progress-complete','当前还没有需要整理的剧情楼层。'));return panel;}
  const overview=element('div','sm-progress-overview'),numbers=element('div','sm-progress-numbers');
  const caption=element('div','sm-progress-number-copy');
  caption.append(element('small','','当前剧情整理进度'),element('strong','',complete+' / '+total+' 楼'));
  const percent=Math.round(complete/total*100);
  numbers.append(caption,element('strong','sm-progress-percent',percent+'%'));
  const track=element('div','sm-progress-track'),fill=element('div','sm-progress-fill');
  fill.style.width=percent+'%';
  track.setAttribute('role','progressbar');track.setAttribute('aria-label','剧情整理完成比例');
  track.setAttribute('aria-valuemin','0');track.setAttribute('aria-valuemax','100');track.setAttribute('aria-valuenow',String(percent));
  track.append(fill);
  const counts=element('div','sm-progress-totals');
  if(pending.length){
    counts.append(element('span','',pending.length+' 楼待处理'));
    if(groups.failed.length)counts.append(element('span','sm-progress-failed','其中 '+groups.failed.length+' 楼失败'));
    counts.append(element('span','','分层回顾 '+chapterCount+' 段'));
  }else{
    counts.append(element('span','',complete+' 楼已完成'),element('span','','0 楼待处理'));
  }
  overview.append(numbers,track,counts);panel.append(overview);
  if(!pending.length){
    panel.append(element('p','sm-progress-complete','所有有效剧情楼层均已整理完成。'));
    return panel;
  }
  const sectionHeading=element('div','sm-progress-section-heading');
  sectionHeading.append(element('strong','','待处理任务'),element('span','', '按状态分类'));
  panel.append(sectionHeading);
  const retryEligible=groups.cooldown.length&&config.enabled&&config.autoSummary
    ?new Set(automaticFloorIndices({...memory,tasks:{}},chat,config.summary?.delayFloors??DEFAULT_SUMMARY_DELAY))
    :new Set();
  const retryTime=i=>{
    const at=taskForFloor(memory,chat,i)?.nextRetryAt;
    return retryEligible.has(i)&&Number.isFinite(at)&&at>0?at:null;
  };
  const autoRetry=groups.cooldown.some(i=>retryTime(i)!==null);
  const groupInfo={
    failed:{title:'需要关注',sub:'自动处理已停止，请检查原因'},
    cooldown:{title:autoRetry?'等待自动重试':'等待重试',sub:!config.enabled?'启用后可重试':autoRetry?'符合自动整理条件的楼层稍后重试':'可手动重试'},
    running:{title:'正在整理',sub:queued.size?queued.size+' 楼排队中，按顺序处理':'摘要任务执行中'},
    ready:{title:'等待整理',sub:!config.enabled?'启用后可整理':'可手动生成摘要。'},
    delay:{title:'延迟保护',sub:'最近的剧情暂缓自动整理'}
  };
  const groupList=element('div','sm-progress-groups');
  const ordered=['running','failed','cooldown','ready','delay'].filter(x=>groups[x].length);
  const expandable=ordered.filter(x=>x!=='running');
  if(state.expanded&&!expandable.includes(state.expanded))state.expanded=expandable[0]||'';
  const enqueue=(indices)=>{
    if(!config.enabled||!queue)return;
    queue.enqueue(indices);
    if(indices.length>1)notice?.('已将 '+indices.length+' 楼加入整理队列');
  };
  const queueButton=(label,indices,cls)=>{
    const one=indices.length===1,index=indices[0];
    const current=one&&running.has(index);
    const waiting=one&&queued.has(index);
    const item=button(current||waiting?label+' · '+(current?'正在整理':'已排队'):label,()=>enqueue(indices),cls);
    item.disabled=!config.enabled||current||waiting;
    if(!config.enabled)item.title='请先启用剧情记忆';
    else if(waiting)item.title='排队第 '+queued.get(index)+' 位';
    else if(current)item.title='#'+index+' 正在整理';
    return item;
  };
  for(const kind of ordered){
    const indices=groups[kind],info=groupInfo[kind];
    const card=element('div','sm-progress-group'+(kind==='failed'?' is-failed':''));
    const active=kind==='running';
    const heading=active?element('div','sm-progress-group-head is-static'):
      button('',()=>{state.expanded=state.expanded===kind?'':kind;rerender();},'sm-progress-group-head');
    if(!active)heading.setAttribute('aria-expanded',String(state.expanded===kind));
    const dot=element('span','sm-progress-dot is-'+kind),copy=element('span','sm-progress-group-copy');
    copy.append(element('strong','',info.title),element('small','',info.sub));
    heading.append(dot,copy,element('span','sm-progress-group-count',indices.length+' 楼'));
    if(!active)heading.append(chevronIcon('sm-progress-chevron'));
    card.append(heading);
    if(active||state.expanded===kind){
      const details=element('div','sm-progress-details');
      if(['failed','cooldown','running'].includes(kind)){
        for(const i of indices.slice(0,24)){
          const task=taskForFloor(memory,chat,i)||{};
          const row=element('div','sm-progress-task'),text=element('div','sm-progress-task-copy');
          text.append(element('strong','', '#'+i+' · '+(queued.has(i)?'已排队':active?'正在处理':kind==='failed'?'整理失败':'等待重试')));
          if(queued.has(i))text.append(element('small','', '排队第 '+queued.get(i)+' 位'));
          if(!active)text.append(element('small','',describeTaskError(task)));
          const at=kind==='cooldown'?retryTime(i):null;
          if(at!==null)
            text.append(element('small','', '计划重试时间：'+new Date(at).toLocaleTimeString('zh-CN')));
          if(kind==='failed')
            text.append(element('small','', '已尝试 '+(task.attempts||1)+' 次 · '+
              (task.updatedAt?new Date(task.updatedAt).toLocaleString('zh-CN'):'时间未知')));
          row.append(text);
          if(!active)row.append(queueButton(kind==='failed'?'重新整理':'重试',
            [i],'sm-btn sm-btn-sm'+(kind==='failed'?' sm-btn-primary':'')));
          details.append(row);
        }
      }else{
        const grid=element('div','sm-progress-floor-grid');
        for(const i of indices.slice(0,24)){
          const item=queueButton('#'+i,[i],'sm-progress-floor');
          if(!item.disabled)item.title=kind==='delay'?'手动生成本楼摘要（不改变自动整理的延迟设置）':'生成本楼摘要';
          grid.append(item);
        }
        details.append(grid);
        if(kind==='ready')details.append(queueButton('整理这 '+indices.length+' 楼',
          indices,'sm-btn sm-btn-sm'));
      }
      if(indices.length>24)details.append(button('在全部楼层中查看其余 '+(indices.length-24)+' 楼',()=>{
        state.all=true;state.limit=Math.max(state.limit,40);rerender();
      },'sm-btn sm-btn-text'));
      card.append(details);
    }
    groupList.append(card);
  }
  panel.append(groupList);
  const expand=button((state.all?'收起':'查看全部')+' '+pending.length+' 个待整理楼层',
    ()=>{state.all=!state.all;state.limit=40;rerender();},'sm-progress-expand');
  expand.setAttribute('aria-expanded',String(state.all));panel.append(expand);
  if(state.all){
    const all=element('div','sm-progress-all'),grid=element('div','sm-progress-floor-grid');
    const prioritized=ordered.flatMap(kind=>groups[kind].map(index=>({kind,index})));
    for(const {kind,index} of prioritized.slice(0,state.limit)){
      const item=queueButton('#'+index,[index],'sm-progress-floor is-'+kind);
      if(!item.disabled)item.title=groupInfo[kind].title+' · 点击整理';
      grid.append(item);
    }
    all.append(grid);
    if(prioritized.length>state.limit)all.append(button('加载更多楼层',()=>{
      state.limit+=40;rerender();
    },'sm-btn sm-btn-text'));
    panel.append(all);
  }
  return panel;
}
