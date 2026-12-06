import {parseExtraBody,parseExcluded,parseHeaderLines} from './api.js';

const types=[['string','文本'],['number','数字'],['boolean','布尔值'],['json','JSON']];
const valueType=value=>typeof value==='string'&&/[\r\n]/.test(value)?'json':
  (types.find(([type])=>type===typeof value)?.[0]??'json');
const bodyKeyBlocked=new Set(['__proto__','prototype','constructor']);
const headerName=/^[A-Za-z0-9][A-Za-z0-9-]{0,99}$/;
const headerLines=entries=>entries.map(([key,value])=>key+': '+value).join('\n');

export function createExtraParametersEditor(initial,ui,{onEdit,onHeaderEdit}){
  const {el,button,svg,textArea,sectionTitle}=ui;
  const root=el('details','sm-advanced sm-extra');
  root.setAttribute('data-sm-extra-editor','');
  const title=el('summary','sm-advanced-title'),titleText=el('span','sm-extra-title','附加参数');
  const count=el('span','sm-extra-count');
  titleText.append(count);title.append(titleText,svg('chevron'));
  const content=el('div','sm-advanced-content');
  const toolbar=el('div','sm-extra-toolbar'),toggle=el('div','sm-extra-mode');
  toggle.setAttribute('role','group');toggle.setAttribute('aria-label','附加参数编辑方式');
  const structured=el('div'),raw=el('div'),issue=el('p','sm-extra-error');
  issue.setAttribute('role','alert');issue.hidden=true;
  const rawBody=textArea('',4,'prefix: true'),rawExclude=textArea('',3,'frequency_penalty\npresence_penalty');
  const rawHeader=textArea('',3,'X-Demo-Client: desktop-preview');
  let inRaw=false,bodyRows=[],headerRows=[],excluded=[];
  let excludeInput;
  const bodyList=el('div','sm-kv-list'),headerList=el('div','sm-kv-list'),chips=el('div','sm-extra-chips');
  const toggleToRows=button('逐项编辑',()=>switchMode(false),'sm-extra-mode-button');
  const toggleToRaw=button('原始格式',()=>switchMode(true),'sm-extra-mode-button');
  toggle.append(toggleToRows,toggleToRaw);toolbar.append(el('p','sm-help sm-extra-note','切换方式不会保存。'),toggle);
  const updateIssue=message=>{issue.textContent=message;issue.hidden=!message;};
  function updateCount(){
    let total;
    try{
      const v=read();
      total=Object.keys(v.include).length+v.exclude.length+Object.keys(v.headers).length;
    }catch{
      if(!inRaw)total=bodyRows.filter(r=>r.key.value.trim()).length+excluded.length+
        parseExcluded(excludeInput.value).length+headerRows.filter(r=>r.key.value.trim()).length;
    }
    count.textContent=total?total+' 项':'';count.hidden=!total;
  }
  const changed=(header=false)=>{updateIssue('');updateCount();if(header)onHeaderEdit();onEdit();};
  function field(label,type='text'){
    const field=el('input','sm-input');field.type=type;field.setAttribute('aria-label',label);
    return field;
  }
  const removeButton=(label,fn)=>{
    const b=button('',fn,'sm-kv-remove');b.title=label;b.setAttribute('aria-label',label);
    b.append(svg('x'));return b;
  };
  function group(parent,label,columns,list,addLabel,add,cls=''){
    const section=el('section','sm-extra-section'),head=el('div','sm-extra-section-head');
    const addButton=button('＋ '+addLabel,add,'sm-extra-add');
    head.append(el('h3','',label),addButton);
    section.append(head);
    if(columns){
      const captions=el('div','sm-kv-row sm-extra-columns '+cls);
      captions.setAttribute('aria-hidden','true');captions.append(...columns.map(s=>el('span','',s)));
      section.append(captions);
    }
    section.append(list);parent.append(section);return addButton;
  }
  function addRow(header,key='',value=''){
    const rows=header?headerRows:bodyRows,list=header?headerList:bodyList;
    const row=el('div','sm-kv-row'+(header?'':' sm-kv-typed'));
    const name=field(header?'请求头名称':'请求参数名');name.value=key;name.placeholder=header?'请求头名称':'参数名';
    const entry={key:name,value:null,type:null,wrap:row};
    rows.push(entry);
    const remove=removeButton(header?'删除请求头':'删除请求参数',()=>{
      // Keep focus in the editor after deleting from the keyboard.
      const index=rows.indexOf(entry);
      rows.splice(index,1);row.remove();syncColumns();
      (rows[index]?.key??rows[index-1]?.key??list.parentElement?.querySelector?.('.sm-extra-add'))?.focus?.();
      changed(header);
    });
    if(header){
      entry.value=field('请求头内容');entry.value.value=value;
      row.append(name,entry.value,remove);
    }else{
      const kind=el('select','sm-input sm-select');kind.setAttribute('aria-label','参数类型');
      for(const [type,label] of types){const op=el('option','',label);op.value=type;kind.append(op);}
      kind.value=valueType(value);entry.type=kind;
      const valueSlot=el('div','sm-extra-value');
      const renderValue=(type,initialValue)=>{
        let input;
        if(type==='boolean'){
          const line=el('label','sm-input sm-extra-boolean'),control=el('span','sm-switch');
          input=field('布尔参数值','checkbox');input.className='';
          input.checked=initialValue===true||initialValue==='true';
          const status=el('span','',String(input.checked));status.setAttribute('aria-hidden','true');
          input.addEventListener('change',()=>{status.textContent=String(input.checked);});
          control.append(input,el('span','sm-switch-track'));line.append(control,status);valueSlot.replaceChildren(line);
        }else if(type==='json'){
          input=textArea(typeof initialValue==='string'?initialValue:JSON.stringify(initialValue,null,2),2,'{"key": "value"}');
          input.setAttribute('aria-label','JSON 参数值');valueSlot.replaceChildren(input);
        }else{
          input=field(type==='number'?'数字参数值':'文本参数值',type==='number'?'number':'text');
          if(type==='number')input.step='any';
          input.value=String(initialValue??'');valueSlot.replaceChildren(input);
        }
        entry.value=input;
      };
      let type=kind.value;
      const drafts=new Map();
      renderValue(type,type==='json'&&typeof value==='string'?JSON.stringify(value):value);
      kind.addEventListener('change',()=>{
        const prior=entry.value.type==='checkbox'?entry.value.checked:entry.value.value;
        drafts.set(type,prior);
        type=kind.value;
        renderValue(type,drafts.has(type)?drafts.get(type):type==='json'&&typeof prior==='string'?JSON.stringify(prior):prior);
      });
      row.append(name,kind,valueSlot,remove);
    }
    row.addEventListener('input',()=>changed(header));row.addEventListener('change',()=>changed(header));
    list.append(row);syncColumns();return name;
  }
  function syncColumns(){
    for(const [list,rows] of [[bodyList,bodyRows],[headerList,headerRows]]){
      const captions=list.parentElement?.querySelector?.('.sm-extra-columns');
      if(captions)captions.hidden=!rows.length;
    }
  }
  function drawChips(){
    chips.replaceChildren(...excluded.map((name,index)=>{
      const chip=el('span','sm-extra-chip'),remove=removeButton('移除不发送的参数 '+name,()=>{
        excluded.splice(index,1);drawChips();changed();excludeInput.focus?.();
      });
      chip.append(el('span','',name),remove);return chip;
    }));
  }
  function closeExcludeEntry(){
    excludeInput.value='';excludeEntry.hidden=true;
  }
  function commitExcludes(value){
    const entries=parseExcluded(value);
    if(!entries.length)return;
    excluded.push(...entries);closeExcludeEntry();drawChips();changed();addExclude.focus?.();
  }
  group(structured,'请求参数',['参数名','类型','值'],bodyList,'添加参数',()=>{addRow(false).focus?.();changed();},'sm-kv-typed');
  const excludeEntry=el('div','sm-kv-row sm-exclude-entry');
  excludeInput=field('不发送的参数名');excludeInput.placeholder='输入名称，回车添加';
  const cancelExclude=removeButton('取消添加不发送的参数',()=>{
    closeExcludeEntry();changed();addExclude.focus?.();
  });
  excludeEntry.append(excludeInput,cancelExclude);
  const exclusionList=el('div','sm-kv-list');exclusionList.append(chips,excludeEntry);
  const addExclude=group(structured,'不发送的参数',null,exclusionList,'添加名称',()=>{
    excludeEntry.hidden=false;excludeInput.focus?.();
  });
  excludeInput.addEventListener('keydown',e=>{if(e.key==='Enter'){e.preventDefault();commitExcludes(excludeInput.value);}});
  excludeInput.addEventListener('paste',e=>{
    const value=e.clipboardData?.getData('text/plain');
    if(value&&/[,\r\n]/.test(value)){e.preventDefault();commitExcludes(value);}
  });
  excludeInput.addEventListener('input',()=>changed());
  group(structured,'自定义请求头',['名称','内容'],headerList,'添加标头',()=>{addRow(true).focus?.();changed(true);});
  for(const [label,help,input] of [
    ['请求参数','每行一个「名称: 值」，也支持 JSON 对象。',rawBody],
    ['不发送的参数','每行填写一个参数名。',rawExclude],
    ['自定义请求头','每行一个「名称: 内容」。',rawHeader],
  ]){
    const section=el('section','sm-extra-section');input.setAttribute('aria-label',label+'（原始格式）');
    input.addEventListener('input',()=>changed(input===rawHeader));
    section.append(sectionTitle(label,help),input);raw.append(section);
  }
  function readHeaderText(){
    if(inRaw)return rawHeader.value;
    return headerLines(headerRows.flatMap(({key,value})=>{
      const name=key.value.trim();
      if(!name&&!value.value)return [];
      // Keep table drafts on a single line; never interpret a colon in the name as another field.
      if(!headerName.test(name))throw Error('请填写有效的请求头名称');
      return [[name,value.value]];
    }));
  }
  function read(){
    if(inRaw)return {include:parseExtraBody(rawBody.value),exclude:parseExcluded(rawExclude.value),headers:parseHeaderLines(rawHeader.value)};
    const include=Object.create(null);
    for(const {key,type,value} of bodyRows){
      const name=key.value;
      if(!name.trim()){
        if(type.value==='boolean'||value.value||value.validity?.badInput)throw Error('请填写请求参数名');
        continue;
      }
      if(bodyKeyBlocked.has(name))throw Error('参数名不允许：'+name);
      if(Object.hasOwn(include,name))throw Error('参数名重复：'+name);
      if(type.value==='boolean')include[name]=value.checked;
      else if(type.value==='number'){
        if(!value.value.trim()||!Number.isFinite(Number(value.value)))throw Error('「'+name+'」需要有效数字');
        include[name]=Number(value.value);
      }else if(type.value==='json'){
        try{include[name]=JSON.parse(value.value);}catch{throw Error('「'+name+'」的 JSON 格式有误');}
      }else include[name]=value.value;
    }
    return {include:{...include},exclude:[...excluded,...parseExcluded(excludeInput.value)],headers:parseHeaderLines(readHeaderText())};
  }
  function populateRows(value){
    bodyList.replaceChildren();bodyRows=[];headerList.replaceChildren();headerRows=[];
    for(const [key,val] of Object.entries(value.include||{}))addRow(false,key,val);
    for(const [key,val] of Object.entries(value.headers||{}))addRow(true,key,val);
    excluded=[...(value.exclude||[])];closeExcludeEntry();drawChips();syncColumns();
  }
  function assertBodyRoundTrip(value){
    if(JSON.stringify(read().include)!==JSON.stringify(value.include||{}))
      throw Error('这份配置含只能在原始格式中编辑的参数名');
  }
  function applyMode(){
    raw.hidden=!inRaw;structured.hidden=inRaw;
    toggleToRows.setAttribute('aria-pressed',String(!inRaw));toggleToRaw.setAttribute('aria-pressed',String(inRaw));
  }
  function populateRaw(value){
    rawBody.value=Object.keys(value.include||{}).length?JSON.stringify(value.include,null,2):'';
    rawExclude.value=(value.exclude||[]).join('\n');rawHeader.value=headerLines(Object.entries(value.headers||{}));
  }
  function switchMode(next){
    if(next===inRaw)return;
    try{
      const value=read();
      if(next)populateRaw(value);
      else{
        populateRows(value);
        // Some valid legacy JSON keys are deliberately available only in the raw editor.
        inRaw=false;
        try{assertBodyRoundTrip(value);}catch(e){inRaw=true;throw e;}
      }
      inRaw=next;applyMode();updateIssue('');updateCount();onEdit();
    }catch(e){updateIssue('无法切换：'+e.message+'。未改动当前草稿。');}
  }
  function snapshot(){
    try{return JSON.stringify(read());}
    catch{
      if(inRaw)return JSON.stringify([rawBody.value,rawExclude.value,rawHeader.value]);
      return JSON.stringify([bodyRows.map(({key,type,value})=>[key.value,type.value,value.value,value.checked,value.validity?.badInput]),
        excluded,excludeInput.value,headerRows.map(({key,value})=>[key.value,value.value])]);
    }
  }
  content.append(toolbar,structured,raw,issue);
  root.append(title,content);populateRows(initial);
  try{assertBodyRoundTrip(initial);}catch{inRaw=true;populateRaw(initial);}
  applyMode();updateCount();
  return {root,read,readHeaderText,snapshot,headerSnapshot:()=>inRaw?rawHeader.value:
    headerLines(headerRows.filter(({key,value})=>key.value.trim()||value.value).map(({key,value})=>[key.value.trim(),value.value]))};
}
