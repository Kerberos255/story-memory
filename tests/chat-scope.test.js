import test from 'node:test';
import assert from 'node:assert/strict';
import {chatScopeKey} from '../chat-scope.js';

test('chat identity distinguishes owners and preserves numeric zero',()=>{
  const filename=()=> '相同文件名';
  const a={getCurrentChatId:filename,characterId:0};
  const b={getCurrentChatId:filename,characterId:1};
  assert.notEqual(chatScopeKey(a),chatScopeKey(b));
  assert.notEqual(chatScopeKey(a),chatScopeKey({getCurrentChatId:filename}));
  assert.notEqual(chatScopeKey(a),chatScopeKey({...b,groupId:'0'}));
  assert.equal(chatScopeKey({...a,groupId:'5'}),chatScopeKey({...b,groupId:'5'}));
  assert.notEqual(chatScopeKey({...a,groupId:'5'}),chatScopeKey({...a,groupId:'6'}));
  assert.equal(chatScopeKey({...a,getCurrentChatId:()=>''}),'');
});

test('known character avatar keeps the key stable across roster reordering',()=>{
  const getCurrentChatId=()=> 'chapter | 1';
  assert.equal(chatScopeKey({getCurrentChatId,characterId:0,characters:[{avatar:'same.png'}]}),
    chatScopeKey({getCurrentChatId,characterId:1,characters:[{avatar:'other.png'},{avatar:'same.png'}]}));
  assert.notEqual(chatScopeKey({getCurrentChatId,characterId:0,characters:[{avatar:'other.png'}]}),
    chatScopeKey({getCurrentChatId,characterId:0,characters:[{avatar:'same.png'}]}));
});
