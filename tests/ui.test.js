import {chatScopeKey} from '../chat-scope.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import {mountUI} from '../ui.js';
import {createExtraParametersEditor} from '../extra-parameters-ui.js';
import {createPendingPanel,describeTaskError} from '../pending-ui.js';
import {freshMemory,defaultSettings,commitLeaf,normalizeDelta,messageFingerprint,userFingerprint,editGeneratedLeaf,deleteGeneratedLeaf,editGeneratedChapter,deleteGeneratedChapter,mergeEntities,unmergeEntity,deriveState,addManual,correctEntity,clearEntityCorrection} from '../core.js';
import {readFileSync} from 'node:fs';

class FakeElement{
  constructor(tag){this.tag=tag;this.children=[];this.attrs={};this.style={};this.dataset={};this.listeners={};this.open=false;this.value='';this.className='';this.textContent='';this.checked=false;this.scrollTop=0;}
  get classList(){
    const classes=()=>new Set(String(this.className||'').split(/\\s+/).filter(Boolean));
    return {
      contains:name=>classes().has(name),
      add:(...names)=>{const c=classes();names.forEach(n=>c.add(n));this.className=[...c].join(' ');},
      remove:(...names)=>{const c=classes();names.forEach(n=>c.delete(n));this.className=[...c].join(' ');},
      toggle:(name,force)=>{const c=classes(),enabled=force??!c.has(name);
        if(enabled)c.add(name);else c.delete(name);
        this.className=[...c].join(' ');return enabled;}
    };
  }
  removeAttribute(key){delete this.attrs[key];}
  getAttribute(key){return this.attrs[key]??null;}
  closest(selector){
    if(selector.includes('[hidden]')&&this.hidden)return this;
    if(selector.includes('[inert]')&&this.inert)return this;
    return this.parent?.closest?.(selector)||null;
  }

  append(...nodes){for(const x of nodes){if(x===undefined)throw Error('undefined child');this.children.push(x);if(x&&typeof x==='object')x.parent=this;}}
  prepend(...nodes){this.children.unshift(...nodes);}
  replaceChildren(...nodes){this.children=[];this.append(...nodes);}
  setAttribute(key,value){this.attrs[key]=String(value);}
  addEventListener(key,fn){(this.listeners[key]||=[]).push(fn);}
  attachShadow(){this.shadow=new FakeElement('shadow-root');return this.shadow;}
  showModal(){this.open=true;}
  close(){this.open=false;}
  focus(){}
  getBoundingClientRect(){return {left:0,right:900,top:0,bottom:680};}
  querySelector(selector){if(selector==='.sm-notice')return find(this,x=>x.className==='sm-notice');return null;}
  querySelectorAll(selector){
    const names=new Set(selector.split(',').map(x=>x.trim().split(/[:\\[.]/)[0]));
    return walk(this).slice(1).filter(x=>names.has(x.tag));
  }
  remove(){if(this.parent)this.parent.children=this.parent.children.filter(x=>x!==this);}
  fire(key,extra={}){for(const fn of this.listeners[key]||[])fn({target:this,preventDefault(){},...extra});}
}
function walk(root){return [root,...root.children.flatMap(x=>x instanceof FakeElement?walk(x):[])];}
function find(root,fn){return walk(root).find(fn);}
function expandRecord(record){
  assert.ok(record,'record exists before expanding it');
  record.open=true;record.fire('toggle');
  return record;
}
function openEntityTab(record,label){
  expandRecord(record);
  const tab=find(record,x=>x.tag==='button'&&String(x.textContent).startsWith(label));
  assert.ok(tab,label+' tab is available after expanding the card');
  tab.fire('click');
  return tab;
}
function withUI(fn){
  const old={document:globalThis.document,localStorage:globalThis.localStorage};
  const storage=new Map(),body=new FakeElement('body');
  globalThis.document={body,createElement:tag=>new FakeElement(tag),createElementNS:(_,tag)=>new FakeElement(tag)};
  globalThis.localStorage={getItem:key=>storage.get(key)||null,setItem:(key,value)=>storage.set(key,value)};
  const cleanup=()=>{globalThis.document=old.document;globalThis.localStorage=old.localStorage;};
  let result;
  try{result=fn(body,storage);}catch(error){cleanup();throw error;}
  if(result&&typeof result.then==='function')return result.finally(cleanup);
  cleanup();return result;
}
test('summary errors explain provider failure in plain language',()=>{
  assert.equal(describeTaskError({code:'invalid_summary_json'}),'摘要返回格式不正确');
  assert.match(describeTaskError({code:'context_length_exceeded'}),/上下文上限/);
  assert.match(describeTaskError({code:'main_api_error'}),/主 API 生成失败/);
  assert.equal(describeTaskError({code:'toString'}),'错误代码：toString');
});

test('restore hidden originals confirmation uses real paragraph breaks',()=>withUI(body=>{
  const prevWindow=globalThis.window;
  let seen='';
  globalThis.window={confirm:text=>{seen=text;return false;}};
  try{
    const cfg=defaultSettings();cfg.summary.autoHide=false;
    const ctx={chat:[{is_system:true,mes:'旧剧情',extra:{story_memory_hidden:true}}],chatMetadata:{},getCurrentChatId:()=> 'restore'};
    const view=mountUI({context:()=>ctx,memory:freshMemory,settings:()=>cfg,
      queue:{busy:false,enqueueMissing(){},restoreAllHidden(){throw Error('user cancelled');}}});
    view.open();
    const restore=find(body.children[0].shadow,x=>x.tag==='button'&&x.textContent==='恢复已隐藏正文');
    assert.ok(restore);restore.fire('click');
    assert.match(seen,/吗？\n\n原文/);
    assert.doesNotMatch(seen,/\\n/);
  }finally{globalThis.window=prevWindow;}
}));
test('dark mode is default; sun and moon toggle persist without rebuilding form',()=>withUI((body,storage)=>{
  const ctx={chat:[],chatMetadata:{},getCurrentChatId:()=>''};
  const api={context:()=>ctx,memory:freshMemory,settings:defaultSettings,queue:{busy:false,enqueueMissing(){}},onClose(){}};
  const view=mountUI(api),dialog=body.children[0].shadow.children[1];
  assert.equal(dialog.dataset.theme,'dark');
  assert.equal(dialog.open,false);
  view.open();
  const toggle=find(dialog,x=>x.attrs['data-testid']==='theme-toggle');
  assert.ok(toggle);assert.match(toggle.attrs['aria-label'],/明亮/);
  const settings=find(dialog,x=>x.className?.includes('sm-nav-item')&&walk(x).some(y=>y.textContent==='设置'));
  assert.ok(settings);settings.fire('click');
  const groups=walk(dialog).filter(x=>x.className==='sm-accordion');
  assert.equal(groups.length,5,'unified retrieval keeps settings at five top-level groups');
  const formInput=find(dialog,x=>x.tag==='input'&&x.value==='');
  assert.ok(formInput);
  formInput.value='custom-draft';
  const beforeInput=formInput;
  toggle.fire('click');
  assert.equal(dialog.dataset.theme,'light');
  assert.equal(storage.get('story-memory-theme'),'light');
  assert.match(toggle.attrs['aria-label'],/暗色/);
  assert.equal(beforeInput.value,'custom-draft');
  assert.ok(walk(dialog).includes(beforeInput),'theme change must not rebuild input');
  toggle.fire('click');assert.equal(dialog.dataset.theme,'dark');
  formInput.value=''; // Reverted input is clean.
  view.open(false);
  assert.equal(dialog.open,false);
  assert.equal(find(dialog,x=>x.tag==='main').children.length,0);
}));
test('theme CSS is scoped and does not rely on OS theme overriding user choice',()=>{
 const css=readFileSync(new URL('../style.css',import.meta.url),'utf8');
 assert.match(css,/\.sm-dialog\[data-theme=light\]/);
 assert.match(css,/\.sm-dialog::backdrop/);
 assert.doesNotMatch(css,/prefers-color-scheme/);
});

test('API settings expose follow-main mode and group all advanced parameters',()=>withUI((body)=>{
 const ctx={chat:[],chatMetadata:{},getCurrentChatId:()=>''};
 let saved=null;
 const api={context:()=>ctx,memory:freshMemory,settings:defaultSettings,queue:{busy:false,enqueueMissing(){}},saveSettings:x=>saved=x};
 const view=mountUI(api);view.open();
 const dialog=body.children[0].shadow.children[1];
 find(dialog,x=>x.className?.includes('sm-nav-item')&&walk(x).some(y=>y.textContent==='设置')).fire('click');
 const extras=find(dialog,x=>x.className?.includes('sm-extra'));
 assert.ok(extras);
 assert.equal(walk(extras).filter(x=>x.className==='sm-extra-section').length,6,'three sections per editor mode');
 for(const name of ['请求参数','不发送的参数','自定义请求头'])
   assert.ok(walk(extras).some(x=>x.textContent===name));
 const options=walk(dialog).filter(x=>x.tag==='option');
 assert.ok(options.some(x=>x.value==='main'&&x.textContent==='跟随主 API'));
 const select=find(dialog,x=>x.tag==='select');
 const tip=find(dialog,x=>x.id==='sm-summary-api-main-tip');
 assert.deepEqual(select.parent.children.slice(-2),[select,tip]);
 assert.equal(select.getAttribute('aria-describedby'),tip.id);
 select.value='custom';select.fire('change');
 assert.equal(tip.hidden,true);
 assert.equal(select.getAttribute('aria-describedby'),null);
 select.value='main';select.fire('change');
 assert.equal(find(dialog,x=>x.className==='sm-form-stack')?.hidden,true);
 const submit=find(dialog,x=>x.textContent==='保存设置'&&x.tag==='button');
 assert.ok(submit);submit.fire('click');
 assert.equal(saved.api.mode,'main');
 assert.deepEqual(saved.api.headers,{});
}));
test('prompt editor displays full defaults for summary, chapter, and overview',()=>withUI((body)=>{
 const ctx={chat:[],chatMetadata:{},getCurrentChatId:()=>''};
 const view=mountUI({context:()=>ctx,memory:freshMemory,settings:defaultSettings,queue:{busy:false,enqueueMissing(){}}});view.open();
 const dialog=body.children[0].shadow.children[1];
 find(dialog,x=>x.className?.includes('sm-nav-item')&&walk(x).some(y=>y.textContent==='设置')).fire('click');
 const groups=walk(dialog).filter(x=>x.className==='sm-prompt-group');
 assert.equal(groups.length,4);
 const values=groups.map(g=>walk(g).find(x=>x.tag==='textarea')?.value||'');
 assert.ok(values[0].includes('characters'));
 assert.ok(values[0].includes('items'));
 assert.ok(values[0].includes('scenes'));
 assert.ok(values[1].includes('章节'));
 assert.ok(values[2].includes('二次总结'));
 assert.ok(values[3].includes('长期'));
 assert.ok(walk(dialog).some(x=>x.textContent==='Embedding API 密钥'));
}));

test('independent summary API form shows URL, key and model without changing main API',()=>withUI(body=>{
  const ctx={chat:[],chatMetadata:{},getCurrentChatId:()=>''};
  let saved;
  const api={context:()=>ctx,memory:freshMemory,settings:defaultSettings,queue:{busy:false,enqueueMissing(){}},
    saveSettings:x=>{saved=x;},fetchSummaryModels:async()=>['model-a']};
  const view=mountUI(api);view.open();
  const dialog=body.children[0].shadow.children[1];
  find(dialog,x=>x.className?.includes('sm-nav-item')&&walk(x).some(y=>y.textContent==='设置')).fire('click');
  assert.ok(walk(dialog).some(x=>x.textContent==='摘要 API'));
  const mode=find(dialog,x=>x.tag==='select'&&x.children.some(y=>y.value==='custom'));
  assert.equal(mode.value,'main');
  const custom=find(dialog,x=>x.className==='sm-form-stack'&&walk(x).some(y=>y.textContent==='API 地址'));
  assert.equal(custom.hidden,true);
  mode.value='custom';mode.fire('change');
  assert.equal(custom.hidden,false);
  const key=walk(custom).find(x=>x.tag==='input'&&x.type==='password');
  assert.ok(key);key.value='synthetic-key';
  const url=walk(custom).find(x=>x.tag==='input'&&x.type==='url');
  url.value='https://summary.example.invalid/v1';
  const model=walk(custom).find(x=>x.tag==='input'&&x.placeholder==='填写模型 ID 或刷新获取');
  model.value='model-a';
  const submit=find(dialog,x=>x.tag==='button'&&x.textContent==='保存设置');
  submit.fire('click');
  assert.equal(saved.api.mode,'custom');
  assert.equal(saved.api.url,'https://summary.example.invalid/v1');
  assert.equal(saved.api.model,'model-a');
  assert.equal(saved.api.key,'synthetic-key');
  assert.equal(saved.api.secretId,undefined);
}));

test('model refresh replaces entry with a selectable list and keeps the chosen model',()=>withUI(async body=>{
  const ctx={chat:[],chatMetadata:{},getCurrentChatId:()=>''},cfg=defaultSettings();
  let saved;
  const view=mountUI({context:()=>ctx,memory:freshMemory,settings:()=>cfg,
    queue:{busy:false,enqueueMissing(){}},
    fetchSummaryModels:async ({url,key})=>{
      assert.equal(url,'https://summary.example.invalid/v1');
      assert.equal(key,'synthetic-key');
      return ['model-a','model-b'];
    },
    saveSettings:value=>{saved=value;}
  });
  view.open();const dialog=body.children[0].shadow.children[1];
  find(dialog,x=>x.className?.includes('sm-nav-item')&&walk(x).some(y=>y.textContent==='设置')).fire('click');
  const mode=find(dialog,x=>x.tag==='select'&&x.children.some(y=>y.value==='custom'));
  mode.value='custom';mode.fire('change');
  const custom=find(dialog,x=>x.className==='sm-form-stack'&&walk(x).some(y=>y.textContent==='API 地址'));
  walk(custom).find(x=>x.tag==='input'&&x.type==='url').value='https://summary.example.invalid/v1';
  walk(custom).find(x=>x.tag==='input'&&x.type==='password').value='synthetic-key';
  const refresh=find(dialog,x=>x.attrs['aria-label']==='刷新模型列表');
  assert.ok(refresh);refresh.fire('click');
  await new Promise(resolve=>setImmediate(resolve));
  const picker=find(dialog,x=>x.attrs['aria-label']==='选择摘要模型');
  assert.equal(picker.hidden,false);
  assert.ok(picker.children.some(x=>x.value==='model-b'));
  picker.value='model-b';picker.fire('change');
  assert.equal(picker.hidden,true);
  find(dialog,x=>x.tag==='button'&&x.textContent==='保存设置').fire('click');
  assert.equal(saved.api.model,'model-b');
}));

test('vector API settings are private to the plugin and save without ST secret calls',()=>withUI(body=>{
 const ctx={chat:[],chatMetadata:{},getCurrentChatId:()=>''};
 let next;
 const view=mountUI({context:()=>ctx,memory:freshMemory,settings:defaultSettings,
   queue:{busy:false,enqueueMissing(){}},saveSettings:value=>{next=value;}});
 view.open();
 const dialog=body.children[0].shadow.children[1];
 find(dialog,x=>x.className?.includes('sm-nav-item')&&walk(x).some(y=>y.textContent==='设置')).fire('click');
 const field=walk(dialog).find(x=>x.tag==='label'&&walk(x).some(y=>y.textContent==='Embedding API 密钥'));
 assert.ok(field);
 const key=walk(field).find(x=>x.tag==='input');
 assert.ok(key);key.value='synthetic-embedding-key';
 find(dialog,x=>x.tag==='button'&&x.textContent==='保存设置').fire('click');
 assert.equal(next.vector.key,'synthetic-embedding-key');
 assert.equal(next.vector.url,'https://api.siliconflow.cn/v1');
 assert.equal(next.api.temperature,0);
 assert.equal(next.api.maxTokens,null);
 assert.equal(next.summary.leafBatchThreshold,12);
 assert.equal(next.summary.resummaryThreshold,6);
 assert.equal(next.summary.higherResummaryThreshold,3);
 assert.equal(next.prompts.resummary2,'','unmodified default must not be pinned');
}));

test('rerank settings expose independent model while sharing vector API connection',()=>withUI(body=>{
 const ctx={chat:[],chatMetadata:{},getCurrentChatId:()=>''};let saved;
 const view=mountUI({context:()=>ctx,memory:freshMemory,settings:defaultSettings,
   queue:{busy:false,enqueueMissing(){}},saveSettings:next=>{saved=next;}});
 view.open();const dialog=body.children[0].shadow.children[1];
 find(dialog,x=>x.className?.includes('sm-nav-item')&&walk(x).some(y=>y.textContent==='设置')).fire('click');
 const toggle=walk(dialog).find(x=>x.className==='sm-switch-row'&&walk(x).some(y=>y.textContent==='启用重排（Rerank）'));
 assert.ok(toggle);const check=walk(toggle).find(x=>x.tag==='input');assert.equal(check.checked,false);
 check.checked=true;
 const modelLabel=walk(dialog).find(x=>x.tag==='label'&&walk(x).some(y=>y.textContent==='重排模型'));
 assert.ok(modelLabel);const model=walk(modelLabel).find(x=>x.tag==='input');
 assert.equal(model.value,'BAAI/bge-reranker-v2-m3');
 model.value='Qwen/Qwen3-Reranker-0.6B';
 find(dialog,x=>x.tag==='button'&&x.textContent==='保存设置').fire('click');
 assert.equal(saved.vector.rerankEnabled,true);
 assert.equal(saved.vector.rerankModel,'Qwen/Qwen3-Reranker-0.6B');
 assert.equal(saved.vector.rerankCandidates,15);
 assert.equal(saved.vector.model,'BAAI/bge-m3');
}));
test('summary settings expose delayed floor count and automatic hiding toggle',()=>withUI(body=>{
 const ctx={chat:[],chatMetadata:{},getCurrentChatId:()=>''};
 let saved;
 const view=mountUI({context:()=>ctx,memory:freshMemory,settings:defaultSettings,
   queue:{busy:false,enqueueMissing(){}},saveSettings:x=>{saved=x;}});
 view.open();const dialog=body.children[0].shadow.children[1];
 find(dialog,x=>x.className?.includes('sm-nav-item')&&walk(x).some(y=>y.textContent==='设置')).fire('click');
 const delay=walk(dialog).find(x=>x.className?.includes('sm-summary-number-card')&&walk(x).some(y=>y.textContent==='延迟摘要'));
 assert.ok(delay);
 const delayInput=walk(delay).find(x=>x.tag==='input');
 assert.equal(delayInput.value,'1');
 delayInput.value='4';
 const toggle=walk(dialog).find(x=>x.className==='sm-switch-row'&&walk(x).some(y=>y.textContent==='摘要完成后自动隐藏'));
 assert.ok(toggle);const checkbox=walk(toggle).find(x=>x.tag==='input');
  assert.equal(checkbox.checked,true);
  checkbox.checked=false;
 find(dialog,x=>x.tag==='button'&&x.textContent==='保存设置').fire('click');
 assert.equal(saved.summary.delayFloors,4);
  assert.equal(saved.summary.autoHide,false);
}));

test('restore defaults keeps connection secrets and remembers, asks before replacing settings',()=>withUI(body=>{
  const previousWindow=globalThis.window;
  const ctx={chat:[],chatMetadata:{},getCurrentChatId:()=>''};
  let cfg=defaultSettings();
  cfg.api.mode='custom';
  cfg.api.key='synthetic-not-a-real-key';
  cfg.api.url='https://example.invalid/v1';
  cfg.api.model='synthetic-model';
  cfg.api.headers={'X-Example':'synthetic'};
  cfg.api.temperature=.2;cfg.api.maxTokens=4096;
  cfg.vector.key='synthetic-vector-value';cfg.vector.model='custom-embedding';
   cfg.autoSummary=false;cfg.summary.autoHide=false;cfg.summary.delayFloors=6;
  cfg.prompts.summaryFull='Custom prompt';
  let consent=false,saves=0;
  globalThis.window={confirm:()=>consent};
  try{
    const ui=mountUI({context:()=>ctx,memory:freshMemory,settings:()=>cfg,
      queue:{busy:false,enqueueMissing(){}},
      saveSettings:value=>{cfg=structuredClone(value);saves++;}
    });
    ui.open();
    const dialog=body.children[0].shadow.children[1];
    find(dialog,x=>x.className?.includes('sm-nav-item')&&walk(x).some(y=>y.textContent==='设置')).fire('click');
    const reset=find(dialog,x=>x.attrs['data-testid']==='reset-settings');
    assert.ok(reset);
    reset.fire('click');assert.equal(saves,0,'cancelled reset must not save');
    const apiUrl=walk(dialog).find(x=>x.tag==='input'&&x.value==='https://example.invalid/v1');
    const apiModel=walk(dialog).find(x=>x.tag==='input'&&x.value==='synthetic-model');
    apiUrl.value='https://latest.invalid/v1';apiModel.value='latest-model';
    find(dialog,x=>x.tag==='button'&&x.textContent==='保存设置').fire('click');
    assert.equal(saves,1);
    // Unsaved edits should not displace this tab's most recently saved connection.
    apiUrl.value='https://unsaved.invalid/v1';
    consent=true;reset.fire('click');
    assert.equal(saves,1,'restoring defaults only fills a draft');
    assert.ok(find(dialog,x=>x.className==='sm-settings-draft-note'));
    find(dialog,x=>x.tag==='button'&&x.textContent==='保存设置').fire('click');
    assert.equal(saves,2);
    assert.equal(find(dialog,x=>x.className==='sm-settings-draft-note'),undefined);
    assert.equal(cfg.api.temperature,0);
    assert.equal(cfg.api.maxTokens,null);
     assert.equal(cfg.summary.autoHide,true);
     assert.equal(cfg.autoSummary,true);
    assert.equal(cfg.summary.delayFloors,1);
    assert.equal(cfg.prompts.summaryFull,'');
    assert.equal(cfg.api.mode,'custom');
    assert.equal(cfg.api.key,'synthetic-not-a-real-key');
    assert.equal(cfg.api.url,'https://latest.invalid/v1');
    assert.equal(cfg.api.model,'latest-model');
    assert.deepEqual(cfg.api.headers,{'X-Example':'synthetic'});
    assert.equal(cfg.vector.key,'synthetic-vector-value');
    assert.equal(cfg.vector.model,'BAAI/bge-m3');
  }finally{globalThis.window=previousWindow;}
}));

test('compact compression strip edits three independent thresholds and retained L0 count',()=>withUI(body=>{
 const ctx={chat:[],chatMetadata:{},getCurrentChatId:()=>''};let saved;
 const view=mountUI({context:()=>ctx,memory:freshMemory,settings:defaultSettings,
   queue:{busy:false,enqueueMissing(){}},saveSettings:s=>{saved=s;}});
 view.open();
 const dialog=body.children[0].shadow.children[1];
 find(dialog,x=>x.className?.includes('sm-nav-item')&&walk(x).some(y=>y.textContent==='设置')).fire('click');
 const path=find(dialog,x=>x.className==='sm-level-path');
 assert.deepEqual(path.children.map(step=>step.children.map(token=>token.textContent)),[
   ['L0 楼层摘要'],['→','L1 章节回顾'],['→','L2 阶段回顾'],['→','L3+ 长期回顾'],
 ]);
 const strips=walk(dialog).filter(x=>x.className==='sm-level-strip');
 assert.equal(strips.length,1,'one shared level strip, not three independent cards');
 const cells=walk(strips[0]).filter(x=>x.className==='sm-level-cell');
 assert.equal(cells.length,3);
 const thresholds=[
   ['章节回顾触发阈值','10'],['阶段回顾触发阈值','5'],['长期回顾触发阈值','2']
 ];
 for(const [label,value] of thresholds){
   const input=walk(strips[0]).find(x=>x.tag==='input'&&x.attrs['aria-label']===label);
   assert.ok(input,label);input.value=value;
 }
 const keep=find(dialog,x=>x.className==='sm-level-keep');
 assert.ok(keep);
 const keepInput=walk(keep).find(x=>x.tag==='input');
 assert.ok(keepInput);keepInput.value='4';
 assert.ok(walk(keep).some(x=>x.textContent==='暂不合并的楼层摘要'));
 assert.ok(walk(keep).some(x=>String(x.textContent||'').includes('暂不并入章节回顾')));
 const retry=find(dialog,x=>x.className==='sm-summary-retry');
 assert.ok(retry,'a single retry control does not need an advanced drawer');
 assert.equal(find(dialog,x=>x.className==='sm-summary-advanced'),undefined);
 const retryInput=walk(retry).find(x=>x.tag==='input');
 assert.ok(retryInput);retryInput.value='2';
 find(dialog,x=>x.tag==='button'&&x.textContent==='保存设置').fire('click');
 assert.equal(saved.summary.leafBatchThreshold,10);
 assert.equal(saved.summary.resummaryThreshold,5);
 assert.equal(saved.summary.higherResummaryThreshold,2);
 assert.equal(saved.summary.leafKeepRecent,4);
 assert.equal(saved.summary.retry,2);
}));
test('dark and light palettes have clear foreground and neutral cool backgrounds',()=>{
 const css=readFileSync(new URL('../style.css',import.meta.url),'utf8');
 assert.match(css,/\.sm-dialog\{--bg:#101722;/);
 assert.match(css,/--fg:#f4f6fc;/);
 assert.match(css,/\.sm-dialog\[data-theme=light\]\{[\s\S]*?--bg:#f3f6fb;/);
 assert.match(css,/\.sm-level-strip\{display:grid;grid-template-columns:repeat\(3,minmax\(0,1fr\)\)/);
 assert.match(css,/@media\(max-width:610px\)/);
 assert.doesNotMatch(css,/#f8f7f4|#fffefa|#d3a569/i);
});

test('generated timeline reads once; edit and delete use separate modal dialogs',()=>withUI(body=>{
 const ctx={chat:[{is_user:true,mes:'用户问路'},{is_user:false,mes:'角色进入小巷',swipe_id:0}],getCurrentChatId:()=> 'local-test'};
 let memory=commitLeaf(freshMemory(),1,messageFingerprint(ctx.chat[1]),
   normalizeDelta({summary:'旧摘要',time:'2026/7/11 星期六 06:22-06:29',location:'巷口',
     items:[{op:'add',name:'钥匙',owner:'角色'}]}),userFingerprint(ctx.chat,1));
 const view=mountUI({context:()=>ctx,memory:()=>memory,settings:defaultSettings,
   queue:{busy:false,enqueueMissing(){}},
   editLeaf:(index,patch)=>{memory=editGeneratedLeaf(memory,ctx.chat,index,patch);},
   deleteLeaf:index=>{memory=deleteGeneratedLeaf(memory,ctx.chat,index);}
 });
 view.open();
 const dialog=body.children[0].shadow.children[1];
 let card=find(dialog,x=>x.className==='sm-record');
 assert.ok(card);
 assert.equal(walk(card).filter(x=>x.tag==='textarea').length,0);
 assert.equal(find(card,x=>x.className==='sm-record-text').textContent,'旧摘要');
 assert.ok(walk(card).some(x=>x.className==='sm-record-subtitle'&&x.textContent.includes('地点：巷口')));
 card.open=true;
 find(card,x=>x.attrs['aria-label']==='编辑摘要').fire('click');
 let overlay=find(dialog,x=>x.className==='sm-record-modal-overlay');
 assert.ok(overlay);
 assert.equal(walk(overlay).find(x=>x.attrs.role==='dialog')?.attrs['aria-modal'],'true');
 assert.equal(find(card,x=>x.className==='sm-record-text').textContent,'旧摘要','read view is not duplicated');
 assert.equal(walk(card).some(x=>x.tag==='textarea'),false);
 let editor=find(overlay,x=>x.tag==='textarea'),time=find(overlay,x=>x.tag==='input'&&x.value.startsWith('2026'));
 assert.ok(editor&&time);
 assert.equal(time.value,'2026/07/11 · 06:22–06:29');
 editor.value='不应保存的草稿';
 find(overlay,x=>x.tag==='button'&&x.textContent==='取消').fire('click');
 assert.equal(find(dialog,x=>x.className==='sm-record-modal-overlay'),undefined);
 assert.equal(memory.leaves[1].summary,'旧摘要');

 find(card,x=>x.attrs['aria-label']==='编辑摘要').fire('click');
 overlay=find(dialog,x=>x.className==='sm-record-modal-overlay');
 editor=find(overlay,x=>x.tag==='textarea');time=find(overlay,x=>x.tag==='input'&&x.value.startsWith('2026'));
 editor.value='人工更正后的剧情';time.value='2026/7/11 06:22-06:29';
 find(overlay,x=>x.tag==='button'&&x.textContent==='保存修改').fire('click');
 assert.equal(memory.leaves[1].summary,'人工更正后的剧情');
 assert.equal(memory.leaves[1].time,'2026/07/11 · 06:22–06:29');
 assert.equal(find(dialog,x=>x.className==='sm-record-modal-overlay'),undefined);

 card=find(dialog,x=>x.className==='sm-record');
 find(card,x=>x.attrs['aria-label']==='删除摘要').fire('click');
 overlay=find(dialog,x=>x.className==='sm-record-modal-overlay');
 assert.ok(overlay);
 assert.ok(walk(overlay).some(x=>x.textContent.includes('原始聊天不会删除')));
 assert.ok(memory.leaves[1]);
 find(overlay,x=>x.tag==='button'&&x.textContent==='取消').fire('click');
 assert.ok(memory.leaves[1]);
 find(card,x=>x.attrs['aria-label']==='删除摘要').fire('click');
 overlay=find(dialog,x=>x.className==='sm-record-modal-overlay');
 find(overlay,x=>x.tag==='button'&&x.textContent==='确认删除').fire('click');
 assert.equal(memory.leaves[1],undefined);
 assert.equal(ctx.chat[1].mes,'角色进入小巷');
 assert.equal(find(dialog,x=>x.className==='sm-record-modal-overlay'),undefined);
}));
test('generated L1 chapter uses text-only edit modal; Esc closes nested modal not whole extension',()=>withUI(body=>{
 const ctx={chat:[{is_user:false,mes:'AI剧情'}],getCurrentChatId:()=> 'local-test'};
 let memory=commitLeaf(freshMemory(),0,messageFingerprint(ctx.chat[0]),normalizeDelta({summary:'楼层'}));
 memory.chapters.push({id:'chapter:1',level:1,children:['floor:0'],summary:'阶段总结'});
 const view=mountUI({context:()=>ctx,memory:()=>memory,settings:defaultSettings,
   queue:{busy:false,enqueueMissing(){}},
   editChapter:(id,summary)=>{memory=editGeneratedChapter(memory,ctx.chat,id,summary);},
   deleteChapter:id=>{memory=deleteGeneratedChapter(memory,ctx.chat,id);}
 });
 view.open();const dialog=body.children[0].shadow.children[1];
 find(dialog,x=>x.tag==='button'&&x.textContent==='分层回顾').fire('click');
 let card=find(dialog,x=>x.className==='sm-record');
 find(card,x=>x.attrs['aria-label']==='编辑摘要').fire('click');
 let overlay=find(dialog,x=>x.className==='sm-record-modal-overlay');
 assert.ok(overlay);
 assert.equal(walk(overlay).filter(x=>x.tag==='input').length,0,'L1 modal only has summary field');
 assert.ok(walk(overlay).some(x=>x.textContent==='编辑 章节回顾'));
 dialog.fire('cancel');
 assert.equal(find(dialog,x=>x.className==='sm-record-modal-overlay'),undefined);
 assert.equal(dialog.open,true,'closing inner modal does not close extension');
 find(card,x=>x.attrs['aria-label']==='编辑摘要').fire('click');
 overlay=find(dialog,x=>x.className==='sm-record-modal-overlay');
 find(overlay,x=>x.tag==='textarea').value='改写过的 L1 阶段总结';
 find(overlay,x=>x.tag==='button'&&x.textContent==='保存修改').fire('click');
 assert.equal(memory.chapters[0].summary,'改写过的 L1 阶段总结');
 card=find(dialog,x=>x.className==='sm-record');
 find(card,x=>x.attrs['aria-label']==='删除摘要').fire('click');
 overlay=find(dialog,x=>x.className==='sm-record-modal-overlay');
 find(overlay,x=>x.tag==='button'&&x.textContent==='确认删除').fire('click');
 assert.equal(memory.chapters.length,0);
 assert.ok(memory.leaves[0],'underlying fact stays');
}));
test('modal backdrop and close actions discard draft without changing saved summary',()=>withUI(body=>{
 const ctx={chat:[{is_user:false,mes:'内容'}],getCurrentChatId:()=> 'test'};
 const memory=commitLeaf(freshMemory(),0,messageFingerprint(ctx.chat[0]),normalizeDelta({summary:'保存的内容'}));
 const view=mountUI({context:()=>ctx,memory:()=>memory,settings:defaultSettings,
   queue:{busy:false,enqueueMissing(){}}});
 view.open();
 const dialog=body.children[0].shadow.children[1],card=find(dialog,x=>x.className==='sm-record');
 find(card,x=>x.attrs['aria-label']==='编辑摘要').fire('click');
 const overlay=find(dialog,x=>x.className==='sm-record-modal-overlay');
 find(overlay,x=>x.tag==='textarea').value='草稿';
 overlay.fire('click',{target:overlay});
 assert.equal(find(dialog,x=>x.className==='sm-record-modal-overlay'),undefined);
 assert.equal(memory.leaves[0].summary,'保存的内容');
 find(card,x=>x.attrs['aria-label']==='编辑摘要').fire('click');
 dialog.fire('click',{target:dialog,clientX:-10,clientY:0});
 assert.equal(find(dialog,x=>x.className==='sm-record-modal-overlay'),undefined);
 assert.equal(dialog.open,true,'outer backdrop should close inner dialog first');
 view.open(false);
 assert.equal(dialog.open,false);
}));
test('items provide an undoable merge selector, without changing scenes or characters',()=>withUI(body=>{
 const oldWindow=globalThis.window;globalThis.window={confirm:()=>true};
 try{
  const ctx={chat:[{is_user:false,mes:'发现道具'},{is_user:false,mes:'道具换称呼'}],getCurrentChatId:()=> 'alias-ui'};
  let memory=commitLeaf(freshMemory(),0,messageFingerprint(ctx.chat[0]),normalizeDelta({
    summary:'拾起',items:[{op:'add',name:'银钥匙'}],
    scenes:[{op:'add',name:'老走廊'}],characters:[{op:'add',name:'向导'}]
  }));
  memory=commitLeaf(memory,1,messageFingerprint(ctx.chat[1]),normalizeDelta({
    summary:'移动',items:[{op:'update',name:'背包里的钥匙',location:'口袋'}],
    scenes:[{op:'update',name:'走廊'}],characters:[{op:'update',name:'旅行者'}]
  }));
  const view=mountUI({context:()=>ctx,memory:()=>memory,settings:defaultSettings,
    queue:{busy:false,enqueueMissing(){}},
    mergeEntity:(kind,from,to)=>{memory=mergeEntities(memory,ctx.chat,kind,from,to);},
    unmergeAlias:(kind,name)=>{memory=unmergeEntity(memory,kind,name);}
  });view.open();
  const dialog=body.children[0].shadow.children[1];
  find(dialog,x=>x.className?.includes('sm-nav-item')&&walk(x).some(y=>y.textContent==='物品')).fire('click');
  const before=deriveState(memory,ctx.chat);
  assert.equal(before.items.length,2);
  const source=find(dialog,x=>x.tag==='select'&&x.attrs['aria-label']==='待合并的实体');
  const dest=find(dialog,x=>x.tag==='select'&&x.attrs['aria-label']==='合并到实体');
  assert.ok(source&&dest);
  source.value=before.items[1].entity_id;
  dest.value=before.items[0].entity_id;
  find(dialog,x=>x.tag==='button'&&x.textContent==='确认合并').fire('click');
  assert.equal(deriveState(memory,ctx.chat).items.length,1);
  assert.equal(deriveState(memory,ctx.chat).scenes.length,2);
  assert.equal(deriveState(memory,ctx.chat).characters.length,2);
  view.refresh();
  const undo=find(dialog,x=>x.tag==='button'&&x.textContent==='撤销合并');
  assert.ok(undo);undo.fire('click');
  assert.equal(deriveState(memory,ctx.chat).items.length,2);
 }finally{globalThis.window=oldWindow;}
}));

test('same-name merge options have source labels and a paused alias is not listed as active',()=>withUI(body=>{
 const chat=[{mes:'船票由小林持有。'},{mes:'另一张同名船票由小陈持有。'}];
 let memory=freshMemory();
 for(const [i,owner] of ['小林','小陈'].entries())memory=commitLeaf(memory,i,messageFingerprint(chat[i]),normalizeDelta({
  summary:chat[i].mes,items:[{op:'add',name:'船票',owner,evidence:chat[i].mes}]
 },chat[i].mes));
 memory.entityAliases={items:{旧称:{name:'旧称',to:'船票',targetId:'items:0:00000000'}}};
 const ctx={chat,getCurrentChatId:()=> 'alias-label-ui'};
 const view=mountUI({context:()=>ctx,memory:()=>memory,settings:defaultSettings,queue:{busy:false,enqueueMissing(){}}});
 view.open();const dialog=body.children[0].shadow.children[1];
 find(dialog,x=>x.className?.includes('sm-nav-item')&&walk(x).some(y=>y.textContent==='物品')).fire('click');
 const selector=find(dialog,x=>x.tag==='select'&&x.attrs['aria-label']==='待合并的实体');
 assert.ok(walk(selector).some(x=>x.textContent==='船票（#0 · 小林）'));
 assert.ok(walk(selector).some(x=>x.textContent==='船票（#1 · 小陈）'));
 assert.ok(walk(dialog).some(x=>x.textContent==='旧称 → 船票（当前分支未生效）'));
}));

test('entity cards offer explicit merge and undo instead of fuzzy automatic grouping',()=>withUI(body=>{
 const oldWindow=globalThis.window;let allow=false;
 globalThis.window={confirm:()=>allow};
 try{
   const ctx={chat:[{is_user:false,mes:'第一幕'},{is_user:false,mes:'第二幕'}],getCurrentChatId:()=> 'synthetic-chat'};
   let memory=freshMemory();
   memory=commitLeaf(memory,0,messageFingerprint(ctx.chat[0]),
     normalizeDelta({summary:'拾到钥匙',items:[{op:'add',name:'旧铜钥匙'}],
       scenes:[{op:'add',name:'大厅'}],characters:[{op:'add',name:'店主'}]}));
   memory=commitLeaf(memory,1,messageFingerprint(ctx.chat[1]),
     normalizeDelta({summary:'钥匙换了称呼',items:[{op:'update',name:'店主的钥匙'}],
       scenes:[{op:'add',name:'大厅侧门'}],characters:[{op:'add',name:'店员'}]}));
   const view=mountUI({
     context:()=>ctx,memory:()=>memory,settings:defaultSettings,
     queue:{busy:false,enqueueMissing(){}},
     mergeEntity:(kind,from,to)=>{memory=mergeEntities(memory,ctx.chat,kind,from,to);},
     unmergeAlias:(kind,name)=>{memory=unmergeEntity(memory,kind,name);}
   });
   view.open();const dialog=body.children[0].shadow.children[1];
   find(dialog,x=>x.className?.includes('sm-nav-item')&&walk(x).some(y=>y.textContent==='物品')).fire('click');
   const cards=walk(dialog).filter(x=>x.className==='sm-record');
   assert.equal(cards.length,2);
   assert.equal(find(cards[1],x=>x.className==='sm-entity-controls'),undefined,'collapsed cards defer selectors');
   openEntityTab(cards[1],'合并称呼');
   const controls=find(cards[1],x=>x.className==='sm-entity-controls');
   assert.ok(controls);
   const picker=find(controls,x=>x.tag==='select');
   const target=deriveState(memory,ctx.chat).items[0];
   picker.value=target.entity_id;
   find(controls,x=>x.tag==='button').fire('click');
   assert.equal(deriveState(memory,ctx.chat).items.length,2,'cancel must preserve both');
   allow=true;
   find(controls,x=>x.tag==='button').fire('click');
   assert.equal(deriveState(memory,ctx.chat).items.length,1);
   assert.equal(deriveState(memory,ctx.chat).scenes.length,2);
   assert.equal(deriveState(memory,ctx.chat).characters.length,2);
   view.refresh();
   const undo=find(dialog,x=>x.tag==='button'&&x.textContent==='撤销合并');
   assert.ok(undo);
   undo.fire('click');
   assert.equal(deriveState(memory,ctx.chat).items.length,2);
 }finally{globalThis.window=oldWindow;}
}));


test('history search settings are simple, editable and retain defaults',()=>withUI(body=>{
  const ctx={chat:[],chatMetadata:{},getCurrentChatId:()=> 'history-form-test'};
  let saved;
  const ui=mountUI({context:()=>ctx,memory:freshMemory,settings:defaultSettings,
    queue:{busy:false,enqueueMissing(){}},saveSettings:next=>{saved=next;}});
  ui.open();
  const dialog=body.children[0].shadow.children[1];
  find(dialog,x=>x.className?.includes('sm-nav-item')&&walk(x).some(y=>y.textContent==='设置')).fire('click');
  const heading=walk(dialog).find(x=>x.textContent==='启用历史检索');
  assert.ok(heading);
  const toggle=walk(dialog).find(x=>x.className==='sm-switch-row'&&walk(x).some(y=>y.textContent==='启用历史检索'));
  assert.ok(toggle);
  const check=walk(toggle).find(x=>x.tag==='input');
  assert.equal(check.checked,true);
  const hits=walk(dialog).find(x=>x.tag==='label'&&walk(x).some(y=>y.textContent==='最多参考记忆'));
  const sources=walk(dialog).find(x=>x.tag==='label'&&walk(x).some(y=>y.textContent==='最多补充原文'));
  assert.equal(walk(hits).find(x=>x.tag==='input').value,'5');
  assert.equal(walk(sources).find(x=>x.tag==='input').value,'3');
  check.checked=false;
  walk(hits).find(x=>x.tag==='input').value='7';
  walk(sources).find(x=>x.tag==='input').value='0';
  find(dialog,x=>x.tag==='button'&&x.textContent==='保存设置').fire('click');
  assert.deepEqual(saved.retrieval,{enabled:false,modelLookup:false,maxQueries:5,maxCalls:1,maxHits:7,maxSources:0});
  const visible=walk(dialog).map(x=>String(x.textContent||'')).join('\n');
  assert.doesNotMatch(visible,/保留现有.*分层规则|内部实现|内部说明|代码实现|本地开发版|使用同一次检查结果|逐级融合旧摘要，保留原始记忆/);
}));

test('source button opens original message details without mutating archived memory',()=>withUI(body=>{
  const ctx={chat:[{is_user:false,mes:'剧情正文'}],getCurrentChatId:()=> 'source-modal-test'};
  const memory=commitLeaf(freshMemory(),0,messageFingerprint(ctx.chat[0]),normalizeDelta({summary:'剧情摘要'}));
  let called=null;
  const ui=mountUI({context:()=>ctx,memory:()=>memory,settings:defaultSettings,
    queue:{busy:false,enqueueMissing(){}},
    sourcePreview:(context,memo,key)=>{called=key;return [{index:0,text:'剧情：剧情正文'}];}});
  ui.open();
  const dialog=body.children[0].shadow.children[1];
  const card=find(dialog,x=>x.className==='sm-record');
  assert.ok(card);
  const source=find(card,x=>x.tag==='button'&&x.textContent==='查看原文');
  assert.ok(source);source.fire('click');
  assert.equal(called,'floor:0');
  const overlay=find(dialog,x=>x.className==='sm-record-modal-overlay');
  assert.ok(overlay);
  const area=find(overlay,x=>x.tag==='textarea');
  assert.equal(area.value,'剧情：剧情正文');
  assert.equal(area.readOnly,true);
  find(overlay,x=>x.tag==='button'&&x.textContent==='关闭').fire('click');
  assert.equal(find(dialog,x=>x.className==='sm-record-modal-overlay'),undefined);
  assert.equal(memory.leaves[0].summary,'剧情摘要');
}));

test('tool lookup log lazily shows the original as text, has no manual clear, and closes on chat change',()=>withUI(body=>{
  const cfg=defaultSettings();cfg.retrieval.modelLookup=true;
  const ctx={chat:[],chatMetadata:{},getCurrentChatId:()=> 'sample'};
  const raw=JSON.stringify({结果:[{查询:'灯',结果:{类别:'物品',名称:'<em>北港</em>'}}]});
  const records=[{turn:1,n:1,at:1000,floor:4,queries:['物品 · 灯'],status:'命中',note:'',reply:raw}];let reads=0,loads=0;
  const view=mountUI({context:()=>ctx,memory:freshMemory,settings:()=>cfg,queue:{},
    archiveLookupAvailability:()=> 'ready',readArchiveLog:()=>{reads++;return {rows:records,mode:'browser'};},
    loadArchiveLog:()=>{loads++;}});
  view.open();const dialog=body.children[0].shadow.children[1];
  find(dialog,x=>x.className?.includes('sm-nav-item')&&walk(x).some(y=>y.textContent==='设置')).fire('click');
  const trigger=find(dialog,x=>x.tag==='button'&&x.textContent==='查看检索记录');assert.ok(trigger);assert.equal(reads,0);
  trigger.fire('click');const panel=find(dialog,x=>x.className?.includes('sm-tool-log'));
  assert.ok(panel);assert.equal(reads,1);assert.equal(loads,1);const item=find(panel,x=>x.className==='sm-log-call');assert.ok(item);
  assert.ok(!find(item,x=>x.tag==='pre'));expandRecord(item);
  assert.equal(find(item,x=>x.tag==='pre').textContent,raw);assert.ok(!find(item,x=>x.tag==='em'));
  assert.ok(!find(panel,x=>x.textContent==='清空记录'));
  assert.ok(find(panel,x=>x.textContent==='每个聊天保留最近 20 次调用，仅保存在此浏览器。'));
  view.resetChatView();assert.ok(!find(dialog,x=>x.className?.includes('sm-tool-log')));
}));

test('memory retrieval groups historical and semantic search while hiding vector setup by default',()=>withUI(body=>{
 const ctx={chat:[],chatMetadata:{},getCurrentChatId:()=>''};let saved;
 const view=mountUI({context:()=>ctx,memory:freshMemory,settings:defaultSettings,
   queue:{busy:false,enqueueMissing(){}},saveSettings:s=>{saved=s;}});
 view.open();const dialog=body.children[0].shadow.children[1];
 find(dialog,x=>x.className?.includes('sm-nav-item')&&walk(x).some(y=>y.textContent==='设置')).fire('click');
 const groups=walk(dialog).filter(x=>x.className==='sm-accordion');
 assert.deepEqual(groups.map(g=>walk(g).find(x=>x.tag==='strong')?.textContent),[
   '摘要 API','摘要设置','记忆检索','记忆发送','提示配置'
 ]);
 const retrieval=groups[2],inject=groups[3];
 assert.equal(retrieval.tag,'details');
 const sections=walk(retrieval).filter(x=>x.className==='sm-memory-search-section');
 assert.equal(sections.length,3);
 assert.deepEqual(sections.map(x=>walk(x).find(y=>y.tag==='strong')?.textContent),
   ['启用历史检索','启用语义检索','启用工具检索']);
 const historyToggle=find(sections[0],x=>x.className==='sm-switch-row'&&walk(x).some(y=>y.textContent==='启用历史检索'));
 const semanticToggle=find(sections[1],x=>x.className==='sm-switch-row'&&walk(x).some(y=>y.textContent==='启用语义检索'));
 const lookupToggle=find(sections[2],x=>x.className==='sm-switch-row'&&walk(x).some(y=>y.textContent==='启用工具检索'));
 assert.equal(find(lookupToggle,x=>x.tag==='input').checked,false);
 const lookupCost=find(sections[2],x=>x.id==='sm-tool-lookup-cost');
 assert.equal(lookupCost?.textContent,'只有 AI 用到查档时，才会多发一次主模型请求。');
 assert.match(find(lookupToggle,x=>x.tag==='input').getAttribute('aria-describedby'),
   /^sm-switch-help-\d+ sm-tool-lookup-cost sm-tool-lookup-status$/);
 assert.equal(lookupCost.parent.className,'sm-switch-copy');
 for(const toggle of [historyToggle,semanticToggle,lookupToggle]){
   assert.equal(toggle.parent.children[0],toggle,'the setting row is the section heading');
   assert.ok(find(toggle,x=>x.className==='sm-switch-copy').children.some(x=>x.tag==='small'));
 }
 assert.ok(historyToggle&&semanticToggle,'each search mode has an independent toggle');
 assert.equal(find(historyToggle,x=>x.tag==='input').checked,true);
 assert.equal(find(semanticToggle,x=>x.tag==='input').checked,false);
 const config=find(retrieval,x=>x.className==='sm-memory-retrieval-config');
 assert.ok(config,'vector API settings are inside memory retrieval');
 assert.equal(config.tag,'details');
 assert.equal(config.open,false,'technical settings are collapsed by default');
 assert.equal(config.hidden,true,'disabled semantic retrieval hides its configuration');
 assert.equal(config.parent,sections[1]);
 const toolConfig=find(sections[2],x=>x.className==='sm-memory-retrieval-config');
 assert.equal(toolConfig.open,false,'tool limits are collapsed by default');
 assert.equal(toolConfig.hidden,true,'disabled tool retrieval hides its configuration');
 assert.equal(toolConfig.children[0].tag,'summary');
 assert.ok(walk(toolConfig).some(x=>x.textContent==='工具检索配置'));
 assert.deepEqual(walk(toolConfig).filter(x=>x.tag==='input').map(x=>x.value),['5','1']);
 assert.ok(walk(toolConfig).filter(x=>x.tag==='input').every(x=>!x.disabled),'hidden inputs retain their values');

 for(const [row,disclosure] of [[semanticToggle,config],[lookupToggle,toolConfig]]){
   const input=find(row,x=>x.tag==='input');
   input.checked=true;input.fire('change');
   assert.equal(disclosure.hidden,false);
   input.checked=false;input.fire('change');
   assert.equal(disclosure.hidden,true);
 }
 assert.equal(config.children[0].tag,'summary');
 assert.ok(walk(config).some(x=>x.textContent==='向量模型配置'));
 assert.ok(walk(config).some(x=>x.textContent==='Embedding API 密钥'));
 assert.ok(walk(config).some(x=>x.textContent==='重排模型'));
 const switches=walk(inject).filter(x=>x.className==='sm-switch-row');
 assert.equal(switches.length,4,'only four entity-memory injection switches remain');
 assert.ok(!walk(inject).some(x=>x.textContent==='剧情摘要'),
   'story summaries have no separate injection switch');
 assert.equal(walk(inject).filter(x=>x.className==='sm-switch-grid').length,1);
 assert.ok(!walk(inject).some(x=>['相关历史','向量召回'].includes(x.textContent)));
 assert.equal(walk(inject).filter(x=>x.className==='sm-switch-row').length,4);
 assert.ok(walk(inject).some(x=>x.textContent==='计划与伏笔'));
 const rerank=find(config,x=>x.className==='sm-vector-rerank');
 assert.ok(rerank);
 const fields=walk(rerank).find(x=>x.className==='sm-fields-grid');
 assert.equal(fields.hidden,true,'rerank fields remain hidden when disabled');
 const toggle=walk(rerank).find(x=>x.tag==='input'&&x.type==='checkbox');
 toggle.checked=true;toggle.fire('change');
 assert.equal(fields.hidden,false,'enabling rerank reveals its inputs');
 find(dialog,x=>x.tag==='button'&&x.textContent==='保存设置').fire('click');
 assert.equal(saved.vector.rerankEnabled,true);
 assert.equal(saved.retrieval.enabled,true);
 assert.equal(saved.vector.enabled,false);
 assert.ok(!Object.hasOwn(saved.injection,'retrieval'));
 assert.ok(!Object.hasOwn(saved.injection,'vector'));
 const css=readFileSync(new URL('../style.css',import.meta.url),'utf8');
 assert.match(css,/\.sm-memory-search-section,\.sm-summary-options\{display:grid;min-width:0;\s*border:1px solid var\(--edge-strong\)/);
 assert.match(css,/:is\(\.sm-memory-search-section,\.sm-summary-options\)>\.sm-switch-row\{\s*border:0/);
 assert.match(css,/\.sm-memory-retrieval-config\{min-width:0;/);
 assert.match(css,/\.sm-memory-retrieval-config-body\{--sm-retrieval-gap:14px;display:grid;gap:var\(--sm-retrieval-gap\)/);
 assert.match(css,/\.sm-vector-rerank\{[^}]*padding-top:var\(--sm-retrieval-gap\)/);
 assert.match(css,/@media\(max-width:700px\)/);
 assert.match(css,/\.sm-fields-grid,\.sm-switch-grid\{grid-template-columns:1fr\}/);
}));

test('memory retrieval keeps old saved retrieval and vector settings independent',()=>withUI(body=>{
 const ctx={chat:[],chatMetadata:{},getCurrentChatId:()=> 'saved-search'};let saved;
 const original=defaultSettings();original.retrieval={enabled:false,maxHits:7,maxSources:2};
 original.injection.retrieval=false;original.injection.vector=false;
 original.vector={...original.vector,enabled:true,model:'custom-embedding-model',
   key:'synthetic-vector-key',topK:3,rerankEnabled:true};
 const view=mountUI({context:()=>ctx,memory:freshMemory,settings:()=>original,
   queue:{busy:false,enqueueMissing(){}},saveSettings:s=>{saved=s;}});
 view.open();const dialog=body.children[0].shadow.children[1];
 find(dialog,x=>x.className?.includes('sm-nav-item')&&walk(x).some(y=>y.textContent==='设置')).fire('click');
 const retrieval=find(dialog,x=>x.className==='sm-accordion'&&
   walk(x).some(y=>y.tag==='strong'&&y.textContent==='记忆检索'));
 const history=find(retrieval,x=>x.className==='sm-switch-row'&&walk(x).some(y=>y.textContent==='启用历史检索'));
 const semantic=find(retrieval,x=>x.className==='sm-switch-row'&&walk(x).some(y=>y.textContent==='启用语义检索'));
 assert.equal(find(history,x=>x.tag==='input').checked,false);
 assert.equal(find(semantic,x=>x.tag==='input').checked,true);
 const model=find(retrieval,x=>x.tag==='label'&&walk(x).some(y=>y.textContent==='Embedding 模型'));
 assert.equal(find(model,x=>x.tag==='input').value,'custom-embedding-model');
 find(history,x=>x.tag==='input').checked=true;
 find(semantic,x=>x.tag==='input').checked=false;
 find(dialog,x=>x.tag==='button'&&x.textContent==='保存设置').fire('click');
 assert.deepEqual(saved.retrieval,{enabled:true,modelLookup:false,maxQueries:5,maxCalls:1,maxHits:7,maxSources:2});
 assert.equal(saved.vector.enabled,false);
 assert.equal(saved.vector.model,'custom-embedding-model');
 assert.equal(saved.vector.key,'synthetic-vector-key');
 assert.equal(saved.vector.topK,3);
 assert.equal(saved.vector.rerankEnabled,true,'collapsing the technical panel must not reset its data');
 assert.equal(Object.hasOwn(saved.injection,'retrieval'),false);
 assert.equal(Object.hasOwn(saved.injection,'vector'),false);
}));

test('settings save shows a centered transient success card and keeps the form in place',()=>withUI(body=>{
  const ctx={chat:[],chatMetadata:{},getCurrentChatId:()=>''};
  const previousTimeout=globalThis.setTimeout,previousClear=globalThis.clearTimeout;
  const timers=new Map();let sequence=0,shouldFail=false,saves=0;
  globalThis.setTimeout=(fn,ms)=>{const id=++sequence;timers.set(id,{fn,ms});return id;};
  globalThis.clearTimeout=id=>timers.delete(id);
  try{
    const view=mountUI({context:()=>ctx,memory:freshMemory,settings:defaultSettings,
      queue:{busy:false,enqueueMissing(){}},
      saveSettings:()=>{if(shouldFail)throw Error('模拟保存失败');saves++;}});
    view.open();
    const dialog=body.children[0].shadow.children[1];
    find(dialog,x=>x.className?.includes('sm-nav-item')&&walk(x).some(y=>y.textContent==='设置')).fire('click');
    const form=find(dialog,x=>x.tag==='main'),button=find(dialog,x=>x.tag==='button'&&x.textContent==='保存设置');
    form.scrollTop=138;
    button.fire('click');
    assert.equal(saves,1);
    const toast=find(dialog,x=>x.className==='sm-save-toast');
    assert.ok(toast,'success card is visible');
    assert.equal(toast.parent,dialog,'centered relative to the dialog rather than the scrolling form');
    assert.equal(toast.attrs.role,'status');
    assert.ok(walk(toast).some(x=>x.textContent==='设置已保存'));
    assert.ok(walk(toast).some(x=>x.tag==='svg'),'success icon is shown');
    assert.equal(form.scrollTop,138,'saving must not move the settings scroll position');
    assert.equal(find(dialog,x=>x.className==='sm-notice'),undefined,'success is not duplicated at the top');
    assert.equal([...timers.values()][0]?.ms,2000);
    button.fire('click');
    assert.equal(walk(dialog).filter(x=>x.className==='sm-save-toast').length,1,'repeated saves replace the card');
    assert.equal(timers.size,1,'previous dismiss timer was canceled');
    [...timers.values()][0].fn();
    assert.equal(find(dialog,x=>x.className==='sm-save-toast'),undefined,'success card disappears automatically');
    shouldFail=true;button.fire('click');
    assert.equal(find(dialog,x=>x.className==='sm-save-toast'),undefined);
    assert.ok(find(dialog,x=>x.className==='sm-notice')?.textContent.includes('模拟保存失败'),
      'save errors still use the persistent error notice');
    shouldFail=false;button.fire('click');view.open(false);
    assert.equal(timers.size,0,'closing the extension cancels pending timers');
    assert.equal(find(dialog,x=>x.className==='sm-save-toast'),undefined);
    const css=readFileSync(new URL('../style.css',import.meta.url),'utf8');
    assert.match(css,/\.sm-save-toast\{position:absolute;left:50%;top:50%/);
    assert.match(css,/pointer-events:none/);
  }finally{globalThis.setTimeout=previousTimeout;globalThis.clearTimeout=previousClear;}
}));

test('entity merge panel aligns with other full-width cards and preserves inline controls',()=>withUI(body=>{
  const ctx={chat:[
    {is_user:false,mes:'发现银钥匙'},{is_user:false,mes:'改叫旧钥匙'}
  ],getCurrentChatId:()=> 'layout-merge'};
  let memory=commitLeaf(freshMemory(),0,messageFingerprint(ctx.chat[0]),
    normalizeDelta({summary:'第一把钥匙',items:[{op:'add',name:'银钥匙'}],
      characters:[{op:'add',name:'向导'}]}));
  memory=commitLeaf(memory,1,messageFingerprint(ctx.chat[1]),
    normalizeDelta({summary:'另一把钥匙',items:[{op:'add',name:'旧钥匙'}],
      characters:[{op:'add',name:'旅者'}]}));
  const view=mountUI({context:()=>ctx,memory:()=>memory,settings:defaultSettings,
    queue:{busy:false,enqueueMissing(){}}});
  view.open();const dialog=body.children[0].shadow.children[1];
  const selectPage=label=>find(dialog,x=>x.className?.includes('sm-nav-item')&&walk(x).some(y=>y.textContent===label)).fire('click');
  for(const page of ['物品','角色']){
    selectPage(page);
    const list=find(dialog,x=>x.className?.startsWith('sm-record-list'));
    const panel=find(dialog,x=>x.className==='sm-manual sm-entity-merge-panel');
    const manual=find(dialog,x=>x.className==='sm-manual');
    assert.ok(list&&panel&&manual,page+' should have both merge and add panels');
    assert.equal(panel.parent,manual.parent,'merge panel is a full-width sibling, not inside a record');
    assert.equal(panel.parent.tag,'main');
    assert.ok(walk(panel).some(x=>x.textContent==='合并同一实体的不同称呼'));
    assert.ok(walk(panel).some(x=>x.className==='sm-btn sm-btn-primary sm-entity-merge-confirm'));
    const card=find(list,x=>x.className==='sm-record');
   assert.equal(find(card,x=>x.className==='sm-entity-drawer-root'),undefined);
   expandRecord(card);
   const drawer=find(card,x=>x.className==='sm-entity-drawer-root');
   assert.ok(drawer,'record utilities use a shared compact drawer');
   const mergeTab=find(drawer,x=>x.tag==='button'&&x.textContent==='合并称呼');
   assert.ok(mergeTab);
   assert.equal(find(drawer,x=>x.className==='sm-entity-controls'),undefined);
   mergeTab.fire('click');
   const controls=find(drawer,x=>x.className==='sm-entity-controls');
   assert.ok(controls);
   const panelNode=find(drawer,x=>x.className==='sm-entity-drawer'&&walk(x).includes(controls));
   assert.equal(panelNode.hidden,false,'merge tab opens its own panel');
    assert.ok(walk(panel).every(x=>!x.className?.includes('sm-entity-merge-content')),
      'full-width merge panel does not inherit record-only spacing');
  }
  const css=readFileSync(new URL('../style.css',import.meta.url),'utf8');
  assert.match(css,/\.sm-entity-drawer-root\{/);
  assert.match(css,/\.sm-entity-drawer\[hidden\]\{display:none\}/);
  assert.match(css,/\.sm-entity-merge-content\{display:grid;gap:11px/);
  assert.match(css,/\.sm-entity-merge-panel \.sm-manual-content\{display:grid;gap:12px/);
  assert.match(css,/@media\(max-width:560px\)\{[\s\S]*\.sm-entity-controls\{grid-template-columns:minmax\(0,1fr\)/);
  assert.doesNotMatch(css,/\.sm-record>\.sm-entity-merge\{/);
}));

test('long original story opens fully and older chapter floors load in pages',()=>withUI(body=>{
  const chat=[],base=freshMemory(),floors=[];let memory=base;
  for(let i=0;i<12;i++){
    const text='第'+i+'幕开头：'+'很长的剧情内容。'.repeat(260)+'第'+i+'幕最后的约定。';
    chat.push({is_user:false,mes:text,swipe_id:0});
    memory=commitLeaf(memory,i,messageFingerprint(chat[i]),normalizeDelta({summary:'第'+i+'幕完成'}));
    floors.push('floor:'+i);
  }
  memory.chapters.push({id:'chapter:all',level:1,children:floors,summary:'十二幕主线'});
  const ctx={chat,chatMetadata:{},getCurrentChatId:()=> 'paged-ui'};
  let shownArgs=[];
  const view=mountUI({context:()=>ctx,memory:()=>memory,settings:defaultSettings,
    queue:{busy:false,enqueueMissing(){}},
    sourcePreview:(_ctx,_memory,_key,limit,offset)=>{
      shownArgs.push({limit,offset});
      return chat.slice(offset,offset+limit).map((item,i)=>({index:offset+i,text:item.mes}));
    }});
  view.open();const dialog=body.children[0].shadow.children[1];
  const chapter=find(dialog,x=>x.className==='sm-record');
  const source=find(chapter,x=>x.tag==='button'&&x.textContent==='查看原文');
  source.fire('click');
  const overlay=find(dialog,x=>x.className==='sm-record-modal-overlay');
  assert.ok(overlay);
  const areas=()=>walk(overlay).filter(x=>x.tag==='textarea');
  assert.equal(areas().length,5);
  assert.ok(areas()[0].value.endsWith('第0幕最后的约定。'));
  assert.ok(areas()[0].value.length>1800);
  const more=find(overlay,x=>x.tag==='button'&&x.textContent==='加载更多');
  assert.ok(more);assert.equal(more.hidden,false);
  more.fire('click');assert.equal(areas().length,10);
  more.fire('click');assert.equal(areas().length,12);
  assert.equal(more.hidden,true);
  assert.deepEqual(shownArgs.map(x=>x.offset),[0,5,10]);
  find(overlay,x=>x.tag==='button'&&x.textContent==='关闭').fire('click');
  assert.equal(find(dialog,x=>x.className==='sm-record-modal-overlay'),undefined);
}));

test('individual floor summaries show structured entity extraction counts',()=>withUI(body=>{
  const ctx={chat:[{is_user:false,mes:'发现古堡，遇见守卫，获得钥匙。'}],getCurrentChatId:()=> 'extraction-counts'};
  const memory=commitLeaf(freshMemory(),0,messageFingerprint(ctx.chat[0]),normalizeDelta({
    summary:'进入古堡，遇见守卫，获得钥匙',items:[{op:'add',name:'铜钥匙'}],
    scenes:[{op:'add',name:'古堡大厅'}],characters:[{op:'add',name:'守卫'}]
  }));
  const view=mountUI({context:()=>ctx,memory:()=>memory,settings:defaultSettings,
    queue:{busy:false,enqueueMissing(){}}});
  view.open();const dialog=body.children[0].shadow.children[1];
  const card=find(dialog,x=>x.className==='sm-record');
  const stats=find(card,x=>x.className==='sm-record-state');
  assert.equal(stats?.textContent,'本楼层更新：物品 1 · 场景 1 · 角色 1 · 计划 0');
  const css=readFileSync(new URL('../style.css',import.meta.url),'utf8');
  assert.match(css,/\.sm-record-state\{margin:/);
}));

test('redundant source cap is not shown in settings and old values are discarded on save',()=>withUI(body=>{
  const ctx={chat:[],chatMetadata:{},getCurrentChatId:()=> 'max-source-ui'};let saved;
  const view=mountUI({context:()=>ctx,memory:freshMemory,settings:defaultSettings,
    queue:{busy:false,enqueueMissing(){}},saveSettings:s=>{saved=s;}});
  view.open();const dialog=body.children[0].shadow.children[1];
  find(dialog,x=>x.className?.includes('sm-nav-item')&&walk(x).some(y=>y.textContent==='设置')).fire('click');
  assert.ok(!walk(dialog).some(x=>x.textContent==='单楼层原文上限（字符）'));
  find(dialog,x=>x.tag==='button'&&x.textContent==='保存设置').fire('click');
  assert.equal('maxInputChars' in saved.summary,false);
}));

test('legacy failed floor is retryable after automatic long-text processing',()=>withUI(body=>{
  const ctx={chat:[{is_user:true,mes:'继续'},{is_user:false,mes:'长剧情',swipe_id:0}],getCurrentChatId:()=> 'failed-floor'};
  const memory=freshMemory();memory.tasks[1]={status:'failed',code:'summary_source_oversize'};
  const view=mountUI({context:()=>ctx,memory:()=>memory,settings:defaultSettings,
    queue:{busy:false,enqueueMissing(){},enqueue(){}}});
  view.open();const dialog=body.children[0].shadow.children[1];
  const panel=find(dialog,x=>x.attrs['data-testid']==='summary-progress');
  assert.ok(panel);
  assert.ok(walk(panel).some(x=>x.textContent==='需要关注'));
  assert.ok(walk(panel).some(x=>x.textContent==='#1 · 整理失败'));
  assert.ok(walk(panel).some(x=>x.tag==='button'&&x.textContent==='重新整理'));
  assert.ok(walk(dialog).some(x=>x.placeholder==='搜剧情，或输入 #楼层号'));
}));

test('summary limits use distinct names and auto summary has a real toggle instead of an empty heading',()=>withUI(body=>{
  const ctx={chat:[],chatMetadata:{},getCurrentChatId:()=> 'settings-clarity'};
  let settings={...defaultSettings(),autoSummary:false},saved=null;
  const view=mountUI({context:()=>ctx,memory:freshMemory,settings:()=>settings,
    queue:{busy:false,enqueueMissing(){}},saveSettings:next=>{saved=next;settings=next;}});
  view.open();
  const dialog=body.children[0].shadow.children[1];
  find(dialog,x=>x.className?.includes('sm-nav-item')&&walk(x).some(y=>y.textContent==='设置')).fire('click');
  const fields=walk(dialog).filter(x=>x.className==='sm-field');
  const fieldByName=name=>fields.find(x=>x.children.some(y=>y.className==='sm-field-label'&&y.textContent===name));
  for(const name of ['记忆长度上限（约 Tokens）','输出上限（可选）','等待时间（秒）','Think 等级']){
    const row=fieldByName(name);
    const control=row.children.find(x=>x.tag==='input'||x.tag==='select');
    const description=row.children.find(x=>x.tag==='small');
    assert.equal(row.tag,'div','caption and help must not activate the control');
    assert.equal(control.attrs['aria-label'],name);
    assert.ok(description.id);
    assert.equal(control.attrs['aria-describedby'],description.id);
  }
  const out=fieldByName('输出上限（可选）');
  assert.ok(out);
  assert.equal(Boolean(out.hidden),false,'the active output cap stays visible when following main API');
  assert.equal(Boolean(out.parent.hidden),false,'main mode must not hide the tuning grid');
  assert.ok(walk(out).some(x=>String(x.textContent||'').includes('留空')));
  const outInput=find(out,x=>x.tag==='input');
  assert.equal(outInput.value,'');outInput.value='4096';
  const summary=walk(dialog).find(x=>x.className==='sm-accordion'&&walk(x).some(y=>y.textContent==='摘要设置'));
  assert.ok(summary);
  assert.ok(!walk(summary).some(x=>x.className==='sm-summary-head'&&x.textContent==='自动整理'));
  const toggle=walk(summary).find(x=>x.className==='sm-switch-row'&&walk(x).some(y=>y.textContent==='自动摘要'));
  assert.ok(toggle);
  const checkbox=find(toggle,x=>x.tag==='input');
  const delay=walk(summary).find(x=>x.className?.includes('sm-summary-number-card')&&walk(x).some(y=>y.textContent==='延迟摘要'));
  const delayInput=find(delay,x=>x.tag==='input');
  const recent=walk(summary).find(x=>x.className?.includes('sm-summary-number-card')&&walk(x).some(y=>y.textContent==='保留正文'));
  const recentInput=find(recent,x=>x.tag==='input');
  assert.equal(checkbox.checked,false);
  assert.equal(delayInput.disabled,true,'delay is irrelevant while auto summary is off');
  assert.equal(recentInput.disabled,undefined,'manual summary still retains protected recent floors');
  checkbox.checked=true;checkbox.fire('change');assert.equal(delayInput.disabled,false);
  find(dialog,x=>x.tag==='button'&&x.textContent==='保存设置').fire('click');
  assert.equal(saved.autoSummary,true);
  assert.equal(saved.api.maxTokens,4096);
  assert.equal('maxInputChars' in saved.summary,false);
}));

test('injection preview opens a centered dialog without navigating away or losing settings drafts',()=>withUI(body=>{
  const ctx={chat:[{is_user:false,mes:'回忆最初的约定'}],chatMetadata:{},getCurrentChatId:()=> 'preview-modal'};
  const memory=commitLeaf(freshMemory(),0,messageFingerprint(ctx.chat[0]),
    normalizeDelta({summary:'回忆最初的约定',plans:[{op:'add',name:'完成约定',status:'未完成'}]}));
  const view=mountUI({context:()=>ctx,memory:()=>memory,settings:defaultSettings,
    queue:{busy:false,enqueueMissing(){}},previewHistory:()=>[]});
  view.open();const dialog=body.children[0].shadow.children[1];
  find(dialog,x=>x.className?.includes('sm-nav-item')&&walk(x).some(y=>y.textContent==='设置')).fire('click');
  const form=find(dialog,x=>x.tag==='main'),input=find(form,x=>x.tag==='input'&&x.placeholder==='自动');
  assert.ok(input);input.value='7777';form.scrollTop=156;
  const button=find(form,x=>x.tag==='button'&&x.textContent==='预览发送内容');
  assert.ok(button);button.fire('click');
  const overlay=find(dialog,x=>x.className==='sm-record-modal-overlay');
  assert.ok(overlay);
  const panel=find(overlay,x=>x.className==='sm-record-modal sm-preview-modal sm-injection-modal');
  assert.equal(panel.parent,overlay);
  assert.equal(panel.attrs.role,'dialog');
  assert.equal(panel.attrs['aria-modal'],'true');
  const area=find(panel,x=>x.tag==='textarea');
  assert.equal(area.readOnly,true);
  assert.ok(area.value.includes('计划与伏笔'),'plans are previewed in the same injection');
  assert.ok(walk(dialog).some(x=>x.className?.includes('sm-nav-item is-current')&&walk(x).some(y=>y.textContent==='设置')));
  const done=find(overlay,x=>x.tag==='button'&&x.textContent==='关闭');
  assert.ok(done);done.fire('click');
  assert.equal(find(dialog,x=>x.className==='sm-record-modal-overlay'),undefined);
  assert.equal(input.value,'7777');
  assert.equal(form.scrollTop,156,'preview does not reset scroll position');
  button.fire('click');
  find(dialog,x=>x.className==='sm-record-modal-overlay').fire('keydown',{
    key:'Escape',preventDefault(){},stopPropagation(){}
  });
  assert.equal(find(dialog,x=>x.className==='sm-record-modal-overlay'),undefined);
  const css=readFileSync(new URL('../style.css',import.meta.url),'utf8');
  assert.match(css,/\.sm-preview-modal\{width:min\(720px,100%\)/);
}));

test('plans have a standalone page, work with old memory and can be manually maintained',()=>withUI(body=>{
  const ctx={chat:[{is_user:false,mes:'守门人承诺明日归还银盒。'}],getCurrentChatId:()=> 'plans-tab'};
  let memory=commitLeaf(freshMemory(),0,messageFingerprint(ctx.chat[0]),
    normalizeDelta({summary:'守门人承诺明日归还银盒',plans:[{
      op:'add',name:'归还银盒',status:'未完成',kind:'plan'
    }]}));
  delete memory.manual.plans; // A chat saved with an older version.
  const view=mountUI({context:()=>ctx,memory:()=>memory,settings:defaultSettings,
    queue:{busy:false,enqueueMissing(){}},
    addManual:(kind,text)=>{memory=addManual(memory,kind,text);}});
  view.open();const dialog=body.children[0].shadow.children[1];
  const plansNav=find(dialog,x=>x.className?.includes('sm-nav-item')&&walk(x).some(y=>y.textContent==='计划'));
  assert.ok(plansNav);plansNav.fire('click');
  const record=find(dialog,x=>x.className==='sm-record');
  assert.ok(record);assert.ok(walk(record).some(x=>x.textContent==='归还银盒'));
  const entry=find(dialog,x=>x.tag==='textarea'&&x.placeholder==='写下需要长期保留的信息…');
  assert.ok(entry);entry.value='查明密室真相';
  find(dialog,x=>x.tag==='button'&&x.textContent==='保存记录').fire('click');
  assert.equal(memory.manual.plans.length,1);
  assert.ok(deriveState(memory,ctx.chat).plans.some(x=>x.name==='查明密室真相'));
}));

test('plans injection is independent from narrative and character toggles',()=>withUI(body=>{
  const chat=[{is_user:false,mes:'守门人许诺明日送还银盒。'}];
  let memory=commitLeaf(freshMemory(),0,messageFingerprint(chat[0]),
    normalizeDelta({summary:'守门人许诺明日送还银盒',plans:[{
      op:'add',name:'归还银盒',status:'未完成',kind:'plan'
    }]}));
  const settings=defaultSettings();settings.summary.keepRecent=0;
  settings.injection.plans=true;settings.injection.summary=false;settings.injection.characters=false;
  const api={context:()=>({chat,getCurrentChatId:()=> 'plans-injection'}),memory:()=>memory,settings:()=>settings,
    queue:{busy:false,enqueueMissing(){}},saveSettings:next=>{Object.assign(settings,next);}};
  const view=mountUI(api);view.open();
  const dialog=body.children[0].shadow.children[1];
  find(dialog,x=>x.className?.includes('sm-nav-item')&&walk(x).some(y=>y.textContent==='设置')).fire('click');
  const planSwitch=walk(dialog).find(x=>x.className==='sm-switch-row'&&walk(x).some(y=>y.textContent==='计划与伏笔'));
  assert.ok(planSwitch);
  assert.equal(find(planSwitch,x=>x.tag==='input').checked,true);
  const preview=find(dialog,x=>x.tag==='button'&&x.textContent==='预览发送内容');
  preview.fire('click');
  let value=find(dialog,x=>x.tag==='textarea'&&x.attrs['aria-label']==='发送预览内容').value;
  assert.match(value,/计划与伏笔/);assert.match(value,/【剧情摘要】/);
  find(dialog,x=>x.className==='sm-record-modal-overlay').fire('click',{target:find(dialog,x=>x.className==='sm-record-modal-overlay')});
  find(planSwitch,x=>x.tag==='input').checked=false;
  find(dialog,x=>x.tag==='button'&&x.textContent==='保存设置').fire('click');
  preview.fire('click');
  value=find(dialog,x=>x.tag==='textarea'&&x.attrs['aria-label']==='发送预览内容').value;
  assert.doesNotMatch(value,/【计划与伏笔】/);
}));

test('preview honors unsaved history retrieval changes without saving unrelated form settings',()=>withUI(body=>{
  const ctx={chat:[],chatMetadata:{},getCurrentChatId:()=> 'unsaved-retrieval'};
  let saves=0,lookups=0;
  const api={context:()=>ctx,memory:freshMemory,settings:defaultSettings,
    queue:{busy:false,enqueueMissing(){}},
    previewHistory:()=>{lookups++;return [{text:'遥远的记忆片段'}];},
    saveSettings:()=>{saves++;}};
  const view=mountUI(api);view.open();
  const dialog=body.children[0].shadow.children[1];
  find(dialog,x=>x.className?.includes('sm-nav-item')&&walk(x).some(y=>y.textContent==='设置')).fire('click');
  const button=find(dialog,x=>x.tag==='button'&&x.textContent==='预览发送内容');
  button.fire('click');
  let overlay=find(dialog,x=>x.className==='sm-record-modal-overlay');
  assert.ok(walk(overlay).some(x=>x.tag==='textarea'&&x.value.includes('遥远的记忆片段')));
  find(overlay,x=>x.tag==='button'&&x.textContent==='关闭').fire('click');
  const history=walk(dialog).find(x=>x.className==='sm-switch-row'&&walk(x).some(y=>y.textContent==='启用历史检索'));
  assert.ok(history);
  const checkbox=find(history,x=>x.tag==='input');checkbox.checked=false;
  button.fire('click');
  overlay=find(dialog,x=>x.className==='sm-record-modal-overlay');
  const contents=find(overlay,x=>x.tag==='textarea').value;
  assert.doesNotMatch(contents,/遥远的记忆片段/);
  assert.equal(lookups,1,'disabled draft does not trigger history preview search');
  assert.equal(saves,0,'preview does not save drafts');
}));

test('old summaries with explicit opening time show labeled time and place without re-summarizing',()=>withUI(body=>{
  const chat=[{is_user:false,mes:'三月十二日清晨八点十五分，星来到家门前庭院。',swipe_id:0}];
  const ctx={chat,getCurrentChatId:()=> 'legacy-time-field'};
  const memory=commitLeaf(freshMemory(),0,messageFingerprint(chat[0]),normalizeDelta({
    summary:'三月十二日清晨八点十五分，星在庭院开始新的旅程。',
    location:'帕底亚地区-平碟镇家门前庭院'
  }));
  const view=mountUI({context:()=>ctx,memory:()=>memory,settings:defaultSettings,
    queue:{busy:false,enqueueMissing(){}}});
  view.open();
  const dialog=body.children[0].shadow.children[1];
  const card=find(dialog,x=>x.className==='sm-record');
  const info=find(card,x=>x.className==='sm-record-subtitle');
  assert.ok(info?.textContent.includes('时间：三月十二日清晨八点十五分'));
  assert.ok(info?.textContent.includes('地点：帕底亚地区-平碟镇家门前庭院'));
  find(card,x=>x.attrs['aria-label']==='编辑摘要').fire('click');
  const overlay=find(dialog,x=>x.className==='sm-record-modal-overlay');
  assert.ok(walk(overlay).some(x=>x.tag==='input'&&x.value==='三月十二日清晨八点十五分'));
  assert.equal(memory.leaves[0].time,'','fallback display must not silently rewrite old saved memory');
  const css=readFileSync(new URL('../style.css',import.meta.url),'utf8');
  assert.match(css,/\.sm-record-subtitle\{[^}]*white-space:normal;overflow-wrap:anywhere/);
}));

test('standalone API tuning keeps Think and timeout together, validates seconds, and preserves main mode',()=>withUI(body=>{
  const ctx={chat:[],chatMetadata:{},getCurrentChatId:()=> 'think-setting'};
  let cfg=defaultSettings(),saved;
  cfg.api.mode='custom';cfg.api.model='synthetic-model';cfg.api.url='https://example.invalid/v1';
  cfg.api.key='synthetic-test-only';
  const view=mountUI({context:()=>ctx,memory:freshMemory,settings:()=>cfg,
    queue:{busy:false,enqueueMissing(){}},saveSettings:s=>{saved=s;cfg=s;}});
  view.open();const dialog=body.children[0].shadow.children[1];
  find(dialog,x=>x.className?.includes('sm-nav-item')&&walk(x).some(y=>y.textContent==='设置')).fire('click');
  const tuning=find(dialog,x=>x.className?.includes('sm-api-tuning-grid'));
  assert.ok(tuning);
  assert.deepEqual(tuning.children.map(field=>walk(field).find(x=>x.className==='sm-field-label').textContent),
    ['温度','Think 等级','输出上限（可选）','等待时间（秒）']);
  const think=tuning.children.find(x=>x.className==='sm-field'&&x.children.some(y=>y.textContent==='Think 等级'));
  assert.ok(think);
  const select=find(think,x=>x.tag==='select');
  assert.ok(select);
  assert.deepEqual(select.children.map(x=>x.value),['auto','low','medium','high','max']);
  assert.equal(select.value,'auto');
  select.value='max';
  const wait=find(tuning.children[3],x=>x.tag==='input');
  assert.equal(wait.value,'180');
  assert.equal(wait.min,'1');assert.ok(!wait.max);
  const save=()=>find(dialog,x=>x.tag==='button'&&x.textContent==='保存设置').fire('click');
  for(const value of ['','0','-1','180.5','9007199254740992']){
    wait.value=value;save();assert.equal(saved,undefined);
    assert.equal(wait.attrs['aria-invalid'],'true');
  }
  wait.value='600';save();
  assert.equal(saved.api.timeoutSeconds,600);
  assert.equal(saved.api.thinkLevel,'max');
  const mode=find(dialog,x=>x.id==='sm-summary-api-mode');
  mode.value='main';mode.fire('change');
  const latest=find(dialog,x=>x.className?.includes('sm-api-tuning-grid'));
  assert.equal(latest.children[3].hidden,true);
  save();assert.equal(saved.api.timeoutSeconds,600);
  assert.equal(saved.api.mode,'main');
}));


test('async queue refresh preserves open edit dialog and a dirty manual draft',()=>withUI(body=>{
  const chat=[{is_user:false,mes:'角色到达旧城。',swipe_id:0}];
  const memory=commitLeaf(freshMemory(),0,messageFingerprint(chat[0]),normalizeDelta({summary:'进入旧城'}));
  const ctx={chat,chatMetadata:{},getCurrentChatId:()=> 'keep-ui-drafts'};
  const view=mountUI({context:()=>ctx,memory:()=>memory,settings:defaultSettings,
    queue:{busy:false,enqueueMissing(){}},sourcePreview:()=>[],saveSettings() {}});
  view.open();
  const dialog=body.children[0].shadow.children[1];
  const edit=find(dialog,x=>x.attrs['aria-label']==='编辑摘要');
  assert.ok(edit);
  edit.fire('click');
  const modal=find(dialog,x=>x.className==='sm-record-modal-overlay');
  const area=find(modal,x=>x.tag==='textarea');
  area.value='正在修改的剧情摘要';
  view.refresh();
  assert.ok(find(dialog,x=>x.className==='sm-record-modal-overlay')===modal);
  assert.equal(area.value,'正在修改的剧情摘要');
  const close=find(modal,x=>x.attrs['aria-label']==='关闭弹窗');
  close.fire('click');
  const manual=find(dialog,x=>x.tag==='textarea'&&x.placeholder==='写下需要长期保留的信息…');
  assert.ok(manual);
  manual.value='还没保存的手动记忆';
  find(dialog,x=>x.tag==='main').fire('input',{target:manual});
  view.refresh();
  assert.equal(manual.value,'还没保存的手动记忆');
}));


test('injection viewer distinguishes simulated content from last generation submitted text',()=>withUI(body=>{
  const ctx={chat:[{is_user:false,mes:'旧城剧情'}],chatMetadata:{},getCurrentChatId:()=> 'snapshot-preview'};
  const memory=commitLeaf(freshMemory(),0,messageFingerprint(ctx.chat[0]),normalizeDelta({summary:'旧城剧情摘要'}));
  const view=mountUI({context:()=>ctx,memory:()=>memory,settings:defaultSettings,
    lastInjection:()=>({chatKey:chatScopeKey(ctx),text:'【实际提交】\n过去的剧情摘要',at:Date.now()}),
    queue:{busy:false,enqueueMissing(){}},previewHistory:()=>[]});
  view.open();const dialog=body.children[0].shadow.children[1];
  find(dialog,x=>x.className?.includes('sm-nav-item')&&walk(x).some(y=>y.textContent==='设置')).fire('click');
  find(dialog,x=>x.tag==='button'&&x.textContent==='预览发送内容').fire('click');
  const overlay=find(dialog,x=>x.className==='sm-record-modal-overlay');
  const text=find(overlay,x=>x.tag==='textarea');
  assert.ok(!text.value.includes('实际提交'));
  const toggle=find(overlay,x=>x.tag==='button'&&x.textContent==='查看上轮发送记录');
  assert.ok(toggle);toggle.fire('click');
  assert.equal(text.value,'【实际提交】\n过去的剧情摘要');
  assert.ok(walk(overlay).some(x=>x.className==='sm-preview-counter'&&x.textContent.includes('正在计算记忆长度')));
  toggle.fire('click');
  assert.ok(!text.value.includes('实际提交'));
}));


test('long summary timelines page older records and filter by floor number',()=>withUI(body=>{
  const chat=Array.from({length:136},(_,i)=>({is_user:false,mes:'第'+i+'楼的剧情',swipe_id:0}));
  let memory=freshMemory();
  for(let i=0;i<chat.length;i++)memory=commitLeaf(memory,i,messageFingerprint(chat[i]),
    normalizeDelta({summary:'第'+i+'楼摘要'}));
  const ctx={chat,chatMetadata:{},getCurrentChatId:()=> 'long-timeline-ui'};
  const view=mountUI({context:()=>ctx,memory:()=>memory,settings:defaultSettings,
    queue:{busy:false,enqueueMissing(){}},sourcePreview:()=>[]});
  view.open();const dialog=body.children[0].shadow.children[1];
  const cards=()=>walk(dialog).filter(x=>x.className==='sm-record');
  assert.equal(cards().length,20,'initial timeline renders only the newest 20');
  const more=find(dialog,x=>x.tag==='button'&&x.textContent==='更早');
  assert.ok(more);more.fire('click');
  assert.equal(cards().length,20);
  const first=()=>cards()[0].attrs['data-record-key'];
  assert.equal(first(),'floor:115');
  chat.push({is_user:false,mes:'新楼',swipe_id:0});
  memory=commitLeaf(memory,136,messageFingerprint(chat[136]),normalizeDelta({summary:'刚新增'}));
  view.refresh(true);
  assert.equal(first(),'floor:115','new data must not move the page anchor');
  assert.ok(find(dialog,x=>x.textContent==='有新记录'));
  memory=deleteGeneratedLeaf(memory,chat,115);view.refresh(true);
  assert.equal(first(),'floor:114','deleted anchor moves to the next previously visible record');
  const search=find(dialog,x=>x.attrs['aria-label']==='搜索剧情时间线');
  assert.ok(search);
  search.value='#10';
  find(dialog,x=>x.tag==='button'&&x.textContent==='搜索').fire('click');
  assert.equal(cards().length,1);
  assert.ok(walk(cards()[0]).some(x=>x.textContent==='#10'));
}));


test('retired entities are visible as historical records instead of current inventory',()=>withUI(body=>{
  const chat=[{is_user:false,mes:'获得银钥匙',swipe_id:0},{is_user:false,mes:'丢失银钥匙',swipe_id:0}];
  let memory=freshMemory();
  memory=commitLeaf(memory,0,messageFingerprint(chat[0]),normalizeDelta({summary:'获得银钥匙',items:[{op:'add',name:'银钥匙'}]}));
  memory=commitLeaf(memory,1,messageFingerprint(chat[1]),normalizeDelta({summary:'丢失银钥匙',items:[{op:'remove',name:'银钥匙'}]}));
  const ctx={chat,chatMetadata:{},getCurrentChatId:()=> 'archive-ui'};
  const view=mountUI({context:()=>ctx,memory:()=>memory,settings:defaultSettings,
    queue:{busy:false,enqueueMissing(){}}});
  view.open();const dialog=body.children[0].shadow.children[1];
  find(dialog,x=>x.className?.includes('sm-nav-item')&&walk(x).some(y=>y.textContent==='物品')).fire('click');
  assert.ok(walk(dialog).some(x=>x.textContent==='已归档物品'));
  assert.ok(walk(dialog).some(x=>x.textContent==='归档于 #1'));
  const archivedCard=find(dialog,x=>x.className==='sm-record');
   assert.equal(find(archivedCard,x=>x.className==='sm-entity-history'),undefined);
   expandRecord(archivedCard);
   assert.ok(find(archivedCard,x=>x.className==='sm-entity-history'));
}));


test('entity correction stays collapsed by default and updates only after explicit save',()=>withUI(body=>{
  const chat=[{is_user:false,mes:'守门人目前受伤。',swipe_id:0}];
  let memory=commitLeaf(freshMemory(),0,messageFingerprint(chat[0]),normalizeDelta({
    summary:'守门人受伤',characters:[{op:'add',name:'守门人',status:'受伤'}]
  }));
  const ctx={chat,chatMetadata:{},getCurrentChatId:()=> 'editable-character'};
  const changed=[];
  const view=mountUI({context:()=>ctx,memory:()=>memory,settings:defaultSettings,
    queue:{busy:false,enqueueMissing(){}},
    correctEntity:(kind,id,values)=>{changed.push({kind,id,values});memory=correctEntity(memory,chat,kind,id,values);},
    clearEntityCorrection:(kind,id)=>{memory=clearEntityCorrection(memory,kind,id);}});
  view.open();const dialog=body.children[0].shadow.children[1];
  find(dialog,x=>x.className?.includes('sm-nav-item')&&walk(x).some(y=>y.textContent==='角色')).fire('click');
  const card=find(dialog,x=>x.className==='sm-record');
   assert.equal(find(card,x=>x.className==='sm-entity-panel-content'),undefined);
   openEntityTab(card,'人工纠错');
   const correction=find(card,x=>x.className==='sm-entity-panel-content'&&
     walk(x).some(y=>y.tag==='button'&&y.textContent==='保存纠错'));
   assert.ok(correction);
   assert.equal(correction.parent.hidden,false);
  const input=find(correction,x=>x.attrs['aria-label']==='守门人 · 状态');
  input.value='痊愈';
  assert.equal(changed.length,0,'typing must not silently persist the result');
  find(correction,x=>x.tag==='button'&&x.textContent==='保存纠错').fire('click');
  assert.equal(changed.length,1);
  assert.equal(deriveState(memory,chat).characters[0].status,'痊愈');
  view.refresh(true);
  assert.ok(find(dialog,x=>x.textContent==='人工纠错 · 已生效'));
  const css=readFileSync(new URL('../style.css',import.meta.url),'utf8');
  assert.match(css,/\.sm-entity-correction-fields\{display:grid;grid-template-columns:repeat\(2,minmax\(0,1fr\)\)/);
  assert.match(css,/@media\(max-width:700px\)\{\.sm-entity-correction-fields\{grid-template-columns:1fr\}/);
}));

test('injection preview separates collapsed breakdown from original text',()=>withUI(async body=>{
  const chat=[{is_user:false,mes:'记住这些剧情',swipe_id:0}];
  const memory=commitLeaf(freshMemory(),0,messageFingerprint(chat[0]),normalizeDelta({summary:'回到故乡'}));
  const ctx={chat,chatMetadata:{},getCurrentChatId:()=> 'budget-ui'};
  const view=mountUI({context:()=>ctx,memory:()=>memory,settings:defaultSettings,
    queue:{busy:false,enqueueMissing(){}},previewHistory:()=>[]});
  view.open();const dialog=body.children[0].shadow.children[1];
  find(dialog,x=>x.className?.includes('sm-nav-item')&&walk(x).some(y=>y.textContent==='设置')).fire('click');
  find(dialog,x=>x.tag==='button'&&x.textContent==='预览发送内容').fire('click');
  const drawer=find(dialog,x=>x.className==='sm-injection-breakdown');
  assert.ok(drawer);
  assert.equal(drawer.open,false);
  await new Promise(resolve=>setImmediate(resolve));
  assert.ok(walk(drawer).some(x=>String(x.textContent||'').includes('按类别查看')));
  assert.equal(find(dialog,x=>x.className==='sm-injection-raw').open,false);
  assert.equal(walk(dialog).filter(x=>x.className==='sm-preview-counter').length,1);
}));

test('plans, items, scenes and characters share tidy metadata and closed utility rows',()=>withUI(body=>{
  const chat=[{is_user:false,mes:'事件发生',swipe_id:0}];
  const ctx={chat,getCurrentChatId:()=> 'entity-layout-all'};
  const memory=commitLeaf(freshMemory(),0,messageFingerprint(chat[0]),normalizeDelta({
    summary:'记下四类实体',
    items:[{op:'add',name:'银钥匙',location:'口袋'},{op:'add',name:'铜钥匙',description:'钥匙柄有一道刻痕。'}],
    scenes:[{op:'add',name:'广场',location:'城内'},{op:'add',name:'花园'}],
    characters:[{op:'add',name:'守卫',status:'受伤'},{op:'add',name:'旅人',description:'往返北境的邮差。'}],
    plans:[{op:'add',name:'找回钥匙',description:'钥匙已经找回。',status:'已完成',location:'广场',time:'上午'},
      {op:'add',name:'修复城门',status:'进行中'}]
  }));
  const view=mountUI({context:()=>ctx,memory:()=>memory,settings:defaultSettings,
    queue:{busy:false,enqueueMissing(){}}});
  view.open();const dialog=body.children[0].shadow.children[1];
  const selectPage=label=>find(dialog,x=>x.className?.includes('sm-nav-item')&&
    walk(x).some(y=>y.textContent===label)).fire('click');
  for(const page of ['物品','场景','角色','计划']){
    selectPage(page);
    const current=find(dialog,x=>x.className?.startsWith('sm-record-list'));
    assert.equal(find(dialog,x=>x.tag==='h3'&&['物品清单','场景档案','角色档案'].includes(x.textContent)),undefined);
    const columns=find(current,x=>x.className==='sm-inventory-head');
    if(page==='物品')assert.deepEqual(columns.children.map(x=>x.textContent),['名称','归属 · 位置','状态']);
    else assert.equal(columns,undefined);

    const card=find(current,x=>x.className==='sm-record');
    assert.ok(card,page+' needs a record card');
    assert.equal(find(card,x=>x.className==='sm-entity-drawer-root'),undefined);
     expandRecord(card);
     const details=find(card,x=>x.className==='sm-entity-drawer-root');
     assert.ok(details);
     const merge=find(details,x=>x.tag==='button'&&x.textContent==='合并称呼');
     assert.ok(merge,page+' merge belongs to a shared tabs drawer');
     assert.equal(find(details,x=>x.className==='sm-entity-controls'),undefined);
     merge.fire('click');
     const panel=find(details,x=>x.className==='sm-entity-panel-content'&&
       walk(x).some(y=>y.className==='sm-entity-controls'));
     assert.equal(panel.parent.hidden,false);
     assert.ok(walk(details).every(x=>x.className!=='sm-entity-hint'||x.parent?.className==='sm-entity-merge-content'));
  }
  selectPage('物品');
  const itemCard=name=>find(dialog,x=>x.className==='sm-record'&&walk(x).some(y=>y.className==='sm-record-label'&&y.textContent===name));
  assert.equal(find(itemCard('银钥匙'),x=>x.textContent==='暂无详情'),undefined);
  assert.ok(find(itemCard('铜钥匙'),x=>x.textContent==='钥匙柄有一道刻痕。'));
  selectPage('角色');
  const roleCard=name=>find(dialog,x=>x.className==='sm-record'&&walk(x).some(y=>y.className==='sm-record-label'&&y.textContent===name));
  assert.equal(find(roleCard('守卫'),x=>x.textContent==='暂无详情'),undefined);
  assert.ok(find(roleCard('旅人'),x=>x.textContent==='往返北境的邮差。'));
  selectPage('计划');
  const planCard=walk(dialog).find(x=>x.className==='sm-record'&&walk(x).some(y=>y.className==='sm-record-label'&&y.textContent==='找回钥匙'));
  assert.ok(!walk(dialog).some(x=>x.tag==='h3'&&['未记录结局','已结束'].includes(x.textContent)));
  assert.ok(find(planCard,x=>x.className?.includes('sm-collection-secondary')&&x.textContent==='上午 · 广场'));
  assert.equal(find(planCard,x=>x.className?.startsWith('sm-record-status')),undefined);
  const description=find(planCard,x=>x.className==='sm-record-text');
  assert.equal(description?.textContent,'钥匙已经找回。');
  assert.equal(find(planCard,x=>x.className==='sm-entity-facts'),undefined,'collapsed time/location are not repeated');
  const css=readFileSync(new URL('../style.css',import.meta.url),'utf8');
  assert.match(css,/\.sm-entity-facts\{display:flex;flex-wrap:wrap/);
  assert.match(css,/\.sm-entity-fact-value\{min-width:0;overflow-wrap:anywhere/);
  assert.match(css,/\.sm-record-status\{flex-shrink:0;max-width/);
}));

test('settings show consistent concise Chinese labels and readable preview naming',()=>withUI(body=>{
  const view=mountUI({context:()=>({chat:[],chatMetadata:{},getCurrentChatId:()=>''}),
    memory:freshMemory,settings:defaultSettings,
    queue:{busy:false,enqueueMissing(){}},previewHistory:()=>[]});
  view.open();const dialog=body.children[0].shadow.children[1];
  find(dialog,x=>x.className?.includes('sm-nav-item')&&walk(x).some(y=>y.textContent==='设置')).fire('click');
  const headings=walk(dialog).filter(x=>x.className==='sm-accordion')
    .map(group=>walk(group).find(x=>x.tag==='strong')?.textContent);
  assert.deepEqual(headings,['摘要 API','摘要设置','记忆检索','记忆发送','提示配置']);
  assert.ok(headings.slice(1).every(x=>x.length===4),
    'non-API settings headings should share the same visual width');
  assert.ok(walk(dialog).some(x=>x.textContent==='启用剧情记忆'));
  assert.ok(walk(dialog).some(x=>x.textContent==='自定义楼层摘要与分层回顾提示词'));
  assert.ok(walk(dialog).some(x=>x.textContent==='记忆长度上限（约 Tokens）'));
  const send=walk(dialog).find(x=>x.className==='sm-accordion'&&
    walk(x).some(y=>y.tag==='strong'&&y.textContent==='记忆发送'));
  assert.equal(walk(send).filter(x=>x.className==='sm-switch-row').length,4);
  const preview=find(send,x=>x.tag==='button'&&x.textContent==='预览发送内容');
  assert.ok(preview);
  assert.ok(!walk(dialog).some(x=>['启用记忆引擎','注入设置','自定义提示词',
    'RP 记忆预算（近似 Tokens）','查看注入预览'].includes(x.textContent)));
  preview.fire('click');
  const modal=find(dialog,x=>x.className==='sm-record-modal sm-preview-modal sm-injection-modal');
  assert.ok(modal);
  assert.ok(walk(modal).some(x=>x.className==='sm-record-modal-title'&&x.textContent==='记忆发送预览'));
  assert.ok(walk(modal).some(x=>x.tag==='textarea'&&x.attrs['aria-label']==='发送预览内容'));
  assert.ok(walk(modal).some(x=>String(x.textContent||'').includes('当前设置预览')));
  assert.deepEqual(walk(modal).filter(x=>x.className==='sm-injection-metric').map(x=>x.children[1].textContent),['带详情','仅带名称','未带入']);
  assert.match(readFileSync(new URL('../style.css',import.meta.url),'utf8'),/\.sm-preview-stats\{display:grid;grid-template-columns:repeat\(2,minmax\(0,1fr\)\)/);
  const css=readFileSync(new URL('../style.css',import.meta.url),'utf8');
  assert.match(css,/\.sm-accordion-head\{display:flex;align-items:center;justify-content:space-between;gap:12px/);
  assert.match(css,/\.sm-accordion-copy\{display:flex;flex-direction:column;gap:var\(--sm-settings-copy-gap\)/);
  assert.match(css,/\.sm-accordion-copy\{[^}]*min-width:0/);
  assert.match(css,/\.sm-settings :where\(\.sm-help,small,\.sm-subheading p\)\{[^}]*overflow-wrap:anywhere/);
  assert.match(css,/@media\(max-width:700px\)[\s\S]*\.sm-fields-grid,\.sm-switch-grid\{grid-template-columns:1fr\}/);
}));

test('L0 extraction switches preserve drafts and preview exact model-facing prompt',()=>withUI(body=>{
  const cfg=defaultSettings();let saved;
  const view=mountUI({context:()=>({chat:[],chatMetadata:{},getCurrentChatId:()=> 'extraction-ui'}),
    memory:freshMemory,settings:()=>cfg,saveSettings:value=>{saved=value;},
    queue:{busy:false,enqueueMissing(){}}});
  view.open();const dialog=body.children[0].shadow.children[1];
  find(dialog,x=>x.className?.includes('sm-nav-item')&&walk(x).some(y=>y.textContent==='设置')).fire('click');
  const promptPanel=find(dialog,x=>x.className==='sm-accordion'&&
    walk(x).some(y=>y.tag==='strong'&&y.textContent==='提示配置'));
  assert.ok(promptPanel);
  const extraction=find(promptPanel,x=>x.className==='sm-extraction-panel');
  assert.ok(extraction);
  const rows=walk(extraction).filter(x=>x.className==='sm-switch-row');
  assert.equal(rows.length,4);
  const labels=['提取物品','提取场景','提取人物','提取计划'];
  assert.deepEqual(rows.map(row=>walk(row).find(x=>x.tag==='strong')?.textContent),labels);
  assert.ok(rows.every(row=>find(row,x=>x.tag==='input').checked));
  const first=find(promptPanel,x=>x.className==='sm-prompt-group');
  const editor=find(first,x=>x.tag==='textarea');
  assert.ok(editor.value.includes('【物品 items】'));
  editor.value='只按事实摘要，别复制这个示例：{"summary":"示例"}';
  find(rows[0],x=>x.tag==='input').checked=false;
  find(rows[2],x=>x.tag==='input').checked=false;
  const preview=find(first,x=>x.tag==='button'&&x.textContent==='预览最终提示词');
  assert.ok(preview);preview.fire('click');
  const overlay=find(dialog,x=>x.className==='sm-record-modal-overlay');
  const rendered=find(overlay,x=>x.tag==='textarea'&&x.attrs['aria-label']==='最终 L0 提示词');
  assert.ok(rendered?.readOnly);
  assert.ok(rendered.value.startsWith(editor.value));
  assert.ok(rendered.value.includes('固定输出协议'));
  assert.doesNotMatch(rendered.value,/"items":\s*\[/);
  assert.doesNotMatch(rendered.value,/"characters":\s*\[/);
  assert.match(rendered.value,/"scenes":\s*\[/);
  assert.match(rendered.value,/"plans":\s*\[/);
  find(overlay,x=>x.tag==='button'&&x.textContent==='关闭').fire('click');
  assert.equal(saved,undefined,'preview must not save settings');
  find(dialog,x=>x.tag==='button'&&x.textContent==='保存设置').fire('click');
  assert.equal(saved.extraction.items,false);
  assert.equal(saved.extraction.scenes,true);
  assert.equal(saved.extraction.characters,false);
  assert.equal(saved.extraction.plans,true);
  assert.equal(saved.prompts.summaryFull,editor.value);
  const css=readFileSync(new URL('../style.css',import.meta.url),'utf8');
  assert.match(css,/\.sm-extraction-panel\{[^}]*min-width:0/);
  assert.match(css,/\.sm-prompt-actions\{[^}]*flex-wrap:wrap/);
}));

test('Token counters use native tokenizer and Unicode characters correctly',()=>withUI(async body=>{
  const ctx={chat:[],chatMetadata:{},getCurrentChatId:()=> 'metrics',getTokenCountAsync:async()=>37};
  const view=mountUI({context:()=>ctx,memory:()=>addManual(freshMemory(),'summaries','旅途🙂'),
    settings:defaultSettings,queue:{busy:false,enqueueMissing(){}},previewHistory:()=>[]});
  view.open();const dialog=body.children[0].shadow.children[1];
  find(dialog,x=>x.className?.includes('sm-nav-item')&&walk(x).some(y=>y.textContent==='设置')).fire('click');
  find(dialog,x=>x.tag==='button'&&x.textContent==='预览发送内容').fire('click');
  await new Promise(resolve=>setImmediate(resolve));
  const stats=find(dialog,x=>x.className==='sm-preview-counter');
  assert.match(stats.textContent,/^记忆用量：37 \/ /);
  assert.equal(walk(dialog).filter(x=>x.className==='sm-preview-stat').length,0);
  const area=walk(dialog).find(x=>x.tag==='textarea'&&x.attrs['aria-label']==='发送预览内容');
  const {characterCount}=await import('../text-stats.js');
  assert.ok(stats.textContent.endsWith(characterCount(area.value).toLocaleString()+' 字符'));
}));

test('field locks render as compact controls and warn before overwriting newer plot facts',()=>withUI(body=>{
  const chat=[
    {is_user:false,mes:'守门人保护主角。',swipe_id:0},
    {is_user:false,mes:'守门人后来加入敌方。',swipe_id:0}
  ];
  let memory=commitLeaf(freshMemory(),0,messageFingerprint(chat[0]),normalizeDelta({
    summary:'守门人保护主角',characters:[{op:'add',name:'守门人',relationship:'盟友',evidence:'守门人保护主角。'}]
  }));
  const ctx={chat,chatMetadata:{},getCurrentChatId:()=> 'field-lock-ui'};
  const calls=[];
  const view=mountUI({context:()=>ctx,memory:()=>memory,settings:defaultSettings,
    queue:{busy:false,enqueueMissing(){}},
    correctEntity:(kind,id,values,locks)=>{calls.push({kind,id,values,locks});memory=correctEntity(memory,chat,kind,id,values,locks);},
    clearEntityCorrection:(kind,id)=>{memory=clearEntityCorrection(memory,kind,id);}});
  view.open();
  const dialog=body.children[0].shadow.children[1];
  find(dialog,x=>x.className?.includes('sm-nav-item')&&walk(x).some(y=>y.textContent==='角色')).fire('click');
  openEntityTab(find(dialog,x=>x.className==='sm-record'),'人工纠错');
   let form=find(dialog,x=>x.className==='sm-entity-panel-content'&&walk(x).some(y=>y.tag==='button'&&y.textContent==='保存纠错'));
  const titleLock=find(form,x=>x.attrs['aria-label']==='守门人 · 锁定名称');
  const relationLock=find(form,x=>x.attrs['aria-label']==='守门人 · 锁定关系');
  assert.ok(titleLock&&relationLock);
  titleLock.checked=true;
  relationLock.checked=true;
  find(form,x=>x.tag==='button'&&x.textContent==='保存纠错').fire('click');
  assert.equal(calls.length,1);
  assert.equal(calls[0].locks.name,true);
  assert.equal(calls[0].locks.relationship,true);
  assert.equal(deriveState(memory,chat).characters[0].relationship,'盟友');
  const id=deriveState(memory,chat).characters[0].entity_id;
  memory=commitLeaf(memory,1,messageFingerprint(chat[1]),normalizeDelta({
    summary:'守门人反叛',characters:[{op:'update',name:'守门人',entity_id:id,relationship:'敌人',
      evidence:'守门人后来加入敌方。'}]
  }));
  view.refresh(true);
  form=find(dialog,x=>x.className==='sm-entity-panel-content'&&walk(x).some(y=>y.tag==='button'&&y.textContent==='保存纠错'));
  assert.ok(walk(form).some(x=>String(x.textContent||'').includes('新剧情与锁定字段不一致')));
  assert.equal(deriveState(memory,chat).characters[0].relationship,'盟友');
  const latestRelationLock=find(form,x=>x.attrs['aria-label']==='守门人 · 锁定关系');
  latestRelationLock.checked=false;
  find(form,x=>x.tag==='button'&&x.textContent==='保存纠错').fire('click');
  assert.equal(deriveState(memory,chat).characters[0].relationship,'敌人');
  const css=readFileSync(new URL('../style.css',import.meta.url),'utf8');
  assert.match(css,/\.sm-correction-field-heading/);
  assert.match(css,/\.sm-lock-checkbox/);
}));

test('semantic search displays background index state without resetting settings drafts',()=>withUI(body=>{
  const ctx={chat:[],chatMetadata:{},getCurrentChatId:()=> 'vector-status-ui'};
  const status={enabled:true,busy:false,pending:true,error:'',lastCount:0};
  const view=mountUI({context:()=>ctx,memory:freshMemory,settings:defaultSettings,
    vectorStatus:()=>status,queue:{busy:false,enqueueMissing(){}}});
  view.open();
  const dialog=body.children[0].shadow.children[1];
  find(dialog,x=>x.className?.includes('sm-nav-item')&&walk(x).some(y=>y.textContent==='设置')).fire('click');
  const label=find(dialog,x=>x.className==='sm-help sm-vector-index-status');
  assert.match(label.textContent,/等待后台更新/);
  const key=find(dialog,x=>x.tag==='label'&&walk(x).some(y=>y.textContent==='Embedding API 密钥'));
  const input=walk(key).find(x=>x.tag==='input');
  input.value='draft-not-saved';
  status.pending=false;status.busy=true;
  view.updateVectorStatus();
  assert.match(label.textContent,/后台更新中/);
  assert.equal(input.value,'draft-not-saved');
  status.busy=false;status.error='Embedding API HTTP 503';
  view.updateVectorStatus();
  assert.match(label.textContent,/索引失败/);
  assert.equal(input.value,'draft-not-saved');
}));

test('mobile navigation exposes all six tabs without horizontal scrolling',()=>{
  const css=readFileSync(new URL('../style.css',import.meta.url),'utf8');
  assert.match(css,/@media\(max-width:430px\)\{\s*\.sm-nav\{display:grid;grid-template-columns:repeat\(6,minmax\(0,1fr\)\)/);
  assert.match(css,/\.sm-nav-item\{min-width:0;width:100%;justify-content:center;gap:3px/);
});

test('processing console expands groups, retries individual floors and keeps original timeline',()=>withUI(body=>{
  const ctx={chat:Array.from({length:5},(_,i)=>({is_user:false,mes:'synthetic floor '+i,swipe_id:0})),
    getCurrentChatId:()=> 'console-test'};
  let memory=commitLeaf(freshMemory(),0,messageFingerprint(ctx.chat[0]),
    normalizeDelta({summary:'synthetic timeline',time:'2026/11/14',location:'test area'}));
  memory.tasks[1]={status:'failed',code:'upstream_http_401',attempts:3,updatedAt:Date.now(),
    fingerprint:messageFingerprint(ctx.chat[1])};
  const config=defaultSettings();config.summary.delayFloors=1;
  const enqueued=[];
  const ui=mountUI({context:()=>ctx,memory:()=>memory,settings:()=>config,
    queue:{busy:false,enqueueMissing(){},enqueue:indices=>enqueued.push(indices)}});
  ui.open();
  const dialog=body.children[0].shadow.children[1];
  assert.ok(find(dialog,x=>x.attrs['data-testid']==='summary-progress'));
  assert.ok(walk(dialog).some(x=>x.textContent==='剧情时间线'));
  assert.equal(find(dialog,x=>x.className==='sm-metrics'),undefined);
  assert.ok(find(dialog,x=>x.textContent==='4 楼待处理'));
  assert.ok(find(dialog,x=>x.textContent==='其中 1 楼失败'));
  assert.ok(find(dialog,x=>x.textContent==='分层回顾 0 段'));
  const retry=find(dialog,x=>x.tag==='button'&&x.textContent==='重新整理');
  assert.ok(retry);retry.fire('click');
  assert.deepEqual(enqueued,[[1]]);
  const viewAll=find(dialog,x=>x.tag==='button'&&x.className==='sm-progress-expand');
  assert.ok(viewAll);viewAll.fire('click');
  assert.ok(find(dialog,x=>x.className==='sm-progress-all'));
  const ready=find(dialog,x=>x.className==='sm-progress-group-head'&&walk(x).some(t=>t.textContent==='等待整理'));
  assert.ok(ready);ready.fire('click');
  const detail=find(dialog,x=>x.className==='sm-progress-details');
  assert.ok(detail);
  const openReady=find(dialog,x=>x.className==='sm-progress-group-head'&&walk(x).some(t=>t.textContent==='等待整理'));
  assert.equal(openReady.attrs['aria-expanded'],'true');
  openReady.fire('click');
  const collapsed=find(dialog,x=>x.className==='sm-progress-group-head'&&walk(x).some(t=>t.textContent==='等待整理'));
  assert.equal(collapsed.attrs['aria-expanded'],'false','user can collapse all groups');
  ui.showFailures();
  const again=find(dialog,x=>x.className==='sm-progress-group-head'&&walk(x).some(t=>t.textContent==='需要关注'));
  assert.equal(again.attrs['aria-expanded'],'true');
  assert.ok(walk(dialog).some(x=>x.textContent==='剧情时间线'));
  config.enabled=false;ui.refresh(true);
  const offRetry=find(dialog,x=>x.tag==='button'&&x.textContent==='重新整理');
  assert.equal(offRetry.disabled,true);
  offRetry.fire('click');
  assert.deepEqual(enqueued,[[1]]);
  assert.ok(find(dialog,x=>x.textContent==='剧情记忆已停用'));
  find(dialog,x=>x.className==='sm-progress-expand').fire('click');
  const allFloors=walk(find(dialog,x=>x.className==='sm-progress-all')).filter(x=>x.className.includes('sm-progress-floor '));
  assert.ok(allFloors.length);
  assert.ok(allFloors.every(x=>x.disabled));
  assert.equal(find(dialog,x=>x.className==='sm-progress-expand').disabled,undefined,'read-only browsing remains usable');
}));

test('injection preview shows actual token usage and explains excluded candidate counts',()=>withUI(async body=>{
  const memory=freshMemory(),settings=defaultSettings();
  settings.injection.budget=400;
  memory.manual.summaries=[
    {id:'x',text:'短记忆'},
    {id:'y',text:'短记忆'},
    {id:'z',text:'超长记忆'.repeat(450)},
    {id:'w',text:' '}
  ];
  const ctx={chat:[],chatMetadata:{},getCurrentChatId:()=> 'injection-exclusions',
    getTokenCountAsync:async value=>Math.ceil(value.length/3)};
  const view=mountUI({context:()=>ctx,memory:()=>memory,settings:()=>settings,
    queue:{busy:false,enqueueMissing(){}},previewHistory:()=>[]});
  view.open();const dialog=body.children[0].shadow.children[1];
  find(dialog,x=>x.className?.includes('sm-nav-item')&&walk(x).some(y=>y.textContent==='设置')).fire('click');
  find(dialog,x=>x.tag==='button'&&x.textContent==='预览发送内容').fire('click');
  await new Promise(resolve=>setTimeout(resolve,20));
  const usage=find(dialog,x=>x.className==='sm-preview-counter');
  assert.match(usage.textContent,/400 Tokens/);
  const drawer=find(dialog,x=>x.className==='sm-injection-breakdown');
  assert.ok(walk(drawer).some(x=>/容量不足 1 条.*重复 1 条.*空记录 1 条/.test(x.textContent)));
  const field=find(dialog,x=>x.attrs['aria-label']==='发送预览内容');
  assert.ok(field.value.includes('短记忆'));
  assert.equal(field.parent.open,false,'large payload is collapsed on open');

}));

test('settings drafts require confirmation before navigation and closing, while reverted edits do not',()=>withUI(body=>{
  const prevWindow=globalThis.window;
  const asked=[],answers=[false,true,false,true];
  globalThis.window={confirm:message=>{asked.push(message);return answers.shift()??true;}};
  try{
    const ctx={chat:[],chatMetadata:{},getCurrentChatId:()=>''};
    let writes=0;
    const view=mountUI({context:()=>ctx,memory:freshMemory,settings:defaultSettings,
      queue:{busy:false,enqueueMissing(){}},saveSettings:()=>writes++});
    view.open();
    const dialog=body.children[0].shadow.children[1];
    const nav=name=>find(dialog,x=>x.className?.includes('sm-nav-item')&&walk(x).some(y=>y.textContent===name));
    nav('设置').fire('click');
    const budget=find(dialog,x=>x.className==='sm-field'&&walk(x).some(y=>y.textContent==='记忆长度上限（约 Tokens）'));
    const input=find(budget,x=>x.tag==='input');
    input.value='12000';input.fire('input');
    nav('摘要').fire('click');
    assert.ok(nav('设置').className.includes('is-current'),'cancel navigation keeps edited form open');
    assert.equal(input.value,'12000');
    nav('摘要').fire('click');
    assert.ok(nav('摘要').className.includes('is-current'),'confirmed exit discards edits');
    nav('设置').fire('click');
    const now=find(dialog,x=>x.className==='sm-field'&&walk(x).some(y=>y.textContent==='记忆长度上限（约 Tokens）'));
    assert.equal(find(now,x=>x.tag==='input').value,'16000','discarded edit never persisted');
    const current=find(now,x=>x.tag==='input');
    current.value='14000';current.fire('input');
    dialog.fire('cancel');
    assert.equal(dialog.open,true,'Escape must not silently discard settings');
    dialog.fire('cancel');
    assert.equal(dialog.open,false,'Escape can close after explicit confirmation');
    assert.equal(asked.length,4);
    assert.equal(writes,0);
  }finally{globalThis.window=prevWindow;}
}));

test('restored defaults remain only a draft and can be discarded without saving',()=>withUI(body=>{
  const prevWindow=globalThis.window,answers=[true,false,true];
  globalThis.window={confirm:()=>answers.shift()??true};
  try{
    const ctx={chat:[],chatMetadata:{},getCurrentChatId:()=>''};
    const cfg=defaultSettings();cfg.autoSummary=true;cfg.summary.delayFloors=9;
    let writes=0;
    const ui=mountUI({context:()=>ctx,memory:freshMemory,settings:()=>cfg,
      queue:{busy:false,enqueueMissing(){}},saveSettings:()=>writes++});
    ui.open();const dialog=body.children[0].shadow.children[1];
    const nav=name=>find(dialog,x=>x.className?.includes('sm-nav-item')&&walk(x).some(y=>y.textContent===name));
    nav('设置').fire('click');
    find(dialog,x=>x.attrs['data-testid']==='reset-settings').fire('click');
    assert.equal(writes,0);
    assert.ok(find(dialog,x=>x.className==='sm-settings-draft-note'));
    const draftAuto=find(dialog,x=>x.className==='sm-switch-row'&&walk(x).some(y=>y.textContent==='自动摘要'));
    assert.equal(find(draftAuto,x=>x.tag==='input').checked,true);
    nav('摘要').fire('click');
    assert.ok(nav('设置').className.includes('is-current'),'declined discard must keep reset draft');
    nav('摘要').fire('click');
    nav('设置').fire('click');
    const original=find(dialog,x=>x.className?.includes('sm-summary-number-card')&&walk(x).some(y=>y.textContent==='延迟摘要'));
    assert.equal(find(original,x=>x.tag==='input').value,'9','discarding reset must restore saved values');
    assert.equal(writes,0);
  }finally{globalThis.window=prevWindow;}
}));

test('numeric settings reject out-of-range and fractional values instead of saving a different result',()=>withUI(body=>{
  const ctx={chat:[],chatMetadata:{},getCurrentChatId:()=>''};
  let saved=null,writes=0;
  const ui=mountUI({context:()=>ctx,memory:freshMemory,settings:defaultSettings,
    queue:{busy:false,enqueueMissing(){}},saveSettings:s=>{saved=s;writes++;}});
  ui.open();const dialog=body.children[0].shadow.children[1];
  find(dialog,x=>x.className?.includes('sm-nav-item')&&walk(x).some(y=>y.textContent==='设置')).fire('click');
  const save=()=>find(dialog,x=>x.tag==='button'&&x.textContent==='保存设置').fire('click');
  const budget=find(dialog,x=>x.className==='sm-field'&&walk(x).some(y=>y.textContent==='记忆长度上限（约 Tokens）'));
  const budgetInput=find(budget,x=>x.tag==='input');
  for(const invalid of ['30000','399','12.5','','abc','Infinity']){
    budgetInput.value=invalid;save();
    assert.equal(writes,0,invalid+' may not be saved');
    assert.equal(budgetInput.attrs['aria-invalid'],'true');
    assert.match(find(dialog,x=>x.className==='sm-notice')?.textContent||'',/记忆长度上限/);
  }
  budgetInput.value='18000';budgetInput.fire('input');
  assert.equal(budgetInput.attrs['aria-invalid'],'false');
  const retry=find(dialog,x=>x.className==='sm-summary-retry');
  const retryInput=find(retry,x=>x.tag==='input');
  retryInput.value='1.5';save();
  assert.equal(writes,0,'integer-only retries cannot be fractional');
  assert.equal(retryInput.attrs['aria-invalid'],'true');
  retryInput.value='2';save();
  assert.equal(writes,1);
  assert.equal(saved.injection.budget,18000);
  assert.equal(saved.summary.retry,2);
}));

test('history count inputs disable with retrieval without erasing their saved values',()=>withUI(body=>{
  const ctx={chat:[],chatMetadata:{},getCurrentChatId:()=>''};
  const cfg=defaultSettings();cfg.retrieval={enabled:false,maxHits:7,maxSources:2};
  let saved=null;
  const ui=mountUI({context:()=>ctx,memory:freshMemory,settings:()=>cfg,
    queue:{busy:false,enqueueMissing(){}},saveSettings:s=>saved=s});
  ui.open();const dialog=body.children[0].shadow.children[1];
  find(dialog,x=>x.className?.includes('sm-nav-item')&&walk(x).some(y=>y.textContent==='设置')).fire('click');
  const retrieval=find(dialog,x=>x.className==='sm-accordion'&&walk(x).some(y=>y.tag==='strong'&&y.textContent==='记忆检索'));
  const control=find(retrieval,x=>x.className==='sm-switch-row'&&walk(x).some(y=>y.textContent==='启用历史检索'));
  const toggle=find(control,x=>x.tag==='input');
  const a=find(retrieval,x=>x.className==='sm-field'&&walk(x).some(y=>y.textContent==='最多参考记忆'));
  const b=find(retrieval,x=>x.className==='sm-field'&&walk(x).some(y=>y.textContent==='最多补充原文'));
  const ai=find(a,x=>x.tag==='input'),bi=find(b,x=>x.tag==='input');
  assert.equal(a.parent.hidden,true);
  assert.equal(ai.disabled,true);assert.equal(bi.disabled,true);
  assert.equal(ai.value,'7');assert.equal(bi.value,'2');
  toggle.checked=true;toggle.fire('change');
  assert.equal(a.parent.hidden,false);
  assert.equal(ai.disabled,false);assert.equal(bi.disabled,false);
  ai.value='8';bi.value='4';
  toggle.checked=false;toggle.fire('change');
  assert.equal(a.parent.hidden,true);
  assert.equal(ai.disabled,true);assert.equal(ai.value,'8','disabled values remain a draft');
  find(dialog,x=>x.tag==='button'&&x.textContent==='保存设置').fire('click');
  assert.equal(saved.retrieval.enabled,false);
  assert.equal(saved.retrieval.maxHits,8,'count changes made before disabling are preserved');
  assert.equal(saved.retrieval.maxSources,4);
  assert.ok(walk(dialog).some(x=>String(x.textContent||'').includes('自动隐藏时保留最近 N 楼原文')));
}));

test('injection preview validates the same token budget limit as saving',()=>withUI(body=>{
  const ctx={chat:[],chatMetadata:{},getCurrentChatId:()=>''};
  const ui=mountUI({context:()=>ctx,memory:freshMemory,settings:defaultSettings,
    queue:{busy:false,enqueueMissing(){}},previewHistory:()=>[]});
  ui.open();const dialog=body.children[0].shadow.children[1];
  find(dialog,x=>x.className?.includes('sm-nav-item')&&walk(x).some(y=>y.textContent==='设置')).fire('click');
  const budget=find(dialog,x=>x.className==='sm-field'&&walk(x).some(y=>y.textContent==='记忆长度上限（约 Tokens）'));
  const input=find(budget,x=>x.tag==='input');
  input.value='30000';
  find(dialog,x=>x.tag==='button'&&x.textContent==='预览发送内容').fire('click');
  assert.equal(input.attrs['aria-invalid'],'true');
  assert.equal(find(dialog,x=>x.className==='sm-record-modal-overlay'),undefined);
  assert.match(find(dialog,x=>x.className==='sm-notice')?.textContent||'',/记忆长度上限/);
}));

test('summary page offers explicit restoration of hidden text only after auto-hide is disabled',()=>withUI(async body=>{
  const oldWindow=globalThis.window;
  let confirmResult=false,restored=0;
  globalThis.window={confirm:()=>confirmResult};
  try{
    const chat=[{is_user:true,is_system:true,extra:{story_memory_hidden:true},mes:'我决定出发。'},
      {is_user:false,is_system:true,extra:{story_memory_hidden:true},mes:'出发经过森林。'}];
    const cfg=defaultSettings();cfg.summary.autoHide=false;
    const ctx={chat,chatMetadata:{},getCurrentChatId:()=> 'hidden-restore-demo'};
    const queue={busy:false,enqueueMissing(){},restoreAllHidden:async()=>{
      restored++;for(const m of chat){m.is_system=false;delete m.extra.story_memory_hidden;}return 2;
    }};
    const ui=mountUI({context:()=>ctx,memory:freshMemory,settings:()=>cfg,queue});
    ui.open();const dialog=body.children[0].shadow.children[1];
    let restore=find(dialog,x=>x.tag==='button'&&x.textContent==='恢复已隐藏正文');
    assert.ok(restore,'explicit restoration is accessible on the summary page');
    assert.ok(walk(dialog).some(x=>String(x.textContent||'').includes('不删除摘要')));
    restore.fire('click');
    assert.equal(restored,0,'cancel confirmation changes nothing');
    confirmResult=true;restore.fire('click');
    await new Promise(resolve=>setTimeout(resolve,5));
    assert.equal(restored,1);
    assert.ok(chat.every(x=>!x.is_system));
    assert.equal(find(dialog,x=>x.tag==='button'&&x.textContent==='恢复已隐藏正文'),undefined);
  }finally{globalThis.window=oldWindow;}
}));

test('chapter compression failure is visible in summary and can be retried without clearing leaves',()=>withUI(async body=>{
  const ctx={chat:[],chatMetadata:{},getCurrentChatId:()=> 'chapter-failure'};
  const cfg=defaultSettings(),mem=freshMemory();
  mem.chapterError={code:'chapter_no_progress',message:'分层回顾没有缩短内容',updatedAt:Date.now()};
  let calls=0;
  const queue={busy:false,enqueueMissing(){},retryChapters:async()=>{calls++;delete mem.chapterError;return true;}};
  const view=mountUI({context:()=>ctx,memory:()=>mem,settings:()=>cfg,queue});
  view.open();const dialog=body.children[0].shadow.children[1];
  const alert=find(dialog,x=>x.className==='sm-chapter-warning');
  assert.ok(alert);
  assert.ok(walk(alert).some(x=>String(x.textContent||'').includes('分层回顾没有缩短内容')));
  const retry=find(alert,x=>x.tag==='button'&&x.textContent==='重试分层压缩');
  assert.ok(retry);retry.fire('click');
  await new Promise(resolve=>setTimeout(resolve,5));
  assert.equal(calls,1);
  assert.equal(find(dialog,x=>x.className==='sm-chapter-warning'),undefined);
}));

test('completed progress compacts only when truly complete, with working expand/collapse controls',()=>withUI(body=>{
  const chat=[{is_user:false,swipe_id:0,mes:'已完成的剧情'}];
  const memory=commitLeaf(freshMemory(),0,messageFingerprint(chat[0]),normalizeDelta({summary:'已总结剧情'}));
  const ctx={chat,getCurrentChatId:()=> 'complete-progress'};
  const ui=mountUI({context:()=>ctx,memory:()=>memory,settings:defaultSettings,queue:{busy:false,enqueueMissing(){}}});
  ui.open();const dialog=body.children[0].shadow.children[1];
  assert.ok(find(dialog,x=>x.className==='sm-status-strip'));
  assert.equal(find(dialog,x=>x.className==='sm-metrics'),undefined);
  find(dialog,x=>x.tag==='button'&&x.textContent==='展开进度').fire('click');
  assert.ok(find(dialog,x=>x.className==='sm-metrics'));
  assert.ok(find(dialog,x=>x.attrs['data-testid']==='summary-progress'));
  find(dialog,x=>x.tag==='button'&&x.textContent==='收起进度').fire('click');
  assert.ok(find(dialog,x=>x.className==='sm-status-strip'));
  const withDelay=[...chat,{is_user:false,swipe_id:0,mes:'新剧情'}];
  ctx.chat=withDelay;ui.refresh(true);
  assert.equal(find(dialog,x=>x.className==='sm-status-strip'),undefined,'pending or delayed floors need full status');
  assert.ok(find(dialog,x=>x.attrs['data-testid']==='summary-progress'));
}));

test('background refresh preserves expanded floor and entity cards across page changes',()=>withUI(body=>{
  const chat=[{is_user:false,swipe_id:0,mes:'守卫持有钥匙'}];
  const memory=commitLeaf(freshMemory(),0,messageFingerprint(chat[0]),normalizeDelta({
    summary:'守卫持有钥匙',items:[{op:'add',name:'钥匙',owner:'守卫'}]
  }));
  const ctx={chat,getCurrentChatId:()=> 'keep-open-card'};
  const view=mountUI({context:()=>ctx,memory:()=>memory,settings:defaultSettings,
    queue:{busy:false,enqueueMissing(){}}});
  view.open();const dialog=body.children[0].shadow.children[1];
  let card=find(dialog,x=>x.tag==='details'&&x.attrs['data-record-key']==='floor:0');
  card.open=true;card.fire('toggle');
  view.refresh();
  card=find(dialog,x=>x.tag==='details'&&x.attrs['data-record-key']==='floor:0');
  assert.equal(card.open,true,'floor stays open after queue refresh');
  find(dialog,x=>x.className?.includes('sm-nav-item')&&walk(x).some(y=>y.textContent==='物品')).fire('click');
  card=find(dialog,x=>x.tag==='details'&&x.attrs['data-record-key']?.startsWith('entity:items:'));
  card.open=true;card.fire('toggle');
  view.refresh();
  card=find(dialog,x=>x.tag==='details'&&x.attrs['data-record-key']?.startsWith('entity:items:'));
  assert.equal(card.open,true,'entity card stays open');
  const chip=find(card,x=>x.className==='sm-inventory-place'&&x.textContent.includes('守卫'));
  assert.ok(chip,'owner visible while collapsed');
  assert.ok(find(card,x=>x.className==='sm-entity-tabs'));
  view.resetChatView();
  view.refresh(true);
  card=find(dialog,x=>x.tag==='details'&&x.attrs['data-record-key']?.startsWith('entity:items:'));
  assert.equal(card.open,false,'new chat does not inherit old open cards');
}));

test('timeline query updates only its list after debounce; search and clear buttons preserve the field',()=>withUI(async body=>{
  const chat=[{is_user:false,swipe_id:0,mes:'城堡门打开'},{is_user:false,swipe_id:0,mes:'森林里找到地图'}];
  let memory=freshMemory();
  for(const [i,summary] of ['城堡的守门人','森林的地图'].entries())
    memory=commitLeaf(memory,i,messageFingerprint(chat[i]),normalizeDelta({summary}));
  const ctx={chat,getCurrentChatId:()=> 'search-only'};
  const view=mountUI({context:()=>ctx,memory:()=>memory,settings:defaultSettings,queue:{busy:false,enqueueMissing(){}}});
  view.open();const dialog=body.children[0].shadow.children[1];
  let search=find(dialog,x=>x.attrs['aria-label']==='搜索剧情时间线');
  const before=search,main=find(dialog,x=>x.tag==='main');
  search.value='森林';search.fire('input');main.fire('input',{target:search});
  await new Promise(resolve=>setTimeout(resolve,190));
  assert.ok(walk(dialog).includes(before),'typing preserves the exact search control');
  assert.equal(find(dialog,x=>x.className==='sm-record-list is-timeline')?.children.length,1);
  assert.equal(find(dialog,x=>x.attrs['data-record-key']==='floor:1')?.tag,'details');
  assert.equal(find(dialog,x=>x.attrs['data-record-key']==='floor:0'),undefined);
  search.value='城堡';
  find(dialog,x=>x.tag==='button'&&x.textContent==='搜索').fire('click');
  assert.ok(walk(dialog).includes(before));
  assert.ok(find(dialog,x=>x.attrs['data-record-key']==='floor:0'));
  find(dialog,x=>x.tag==='button'&&x.textContent==='清空').fire('click');
  assert.equal(search.value,'');
  assert.equal(find(dialog,x=>x.className==='sm-record-list is-timeline')?.children.length,2);
  view.refresh();
  search=find(dialog,x=>x.attrs['aria-label']==='搜索剧情时间线');
  assert.equal(search.value,'');
  // A completion event during the 150 ms debounce must not erase fresh typing.
  search.value='森林';search.fire('input');main.fire('input',{target:search});
  view.refresh();
  search=find(dialog,x=>x.attrs['aria-label']==='搜索剧情时间线');
  assert.equal(search.value,'森林');
  assert.equal(find(dialog,x=>x.className==='sm-record-list is-timeline')?.children.length,1);
}));

test('plans omit model status badges and chat-wide pending labels and characters with no presence have no review label',()=>withUI(body=>{
  const chat=[{is_user:false,swipe_id:0,mes:'甲在大厅，乙的位置是书房，出行暂停，撤离已取消，还在等晚餐。'},
    {is_user:false,swipe_id:0,mes:'下一幕尚未整理。'}];
  const ctx={chat,getCurrentChatId:()=> 'entity-history-display'};
  const memory=commitLeaf(freshMemory(),0,messageFingerprint(chat[0]),normalizeDelta({
    summary:'已有档案',
    characters:[{op:'add',name:'甲',presence:'present',location:'大厅'},{op:'add',name:'乙',location:'书房'}],
    plans:[{op:'add',name:'晚餐',status:'已完成',evidence:'还在等晚餐'},{op:'add',name:'出行',status:'暂停'},{op:'add',name:'撤离',status:'已取消'}]
  }));
  const view=mountUI({context:()=>ctx,memory:()=>memory,settings:defaultSettings,
    queue:{busy:false,enqueueMissing(){}}});
  view.open();const dialog=body.children[0].shadow.children[1];
  const nav=name=>find(dialog,x=>x.className?.includes('sm-nav-item')&&walk(x).some(y=>y.textContent===name)).fire('click');
  const card=name=>find(dialog,x=>x.className==='sm-record'&&walk(x).some(y=>y.className==='sm-record-label'&&y.textContent===name));
  nav('角色');
  assert.equal(walk(dialog).filter(x=>x.className==='sm-record-list').length,1);
  assert.equal(find(dialog,x=>x.tag==='h3'&&x.textContent==='未确认'),undefined);
  assert.ok(find(card('甲'),x=>x.textContent==='记录在场'));
  assert.ok(find(card('乙'),x=>x.textContent==='书房'));
  assert.equal(find(card('乙'),x=>x.className?.includes('sm-meta-chip')&&/在场/.test(x.textContent)),undefined);
  nav('计划');
  assert.ok(find(dialog,x=>x.textContent==='任务、约定与剧情伏笔'));
  assert.equal(walk(dialog).filter(x=>x.className==='sm-record-list').length,1);
  assert.equal(find(dialog,x=>x.tag==='h3'&&['未记录结局','已结束'].includes(x.textContent)),undefined);
  assert.equal(find(dialog,x=>x.tag==='h3'&&x.textContent.includes('待核对')),undefined);
  const dinner=deriveState(memory,chat).plans.find(x=>x.name==='晚餐');
  assert.equal(dinner.fieldVersions.status.at(-1).evidenceStatus,'verified','matching a quote does not prove the extracted conclusion');
  assert.equal(dinner.status,'已完成','historical data is not rewritten by display changes');
  assert.deepEqual(walk(dialog).filter(x=>x.className==='sm-record-label').map(x=>x.textContent),['晚餐','出行','撤离']);
  for(const name of ['出行','撤离','晚餐']){
    const plan=card(name); plan.open=true; plan.fire('toggle');
    assert.equal(find(plan,x=>x.className?.startsWith('sm-record-status')),undefined);
    assert.equal(find(plan,x=>/新剧情尚未整理|记录状态/.test(x.textContent||'')),undefined);
    assert.equal(walk(plan).some(x=>x.textContent===dinner.status),false);
    if(name==='晚餐')assert.equal(find(plan,x=>x.className==='sm-plan-quote')?.textContent,'还在等晚餐');
    else assert.equal(find(plan,x=>x.className==='sm-plan-quote'),undefined);
  }
}));

test('switching entity tabs retains unsaved corrections and saves through the real callback',()=>withUI(body=>{
  const chat=[{is_user:false,swipe_id:0,mes:'守门人守护城堡'}];
  let memory=commitLeaf(freshMemory(),0,messageFingerprint(chat[0]),normalizeDelta({
    summary:'守门人守护城堡',characters:[{op:'add',name:'守门人',status:'巡逻',presence:'present',
      knowledge:[{op:'add',fact:'城堡位置',stance:'knows',evidence:'守门人守护城堡'}]}]
  }));
  const ctx={chat,getCurrentChatId:()=> 'entity-tabs'};
  let saved=0;
  const view=mountUI({context:()=>ctx,memory:()=>memory,settings:defaultSettings,
    queue:{busy:false,enqueueMissing(){}},
    correctEntity:(kind,id,values,locks)=>{memory=correctEntity(memory,chat,kind,id,values,locks);saved++;}
  });
  view.open();const dialog=body.children[0].shadow.children[1];
  find(dialog,x=>x.className?.includes('sm-nav-item')&&walk(x).some(y=>y.textContent==='角色')).fire('click');
  let card=find(dialog,x=>x.className==='sm-record');
  card.open=true;card.fire('toggle');
  const badge=find(card,x=>x.className?.includes('sm-meta-chip')&&x.textContent.includes('在场'));
  assert.ok(badge);
  assert.ok(find(card,x=>x.className==='sm-knowledge-badge'));
  const correctionTab=find(card,x=>x.tag==='button'&&String(x.textContent).startsWith('人工纠错'));
  const historyTab=find(card,x=>x.tag==='button'&&String(x.textContent).startsWith('变更记录'));
  correctionTab.fire('click');
  const input=find(card,x=>x.attrs['aria-label']==='守门人 · 状态');
  input.value='休息';find(dialog,x=>x.tag==='main').fire('input',{target:input});
  historyTab.fire('click');correctionTab.fire('click');
  assert.equal(input.value,'休息','tab change cannot discard an uncommitted draft');
  assert.equal(saved,0);
  find(card,x=>x.tag==='button'&&x.textContent==='保存纠错').fire('click');
  assert.equal(saved,1);
  assert.equal(deriveState(memory,chat).characters[0].status,'休息');
  card=find(dialog,x=>x.className==='sm-record');
  assert.equal(card.open,true);
  assert.ok(find(card,x=>x.tag==='button'&&String(x.textContent).startsWith('人工纠错')).className.includes('is-active'));
}));

test('source modal keyboard loop skips hidden load-more button and preview includes all actions',()=>withUI(body=>{
  const chat=[{is_user:false,swipe_id:0,mes:'原文甲'}];
  const memory=commitLeaf(freshMemory(),0,messageFingerprint(chat[0]),normalizeDelta({summary:'摘要甲'}));
  const ctx={chat,getCurrentChatId:()=> 'focus-cycle'};
  const view=mountUI({context:()=>ctx,memory:()=>memory,settings:defaultSettings,
    queue:{busy:false,enqueueMissing(){}},sourcePreview:()=>[{index:0,text:'原文甲'}],
    lastInjection:()=>({chatKey:chatScopeKey(ctx),text:'上轮记忆'})});
  view.open();const dialog=body.children[0].shadow.children[1];
  find(dialog,x=>x.tag==='button'&&x.textContent==='查看原文').fire('click');
  let overlay=find(dialog,x=>x.className==='sm-record-modal-overlay');
  const close=find(overlay,x=>x.className==='sm-record-modal-close');
  const foot=find(overlay,x=>x.className==='sm-record-modal-footer');
  assert.equal(foot.children[0].hidden,true);
  let focusName='';
  for(const node of walk(overlay).filter(x=>x.tag==='button'||x.tag==='textarea'))node.focus=()=>{focusName=node.textContent||node.className;};
  let prevented=0;
  overlay.fire('keydown',{key:'Tab',target:close,shiftKey:true,preventDefault(){prevented++;}});
  assert.ok(focusName.includes('关闭'),'shift+tab from close wraps to visible footer Close');
  assert.equal(prevented,1);
  find(foot,x=>x.tag==='button'&&x.textContent==='关闭').fire('click');
  assert.equal(find(dialog,x=>x.className==='sm-record-modal-overlay'),undefined);
  find(dialog,x=>x.className?.includes('sm-nav-item')&&walk(x).some(y=>y.textContent==='设置')).fire('click');
  find(dialog,x=>x.tag==='button'&&x.textContent==='预览发送内容').fire('click');
  overlay=find(dialog,x=>x.className==='sm-record-modal-overlay');
  assert.ok(find(overlay,x=>x.tag==='button'&&x.textContent==='查看上轮发送记录'));
  assert.ok(find(overlay,x=>x.tag==='summary'&&walk(x).some(y=>y.textContent.includes('按类别查看'))));
  const previewFoot=find(overlay,x=>x.className==='sm-record-modal-footer');
  const previewClose=find(overlay,x=>x.className==='sm-record-modal-close');
  focusName='';
  for(const node of walk(overlay).filter(x=>x.tag==='button'||x.tag==='textarea'||x.tag==='summary'))
    node.focus=()=>{focusName=node.textContent||node.className;};
  overlay.fire('keydown',{key:'Tab',target:previewClose,shiftKey:true,preventDefault(){prevented++;}});
  assert.equal(focusName,'关闭');
  find(previewFoot,x=>x.tag==='button'&&x.textContent==='查看上轮发送记录').fire('click');
  assert.ok(find(previewFoot,x=>x.tag==='button'&&x.textContent==='返回当前设置预览'));
}));

test('all disclosure arrows use one SVG shape, including pending groups and archived history',()=>withUI(body=>{
  const chat=[{is_user:false,mes:'获得银钥匙',swipe_id:0},
    {is_user:false,mes:'丢失银钥匙',swipe_id:0},
    {is_user:false,mes:'旅行者进入旧城',swipe_id:0},
    {is_user:false,mes:'城堡大门再次关闭',swipe_id:0}];
  let memory=freshMemory();
  memory=commitLeaf(memory,0,messageFingerprint(chat[0]),
    normalizeDelta({summary:'获得银钥匙',items:[{op:'add',name:'银钥匙'}]}));
  memory=commitLeaf(memory,1,messageFingerprint(chat[1]),
    normalizeDelta({summary:'丢失银钥匙',items:[{op:'remove',name:'银钥匙'}]}));
  memory.tasks[2]={status:'failed',code:'upstream_http_503',attempts:2,
    updatedAt:Date.now(),fingerprint:messageFingerprint(chat[2])};
  const cfg=defaultSettings();cfg.summary.delayFloors=1;
  const ctx={chat,chatMetadata:{},getCurrentChatId:()=> 'disclosure-icons'};
  const ui=mountUI({context:()=>ctx,memory:()=>memory,settings:()=>cfg,
    queue:{busy:false,enqueueMissing(){},enqueue(){}}});
  ui.open();
  const dialog=body.children[0].shadow.children[1];
  const headers=walk(dialog).filter(x=>x.className==='sm-progress-group-head');
  assert.ok(headers.length>=2,'test shows a failed group and a delayed group');
  const findChevron=root=>find(root,x=>x.tag==='svg'&&
    x.attrs.class?.includes('sm-disclosure-chevron'));
  const glyph=header=>{
    const icon=findChevron(header);
    assert.ok(icon,'a disclosure must have the shared svg');
    assert.equal(icon.attrs['viewBox'],'0 0 24 24');
    assert.equal(icon.attrs['stroke-width'],'1.75');
    assert.equal(icon.attrs['aria-hidden'],'true');
    assert.equal(icon.children[0].attrs.d,'m6 9 6 6 6-6');
    return icon;
  };
  for(const header of headers){
    const icon=glyph(header);
    assert.ok(icon.attrs.class.includes('sm-progress-chevron'));
    const before=header.attrs['aria-expanded'];
    header.fire('click');
    const updated=walk(dialog).find(x=>x.className==='sm-progress-group-head'&&
      walk(x).some(y=>y.textContent===walk(header).find(y=>y.tag==='strong')?.textContent));
    assert.ok(updated,'toggling a group keeps it available');
    assert.equal(updated.attrs['aria-expanded'],before==='true'?'false':'true');
    assert.deepEqual(glyph(updated).children[0].attrs,glyph(header).children[0].attrs);
    updated.fire('click');
  }
  const record=find(dialog,x=>x.className==='sm-record');
  assert.ok(record);
  glyph(find(record,x=>x.className==='sm-record-head'));
  find(dialog,x=>x.className?.includes('sm-nav-item')&&walk(x).some(y=>y.textContent==='物品')).fire('click');
  const archivedCard=find(dialog,x=>x.className==='sm-record');
   expandRecord(archivedCard);
   const archived=find(archivedCard,x=>x.className==='sm-entity-history');
  assert.ok(archived,'archived entity has its own nested history');
  const heading=find(archived,x=>x.className==='sm-entity-history-heading');
  assert.ok(heading);
  glyph(heading);
  find(dialog,x=>x.className?.includes('sm-nav-item')&&walk(x).some(y=>y.textContent==='设置')).fire('click');
  for(const accordion of walk(dialog).filter(x=>x.className==='sm-accordion'))
    glyph(find(accordion,x=>x.className==='sm-accordion-head'));
}));
test('disclosure arrows use one size and CSS rotation instead of OS font glyphs',()=>{
  const css=readFileSync(new URL('../style.css',import.meta.url),'utf8');
  const pending=readFileSync(new URL('../pending-ui.js',import.meta.url),'utf8');
  assert.match(css,/svg\.sm-disclosure-chevron\{width:15px;height:15px/);
  assert.match(css,/\.sm-progress-group-head\[aria-expanded="true"\] svg\.sm-progress-chevron\{transform:rotate\(180deg\)\}/);
  assert.match(css,/\.sm-entity-history-heading::-webkit-details-marker\{display:none\}/);
  assert.doesNotMatch(pending,/[⌃⌄]/,'pending groups must not use font-dependent glyphs');
});

test('reload guard reports open Story Memory panel and unsaved settings accurately',()=>withUI(body=>{
  const ctx={chat:[],chatMetadata:{},getCurrentChatId:()=>''};
  const view=mountUI({context:()=>ctx,memory:freshMemory,settings:defaultSettings,
    queue:{busy:false,enqueueMissing(){}}});
  assert.equal(view.getRefreshBlockReason(),null,'closed panel does not block updates');
  view.open();
  assert.match(view.getRefreshBlockReason(),/面板仍然打开/);
  const dialog=body.children[0].shadow.children[1];
  const settings=find(dialog,x=>x.className?.includes('sm-nav-item')&&
    walk(x).some(y=>y.textContent==='设置'));
  settings.fire('click');
  const budget=find(dialog,x=>x.className==='sm-field'&&
    walk(x).some(y=>y.textContent==='记忆长度上限（约 Tokens）'));
  assert.ok(budget);
  const input=find(budget,x=>x.tag==='input');
  input.value='12000';
  assert.match(view.getRefreshBlockReason(),/设置有未保存的修改/);
}));

test('sending preview uses a compact scrollable reader without resizing or truncating text',()=>withUI(body=>{
  const ctx={chat:[{is_user:false,mes:'记忆内容'}],chatMetadata:{},getCurrentChatId:()=> 'compact-preview'};
  const longText='保留全部记忆原文。'.repeat(600);
  const memory=commitLeaf(freshMemory(),0,messageFingerprint(ctx.chat[0]),
    normalizeDelta({summary:longText}));
  const view=mountUI({context:()=>ctx,memory:()=>memory,settings:defaultSettings,
    queue:{busy:false,enqueueMissing(){}},previewHistory:()=>[],
    lastInjection:()=>({chatKey:chatScopeKey(ctx),text:longText,at:Date.now()})});
  view.open();
  const dialog=body.children[0].shadow.children[1];
  find(dialog,x=>x.className?.includes('sm-nav-item')&&walk(x).some(y=>y.textContent==='设置')).fire('click');
  find(dialog,x=>x.tag==='button'&&x.textContent==='预览发送内容').fire('click');
  const panel=find(dialog,x=>x.className==='sm-record-modal sm-preview-modal sm-injection-modal');
  assert.ok(panel,'only sending preview has the compact reader class');
  const area=find(panel,x=>x.tag==='textarea'&&x.attrs['aria-label']==='发送预览内容');
  assert.equal(area.rows,10);
  assert.equal(area.readOnly,true);
  const footer=find(panel,x=>x.className==='sm-record-modal-footer');
  assert.ok(footer,'the footer remains outside the scrollable content');
  const content=find(panel,x=>x.className==='sm-record-modal-body');
  assert.ok(content);
  assert.equal(footer.parent,panel);
  assert.equal(area.parent.className,'sm-injection-raw');
  assert.equal(area.parent.parent,content);
  assert.equal(area.parent.open,false);
  find(footer,x=>x.tag==='button'&&x.textContent==='查看上轮发送记录').fire('click');
  assert.equal(area.value,longText,'last-sent text is shown in full, not sliced');
  assert.ok(find(footer,x=>x.tag==='button'&&x.textContent==='返回当前设置预览'));
  const css=readFileSync(new URL('../style.css',import.meta.url),'utf8');
  assert.match(css,/\.sm-injection-raw>\.sm-textarea\{[\s\S]*?max-height:min\(280px,42dvh\)/);
  assert.match(css,/\.sm-injection-raw>\.sm-textarea\{[\s\S]*?resize:none/);
  assert.match(css,/@media\(max-width:700px\)\{[\s\S]*?max-height:min\(230px,35dvh\)/);
  find(footer,x=>x.tag==='button'&&x.textContent==='关闭').fire('click');
  assert.equal(find(dialog,x=>x.className==='sm-record-modal-overlay'),undefined);
}));

test('large entity catalog defers utility controls and pages records in bounded batches',()=>withUI(body=>{
  const chat=[{is_user:false,mes:'收集许多样品',swipe_id:0}];
  const memory=commitLeaf(freshMemory(),0,messageFingerprint(chat[0]),{
    summary:'收集样品',time:'',location:'',
    delta:{items:Array.from({length:95},(_,i)=>({op:'add',name:'样品'+i})),
      scenes:[],characters:[],plans:[]}
  });
  const ctx={chat,getCurrentChatId:()=> 'catalog-pagination'};
  const view=mountUI({context:()=>ctx,memory:()=>memory,settings:defaultSettings,
    queue:{busy:false,enqueueMissing(){}}});
  view.open();const dialog=body.children[0].shadow.children[1];
  find(dialog,x=>x.className?.includes('sm-nav-item')&&walk(x).some(y=>y.textContent==='物品')).fire('click');
  const count=()=>walk(dialog).filter(x=>x.className==='sm-record').length;
  assert.equal(count(),60);
  assert.equal(walk(dialog).filter(x=>x.className==='sm-entity-drawer-root').length,0);
  find(dialog,x=>x.tag==='button'&&String(x.textContent).startsWith('加载更多物品')).fire('click');
  assert.equal(count(),95);
  const card=find(dialog,x=>x.className==='sm-record');
  expandRecord(card);
  assert.ok(find(card,x=>x.className==='sm-entity-drawer-root'));
  assert.equal(find(card,x=>x.className==='sm-correction-field'),undefined,
    'unselected correction tab must not build forms');
}));

test('scheduled UI refresh merges bursts and retains the navigation DOM',()=>withUI(body=>{
  const oldFrame=globalThis.requestAnimationFrame,oldCancel=globalThis.cancelAnimationFrame;
  let next=1,schedules=0;
  const pending=new Map();
  globalThis.requestAnimationFrame=fn=>{const id=next++;pending.set(id,fn);schedules++;return id;};
  globalThis.cancelAnimationFrame=id=>pending.delete(id);
  try{
    const ctx={chat:[],getCurrentChatId:()=> 'frame-refresh'};
    const view=mountUI({context:()=>ctx,memory:freshMemory,settings:defaultSettings,
      queue:{busy:false,enqueueMissing(){}}});
    view.open();const dialog=body.children[0].shadow.children[1];
    const nav=find(dialog,x=>x.className==='sm-nav');
    const firstButton=nav.children[0];
    view.refresh();view.refresh();view.refresh();
    assert.equal(schedules,1);
    assert.equal(pending.size,1);
    const draw=[...pending.values()][0];pending.clear();draw();
    assert.equal(nav.children[0],firstButton,'queue progress must not rebuild navigation');
    view.refresh();assert.equal(pending.size,1);
    view.refresh(true);assert.equal(pending.size,0,'forced refresh cancels stale frame');
    view.open(false);
  }finally{
    globalThis.requestAnimationFrame=oldFrame;
    globalThis.cancelAnimationFrame=oldCancel;
  }
}));

test('send-preview skipped candidate examples remain collapsed and bounded',()=>withUI(async body=>{
  const memory=freshMemory(),cfg=defaultSettings();
  cfg.injection.budget=400;
  memory.manual.summaries=[{id:'a',text:'短记忆'},{id:'b',text:'短记忆'},
    {id:'c',text:'过长的记忆'.repeat(550)}];
  const ctx={chat:[],getCurrentChatId:()=> 'candidate-visibility',
    getTokenCountAsync:async text=>Math.ceil(text.length/3)};
  const view=mountUI({context:()=>ctx,memory:()=>memory,settings:()=>cfg,
    queue:{busy:false,enqueueMissing(){}},previewHistory:()=>[]});
  view.open();const dialog=body.children[0].shadow.children[1];
  find(dialog,x=>x.className?.includes('sm-nav-item')&&walk(x).some(y=>y.textContent==='设置')).fire('click');
  find(dialog,x=>x.tag==='button'&&x.textContent==='预览发送内容').fire('click');
  await new Promise(resolve=>setTimeout(resolve,20));
  const list=walk(dialog).filter(x=>x.className==='sm-injection-skipped');
  assert.ok(list.length);
  assert.ok(list.every(x=>x.open===false));
  assert.ok(list.some(x=>walk(x).some(y=>String(y.textContent).includes('容量不足'))));
  const excerpt=walk(list[0]).filter(x=>x.className==='sm-injection-skipped-row');
  assert.ok(excerpt.every(x=>x.textContent.length<220));
}));

test('long timeline stays bounded, searches all saved summaries and treats bare numbers as text',()=>withUI(body=>{
  for(const count of [1000,10000]){
    const chat=Array.from({length:count},(_,i)=>({is_user:false,mes:'故事原文'+i}));
    const memory=freshMemory();
    for(let i=0;i<count;i++)memory.leaves[i]={id:'floor:'+i,sourceIndex:i,fingerprint:messageFingerprint(chat[i]),
      userFingerprint:userFingerprint(chat,i),summary:i===2?'密码 128 只出现一次':i===128?'第 128 楼':'普通剧情摘要',time:'',location:'',delta:{}};
    const ctx={chat,chatMetadata:{},getCurrentChatId:()=> 'many-floors'};
    let calls=0;
    const view=mountUI({context:()=>ctx,memory:()=>memory,settings:defaultSettings,
      queue:{busy:false,enqueueMissing(){calls++;}}});
    view.open();
    const dialog=body.children.at(-1).shadow.children[1];
    const cards=()=>walk(dialog).filter(x=>x.className==='sm-record');
    assert.equal(cards().length,20);
    const search=find(dialog,x=>x.attrs['aria-label']==='搜索剧情时间线');
    for(const [term,keys] of [['#2',['floor:2']],['密码 128',['floor:2']],['128',['floor:128','floor:2']],['#10001',[]]]){
      search.value=term;
      find(dialog,x=>x.tag==='button'&&x.textContent==='搜索').fire('click');
      assert.deepEqual(cards().map(x=>x.attrs['data-record-key']),keys);
    }
    assert.equal(Object.keys(memory.leaves).length,count);
    assert.equal(calls,0);
  }
}));

test('unsaved disabled setting makes simulated preview empty and does not call recall',()=>withUI(body=>{
  const cfg=defaultSettings(),chat=[];
  const ctx={chat,getCurrentChatId:()=> 'draft-off'};
  let calls=0;
  const view=mountUI({context:()=>ctx,memory:freshMemory,settings:()=>cfg,saveSettings(){throw Error('not saved');},
    previewHistory(){calls++;return [];},queue:{busy:false,enqueueMissing(){}}});
  view.open();
  const dialog=body.children[0].shadow.children[1];
  find(dialog,x=>x.className?.includes('sm-nav-item')&&walk(x).some(y=>y.textContent==='设置')).fire('click');
  const row=find(dialog,x=>x.className==='sm-switch-row'&&walk(x).some(y=>y.textContent==='启用剧情记忆'));
  find(row,x=>x.tag==='input').checked=false;
  find(dialog,x=>x.tag==='button'&&x.textContent==='预览发送内容').fire('click');
  assert.match(find(dialog,x=>x.attrs['aria-label']==='发送预览内容').value,/剧情记忆已停用/);
  assert.match(walk(dialog).map(x=>x.textContent).join(' '),/停用尚未保存/);
  const close=find(dialog,x=>x.className==='sm-record-modal-close');close.fire('click');
  cfg.enabled=false;
  find(dialog,x=>x.tag==='button'&&x.textContent==='预览发送内容').fire('click');
  const overlay=find(dialog,x=>x.className==='sm-record-modal-overlay');
  assert.match(walk(overlay).map(x=>x.textContent).join(' '),/剧情记忆已停用/);
  assert.doesNotMatch(walk(overlay).map(x=>x.textContent).join(' '),/未保存/);
  assert.equal(calls,0);
}));

test('removing the last record on the final page restores live newest-page behavior',()=>withUI(body=>{
  const chat=Array.from({length:21},(_,i)=>({is_user:false,mes:'剧情'+i}));
  let memory=freshMemory();
  const save=i=>{memory=commitLeaf(memory,i,messageFingerprint(chat[i]),normalizeDelta({summary:chat[i].mes}));};
  chat.forEach((_,i)=>save(i));
  const view=mountUI({context:()=>({chat}),memory:()=>memory,settings:defaultSettings,queue:{busy:false,enqueueMissing(){}}});
  view.open();
  const dlg=body.children[0].shadow.children[1];
  const first=()=>find(dlg,x=>x.className==='sm-record').attrs['data-record-key'];
  find(dlg,x=>x.tag==='button'&&x.textContent==='更早').fire('click');
  assert.equal(first(),'floor:0');
  memory=deleteGeneratedLeaf(memory,chat,0);view.refresh(true);
  assert.equal(first(),'floor:20');
  chat.push({is_user:false,mes:'新的剧情'});save(21);view.refresh(true);
  assert.equal(first(),'floor:21');
  assert.equal(find(dlg,x=>x.textContent==='有新记录'),undefined);
}));

test('manual retries move to the live list in queue order, without blocking other floors',()=>withUI(()=>{
  const chat=Array.from({length:4},(_,i)=>({is_user:false,mes:'虚构剧情 '+i,swipe_id:0}));
  let memory=freshMemory();
  const config=defaultSettings(),state={expanded:'cooldown',all:true,limit:40};
  config.summary.delayFloors=0;
  const task=(i,status)=>({status,code:'timeout',nextRetryAt:Date.now()+60000,
    fingerprint:messageFingerprint(chat[i]),userFingerprint:userFingerprint(chat,i)});
  for(let i=0;i<chat.length;i++)memory.tasks[i]=task(i,i===0?'running':'cooldown');
  const jobs=[{index:2},{index:99}],calls=[];
  const queue={busy:true,jobs,enqueue(indices){calls.push(...indices);jobs.push(...indices.map(index=>({index})));}};
  const panel=()=>createPendingPanel({memory,chat,config,queue,state,chapterCount:0,rerender(){},
    notice(){assert.fail('single-floor queue status belongs on its own row');}});
  const button=(root,text)=>find(root,x=>x.tag==='button'&&x.textContent===text);
  const group=(root,title)=>find(root,x=>x.className==='sm-progress-group'&&
    walk(x).some(node=>node.tag==='strong'&&node.textContent===title));
  const rows=root=>walk(root).filter(x=>x.className==='sm-progress-task').map(row=>
    find(row,x=>x.tag==='strong').textContent);
  let view=panel();
  assert.deepEqual(rows(group(view,'正在整理')),['#0 · 正在处理','#2 · 已排队']);
  const cooldown=group(view,'等待自动重试');
  assert.deepEqual(rows(cooldown),['#1 · 等待重试','#3 · 等待重试']);
  assert.ok(button(view,'#2 · 已排队').disabled);
  assert.ok(button(view,'#0 · 正在整理').disabled);
  const retry=button(cooldown,'重试');assert.equal(retry.disabled,false);retry.fire('click');
  assert.deepEqual(calls,[1]);
  view=panel();
  assert.deepEqual(rows(group(view,'正在整理')),['#0 · 正在处理','#2 · 已排队','#1 · 已排队']);
  assert.deepEqual(rows(group(view,'等待自动重试')),['#3 · 等待重试']);
  assert.equal(state.expanded,'cooldown');

  memory=commitLeaf(memory,0,messageFingerprint(chat[0]),normalizeDelta({summary:'完成'}));
  jobs.shift();memory.tasks[2]=task(2,'running');
  view=panel();
  assert.deepEqual(rows(group(view,'正在整理')),['#2 · 正在处理','#1 · 已排队']);
  assert.ok(find(group(view,'正在整理'),node=>node.textContent==='排队第 1 位'));
  delete memory.tasks[2];jobs.length=0;
  assert.equal(group(panel(),'正在整理'),undefined,'emptied queue leaves no stale live group');
}));

test('refresh resets immediately on connection edits and ignores old responses',()=>withUI(async body=>{
  const cfg=defaultSettings();
  cfg.api={...cfg.api,mode:'custom',url:'https://summary.example.invalid/v1',key:'synthetic',model:'old-model'};
  const pending=[];
  const view=mountUI({context:()=>({chat:[]}),memory:freshMemory,settings:()=>cfg,
    queue:{busy:false,enqueueMissing(){}},
    fetchSummaryModels:(_cfg,signal)=>new Promise(resolve=>pending.push({resolve,signal}))});
  view.open();
  const root=body.children[0].shadow;
  find(root,x=>x.className?.includes('sm-nav-item')&&walk(x).some(y=>y.textContent==='设置')).fire('click');
  const button=find(root,x=>x.attrs['aria-label']==='刷新模型列表');
  const picker=find(root,x=>x.attrs['aria-label']==='选择摘要模型');
  const url=find(root,x=>x.type==='url'&&x.value===cfg.api.url);
  assert.equal(button.children[0].tag,'svg');
  button.fire('click');button.fire('click');
  assert.equal(pending.length,1);
  assert.equal(button.getAttribute('aria-busy'),'true');
  url.value='https://next.example.invalid/v1';url.fire('input');
  assert.equal(pending[0].signal.aborted,true);
  assert.equal(button.disabled,false);
  button.fire('click');
  pending[0].resolve(['stale-model']);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(picker.hidden,true);
  assert.equal(button.getAttribute('aria-busy'),'true');
  pending[1].resolve(['fresh-model']);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(picker.hidden,false);
  assert.ok(picker.children.some(x=>x.value==='fresh-model'));
  assert.equal(button.getAttribute('aria-busy'),null);
  const mode=find(root,x=>x.id==='sm-summary-api-mode');
  mode.value='main';mode.fire('change');
  assert.equal(picker.hidden,true);
}));

function fakeExtraEditorUI(){
 const el=(tag,cls='',text='')=>{const n=new FakeElement(tag);n.className=cls;n.textContent=text;return n;};
 return {el,button:(label,fn,cls)=>{const n=el('button',cls,label);n.addEventListener('click',fn);return n;},
   svg:()=>el('svg'),textArea:value=>{const n=el('textarea');n.value=value;return n;},sectionTitle:el};
}

test('advanced API editors preserve JSON types and keep invalid raw drafts',()=>withUI(()=>{
 const ui=fakeExtraEditorUI();
 const initial={include:{toggle:true,literal:'true',number:0,nested:{choice:[null,1]},multiline:'a\r\nb'},
   exclude:['stop'],headers:{'X-Demo':'local'}};
 const editor=createExtraParametersEditor(initial,ui,{onEdit(){},onHeaderEdit(){}});
 const byText=value=>find(editor.root,n=>n.tag==='button'&&n.textContent===value);
 const byLabel=value=>find(editor.root,n=>n.attrs['aria-label']===value);
 const snapshot=editor.snapshot();
 byText('原始格式').fire('click');
 assert.equal(editor.snapshot(),snapshot);
 byLabel('请求参数（原始格式）').value='{ broken';
 byText('逐项编辑').fire('click');
 assert.equal(byText('原始格式').attrs['aria-pressed'],'true');
 assert.equal(byLabel('请求参数（原始格式）').value,'{ broken');
 assert.match(find(editor.root,n=>n.attrs.role==='alert').textContent,/未改动当前草稿/);
 byLabel('请求参数（原始格式）').value=JSON.stringify(initial.include);
 byText('逐项编辑').fire('click');
 assert.equal(byText('逐项编辑').attrs['aria-pressed'],'true');
 assert.deepEqual(editor.read(),initial);
}));


test('cancelling an excluded parameter draft preserves existing chips and restores focus',()=>withUI(()=>{
 const original={include:{enabled:true},exclude:['stop'],headers:{'X-Demo':'local'}};
 const editor=createExtraParametersEditor(original,fakeExtraEditorUI(),{onEdit(){},onHeaderEdit(){}});
 const add=find(editor.root,n=>n.tag==='button'&&n.textContent==='＋ 添加名称');
 const byLabel=label=>find(editor.root,n=>n.attrs['aria-label']===label);
 const input=byLabel('不发送的参数名');
 const cancel=byLabel('取消添加不发送的参数');
 let focused;
 add.focus=()=>{focused=add;};input.focus=()=>{focused=input;};
 assert.equal(cancel.parent.hidden,true);
 for(const draft of ['', 'discard_me']){
  add.fire('click');assert.equal(cancel.parent.hidden,false);assert.equal(focused,input);
  input.value=draft;input.fire('input');
  cancel.fire('click');assert.equal(cancel.parent.hidden,true);assert.equal(input.value,'');assert.equal(focused,add);
  assert.deepEqual(editor.read(),original);
 }
 add.fire('click');input.value='top_k';input.fire('keydown',{key:'Enter'});
 assert.equal(cancel.parent.hidden,true);assert.equal(focused,add);
 assert.deepEqual(editor.read().exclude,['stop','top_k']);
 byLabel('移除不发送的参数 top_k').fire('click');
 assert.deepEqual(editor.read(),original);
}));

test('same-tab settings preview uses the updated saved draft and keep-recent control',()=>withUI(body=>{
 const ctx={chat:[{is_user:false,mes:'较早原文'},{is_user:false,mes:'最近原文'}],getCurrentChatId:()=> 'settings-preview'};
 const memory=commitLeaf(freshMemory(),1,messageFingerprint(ctx.chat[1]),normalizeDelta({summary:'当前独特摘要'}));
 let cfg=defaultSettings(),observed;
 cfg.summary.keepRecent=1;cfg.autoSummary=false;
 const view=mountUI({context:()=>ctx,memory:()=>memory,settings:()=>cfg,saveSettings:next=>{cfg=next;},
   previewHistory:(_ctx,_memory,options)=>{observed=options;return [];},queue:{busy:false}});
 view.open();const dialog=body.children[0].shadow.children[1],btn=s=>find(dialog,x=>x.tag==='button'&&x.textContent===s);
 find(dialog,x=>x.className?.includes('sm-nav-item')&&walk(x).some(y=>y.textContent==='设置')).fire('click');
 const input=find(dialog,x=>x.attrs['aria-label']==='保留正文（AI 楼层）');
 btn('预览发送内容').fire('click');assert.equal(observed.summary.keepRecent,1);
 btn('关闭').fire('click');
 // Exercise the same mounted controls after a successful save.
 input.value='0';btn('保存设置').fire('click');assert.equal(cfg.summary.keepRecent,0);
 btn('预览发送内容').fire('click');assert.equal(observed.summary.keepRecent,0);
 assert.match(find(dialog,x=>x.attrs['aria-label']==='发送预览内容').value,/当前独特摘要/);
}));

test('saving main settings leaves the private API editor draft visibly unsaved',()=>withUI(body=>{
 const ctx={chat:[],getCurrentChatId:()=> 'settings-extra-draft'};
 let cfg=defaultSettings();
 cfg.api={...cfg.api,mode:'custom',url:'https://local.invalid/v1',model:'fixture',include:{stable:1}};
 const view=mountUI({context:()=>ctx,memory:freshMemory,settings:()=>cfg,saveSettings:next=>{cfg=next;},
   queue:{busy:false}});
 view.open();const dialog=body.children[0].shadow.children[1],btn=s=>find(dialog,x=>x.tag==='button'&&x.textContent===s);
 find(dialog,x=>x.className?.includes('sm-nav-item')&&walk(x).some(y=>y.textContent==='设置')).fire('click');
 btn('原始格式').fire('click');
 const draft=find(dialog,x=>x.attrs['aria-label']==='请求参数（原始格式）');
 const mode=find(dialog,x=>x.id==='sm-summary-api-mode');
 const status=find(dialog,x=>x.className==='sm-settings-save-status');
 draft.value='{"stable":2}';draft.fire('input');
 mode.value='main';mode.fire('change');btn('保存设置').fire('click');
 assert.equal(cfg.api.mode,'main');assert.deepEqual(cfg.api.include,{stable:1});
 assert.match(status.textContent,/副 API 附加参数未保存/);
 mode.value='custom';mode.fire('change');
 find(dialog,x=>x.className==='sm-settings').fire('change',{target:mode});
 assert.equal(draft.value,'{"stable":2}');assert.match(status.textContent,/有未保存修改/);
 btn('保存设置').fire('click');
 assert.deepEqual(cfg.api.include,{stable:2});
 assert.equal(status.textContent,'所有修改已保存');
}));

test('switching chat clears the open old preview and does not show its snapshot for another owner',()=>withUI(body=>{
 const ctx={chat:[],getCurrentChatId:()=> '同名',characterId:0};
 const priorKey=chatScopeKey(ctx);
 const view=mountUI({context:()=>ctx,memory:freshMemory,settings:defaultSettings,
   lastInjection:()=>({chatKey:priorKey,text:'前一段测试摘要',at:Date.now()}),queue:{busy:false}});
 view.open();const dialog=body.children[0].shadow.children[1],btn=s=>find(dialog,x=>x.tag==='button'&&x.textContent===s);
 find(dialog,x=>x.className?.includes('sm-nav-item')&&walk(x).some(y=>y.textContent==='设置')).fire('click');
 btn('预览发送内容').fire('click');
 assert.ok(btn('查看上轮发送记录'));
 ctx.characterId=1;view.resetChatView();
 assert.equal(find(dialog,x=>x.className==='sm-record-modal-overlay'),undefined);
 btn('预览发送内容').fire('click');
 assert.equal(btn('查看上轮发送记录'),undefined);
}));

test('scene badges distinguish confirmed location from the last known place on unprocessed dialogue',()=>withUI(body=>{
  const chat=[{is_user:false,mes:'来到老车站',swipe_id:0}];
  const ctx={chat,getCurrentChatId:()=> 'scene-freshness-layout'};
  const memory=commitLeaf(freshMemory(),0,messageFingerprint(chat[0]),normalizeDelta({
    summary:'抵达老车站',location:'老车站',scenes:[{name:'老车站',location:'老车站',description:'站台旁有一盏灯。'}]
  }));
  const view=mountUI({context:()=>ctx,memory:()=>memory,settings:defaultSettings,queue:{busy:false}});
  view.open();
  const dialog=body.children[0].shadow.children[1];
  find(dialog,x=>x.className?.includes('sm-nav-item')&&walk(x).some(y=>y.textContent==='场景')).fire('click');
  assert.ok(find(dialog,x=>x.className?.includes('sm-meta-chip')&&x.textContent==='当前所在'));
  const openScene=()=>{
    const row=find(dialog,x=>x.className==='sm-record');
    if(!row.open){row.open=true;row.fire('toggle');}
    assert.ok(find(row,x=>x.textContent==='站台旁有一盏灯。'));
    assert.equal(find(row,x=>/记录状态|新剧情尚未整理|新剧情还未确认位置|地点来自最新/.test(x.textContent||'')),undefined);
  };
  openScene();
  chat.push({is_user:true,mes:'从车站出发'});
  view.refresh(true);
  openScene();
  assert.ok(find(dialog,x=>x.className?.includes('sm-meta-chip')&&x.textContent==='最近已知地点'));
  assert.equal(find(dialog,x=>x.className?.includes('sm-meta-chip')&&x.textContent==='当前所在'),undefined);
}));

test('archive search finds older entries by alias and description, then resets on chat change',()=>withUI(body=>{
  const chat=[];
  let memory=freshMemory();
  const put=(name,op,description='')=>{
    const floor=chat.length;chat.push({is_user:false,mes:name+op});
    memory=commitLeaf(memory,floor,messageFingerprint(chat[floor]),
      normalizeDelta({summary:name+op,items:[{name,op,description}]}));
  };
  put('远征指南针','add','只有蓝雨季才能转动');
  put('远征指南针','remove');
  for(let i=1;i<=34;i++){put('藏品'+i,'add');put('藏品'+i,'remove');}
  put('旅店钥匙','add','黄铜制作');
  const archived=deriveState(memory,chat).archived.items.find(x=>x.name==='远征指南针');
  memory.entityAliases.items={海雾罗盘:{name:'海雾罗盘',to:'远征指南针',targetId:archived.entity_id}};
  const ctx={chat,chatMetadata:{},getCurrentChatId:()=> 'search-local'};
  const view=mountUI({context:()=>ctx,memory:()=>memory,settings:defaultSettings,queue:{busy:false}});
  view.open();const dialog=body.children[0].shadow.children[1];
  find(dialog,x=>x.className?.includes('sm-nav-item')&&walk(x).some(y=>y.textContent==='物品')).fire('click');
  const names=()=>walk(dialog).filter(x=>x.className==='sm-record-label').map(x=>x.textContent);
  assert.equal(names().length,31);
  assert.ok(!names().includes('远征指南针'));
  find(dialog,x=>x.textContent==='加载更多归档（还有 5 条）').fire('click');
  assert.ok(names().includes('远征指南针'));
  const input=find(dialog,x=>x.attrs['aria-label']==='搜索物品档案');
  for(const keyword of ['海雾罗盘','蓝雨 季','指南针']){
    input.value=keyword;input.fire('input');
    assert.deepEqual(names(),['远征指南针']);
    assert.ok(walk(dialog).some(x=>x.textContent==='找到 1 条 · 含 1 条归档'));
  }
  expandRecord(find(dialog,x=>x.className==='sm-record'));
  assert.ok(find(dialog,x=>x.textContent==='归档于 #1'));
  input.value='not found';input.fire('input');
  assert.deepEqual(names(),[]);assert.ok(find(dialog,x=>x.className?.includes('sm-collection-no-match')));
  find(dialog,x=>x.textContent==='清空').fire('click');
  assert.ok(names().includes('旅店钥匙'));
  input.value='指南针';input.fire('input');
  view.resetChatView();view.refresh(true);
  assert.equal(find(dialog,x=>x.attrs['aria-label']==='搜索物品档案').value,'');
}));

test('first-run trial discloses the API route and queues only the latest pending AI floor',()=>withUI(body=>{
 const ctx={chat:[{is_user:false,mes:'旧回复'},{is_user:true,mes:'下一步'},{is_user:false,mes:'最近回复'}],
   chatMetadata:{},getCurrentChatId:()=> 'first-run-trial'};
 const cfg=defaultSettings();cfg.api.mode='custom';cfg.autoSummary=false;const calls=[];
 const v=mountUI({context:()=>ctx,memory:freshMemory,settings:()=>cfg,
   queue:{busy:false,enqueueMissing:()=>assert.fail('should not batch'),enqueueTrial:i=>calls.push(i)}});
 v.open();
 const dialog=body.children[0].shadow.children[1];
 const trial=find(dialog,x=>x.tag==='button'&&x.textContent==='生成单条摘要');
 assert.ok(trial&&!trial.disabled);
 assert.ok(find(dialog,x=>x.textContent==='首次摘要'));
 const hint=find(dialog,x=>x.className==='sm-first-trial-floor');
 assert.equal(hint.textContent,'回复 #2');
 assert.ok(hint.parent.children.includes('使用独立副 API 为最近待处理的 AI '));
 assert.ok(hint.parent.children.includes(' 生成摘要，不会隐藏原文。'));
 trial.fire('click');
 assert.deepEqual(calls,[2]);
}));

test('settings switch names and help are readable without putting copy inside the clickable control',()=>withUI(body=>{
 const ctx={chat:[],chatMetadata:{},getCurrentChatId:()=>''};
 const view=mountUI({context:()=>ctx,memory:freshMemory,settings:defaultSettings,queue:{busy:false,enqueueMissing(){}}});
 view.open();const dialog=body.children[0].shadow.children[1];
 find(dialog,x=>x.className?.includes('sm-nav-item')&&walk(x).some(y=>y.textContent==='设置')).fire('click');
 const switches=walk(dialog).filter(x=>x.className==='sm-switch-row');
 assert.ok(switches.length>8);
 for(const row of switches){
  const [copy,control]=row.children;
  assert.equal(row.tag,'div');assert.equal(control.tag,'label');
  assert.equal(copy.className,'sm-switch-copy');assert.equal(control.className,'sm-switch');
  const input=control.children[0],title=copy.children[0];
  assert.equal(input.type,'checkbox');assert.equal(input.attrs['aria-label'],title.textContent);
  if(copy.children[1])assert.deepEqual(input.attrs['aria-describedby'].split(' '),copy.children.slice(1).map(x=>x.id));
 }
}));

test('collapsed send preview uses reader-facing labels but keeps model-facing cautions in raw memory',()=>withUI(body=>{
 const ctx={chat:[],chatMetadata:{},getCurrentChatId:()=> 'history-plan-copy'};
 const title='【历史计划（状态待核对，不代表当前待办；请以最新剧情为准）】';
 const text=title+'\n约定在楼下见面。';
 const usage={usedTokens:10,budgetTokens:16000,configuredBudgetTokens:32000,tokenAdjusted:true,
   entities:{details:1,names:2,unsent:3},sections:[{title,selected:1,chars:text.length}]};
 const view=mountUI({context:()=>ctx,memory:freshMemory,settings:defaultSettings,
   queue:{busy:false,enqueueMissing(){}},lastInjection:()=>({chatKey:chatScopeKey(ctx),text,usage})});
 view.open();const dialog=body.children[0].shadow.children[1];
 find(dialog,x=>x.className?.includes('sm-nav-item')&&walk(x).some(y=>y.textContent==='设置')).fire('click');
 find(dialog,x=>x.tag==='button'&&x.textContent==='预览发送内容').fire('click');
 find(dialog,x=>x.tag==='button'&&x.textContent==='查看上轮发送记录').fire('click');
 const metrics=walk(dialog).filter(x=>x.className==='sm-injection-metric');
 assert.deepEqual(metrics.map(m=>m.children.map(x=>x.textContent)),
   [['1','带详情'],['2','仅带名称'],['3','未带入']]);
 const breakdown=find(dialog,x=>x.className==='sm-injection-breakdown-row');
 assert.equal(breakdown.children[0].textContent,'历史计划');
 const notes=walk(find(dialog,x=>x.className==='sm-preview-counter'))
   .filter(x=>x.className==='sm-preview-counter-note');
 assert.deepEqual(notes.map(x=>x.textContent),['· 已为酒馆正文留空间','· 已按预算重新筛选']);
 assert.equal(find(dialog,x=>x.attrs['aria-label']==='发送预览内容').value,text);
}));

test('retry labels distinguish delayed floors and disabled automatic summaries',()=>withUI(()=>{
  const chat=[{is_user:false,mes:'旧楼'},{is_user:false,mes:'近期楼'}];
  const memory=freshMemory(),config=defaultSettings(),state={expanded:'cooldown'};
  config.summary.delayFloors=1;
  for(let i=0;i<chat.length;i++)memory.tasks[i]={status:'cooldown',code:'network_error',
    fingerprint:messageFingerprint(chat[i]),userFingerprint:userFingerprint(chat,i),nextRetryAt:Date.now()+60000};
  const panel=()=>createPendingPanel({memory,chat,config,queue:{},state,chapterCount:0,rerender(){}});
  const times=root=>walk(root).filter(node=>node.textContent.startsWith('计划重试时间：'));
  assert.equal(times(panel()).length,1);
  config.autoSummary=false;
  let root=panel();
  assert.ok(find(root,node=>node.textContent==='可手动重试'));
  assert.equal(times(root).length,0);
  config.enabled=false;
  root=panel();
  assert.ok(find(root,node=>node.textContent==='启用后可重试'));
  assert.ok(find(root,node=>node.tag==='button'&&node.textContent==='重试').disabled);
}));

test('preview length failure never claims memory was not sent on a real turn',()=>withUI(async body=>{
  const ctx={chat:[],getCurrentChatId:()=> 'length-failure'};
  const view=mountUI({context:()=>ctx,memory:()=>addManual(freshMemory(),'summaries','旧剧情'),
    settings:defaultSettings,hostBudget:()=>Promise.reject(Error('not available')),queue:{}});
  view.open();const dialog=body.children[0].shadow.children[1];
  find(dialog,x=>x.className?.includes('sm-nav-item')&&walk(x).some(y=>y.textContent==='设置')).fire('click');
  find(dialog,x=>x.tag==='button'&&x.textContent==='预览发送内容').fire('click');
  await new Promise(resolve=>setImmediate(resolve));
  const modal=find(dialog,x=>x.className==='sm-record-modal sm-preview-modal sm-injection-modal');
  assert.match(find(modal,x=>x.className==='sm-preview-counter').textContent,/暂无法预览发送内容/);
  assert.equal(find(modal,x=>x.tag==='textarea').value,'暂无法预览发送内容。');
  assert.doesNotMatch(walk(modal).map(x=>x.textContent).join(' '),/没有发送|上轮未发送/);
}));

test('archive views show full expanded status and actual plan source without rewriting old records',()=>withUI(body=>{
  const chat=[{is_user:false,mes:'青签收进铁柜，边缘轻微磨损。雨打在石阶上。叶禾怀疑有人换过账。',swipe_id:0},
    {is_user:false,mes:'叶禾对陆巡说：今晚的碰面取消，没有另约。',swipe_id:0}];
  const status='边缘轻微磨损，试读刻字时仍有一小段不清楚。';
  let memory=commitLeaf(freshMemory(),0,messageFingerprint(chat[0]),normalizeDelta({summary:'登记线索',
    items:[{op:'add',name:'青签',status,location:'铁柜',evidence:'青签收进铁柜，边缘轻微磨损。'}],
    scenes:[{op:'add',name:'山门',evidence:'雨打在石阶上。'},
      {op:'add',name:'旧门房',evidence:'原文里没有这句话。'},
      {op:'add',name:'石阶',description:'雨水积在石阶上。',evidence:'雨打在石阶上。'}],
    characters:[{op:'add',name:'叶禾',evidence:'叶禾怀疑有人换过账。',knowledge:[
      {fact:'有人换过账。',stance:'suspects',provenance:'unknown',evidence:'叶禾怀疑有人换过账。'},
      {fact:'有人换过账!',stance:'suspects',provenance:'unknown',evidence:'叶禾怀疑有人换过账。'},
      {fact:'听门房说账册被换了',stance:'knows',provenance:'secondhand',evidence:'叶禾怀疑有人换过账。'}]}],
    plans:[{op:'add',name:'晚上碰面',description:'去复核账册。',evidence:'叶禾怀疑有人换过账。'}]}));
  memory=commitLeaf(memory,1,messageFingerprint(chat[1]),normalizeDelta({summary:'改变约定',
    plans:[{op:'update',name:'晚上碰面',status:'已取消',evidence:'今晚的碰面取消，没有另约。'}]}));
  const before=JSON.stringify(memory);
  const view=mountUI({context:()=>({chat,getCurrentChatId:()=> 'archive-polish'}),memory:()=>memory,settings:defaultSettings,
    queue:{busy:false,enqueueMissing(){}}});
  view.open();const dialog=body.children[0].shadow.children[1];
  const nav=name=>find(dialog,x=>x.className?.includes('sm-nav-item')&&walk(x).some(y=>y.textContent===name)).fire('click');
  nav('物品');assert.equal(find(dialog,x=>x.className==='sm-entity-fact-value')?.textContent,status);
  nav('场景');assert.equal(find(dialog,x=>x.textContent==='暂无详情'),undefined);
  const sceneCard=name=>find(dialog,x=>x.tag==='details'&&walk(x).some(y=>y.className==='sm-record-label'&&y.textContent===name));
  assert.equal(find(sceneCard('山门'),x=>x.className==='sm-plan-quote').textContent,'雨打在石阶上。');
  assert.ok(find(sceneCard('山门'),x=>x.textContent==='剧情原文 · #0'));
  assert.equal(find(sceneCard('旧门房'),x=>x.className==='sm-plan-quote'),undefined);
  assert.equal(find(sceneCard('石阶'),x=>x.className==='sm-plan-quote'),undefined);
  assert.equal(find(sceneCard('石阶'),x=>x.className==='sm-record-text').textContent,'雨水积在石阶上。');
  nav('角色');assert.deepEqual(walk(dialog).filter(x=>x.className==='sm-knowledge-badge').map(x=>x.textContent),['怀疑','知道']);
  assert.equal(find(dialog,x=>x.className==='sm-knowledge-origin').textContent,'转述');
  nav('计划');assert.equal(find(dialog,x=>x.className==='sm-plan-quote').textContent,'今晚的碰面取消，没有另约。');
  assert.equal(find(dialog,x=>x.className==='sm-plan-earlier').textContent,'早期记录');
  assert.equal(find(dialog,x=>x.textContent==='已取消'),undefined);
  assert.equal(JSON.stringify(memory),before);
}));

test('archive share updates its token hint and previews the draft without saving until asked',()=>withUI(async body=>{
  let cfg=defaultSettings(),draft,saves=0;
  const ctx={chat:[],getCurrentChatId:()=> 'archive-share-settings',getTokenCountAsync:async text=>Math.ceil(text.length/3)};
  const view=mountUI({context:()=>ctx,memory:freshMemory,settings:()=>cfg,
    previewHistory:(_ctx,_memory,options)=>{draft=options;return [];},
    saveSettings:options=>{cfg=options;saves++;},queue:{busy:false}});
  view.open();const dialog=body.children[0].shadow.children[1];
  const button=name=>find(dialog,x=>x.tag==='button'&&x.textContent===name);
  const input=name=>find(dialog,x=>x.tag==='input'&&x.attrs['aria-label']===name);
  find(dialog,x=>x.className?.includes('sm-nav-item')&&walk(x).some(y=>y.textContent==='设置')).fire('click');
  const share=input('档案预算占比（%）'),total=input('记忆长度上限（约 Tokens）');
  const help=share.parent.children[2];
  assert.equal(share.value,'15');assert.match(help.textContent,/2,400 Tokens/);
  total.value='12000';total.fire('input');
  assert.match(help.textContent,/1,800 Tokens/);
  share.value='20';share.fire('input');
  assert.match(help.textContent,/2,400 Tokens/);
  button('预览发送内容').fire('click');
  assert.equal(draft.injection.archiveShare,20);
  assert.equal(draft.injection.budget,12000);
  assert.equal(cfg.injection.archiveShare,15);
  await new Promise(resolve=>setTimeout(resolve,5));
  assert.ok(walk(dialog).some(x=>x.textContent.includes('档案优先额度：约 2,400 Tokens')));
  button('关闭').fire('click');
  share.value='100.5';share.fire('input');
  button('保存设置').fire('click');button('预览发送内容').fire('click');
  assert.equal(saves,0);assert.equal(share.attrs['aria-invalid'],'true');
  assert.equal(find(dialog,x=>x.className==='sm-record-modal-overlay'),undefined);
  for(const name of ['物品状态','场景地点','人物档案','计划与伏笔']){
    const flag=input(name);
    flag.checked=false;flag.fire('change');
  }
  assert.equal(share.disabled,true);assert.match(help.textContent,/开启任一档案/);
  button('保存设置').fire('click');
  assert.equal(saves,1);assert.equal(cfg.injection.archiveShare,15);
  assert.equal(share.value,'15');assert.equal(cfg.injection.budget,12000);
  const flag=input('物品状态');flag.checked=true;flag.fire('change');
  assert.equal(share.disabled,false);
  share.value='0';share.fire('input');
  assert.match(help.textContent,/不额外预留/);
  button('保存设置').fire('click');
  assert.equal(cfg.injection.archiveShare,0);
}));
