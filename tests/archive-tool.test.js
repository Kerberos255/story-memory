import test from 'node:test';
import assert from 'node:assert/strict';
import {ARCHIVE_TOOL as tool,createArchiveTool,lookupArchive} from '../archive-tool.js';
import {META_KEY,commitLeaf,defaultSettings,floorUserMessages,freshMemory,memorySettings,messageFingerprint,normalizeDelta,pendingFloors,userFingerprint} from '../core.js';

const cfg=defaultSettings();
function fixture(){
  const chat=[{is_user:true,mes:'交给谁？'},{mes:'铜钥匙交给阿甲。'},{mes:'阿甲转交给阿乙。'}];
  let memory=freshMemory();
  for(const [i,owner] of [[1,'阿甲'],[2,'阿乙']])
    memory=commitLeaf(memory,i,messageFingerprint(chat[i]),normalizeDelta({summary:chat[i].mes,items:[{op:i===1?'add':'update',name:'铜钥匙',owner,evidence:chat[i].mes}]},chat[i].mes),userFingerprint(chat,i));
  return {chat,memory};
}
test('lookup shows verified current-branch facts and withholds a rerolled result',()=>{
  const {chat,memory}=fixture(),q={name:' 铜钥匙 ',kind:'items'};
  assert.deepEqual(lookupArchive(memory,chat,cfg,q).结果.最近确认持有者,{值:'阿乙',来源楼层:2,待核对:false});
  chat[2]={mes:'她并未转交，离开了。',swipe_id:1};
  assert.deepEqual(lookupArchive(memory,chat,cfg,q).结果.最近确认持有者,{值:'阿甲',来源楼层:1,待核对:true});
  assert.match(lookupArchive(memory,chat,{injection:{inventory:false}},q).结果,/未在/);
  assert.match(lookupArchive(memory,chat,cfg,{name:'铜钥匙',kind:'constructor'}).结果,/请输入/);
  assert.equal(memorySettings({}).retrieval.modelLookup,false);
});
test('only current host chain gets new tool results; source metadata and other tools stay intact',()=>{
  const {chat,memory}=fixture(),settings=defaultSettings();let definition;
  const context={chatMetadata:{[META_KEY]:memory},chat,getCurrentChatId:()=> 'a',isToolCallingSupported:()=>true,eventTypes:{TOOL_CALLS_PERFORMED:'x'},registerFunctionTool:def=>definition=def};
  const controller=createArchiveTool(()=>context,()=>settings,()=>false);
  controller.register(context);controller.begin('normal');
  assert.equal(definition.shouldRegister(),false);
  settings.retrieval.modelLookup=true;controller.begin('normal');
  assert.equal(definition.shouldRegister(),true);
  assert.equal(JSON.parse(definition.action({name:'铜钥匙'})).结果.最近确认持有者.值,'阿乙');
  assert.equal(definition.shouldRegister(),false);
  const inv=[{name:tool},{name:'another'}],old={is_system:true,extra:{tool_invocations:[{name:tool}]}};
  const prompt=[old,{is_system:true,extra:{tool_invocations:inv}}];
  controller.performed(inv);controller.filterPrompt(prompt,'normal');
  assert.equal(prompt.length,1);assert.equal(prompt[0].extra.tool_invocations.length,2);
  controller.begin('swipe');controller.filterPrompt(prompt,'swipe');
  assert.deepEqual(prompt[0].extra.tool_invocations,[{name:'another'}]);
  assert.equal(inv.length,2);assert.equal(old.extra.tool_invocations.length,1);
  context.chatMetadata={};assert.match(definition.action({name:'铜钥匙'}),/无法查档/);
});
test('chat lookup receipts do not become floors or sever the paired user prompt',()=>{
  const user={is_user:true,mes:'钥匙呢？'},receipt={is_system:true,mes:'工具回执',extra:{tool_invocations:[{name:tool}]}},reply={mes:'在她包里。'};
  const chat=[user,receipt,reply];
  assert.deepEqual(floorUserMessages(chat,2),[user]);
  assert.deepEqual(pendingFloors(freshMemory(),chat),[2]);
  assert.equal(userFingerprint(chat,2),userFingerprint([user,reply],1));
});
