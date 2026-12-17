import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {defaultSettings,freshMemory,peekMemory,readMemory,writeMemory,normalizeDelta,commitLeaf,deriveState,pendingFloors,injectionText,messageFingerprint,addManual,editManual,staleHiddenIndices,userFingerprint,rebaseDeletedMessages,correctEntity,clearEntityCorrection} from '../core.js';
const makeChat=()=>[
 {is_user:true,is_system:false,mes:'我找到一只旧怀表。'},
 {is_user:false,is_system:false,mes:'角色拾起怀表并走进图书馆。',swipe_id:0},
 {is_user:true,is_system:false,mes:'把怀表交给同伴。'},
 {is_user:false,is_system:false,mes:'同伴收下怀表，答应明日归还。',swipe_id:0}
];
const event=(summary,items=[])=>normalizeDelta({summary,items});
test('read-only metadata access avoids full clones while editable snapshots stay isolated',()=>{
 const ctx={chatMetadata:{}};
 const memory=freshMemory();memory.leaves[2]={summary:'原来的剧情'};
 ctx.chatMetadata.story_memory_v1=memory;
 assert.equal(peekMemory(ctx),memory);
 const editable=readMemory(ctx);
 assert.notEqual(editable,memory);
 editable.leaves[2].summary='测试修改';
 assert.equal(memory.leaves[2].summary,'原来的剧情');
});
test('fresh installs enable summaries and hiding while retaining recent protection',()=>{
 const cfg=defaultSettings();
 assert.equal(cfg.summary.autoHide,true);
 assert.equal(cfg.autoSummary,true);
 assert.equal(cfg.summary.keepRecent,3);
});
test('NPC knowledge is an evidence-backed update on the existing character identity',()=>{
 const source='守门人听到了密令：青松。';
 const chat=[{is_user:false,mes:source,swipe_id:0},{is_user:false,mes:'守门人得知密令已失效。',swipe_id:0}];
 let mem=commitLeaf(freshMemory(),0,messageFingerprint(chat[0]),normalizeDelta({
   summary:'守门人得知密令',characters:[{op:'add',name:'守门人',knowledge:[
     {fact:'密令是青松',stance:'knows',evidence:'守门人听到了密令：青松。'},
     {fact:'不知道的秘密',stance:'knows',evidence:'本轮没有的句子'}
   ]}]
 },source));
 let state=deriveState(mem,chat);
 assert.equal(state.characters.length,1);
 assert.deepEqual(state.characters[0].knowledge.map(x=>x.fact),['密令是青松']);
 const charId=state.characters[0].entity_id;
 mem=commitLeaf(mem,1,messageFingerprint(chat[1]),normalizeDelta({
   summary:'密令失效',characters:[{op:'update',entity_id:charId,name:'老门卫',knowledge:[
     {fact:'密令是青松',stance:'knows',evidence:'守门人得知密令已失效。',op:'remove'}
   ]}]
 },chat[1].mes));
 state=deriveState(mem,chat);
 assert.equal(state.characters.length,1,'same character identity');
 assert.equal(state.characters[0].entity_id,charId);
 assert.deepEqual(state.characters[0].knowledge,[],'explicit removal revokes only this knowledge');
 assert.deepEqual(normalizeDelta({summary:'状态',items:[{name:'钥匙',evidence:'伪造证据'}]},source).delta.items,[]);
});
test('injection skips over-budget full entries instead of slicing memory or JSON',()=>{
 const cfg=defaultSettings();cfg.injection.budget=400;cfg.summary.keepRecent=0;
 cfg.vector.enabled=true;
 const chat=[{is_user:false,mes:'剧情',swipe_id:0}];
 let memory=freshMemory();
 memory.manual.summaries.push({id:'manual:large',text:'极长笔记开始'+ '甲'.repeat(1600)});
 memory=commitLeaf(memory,0,messageFingerprint(chat[0]),normalizeDelta({summary:'完整短摘要',characters:[
   {op:'add',name:'甲',description:'角色描述'.repeat(45)},
   {op:'add',name:'乙',status:'在场'}
 ]}));
 const output=injectionText(memory,chat,cfg,[{text:'不可截断的长召回'.repeat(150)}]);
 assert.ok(output.includes('完整短摘要'));
 assert.ok(!output.includes('极长笔记开始'));
 assert.ok(!output.includes('不可截断的长召回'));
 assert.ok(output.length<=1200,'approximate budget is respected');
 for(const line of output.split('\n').filter(x=>x.startsWith('{')))assert.doesNotThrow(()=>JSON.parse(line));
});
test('invalid model JSON cannot mutate memory',()=>{
 const memory=freshMemory();
 assert.throws(()=>normalizeDelta({items:[]}),/summary/);
 assert.throws(()=>normalizeDelta({summary:'hi',items:{}}),/数组/);
 assert.deepEqual(memory,freshMemory());
});
test('structured changes apply once; stale swipes vanish',()=>{
 const chat=makeChat();
 let m=commitLeaf(freshMemory(),1,messageFingerprint(chat[1]),event('拾起怀表',[{op:'add',name:'怀表',quantity:1}]));
 m=commitLeaf(m,3,messageFingerprint(chat[3]),event('交给同伴',[{op:'update',name:'怀表',owner:'同伴',quantity:1}]));
 assert.equal(deriveState(m,chat).items.length,1);
 assert.equal(deriveState(m,chat).items[0].owner,'同伴');
 assert.deepEqual(pendingFloors(m,chat),[]);
 chat[3].swipe_id=1;chat[3].mes='同伴拒绝收下怀表。';
 assert.deepEqual(pendingFloors(m,chat),[3]);
 assert.equal(deriveState(m,chat).items[0].owner,undefined);
});
test('manual text is chat scoped and editable',()=>{
 const chat=makeChat(),cfg=defaultSettings();cfg.summary.keepRecent=0;
 let m=addManual(freshMemory(),'summaries','前情概要');
 const id=m.manual.summaries[0].id;
 m=editManual(m,'summaries',id,'前情概要（更正）');
 assert.match(injectionText(m,chat,cfg),/更正/);
 assert.throws(()=>editManual(m,'items','missing','x'),/不存在/);
});
test('completed chapter replaces duplicate leaf in injection',()=>{
 const chat=makeChat(),cfg=defaultSettings();cfg.summary.keepRecent=0;
 let m=commitLeaf(freshMemory(),1,messageFingerprint(chat[1]),event('古老时钟响起'));
 m.chapters.push({id:'chapter:1',children:['floor:1'],summary:'章节里记录古老时钟'});
 const rendered=injectionText(m,chat,cfg);
 assert.match(rendered,/章节里记录/);
 assert.equal((rendered.match(/古老时钟/g)||[]).length,1);
});
test('memory is saved only inside chat metadata',()=>{
 let saves=0;const ctx={chatMetadata:{},saveMetadataDebounced(){saves++;}};
 const memory=addManual(freshMemory(),'items','银色钥匙');
 writeMemory(ctx,memory);
 assert.equal(saves,1);
 assert.equal(readMemory(ctx).manual.items[0].text,'银色钥匙');
});
test('manual record deletion works without affecting other records',async()=>{
 const {removeManual}=await import('../core.js');
 let mem=addManual(freshMemory(),'items','银色钥匙');
 mem=addManual(mem,'items','青铜戒指');
 const id=mem.manual.items[0].id;
 const next=removeManual(mem,'items',id);
 assert.equal(next.manual.items.length,1);
 assert.equal(next.manual.items[0].text,'青铜戒指');
 assert.equal(mem.manual.items.length,2);
});

test('multi-level compression preserves leaf sources and continues through L3+',async()=>{
 const {nextCompression,commitCompression,validChapters,compressionRoots,recentAiStart}=await import('../core.js');
 const cfg=defaultSettings();
 cfg.summary.leafBatchThreshold=2;cfg.summary.leafKeepRecent=1;
 cfg.summary.resummaryThreshold=2;cfg.summary.higherResummaryThreshold=2;
 const chat=[],created=[];
 let m=freshMemory();
 for(let i=0;i<20;i++){
   chat.push({is_user:true,mes:'输入 '+i},{is_user:false,mes:'剧情 '+i,swipe_id:0});
   m=commitLeaf(m,2*i+1,messageFingerprint(chat[2*i+1]),event('第'+i+'条剧情'));
 }
 let count=0;
 while(count++<45){
   const plan=nextCompression(m,chat,cfg);
   if(!plan)break;
   created.push(plan.level);
   m=commitCompression(m,chat,plan,'总结 L'+plan.level+' '+count);
 }
 assert.ok(created.includes(1),'L1 never created');
 assert.ok(created.includes(2),'L2 never created');
 assert.ok(created.includes(3),'L3 never created');
 assert.equal(Object.keys(m.leaves).length,20,'lossless leaf storage');
 assert.equal(validChapters(m,chat).length,m.chapters.length);
 assert.ok(compressionRoots(m,chat,0).length>=1);
 assert.equal(recentAiStart(chat,3),chat.length-5);
 assert.equal(recentAiStart(chat,0),chat.length);
 assert.ok(m.chapters.every(c=>c.children.length>=2));
});
test('compression continues through L10 and L11 without a hard-coded maximum',async()=>{
 const {nextCompression,commitCompression,validChapters}=await import('../core.js');
 const chat=Array.from({length:4},(_,i)=>({is_user:false,mes:'剧情'+i,swipe_id:0}));
 let memory=freshMemory();
 for(let i=0;i<chat.length;i++)memory.leaves[i]={
   id:'floor:'+i,sourceIndex:i,fingerprint:messageFingerprint(chat[i]),summary:'摘要'+i
 };
 // Small synthetic deep tree: existing chapter validation accepts one-child nodes.
 // Four independent branches at L9 allow two L10 nodes and then an L11 root.
 for(let level=1;level<=9;level++)for(let i=0;i<4;i++)memory.chapters.push({
   id:'synthetic:'+level+':'+i,level,
   children:[level===1?'floor:'+i:'synthetic:'+(level-1)+':'+i],
   summary:'已有 L'+level+' 记忆'+i
 });
 const cfg=defaultSettings();
 cfg.summary.leafBatchThreshold=2;cfg.summary.leafKeepRecent=0;
 cfg.summary.resummaryThreshold=2;cfg.summary.higherResummaryThreshold=2;
 assert.equal(validChapters(memory,chat).length,36);
 for(const expected of [10,10,11]){
   const plan=nextCompression(memory,chat,cfg);
   assert.equal(plan?.level,expected);
   memory=commitCompression(memory,chat,plan,'新生成 L'+expected);
 }
 assert.equal(validChapters(memory,chat).length,39);
 assert.equal(nextCompression(memory,chat,cfg),null);
 assert.equal(Object.keys(memory.leaves).length,4,'all source floors remain available');
});
test('compression rejects changed swipe and supports disabling each threshold',async()=>{
 const {nextCompression,commitCompression}=await import('../core.js');
 const chat=Array.from({length:6},(_,i)=>({is_user:false,mes:'场景'+i,swipe_id:0}));
 let m=freshMemory();
 for(let i=0;i<chat.length;i++)m=commitLeaf(m,i,messageFingerprint(chat[i]),event('剧情'+i));
 const cfg=defaultSettings();cfg.summary.leafBatchThreshold=2;cfg.summary.leafKeepRecent=0;
 const plan=nextCompression(m,chat,cfg);
 assert.equal(plan.level,1);
 chat[0].swipe_id=2;
 assert.throws(()=>commitCompression(m,chat,plan,'不应保存的压缩'),/压缩源已变化/);
 cfg.summary.leafBatchThreshold=0;
 assert.equal(nextCompression(m,chat,cfg),null);
});

test('automatic summary delays the newest three AI replies and counts user messages correctly',async()=>{
 const {automaticFloorIndices,hideReadyIndices,recentAiStart,userFingerprint,normalizeDelta,commitLeaf}=await import('../core.js');
 const chat=[];
 for(let i=0;i<5;i++)chat.push({is_user:true,mes:'用户'+i},
   {is_user:false,mes:'AI'+i,swipe_id:0});
 const cfg=defaultSettings(),mem0={version:1,leaves:{},chapters:[],manual:{summaries:[],items:[],scenes:[],characters:[]},tasks:{},revision:0};
 assert.equal(recentAiStart(chat,3),5);
 assert.deepEqual(automaticFloorIndices(mem0,chat,3),[1,3]);
 assert.deepEqual(automaticFloorIndices(mem0,chat,0),[1,3,5,7,9]);
 let mem=mem0;
 for(let i of [1,3])mem=commitLeaf(mem,i,messageFingerprint(chat[i]),normalizeDelta({summary:'摘要 '+i}),userFingerprint(chat,i));
 cfg.summary.autoHide=true;
 assert.deepEqual(hideReadyIndices(mem,chat,cfg),[0,1,2,3]);
 cfg.summary.autoHide=false;
 assert.deepEqual(hideReadyIndices(mem,chat,cfg),[]);
 cfg.summary.autoHide=true;
 chat[3].swipe_id=1;
 assert.deepEqual(hideReadyIndices(mem,chat,cfg),[0,1]);
});
test('hidden AI messages preserve leaf fingerprints; a manual unhide is respected',async()=>{
 const {hideReadyIndices,userFingerprint,normalizeDelta,commitLeaf,automaticFloorIndices}=await import('../core.js');
 const chat=[];
 for(let i=0;i<5;i++)chat.push({is_user:true,mes:'对话'+i},{is_user:false,mes:'回复'+i,swipe_id:0});
 let m=freshMemory();
 m=commitLeaf(m,1,messageFingerprint(chat[1]),normalizeDelta({summary:'原始有效摘要'}),userFingerprint(chat,1));
 const settings=defaultSettings();settings.summary.autoHide=true;
 const [user,ai]=hideReadyIndices(m,chat,settings);
 assert.deepEqual([user,ai],[0,1]);
 chat[1].extra={story_memory_hidden:true};chat[1].is_system=true;
 chat[0].extra={story_memory_hidden:true};chat[0].is_system=true;
 assert.equal(messageFingerprint(chat[1]),m.leaves[1].fingerprint);
 assert.ok(!automaticFloorIndices(m,chat,3).includes(1));
 assert.equal(injectionText(m,chat,settings).includes('原始有效摘要'),true);
 chat[1].is_system=false; // User performed /unhide
 assert.ok(!hideReadyIndices(m,chat,settings).includes(1),'do not re-hide user-unhidden message');
});

test('edited user text invalidates leaf; oversized source cannot be auto-hidden',async()=>{
 const {leafValid,userFingerprint,hideReadyIndices,staleHiddenIndices}=await import('../core.js');
 const chat=[];
 for(let i=0;i<5;i++)chat.push({is_user:true,mes:'用户 '+i},{is_user:false,mes:'回复 '+i});
 let memory=freshMemory();
 memory=commitLeaf(memory,1,messageFingerprint(chat[1]),normalizeDelta({summary:'旧剧情'}),userFingerprint(chat,1));
 const cfg=defaultSettings();cfg.summary.autoHide=true;
 assert.deepEqual(hideReadyIndices(memory,chat,cfg),[0,1]);
 chat[0].mes='修改过的用户输入';
 assert.equal(leafValid(memory,chat,1),false);
 assert.deepEqual(pendingFloors(memory,chat).includes(1),true);
 assert.deepEqual(hideReadyIndices(memory,chat,cfg),[]);
 chat[0].mes='用户 0';
 chat[0].is_system=true;chat[0].extra={story_memory_hidden:true};
 chat[1].is_system=true;chat[1].extra={story_memory_hidden:true};
 chat[1].mes='新剧情';
 assert.deepEqual(staleHiddenIndices(memory,chat),[0,1]);
 chat[1].mes='回复 0';
 chat[0].is_system=false;chat[1].is_system=false;
 chat[0].mes='超长'.repeat(3100);
 memory=commitLeaf(memory,1,messageFingerprint(chat[1]),normalizeDelta({summary:'截断材料'}),userFingerprint(chat,1));
 assert.deepEqual(hideReadyIndices(memory,chat,cfg),[]);
 chat[0].mes='用户 0';chat[1].mes='超长'.repeat(33000);
 memory=commitLeaf(memory,1,messageFingerprint(chat[1]),normalizeDelta({summary:'截断 AI'}),userFingerprint(chat,1));
 assert.deepEqual(hideReadyIndices(memory,chat,cfg),[]);
});

test('story timestamp canonicalization preserves uncertain times and unifies known date ranges',async()=>{
 const {formatStoryTime}=await import('../core.js');
 assert.equal(formatStoryTime('2026/7/11 星期六 06:22-06:29'),'2026/07/11 · 06:22–06:29');
 assert.equal(formatStoryTime('2026/7/11 06:15-06:22'),'2026/07/11 · 06:15–06:22');
 assert.equal(formatStoryTime('[2026/7/11 | 星期六 | 06:48]'),'2026/07/11 · 06:48');
 assert.equal(formatStoryTime('2026-07-11T06:48'),'2026/07/11 · 06:48');
 assert.equal(formatStoryTime('深夜'),'深夜');
 assert.equal(formatStoryTime('2026/2/30 09:00'),'2026/2/30 09:00');
 assert.equal(normalizeDelta({summary:'过程',time:'2026/7/11 星期六 06:22-06:29'}).time,
   '2026/07/11 · 06:22–06:29');
});
test('generated summary editing preserves structured facts and invalidates higher-level conclusions',async()=>{
 const {editGeneratedLeaf,deleteGeneratedLeaf,resumeGeneratedFloor,leafValid,validChapters}=await import('../core.js');
 const chat=makeChat();
 let mem=commitLeaf(freshMemory(),1,messageFingerprint(chat[1]),
   normalizeDelta({summary:'旧摘要',time:'2026/7/11 06:22-06:29',items:[{op:'add',name:'钥匙',owner:'角色'}]}));
 mem.chapters.push({id:'chapter:1',level:1,children:['floor:1'],summary:'旧章节'});
 const revised=editGeneratedLeaf(mem,chat,1,{summary:'修改过的事实',time:'2026/7/11 星期六 06:22-06:29',location:'小巷'});
 assert.equal(revised.leaves[1].summary,'修改过的事实');
 assert.equal(revised.leaves[1].time,'2026/07/11 · 06:22–06:29');
 assert.equal(revised.leaves[1].delta.items[0].name,'钥匙');
 assert.equal(revised.chapters.length,0);
 assert.equal(mem.chapters.length,1,'source value remains immutable');
 assert.equal(leafValid(revised,chat,1),true);
 const removed=deleteGeneratedLeaf(revised,chat,1);
 assert.equal(removed.leaves[1],undefined);
 assert.equal(deriveState(removed,chat).items.length,0,'deleted extraction should disappear');
 assert.ok(!pendingFloors(removed,chat).includes(1),'explicit delete should suppress regeneration');
 const reenabled=resumeGeneratedFloor(removed,1);
 assert.ok(pendingFloors(reenabled,chat).includes(1),'explicit retry reopens the floor');
 chat[1].mes='剧情文本已修改';
 assert.ok(pendingFloors(removed,chat).includes(1),'changed source can be automatically summarized');
 assert.throws(()=>resumeGeneratedFloor(reenabled,1),/未标记/);
 assert.throws(()=>editGeneratedLeaf(removed,chat,1,{summary:'非法'}),/变化/);
});
test('manually edited or deleted chapter invalidates ancestors without removing original floors',async()=>{
 const {editGeneratedChapter,deleteGeneratedChapter,nextCompression,commitCompression}=await import('../core.js');
 const chat=Array.from({length:4},(_,i)=>({is_user:false,mes:'事件'+i}));
 let mem=freshMemory();
 for(let i=0;i<4;i++)mem=commitLeaf(mem,i,messageFingerprint(chat[i]),normalizeDelta({summary:'事件摘要 '+i}));
 const cfg=defaultSettings();cfg.summary.leafBatchThreshold=2;cfg.summary.leafKeepRecent=0;cfg.summary.resummaryThreshold=2;
 let plan=nextCompression(mem,chat,cfg);
 mem=commitCompression(mem,chat,plan,'第一阶段');
 const first=mem.chapters[0].id;
 plan=nextCompression(mem,chat,cfg);mem=commitCompression(mem,chat,plan,'第二阶段');
 const second=mem.chapters[1].id;
 plan=nextCompression(mem,chat,cfg);
 mem=commitCompression(mem,chat,plan,'阶段总览');
 assert.equal(mem.chapters.length,3);
 const edited=editGeneratedChapter(mem,chat,first,'第一阶段修正');
 assert.equal(edited.chapters.length,2,'parent conclusion must be dropped');
 assert.ok(edited.chapters.some(c=>c.id===second));
 assert.equal(edited.chapters.find(c=>c.id===first).summary,'第一阶段修正');
 const deleted=deleteGeneratedChapter(edited,chat,first);
 assert.equal(Object.keys(deleted.leaves).length,4);
 assert.equal(deleted.chapters.length,1);
 assert.ok(deleted.skippedPlans.some(s=>s.includes('floor:0')&&s.includes('floor:1')));
 assert.equal(mem.chapters.length,3,'prior state not mutated');
});

test('existing entity IDs reconcile differently named items without changing canonical name',async()=>{
 const {mergeEntities,unmergeEntity}=await import('../core.js');
 const chat=[{is_user:false,mes:'拾起银钥匙'},{is_user:false,mes:'守卫交出那把钥匙'}];
 let mem=commitLeaf(freshMemory(),0,messageFingerprint(chat[0]),normalizeDelta({
   summary:'发现钥匙',items:[{op:'add',name:'银钥匙',owner:'守卫',quantity:1}]
 }));
 const entityId=deriveState(mem,chat).items[0].entity_id;
 assert.match(entityId,/^items:0:[a-f0-9]{8}$/);
 mem=commitLeaf(mem,1,messageFingerprint(chat[1]),normalizeDelta({
   summary:'钥匙转交',items:[{op:'update',entity_id:entityId,name:'守卫的钥匙',owner:'旅人',quantity:1}]
 }));
 const [item]=deriveState(mem,chat).items;
 assert.equal(deriveState(mem,chat).items.length,1);
 assert.equal(item.name,'银钥匙');
 assert.equal(item.owner,'旅人');
 assert.deepEqual(item.aliases,['守卫的钥匙']);
 const original=structuredClone(mem);
 const rederived=deriveState(mem,chat);
 assert.deepEqual(rederived.items,deriveState(mem,chat).items);
 assert.deepEqual(mem,original,'deriving state must not rewrite chat memory');
});
test('scenes and characters use stable IDs; same-named types remain distinct',()=>{
 const chat=[{is_user:false,mes:'地点与人物出现'},{is_user:false,mes:'称呼改变'}];
 let mem=commitLeaf(freshMemory(),0,messageFingerprint(chat[0]),normalizeDelta({
   summary:'出现',
   scenes:[{op:'add',name:'东侧走廊',location:'旧宅'}],
   characters:[{op:'add',name:'守门人',status:'在场'}],
   items:[{op:'add',name:'守门人',description:'写有此名字的徽章'}]
 }));
 const state=deriveState(mem,chat);
 mem=commitLeaf(mem,1,messageFingerprint(chat[1]),normalizeDelta({
   summary:'更多信息',
   scenes:[{op:'update',entity_id:state.scenes[0].entity_id,name:'东廊',description:'灯光变暗'}],
   characters:[{op:'update',entity_id:state.characters[0].entity_id,name:'老门卫',status:'离开'}],
 }));
 const now=deriveState(mem,chat);
 assert.equal(now.scenes.length,1);
 assert.equal(now.scenes[0].name,'东侧走廊');
 assert.equal(now.scenes[0].description,'灯光变暗');
 assert.equal(now.characters.length,1);
 assert.equal(now.characters[0].name,'守门人');
 assert.equal(now.characters[0].status,'离开');
 assert.equal(now.items.length,1,'a name shared with a character must not collide');
});
test('different named objects are not fuzzy-merged; unknown IDs cannot force identity',()=>{
 const chat=[{is_user:false,mes:'两把钥匙'},{is_user:false,mes:'另外一把'}];
 let mem=commitLeaf(freshMemory(),0,messageFingerprint(chat[0]),normalizeDelta({summary:'两把钥匙',
   items:[{op:'add',name:'银钥匙',quantity:1},{op:'add',name:'铜钥匙',quantity:1}]}));
 const fake='items:999:deadbeef';
 mem=commitLeaf(mem,1,messageFingerprint(chat[1]),normalizeDelta({summary:'新的描述',
   items:[{op:'update',name:'钥匙扣上的钥匙',entity_id:fake,owner:'旅人'}]}));
 assert.equal(deriveState(mem,chat).items.length,3);
 assert.equal(normalizeDelta({summary:'a',items:[{name:'a',entity_id:'characters:bad'}]}).delta.items[0].entity_id,undefined);
});
test('manual alias merge works for existing records and can be reverted independently per kind',async()=>{
 const {mergeEntities,unmergeEntity}=await import('../core.js');
 const chat=[{is_user:false,mes:'道具出现'},{is_user:false,mes:'同一件道具的新称呼'}];
 let mem=commitLeaf(freshMemory(),0,messageFingerprint(chat[0]),normalizeDelta({summary:'拾起物品',
   items:[{op:'add',name:'银色钥匙',owner:'旅人',quantity:1}],
   scenes:[{op:'add',name:'银色钥匙',description:'房间代号'}]}));
 mem=commitLeaf(mem,1,messageFingerprint(chat[1]),normalizeDelta({summary:'物品位置变化',
   items:[{op:'update',name:'旅人的钥匙',location:'背包',quantity:1}],
   scenes:[{op:'add',name:'旅人的钥匙',description:'另一房间代号'}]}));
 const before=deriveState(mem,chat);
 assert.equal(before.items.length,2);
 assert.equal(before.scenes.length,2);
 const merged=mergeEntities(mem,chat,'items',before.items[1].entity_id,before.items[0].entity_id);
 assert.equal(deriveState(merged,chat).items.length,1);
 assert.equal(deriveState(merged,chat).items[0].name,'银色钥匙');
 assert.equal(deriveState(merged,chat).items[0].location,'背包');
 assert.equal(deriveState(merged,chat).scenes.length,2);
 assert.equal(Object.keys(mem.entityAliases).length,0);
 const undone=unmergeEntity(merged,'items','旅人的钥匙');
 assert.equal(deriveState(undone,chat).items.length,2);
 assert.throws(()=>mergeEntities(mem,chat,'items',before.items[0].entity_id,before.items[0].entity_id),/不同/);
});
test('remove by known entity ID updates tracked identity rather than creating another item',()=>{
 const chat=[{is_user:false,mes:'添加物品'},{is_user:false,mes:'物品遗失'}];
 let mem=commitLeaf(freshMemory(),0,messageFingerprint(chat[0]),normalizeDelta({
   summary:'获得',items:[{op:'add',name:'旧钥匙'}]}));
 const id=deriveState(mem,chat).items[0].entity_id;
 mem=commitLeaf(mem,1,messageFingerprint(chat[1]),normalizeDelta({
   summary:'遗失',items:[{op:'remove',name:'随身钥匙',entity_id:id}]}));
 assert.equal(deriveState(mem,chat).items.length,0);
});

test('canonical entity reference preserves item identity across descriptions and owners',async()=>{
 const {mergeEntities,unmergeEntity}=await import('../core.js');
 const chat=Array.from({length:3},(_,i)=>({is_user:false,mes:'剧情'+i}));
 let memory=freshMemory();
 const first=normalizeDelta({summary:'物品首次出现',items:[{op:'add',name:'纯棉内裤',owner:'星',quantity:1}]});
 memory=commitLeaf(memory,0,messageFingerprint(chat[0]),first);
 const known=deriveState(memory,chat).items[0];
 assert.match(known.entity_id,/^items:0:[a-f0-9]{8}$/);
 memory=commitLeaf(memory,1,messageFingerprint(chat[1]),normalizeDelta({summary:'后续发展',items:[
  {op:'update',entity_id:known.entity_id,name:'星的内裤',location:'星右脚踝',description:'移动位置'}
 ]}));
 let items=deriveState(memory,chat).items;
 assert.equal(items.length,1);
 assert.equal(items[0].entity_id,known.entity_id);
 assert.equal(items[0].name,'纯棉内裤');
 assert.deepEqual(items[0].aliases,['星的内裤']);
 memory=commitLeaf(memory,2,messageFingerprint(chat[2]),normalizeDelta({summary:'又有一件不同物品',items:[
  {op:'add',name:'另一件内裤',owner:'星',quantity:1}
 ]}));
 items=deriveState(memory,chat).items;
 assert.equal(items.length,2,'similar items may actually be different objects');
 const merged=mergeEntities(memory,chat,'items',items[1].entity_id,items[0].entity_id);
 assert.equal(deriveState(merged,chat).items.length,1,'manual explicit merge reunifies legacy aliases');
 assert.equal(deriveState(memory,chat).items.length,2,'original memory preserved');
 assert.equal(deriveState(unmergeEntity(merged,'items','另一件内裤'),chat).items.length,2);
});
test('scene and character IDs avoid duplicate records without mixing categories',async()=>{
 const chat=Array.from({length:2},(_,i)=>({is_user:false,mes:'故事'+i}));
 let memory=freshMemory();
 memory=commitLeaf(memory,0,messageFingerprint(chat[0]),normalizeDelta({summary:'初始',
  scenes:[{op:'add',name:'街道十字路口'},{op:'add',name:'十字路口旁酒馆'}],
  characters:[{op:'add',name:'林静'},{op:'add',name:'林静的妹妹'}]
 }));
 const current=deriveState(memory,chat);
 memory=commitLeaf(memory,1,messageFingerprint(chat[1]),normalizeDelta({summary:'称呼变化',
  scenes:[{op:'update',entity_id:current.scenes[0].entity_id,name:'路口',status:'雨中'}],
  characters:[{op:'update',entity_id:current.characters[0].entity_id,name:'林老师',status:'平静'}]
 }));
 const result=deriveState(memory,chat);
 assert.equal(result.scenes.length,2);
 assert.equal(result.characters.length,2);
 assert.equal(result.scenes[0].name,'街道十字路口');
 assert.equal(result.characters[0].name,'林静');
 assert.equal(result.characters[1].name,'林静的妹妹');
 assert.equal(result.scenes[0].status,'雨中');
 assert.equal(result.characters[0].status,'平静');
});

test('entity changes nested under delta/entities are validated and retained',()=>{
  const source='守门人把铜钥匙交给主角，主角进入石塔。';
  const a=normalizeDelta({summary:'收到钥匙',delta:{
    items:[{op:'add',name:'铜钥匙',owner:'主角',evidence:'守门人把铜钥匙交给主角'}],
    characters:[{op:'add',name:'守门人',evidence:'守门人把铜钥匙交给主角'}]
  }},source);
  assert.equal(a.delta.items[0].name,'铜钥匙');
  assert.equal(a.delta.characters[0].name,'守门人');
  const b=normalizeDelta({summary:'进入石塔',entities:{
    scenes:[{op:'add',name:'石塔',evidence:'主角进入石塔'}]
  }},source);
  assert.equal(b.delta.scenes[0].name,'石塔');
  assert.throws(()=>normalizeDelta({summary:'坏记录',delta:{items:{name:'铜钥匙'}}}),/items 必须为数组/);
  const c=normalizeDelta({summary:'过滤伪造',delta:{items:[{op:'add',name:'铜钥匙',evidence:'从未发生的赠送'}]}},source);
  assert.deepEqual(c.delta.items,[],'evidence verification also applies to nested entities');
});

test('plan injection can be disabled independently of story summaries and character profiles',()=>{
  const chat=[{is_user:false,mes:'守门人承诺在日落前归还银盒。'}];
  const memory=commitLeaf(freshMemory(),0,messageFingerprint(chat[0]),
    normalizeDelta({summary:'守门人承诺归还银盒',plans:[{
      op:'add',name:'归还银盒',kind:'plan',status:'未完成'
    }],characters:[{op:'add',name:'守门人'}]}));
  const cfg=defaultSettings();cfg.summary.keepRecent=0;
  cfg.injection.summary=false;cfg.injection.characters=false;cfg.injection.plans=true;
  assert.match(injectionText(memory,chat,cfg),/【计划与伏笔】/);
  assert.match(injectionText(memory,chat,cfg),/【剧情摘要】/,
    'old summary=false setting must not disable automatic story summaries');
  cfg.injection.plans=false;cfg.injection.summary=false;
  const text=injectionText(memory,chat,cfg);
  assert.match(text,/【剧情摘要】/);
  assert.doesNotMatch(text,/【计划与伏笔】/);
});
test('manual plans survive old chat metadata without a plans array',()=>{
  const old=freshMemory();delete old.manual.plans;
  const next=addManual(old,'plans','守住密室的秘密');
  assert.ok(next.manual.plans.some(x=>x.text==='守住密室的秘密'));
  assert.deepEqual(old.manual.plans,undefined);
  const state=deriveState(next,[]);
  assert.ok(state.plans.some(x=>x.name==='守住密室的秘密'));
  const cfg=defaultSettings();
  assert.match(injectionText(next,[],cfg),/守住密室的秘密/);
  cfg.injection.plans=false;
  assert.doesNotMatch(injectionText(next,[],cfg),/守住密室的秘密/);
});

test('opening story dates are recovered for display without inventing a year or reading later events',async()=>{
  const {leadingStoryTime}=await import('../core.js');
  assert.equal(leadingStoryTime('三月十二日清晨八点十五分，星在家门前庭院打开家门。'),
    '三月十二日清晨八点十五分');
  assert.equal(leadingStoryTime('三月十二日，星在庭院开始新的一天。'),'三月十二日');
  assert.equal(leadingStoryTime('下午三点半，众人返回营地。'),'下午三点半');
  assert.equal(leadingStoryTime('星在庭院谈到三月十二日的约定。'),'');
  assert.equal(leadingStoryTime('她决定明早见面，下午三点出发。'),'');
  assert.equal(leadingStoryTime(''), '');
});

test('delayed plan updates cannot be injected as newly confirmed active facts',()=>{
  const chat=[
    {is_user:false,mes:'主角决定寻找钥匙。',swipe_id:0},
    {is_user:false,mes:'主角随后又约定救援同伴。',swipe_id:0},
    {is_user:false,mes:'主角成功寻找钥匙，已经完成任务。',swipe_id:0}
  ];
  let mem=freshMemory();
  mem=commitLeaf(mem,0,messageFingerprint(chat[0]),normalizeDelta({
    summary:'主角计划寻找钥匙',plans:[{op:'add',name:'寻找钥匙',kind:'plan',status:'未完成'}]}));
  mem=commitLeaf(mem,1,messageFingerprint(chat[1]),normalizeDelta({
    summary:'约定救援同伴',plans:[{op:'add',name:'救援同伴',kind:'plan',status:'未完成'}]}));
  const cfg=defaultSettings();cfg.summary.keepRecent=0;
  const uncertain=injectionText(mem,chat,cfg);
  assert.match(uncertain,/寻找钥匙/,
    'stale plan stays available as history even when recent dialogue names it');
  assert.ok(uncertain.includes('【历史计划（状态待核对'));
  assert.doesNotMatch(uncertain,/【计划与伏笔】/,
    'no pending plan is presented as a currently confirmed task');
  assert.match(uncertain,/救援同伴/);
  assert.match(uncertain,/记录时状态/);
  assert.doesNotMatch(uncertain,/"status":"未完成"/,
    'unverified plan must not look like a current active status');
  mem=commitLeaf(mem,2,messageFingerprint(chat[2]),normalizeDelta({
    summary:'钥匙任务完成',plans:[{op:'update',name:'寻找钥匙',kind:'plan',status:'已完成'}]}));
  const refreshed=injectionText(mem,chat,cfg);
  assert.doesNotMatch(refreshed,/【历史计划（状态待核对/);
  assert.ok(refreshed.includes('救援同伴'));
  assert.doesNotMatch(refreshed,/"name":"寻找钥匙"/,
    'completed plan is not injected as still pending');
});
test('old plans with no newer unsummarized events remain normal; manual plans remain user controlled',()=>{
  const chat=[{is_user:false,mes:'计划营救森林中的精灵。',swipe_id:0}];
  let mem=commitLeaf(freshMemory(),0,messageFingerprint(chat[0]),normalizeDelta({
    summary:'计划营救精灵',plans:[{op:'add',name:'营救精灵',status:'未完成'}]}));
  mem=addManual(mem,'plans','记得调查藏宝图');
  const value=injectionText(mem,chat,defaultSettings());
  assert.ok(value.includes('【计划与伏笔】'));
  assert.match(value,/营救精灵/);
  assert.match(value,/记得调查藏宝图/);
  assert.doesNotMatch(value,/历史计划（尚未核对/);
});

test('latest user message can complete a plan before the delayed AI summary exists',()=>{
  const chat=[
    {is_user:false,mes:'约定归还蓝宝石戒指。',swipe_id:0},
    {is_user:true,mes:'现在已经完成归还蓝宝石戒指，任务结束。'}
  ];
  const mem=commitLeaf(freshMemory(),0,messageFingerprint(chat[0]),normalizeDelta({
    summary:'约定归还戒指',
    plans:[{op:'add',name:'归还蓝宝石戒指',status:'未完成',kind:'plan'}]
  }));
  const cfg=defaultSettings();cfg.summary.keepRecent=0;
  const output=injectionText(mem,chat,cfg);
  assert.match(output,/"name":"归还蓝宝石戒指"/,
    'history is retained so the model can understand what the user resolved');
  assert.match(output,/【历史计划（状态待核对/);
  assert.doesNotMatch(output,/"status":"未完成"/,
    'latest user message makes the previously recorded pending status uncertain');
  assert.match(output,/【剧情摘要】/);
});

test('unsummarized newer dialogue invalidates plan state without matching its name',()=>{
  const chat=[
    {is_user:false,mes:'计划寻找钥匙，尚未取得。',swipe_id:0},
    {is_user:false,mes:'后来她默默将那枚银色物件交到他的掌心。',swipe_id:0},
    {is_user:false,mes:'两人随即离开了城堡。',swipe_id:0}
  ];
  const memory=commitLeaf(freshMemory(),0,messageFingerprint(chat[0]),normalizeDelta({
    summary:'开始寻找钥匙',
    plans:[{op:'add',name:'寻找钥匙',status:'未完成',kind:'plan'}]
  }));
  const cfg=defaultSettings();cfg.summary.keepRecent=0;
  const injected=injectionText(memory,chat,cfg);
  assert.match(injected,/【历史计划（状态待核对/);
  assert.match(injected,/寻找钥匙/);
  assert.doesNotMatch(injected,/【计划与伏笔】/);
  assert.doesNotMatch(injected,/"status":"未完成"/);
  assert.match(injected,/记录时状态/);
  assert.match(injected,/不能视为当前待办/);
  // A newer completed summary removes the stale pending plan from injection.
  const next=commitLeaf(memory,1,messageFingerprint(chat[1]),normalizeDelta({
    summary:'拿到了钥匙',plans:[{op:'update',name:'寻找钥匙',status:'已完成'}]
  }));
  const stillPending=injectionText(next,chat,cfg);
  assert.doesNotMatch(stillPending,/"name":"寻找钥匙"/,
    'confirmed completion is not reintroduced even if an even newer floor is pending');
});

test('only later unsummarized floors make an individual plan stale',()=>{
  const chat=[
    {is_user:false,mes:'先前探索了草地。',swipe_id:0},
    {is_user:false,mes:'现在计划整理账本。',swipe_id:0}
  ];
  const memory=commitLeaf(freshMemory(),1,messageFingerprint(chat[1]),normalizeDelta({
    summary:'计划整理账本',plans:[{op:'add',name:'整理账本',status:'未完成'}]
  }));
  const cfg=defaultSettings();cfg.summary.keepRecent=0;
  const injected=injectionText(memory,chat,cfg);
  assert.match(injected,/【计划与伏笔】/);
  assert.match(injected,/"name":"整理账本"/);
  assert.doesNotMatch(injected,/【历史计划（状态待核对/);
});

test('manual plans remain intentionally visible while automated ones are stale',()=>{
  const chat=[
    {is_user:false,mes:'计划进入北塔。',swipe_id:0},
    {is_user:false,mes:'然后发生了变化。',swipe_id:0}
  ];
  let memory=commitLeaf(freshMemory(),0,messageFingerprint(chat[0]),normalizeDelta({
    summary:'计划进入北塔',plans:[{op:'add',name:'进入北塔',status:'未完成'}]
  }));
  memory=addManual(memory,'plans','用户手动记下：调查钟楼');
  const cfg=defaultSettings();cfg.summary.keepRecent=0;
  const injected=injectionText(memory,chat,cfg);
  assert.match(injected,/【计划与伏笔】/);
  assert.match(injected,/调查钟楼/);
  assert.match(injected,/【历史计划（状态待核对/);
  assert.match(injected,/进入北塔/);
});


test('plot summaries retain injection priority over verbose entity records',()=>{
  const chat=[{is_user:false,mes:'剧情已确认，主角找到出口。',swipe_id:0}];
  const characters=Array.from({length:35},(_,i)=>({name:'人物'+i,op:'add',description:'长期人物状态。'.repeat(25)}));
  const memory=commitLeaf(freshMemory(),0,messageFingerprint(chat[0]),normalizeDelta({
    summary:'主线关键事实：主角找到出口。',characters
  }));
  const cfg=defaultSettings();cfg.summary.keepRecent=0;cfg.injection.budget=400;
  const output=injectionText(memory,chat,cfg);
  assert.match(output,/主线关键事实：主角找到出口/);
  assert.ok(output.length<=1200,'injection respects the character-based budget');
});

test('orphaned hidden user input is restored after its paired AI floor is deleted',()=>{
  const user={is_user:true,is_system:true,extra:{story_memory_hidden:true},mes:'我想去灯塔。'};
  const ai={is_user:false,is_system:true,extra:{story_memory_hidden:true},mes:'主角向灯塔出发。',swipe_id:0};
  const memory=commitLeaf(freshMemory(),1,messageFingerprint(ai),normalizeDelta({summary:'去了灯塔'}),userFingerprint([user,ai],1));
  assert.deepEqual(staleHiddenIndices(memory,[user,ai]),[]);
  assert.deepEqual(staleHiddenIndices(memory,[user]),[0]);
});


test('cached injection state detects swipe and user-source edits without a metadata revision',()=>{
  const chat=[{is_user:true,mes:'先找到钥匙'},{is_user:false,mes:'主角拿到钥匙',swipe_id:0}];
  const mem=commitLeaf(freshMemory(),1,messageFingerprint(chat[1]),normalizeDelta({
    summary:'获得钥匙',items:[{op:'add',name:'钥匙',evidence:'主角拿到钥匙'}]
  },'主角拿到钥匙'),userFingerprint(chat,1));
  const cfg=defaultSettings();cfg.summary.keepRecent=0;
  assert.match(injectionText(mem,chat,cfg),/钥匙/);
  assert.match(injectionText(mem,chat,cfg),/钥匙/);
  chat[1].swipe_id=1;
  assert.doesNotMatch(injectionText(mem,chat,cfg),/获得钥匙/);
  chat[1].swipe_id=0;
  assert.match(injectionText(mem,chat,cfg),/获得钥匙/);
  chat[0].mes='原本没有钥匙';
  assert.doesNotMatch(injectionText(mem,chat,cfg),/获得钥匙/);
});


test('leaf writes copy touched containers but never mutate the prior memory snapshot',()=>{
  const ctx={chatMetadata:{}};
  const previous=freshMemory();
  const oldLeaf={id:'floor:0',summary:'以前的记忆'};
  previous.leaves[0]=oldLeaf;previous.tasks[1]={status:'failed'};
  previous.skippedFloors[2]={fingerprint:'old'};
  const next=commitLeaf(previous,1,'abc123',{summary:'更新后内容',time:'',location:'',delta:{items:[],scenes:[],characters:[],plans:[]}});
  assert.notEqual(next,previous);
  assert.notEqual(next.leaves,previous.leaves);
  assert.equal(next.leaves[0],oldLeaf,'existing immutable leaves may be structurally shared');
  assert.equal(previous.leaves[1],undefined);
  assert.notEqual(next.tasks,previous.tasks);
  assert.notEqual(next.skippedFloors,previous.skippedFloors);
  writeMemory(ctx,next);
  assert.equal(ctx.chatMetadata.story_memory_v1.leaves[1].summary,'更新后内容');
});


test('entity deltas expose source-bound change history while retired states stay out of RP injection',()=>{
  const chat=[
    {is_user:false,mes:'主角得到银钥匙',swipe_id:0},
    {is_user:false,mes:'主角将银钥匙交给同伴',swipe_id:0},
    {is_user:false,mes:'同伴用完银钥匙，钥匙消失',swipe_id:0}
  ];
  let memory=freshMemory();
  for(const [i,change] of [[0,{op:'add',name:'银钥匙',owner:'主角',evidence:'主角得到银钥匙'}],
    [1,{op:'update',name:'银钥匙',owner:'同伴',evidence:'主角将银钥匙交给同伴'}],
    [2,{op:'remove',name:'银钥匙',evidence:'同伴用完银钥匙，钥匙消失'}]]){
    memory=commitLeaf(memory,i,messageFingerprint(chat[i]),normalizeDelta({summary:'第'+i+'幕',items:[change]},chat[i].mes));
  }
  const state=deriveState(memory,chat);
  assert.equal(state.items.length,0);
  assert.equal(state.archived.items.length,1);
  assert.deepEqual(state.archived.items[0].history.map(x=>x.floor),[0,1,2]);
  assert.equal(state.archived.items[0].retiredAtFloor,2);
  const cfg=defaultSettings();cfg.summary.keepRecent=0;
  assert.doesNotMatch(injectionText(memory,chat,cfg),/"name":"银钥匙"/);
});


test('middle deletion rebinds identical-text AI floors by object identity, not matching hashes',()=>{
  const oldChat=[
    {is_user:false,mes:'重复剧情',swipe_id:0},
    {is_user:false,mes:'重复剧情',swipe_id:0},
    {is_user:false,mes:'之后的剧情',swipe_id:0}
  ];
  let memory=freshMemory();
  for(let i=0;i<oldChat.length;i++)memory=commitLeaf(memory,i,messageFingerprint(oldChat[i]),
    normalizeDelta({summary:'旧楼层摘要 '+i}));
  memory.chapters.push({id:'chapter:survive',level:1,children:['floor:1','floor:2'],summary:'后两楼总结'});
  const updatedChat=oldChat.slice(1);
  const moved=rebaseDeletedMessages(memory,oldChat,updatedChat);
  assert.equal(moved.leaves[0].summary,'旧楼层摘要 1');
  assert.equal(moved.leaves[0].sourceIndex,0);
  assert.equal(moved.leaves[1].summary,'旧楼层摘要 2');
  assert.equal(moved.leaves[2],undefined);
  assert.deepEqual(moved.chapters[0].children,['floor:0','floor:1']);
  assert.equal(memory.leaves[0].summary,'旧楼层摘要 0','prior snapshot stays unchanged');
});

test('deleting a source user turn drops affected leaf and its ancestor without poisoning other floors',()=>{
  const oldChat=[
    {is_user:true,mes:'我会交出钥匙'},
    {is_user:false,mes:'同伴接过钥匙',swipe_id:0},
    {is_user:true,mes:'又进入新房间'},
    {is_user:false,mes:'同伴向前走',swipe_id:0}
  ];
  let memory=freshMemory();
  for(const i of [1,3])memory=commitLeaf(memory,i,messageFingerprint(oldChat[i]),
    normalizeDelta({summary:'第'+i+'楼'}),userFingerprint(oldChat,i));
  memory.chapters.push({id:'chapter:old',level:1,children:['floor:1','floor:3'],summary:'旧记忆'});
  const updatedChat=oldChat.filter((_,i)=>i!==2);
  const moved=rebaseDeletedMessages(memory,oldChat,updatedChat);
  assert.equal(moved.leaves[1].summary,'第1楼');
  assert.equal(moved.leaves[2],undefined,'AI linked to deleted user cannot retain its stale summary');
  assert.equal(moved.chapters.length,0,'ancestor involving removed source must be pruned');
});

test('repeated raw deletions keep surviving explicit links, alias targets and locked correction sources',async()=>{
  const {mergeEntities,unmergeEntity}=await import('../core.js');
  const chat=['引子','序章','获得木钥匙','获得旧钥匙','把木钥匙放到墙边']
    .map(mes=>({is_user:false,mes}));
  const put=(m,i,rows)=>commitLeaf(m,i,messageFingerprint(chat[i]),event(chat[i].mes,rows),userFingerprint(chat,i));
  let memory=put(freshMemory(),2,[{op:'add',name:'木钥匙',location:'手中'}]);
  memory=put(memory,3,[{op:'add',name:'旧钥匙',description:'有划痕'}]);
  const [target,alias]=deriveState(memory,chat).items.map(x=>x.entity_id);
  memory=mergeEntities(memory,chat,'items',alias,target);
  memory=put(memory,4,[{op:'update',name:'木钥匙',entity_id:target,location:'墙边',owner:'旅人'}]);
  memory=correctEntity(memory,chat,'items',target,{location:'窗台'},{location:true});
  const original=structuredClone(memory);
  const once=rebaseDeletedMessages(memory,chat,chat.slice(1));
  const twice=rebaseDeletedMessages(once,chat.slice(1),chat.slice(2));
  for(const [removed,rebound] of [[1,once],[2,twice]]){
    const currentChat=chat.slice(removed);
    const state=deriveState(rebound,currentChat);
    assert.equal(state.ambiguities.items.length,0);
    assert.equal(state.items.length,1);
    const [key]=state.items,id=target.replace(':2:',':'+(2-removed)+':');
    assert.equal(key.entity_id,id);
    assert.equal(key.owner,'旅人','the explicit update still resolves the entity');
    assert.equal(key.location,'窗台');
    assert.deepEqual(key.lockedFields,['location']);
    assert.deepEqual(key.fieldVersions.location.at(-1),{
      value:'墙边',validFromFloor:4-removed,validToFloor:null,evidence:'',evidenceStatus:'missing'});
    assert.equal(rebound.entityAliases.items[alias.replace(':3:',':'+(3-removed)+':')].targetId,id);
    assert.equal(rebound.entityCorrections.items[id].sources.location,4-removed);
    assert.equal(rebound.leaves[4-removed].delta.items[0].entity_id,id);
    assert.equal(deriveState(unmergeEntity(rebound,'items','旧钥匙'),currentChat).items.length,2);
  }
  assert.deepEqual(memory,original,'the rebase must not mutate its input or old references');
});

test('deleted entity origin cannot transfer a lock, alias or explicit reaction to a re-used index',async()=>{
  const {mergeEntities}=await import('../core.js');
  const chat=['得到门把手','得到旧木钥匙','旧钥匙被替换','提及旧钥匙']
    .map(mes=>({is_user:false,mes}));
  const put=(m,i,rows)=>commitLeaf(m,i,messageFingerprint(chat[i]),event(chat[i].mes,rows),userFingerprint(chat,i));
  let memory=put(freshMemory(),0,[{op:'add',name:'门把手',status:'独立'}]);
  memory=put(memory,1,[{op:'add',name:'木钥匙',location:'手中'}]);
  const [alias,target]=deriveState(memory,chat).items.map(x=>x.entity_id);
  memory=mergeEntities(memory,chat,'items',alias,target);
  memory=correctEntity(memory,chat,'items',target,{location:'窗台'},{location:true});
  memory=put(memory,2,[{op:'remove',name:'木钥匙',entity_id:target},{op:'add',name:'木钥匙',location:'桌边'}]);
  memory=put(memory,3,[{op:'update',name:'木钥匙',entity_id:target,location:'门外'}]);
  const currentChat=chat.filter((_,i)=>i!==1),moved=rebaseDeletedMessages(memory,chat,currentChat);
  const state=deriveState(moved,currentChat);
  const replacement=state.items.find(x=>x.name==='木钥匙');
  assert.equal(replacement.entity_id,target,'the new object numerically re-uses the former ID');
  assert.equal(replacement.location,'桌边');
  assert.equal(replacement.manualCorrection,undefined);
  assert.equal(moved.entityCorrections.items[target],undefined);
  assert.equal(moved.entityAliases.items['门把手'],undefined);
  assert.ok(state.items.some(x=>x.name==='门把手'));
  assert.equal(moved.leaves[2].delta.items.length,0,'late orphan must not link to new object');
  assert.equal(moved.leaves[2].summary,'提及旧钥匙','only the orphaned entity reference is dropped');
});

test('legacy unbound correction keeps historical delete behavior without overriding newer unlocked facts',()=>{
  const chat=['拿到木钥匙','放木钥匙上桌','再把钥匙收到包里'].map(mes=>({is_user:false,mes}));
  const put=(m,i,rows)=>commitLeaf(m,i,messageFingerprint(chat[i]),event(chat[i].mes,rows),userFingerprint(chat,i));
  let memory=put(freshMemory(),0,[{op:'add',name:'木钥匙',location:'手中',owner:'旅人'}]);
  const id=deriveState(memory,chat).items[0].entity_id;
  memory=put(memory,1,[{op:'update',name:'木钥匙',entity_id:id,location:'桌上',owner:'队友'}]);
  memory=correctEntity(memory,chat,'items',id,{location:'窗台',owner:'同伴'},{location:true});
  // This saved correction predates source bindings; new bound fields are tested separately.
  delete memory.entityCorrections.items[id].binding;
  delete memory.entityCorrections.items[id].sourceBindings;
  const moved=rebaseDeletedMessages(memory,chat,[chat[0]]);
  assert.deepEqual(moved.entityCorrections.items[id].sources,{location:0,owner:0});
  const [kept]=deriveState(moved,[chat[0]]).items;
  assert.equal(kept.location,'窗台');
  assert.equal(kept.owner,'同伴');
  memory=put(memory,2,[{op:'update',name:'木钥匙',entity_id:id,location:'包里',owner:'新人'}]);
  const remaining=[chat[0],chat[2]];
  const [after]=deriveState(rebaseDeletedMessages(memory,chat,remaining),remaining).items;
  assert.equal(after.location,'窗台');
  assert.deepEqual(after.lockConflicts,[{field:'location',floor:1,extracted:'包里'}]);
  assert.equal(after.owner,'新人','unlocked override yields to newer surviving evidence');
});


test('field validity windows are derived from evidence-backed Delta and retire at removal',()=>{
  const chat=[
    {is_user:false,mes:'银钥匙现在归属主角。',swipe_id:0},
    {is_user:false,mes:'同伴接过银钥匙。',swipe_id:0},
    {is_user:false,mes:'银钥匙彻底消失。',swipe_id:0}
  ];
  let mem=freshMemory();
  for(const [i,delta] of [
    [0,{op:'add',name:'银钥匙',owner:'主角',evidence:'银钥匙现在归属主角。'}],
    [1,{op:'update',name:'银钥匙',owner:'同伴',evidence:'同伴接过银钥匙。'}],
    [2,{op:'remove',name:'银钥匙',evidence:'银钥匙彻底消失。'}]
  ])mem=commitLeaf(mem,i,messageFingerprint(chat[i]),normalizeDelta({summary:'记录'+i,items:[delta]},chat[i].mes));
  const state=deriveState(mem,chat);
  assert.equal(state.items.length,0);
  const history=state.archived.items[0].fieldVersions.owner;
  assert.deepEqual(history.map(x=>[x.validFromFloor,x.validToFloor,x.evidenceStatus]),[
    [0,1,'verified'],[1,2,'verified']]);
});

test('manual correction overrides current fields without rewriting Delta, and can be restored',()=>{
  const chat=[{is_user:false,mes:'守门人受伤了。',swipe_id:0}];
  const original=commitLeaf(freshMemory(),0,messageFingerprint(chat[0]),normalizeDelta({
    summary:'守门人受伤',characters:[{op:'add',name:'守门人',status:'受伤'}]
  }));
  const id=deriveState(original,chat).characters[0].entity_id;
  const modified=correctEntity(original,chat,'characters',id,{status:'康复',presence:'absent'});
  assert.equal(deriveState(modified,chat).characters[0].status,'康复');
  assert.equal(original.leaves[0].delta.characters[0].status,'受伤');
  assert.match(injectionText(modified,chat,defaultSettings()),/康复/);
  const restored=clearEntityCorrection(modified,'characters',id);
  assert.equal(deriveState(restored,chat).characters[0].status,'受伤');
  assert.throws(()=>correctEntity(original,chat,'characters',id,{presence:'nearby'}),/在场状态/);
});

test('duplicate add with the same name or unknown conflicting ID is quarantined',()=>{
  const chat=[
    {is_user:false,mes:'守门人甲出现。',swipe_id:0},
    {is_user:false,mes:'另一个守门人出现。',swipe_id:0},
    {is_user:false,mes:'守门人突然换了身份。',swipe_id:0}
  ];
  let mem=freshMemory();
  for(const [i,item] of [
    [0,{op:'add',name:'守门人',status:'守门人甲'}],
    [1,{op:'add',name:'守门人',status:'守门人乙'}],
    [2,{op:'update',name:'守门人',entity_id:'characters:99:deadbeef',status:'神秘人物'}]
  ])mem=commitLeaf(mem,i,messageFingerprint(chat[i]),normalizeDelta({summary:'身份'+i,characters:[item]}));
  const state=deriveState(mem,chat);
  assert.equal(state.characters[0].status,'守门人甲');
  assert.equal(state.ambiguities.characters.length,2);
  assert.ok(state.ambiguities.characters.every(x=>x.name==='守门人'));
});

test('character presence and secondhand knowledge stay explicit in RP injection',()=>{
  const source='侍从不在场，后来从信使口中听到密道的事情。';
  const chat=[{is_user:false,mes:source,swipe_id:0}];
  const mem=commitLeaf(freshMemory(),0,messageFingerprint(chat[0]),normalizeDelta({
    summary:'侍从后来听到消息',characters:[{op:'add',name:'侍从',presence:'absent',
      description:'穿着红色礼服',relationship:'朋友',evidence:'侍从不在场',
      knowledge:[{fact:'密道存在',stance:'knows',provenance:'secondhand',evidence:'从信使口中听到密道的事情'}]}]
  },source));
  const cfg=defaultSettings();cfg.summary.keepRecent=0;
  const injected=injectionText(mem,chat,cfg);
  assert.match(injected,/转述信息，角色并非亲历/);
  assert.match(injected,/当前不在场/);
  assert.doesNotMatch(injected,/穿着红色礼服/);
});

test('injection diagnostics explain section budgets without changing generated text',()=>{
  const chat=[{is_user:false,mes:'一段完整剧情',swipe_id:0}];
  const memory=commitLeaf(freshMemory(),0,messageFingerprint(chat[0]),normalizeDelta({summary:'永远不会忘记的故事'}));
  const cfg=defaultSettings();cfg.summary.keepRecent=0;
  const diagnostics={};
  const actual=injectionText(memory,chat,cfg,[],[],diagnostics);
  assert.equal(actual,injectionText(memory,chat,cfg));
  assert.ok(diagnostics.budgetTokens>=400);
  assert.ok(diagnostics.usedTokens>0);
  assert.ok(diagnostics.sections.some(x=>x.title==='【剧情摘要】'&&x.selected===1));
});


test('an explicit evidenced field retirement closes its validity without deleting the entity',()=>{
  const chat=[{is_user:false,mes:'银戒指归艾琳所有。',swipe_id:0},
    {is_user:false,mes:'艾琳失去银戒指的所有权，但戒指仍在。',swipe_id:0}];
  let mem=freshMemory();
  mem=commitLeaf(mem,0,messageFingerprint(chat[0]),normalizeDelta({
    summary:'艾琳拥有银戒指',items:[{op:'add',name:'银戒指',owner:'艾琳',evidence:'银戒指归艾琳所有。'}]
  },chat[0].mes));
  mem=commitLeaf(mem,1,messageFingerprint(chat[1]),normalizeDelta({
    summary:'戒指失去主人',items:[{op:'update',name:'银戒指',clear_fields:['owner'],
      evidence:'艾琳失去银戒指的所有权'}]
  },chat[1].mes));
  const now=deriveState(mem,chat).items[0];
  assert.equal(now.owner,undefined);
  assert.equal(now.fieldVersions.owner.length,1);
  assert.equal(now.fieldVersions.owner[0].validToFloor,1);
  assert.doesNotMatch(injectionText(mem,chat,defaultSettings()),/"owner":"艾琳"/);
  const rejected=normalizeDelta({summary:'无证据的字段退休',items:[{op:'update',name:'银戒指',clear_fields:['owner']}]},chat[1].mes);
  assert.equal(rejected.delta.items[0].clear_fields,undefined);
});


test('fingerprint memoization still notices in-place text, swipe and visibility changes',()=>{
  const msg={is_user:false,mes:'原本的剧情',swipe_id:0};
  const first=messageFingerprint(msg);
  assert.equal(messageFingerprint(msg),first);
  msg.mes='编辑后的剧情';
  const revised=messageFingerprint(msg);assert.notEqual(revised,first);
  msg.swipe_id=1;assert.notEqual(messageFingerprint(msg),revised);
  msg.is_system=true;assert.equal(messageFingerprint(msg),'');
  msg.extra={story_memory_hidden:true};assert.notEqual(messageFingerprint(msg),'');
});


test('later plot deltas supersede only the manually corrected fields they change',()=>{
  const chat=[{is_user:false,mes:'守门人受伤。',swipe_id:0},
    {is_user:false,mes:'守门人又被剑刺伤。',swipe_id:0}];
  let mem=commitLeaf(freshMemory(),0,messageFingerprint(chat[0]),normalizeDelta({
    summary:'受伤',characters:[{op:'add',name:'守门人',status:'受伤',relationship:'盟友'}]
  }));
  const id=deriveState(mem,chat).characters[0].entity_id;
  mem=correctEntity(mem,chat,'characters',id,{status:'已康复',relationship:'朋友'});
  assert.equal(deriveState(mem,chat).characters[0].status,'已康复');
  mem=commitLeaf(mem,1,messageFingerprint(chat[1]),normalizeDelta({
    summary:'再次受伤',characters:[{op:'update',name:'守门人',entity_id:id,status:'再次受伤'}]
  }));
  const latest=deriveState(mem,chat).characters[0];
  assert.equal(latest.status,'再次受伤','new evidence must win over stale correction');
  assert.equal(latest.relationship,'朋友','unrelated manual correction can remain');
  assert.equal(latest.correctionStale,true);
  assert.match(injectionText(mem,chat,defaultSettings()),/再次受伤/);
});

test('search switches alone control retrieval injection, including legacy false flags',()=>{
 const cfg=defaultSettings();
 assert.equal(Object.hasOwn(cfg.injection,'retrieval'),false);
 assert.equal(Object.hasOwn(cfg.injection,'vector'),false);
 // Old saved disabled-injection flags must not suppress an enabled search mode.
 cfg.injection.retrieval=false;cfg.injection.vector=false;
 const memory=freshMemory(),history=[{text:'故地的历史线索'}],vector=[{text:'远古语义线索'}];
 const both=injectionText(memory,[],{...cfg,vector:{...cfg.vector,enabled:true}},vector,history);
 assert.match(both,/【相关历史】/);
 assert.match(both,/故地的历史线索/);
 assert.match(both,/【相关旧记忆】/);
 assert.match(both,/远古语义线索/);
 const withoutHistory=injectionText(memory,[],{...cfg,retrieval:{...cfg.retrieval,enabled:false},
   vector:{...cfg.vector,enabled:true}},vector,history);
 assert.doesNotMatch(withoutHistory,/故地的历史线索/);
 assert.match(withoutHistory,/远古语义线索/);
 const withoutVector=injectionText(memory,[],{...cfg,vector:{...cfg.vector,enabled:false}},vector,history);
 assert.match(withoutVector,/故地的历史线索/);
 assert.doesNotMatch(withoutVector,/远古语义线索/);
 const neither=injectionText(memory,[],{...cfg,retrieval:{...cfg.retrieval,enabled:false}},vector,history);
 assert.doesNotMatch(neither,/故地的历史线索|远古语义线索/);
});

// Native host tokenizer accounting is asynchronous and must preserve full entries.
test('injection verifies its budget using host token counts',async()=>{
  const {injectionTextWithinBudget}=await import('../core.js');
  const cfg=defaultSettings();cfg.injection.budget=400;
  let mem=freshMemory();
  for(let i=0;i<18;i++)mem=addManual(mem,'summaries','剧情 '+i+'：'+('守卫与钥匙的约定。'.repeat(28)));
  const count=async text=>({tokens:Math.ceil(text.length/1.4),estimated:false});
  const usage={};
  const result=await injectionTextWithinBudget(mem,[],cfg,[],[],count,usage);
  assert.ok(Math.ceil(result.length/1.4)<=400,'final payload uses actual tokenizer-based budget');
  assert.equal(usage.usedTokens,Math.ceil(result.length/1.4));
  assert.equal(usage.tokenEstimated,false);
  assert.equal(usage.budgetTokens,400);
});

test('host tokenizer failure falls back to bounded estimate without rejecting generation',async()=>{
  const {injectionTextWithinBudget}=await import('../core.js');
  const {countTokens,characterCount}=await import('../text-stats.js');
  assert.equal(characterCount('中文🙂A'),4);
  assert.deepEqual(await countTokens({getTokenCountAsync:async()=>{throw Error('offline');}},'123456'),{tokens:2,estimated:true});
  assert.deepEqual(await countTokens({getTokenCountAsync:async()=>0},'123456'),{tokens:2,estimated:true});
  const cfg=defaultSettings();cfg.injection.budget=400;
  const memory=addManual(freshMemory(),'summaries','往事'.repeat(55));
  const usage={};
  const text=await injectionTextWithinBudget(memory,[],cfg,[],[],value=>countTokens(null,value),usage);
  assert.ok(text.includes('往事'),'a small complete memory survives tokenizer fallback');
  assert.ok(text.length*2<=400,'fallback applies a conservative bound');
  assert.equal(usage.tokenEstimated,true);
});

test('injection report separates budget, duplicate and empty exclusions without changing text',()=>{
  const memory=freshMemory(),cfg=defaultSettings();
  assert.equal(cfg.injection.budget,16000,'new installations get the expanded budget');
  cfg.injection.budget=400; // Existing saved limits remain valid.
  memory.manual.summaries=[
    {id:'one',text:'保留的短记忆'},
    {id:'two',text:'保留的短记忆'},
    {id:'three',text:'非常长的记录'.repeat(400)},
    {id:'four',text:'   '}
  ];
  const diagnostics={};
  const text=injectionText(memory,[],cfg,[],[],diagnostics);
  assert.equal(text,injectionText(memory,[],cfg));
  const info=diagnostics.sections.find(x=>x.title==='【人工补充记忆】');
  assert.ok(info);
  assert.equal(info.selected,1);
  assert.equal(info.skippedBudget,1);
  assert.equal(info.skippedDuplicate,1);
  assert.equal(info.skippedEmpty,1);
  assert.equal(info.omitted,info.skippedBudget+info.skippedDuplicate+info.skippedEmpty);
  assert.match(text,/保留的短记忆/);
  assert.doesNotMatch(text,/非常长的记录/);
});
test('tokenizer shrink preserves final report and does not silently exceed the token budget',async()=>{
  const {injectionTextWithinBudget}=await import('../core.js');
  const cfg=defaultSettings();cfg.injection.budget=400;
  const memory=freshMemory();
  memory.manual.summaries=[{id:'short',text:'短'.repeat(250)},{id:'long',text:'大'.repeat(1000)}];
  const report={};
  const result=await injectionTextWithinBudget(memory,[],cfg,[],[],async text=>
    ({tokens:Math.ceil(text.length/2),estimated:false}),report);
  assert.ok(result.length>0);
  assert.ok(report.usedTokens<=400);
  assert.equal(report.budgetTokens,400);
  assert.equal(report.tokenAdjusted,true);
  assert.ok(report.tokenChecks>=2);
  assert.ok(report.sections.every(s=>s.omitted===
    (s.skippedBudget||0)+(s.skippedDuplicate||0)+(s.skippedEmpty||0)));
});

test('compression rejects oversized output instead of clipping the final plot',async()=>{
  const {nextCompression,commitCompression}=await import('../core.js');
  const cfg=defaultSettings();cfg.summary.leafKeepRecent=0;
  const chat=[],memory=freshMemory();
  for(let i=0;i<12;i++){
    const msg={is_user:false,is_system:false,mes:'剧情 '+i,swipe_id:0};chat.push(msg);
    memory.leaves[i]={id:'floor:'+i,sourceIndex:i,summary:'摘要 '+i,
      fingerprint:messageFingerprint(msg),delta:{items:[],scenes:[],characters:[],plans:[]}};
  }
  const plan=nextCompression(memory,chat,cfg);
  assert.ok(plan);
  const original='完整的历史叙事。'.repeat(1800)+'结局。';
  assert.throws(()=>commitCompression(memory,chat,plan,original),/超过 12000 字符/);
  assert.equal(memory.chapters.length,0);
});
test('tokenizer estimates do not allow a large complete memory past the cap',async()=>{
  const {injectionTextWithinBudget}=await import('../core.js');
  const cfg=defaultSettings();cfg.injection.budget=400;
  const mem=addManual(freshMemory(),'summaries','完整笔记。'.repeat(250));
  let calls=0,usage={};
  const text=await injectionTextWithinBudget(mem,[],cfg,[],[],async()=>{calls++;return {tokens:20,estimated:true};},usage);
  assert.equal(text,'','large full entries must be omitted under conservative fallback');
  assert.ok(calls<=1,'failed tokenizer is not repeatedly queried');
});

test('merge maps original names even after manual renaming on either side, preserving target identity and undo',async()=>{
  const {mergeEntities,unmergeEntity}=await import('../core.js');
  const chat=[{is_user:false,mes:'发现银钥匙',swipe_id:0},{is_user:false,mes:'发现铜钥匙',swipe_id:0}];
  const base=()=>{
    let memory=freshMemory();
    for(const [i,name] of ['银钥匙','铜钥匙'].entries())
      memory=commitLeaf(memory,i,messageFingerprint(chat[i]),
        normalizeDelta({summary:'发现'+name,items:[{op:'add',name,status:'阶段 '+i}]}));
    return memory;
  };
  const ids=deriveState(base(),chat).items.map(x=>x.entity_id);
  for(const changed of ['source','target','both']){
    for(const [from,to] of [[0,1],[1,0]]){
      let memory=base();
      if(changed==='source'||changed==='both')
        memory=correctEntity(memory,chat,'items',ids[0],{name:'古银钥匙'});
      if(changed==='target'||changed==='both')
        memory=correctEntity(memory,chat,'items',ids[1],{name:'红铜钥匙'});
      const before=deriveState(memory,chat);
      const fromLabel=before.items.find(x=>x.entity_id===ids[from]).name;
      const targetLabel=before.items.find(x=>x.entity_id===ids[to]).name;
      const merged=mergeEntities(memory,chat,'items',ids[from],ids[to]);
      const records=deriveState(merged,chat).items;
      assert.equal(records.length,1,changed+' '+from+'->'+to);
      assert.equal(records[0].name,targetLabel);
      assert.equal(records[0].entity_id,ids[to],'target ID must survive correction and merge');
      assert.equal(deriveState(unmergeEntity(merged,'items',fromLabel),chat).items.length,2);
      assert.equal(deriveState(memory,chat).items.length,2,'original persisted state stays immutable');
    }
  }
});
test('bounded state checkpoints retain correctness for old-prefix reads and later corrections',async()=>{
  const chat=[],memory=freshMemory();
  for(let i=0;i<320;i++){
    const msg={is_user:false,swipe_id:0,mes:'第'+i+'楼持续剧情'};chat.push(msg);
    memory.leaves[i]={id:'floor:'+i,sourceIndex:i,fingerprint:messageFingerprint(msg),
      summary:'摘要 '+i,delta:{items:[],scenes:[],characters:[],plans:[]}};
  }
  memory.leaves[0].delta.items=[{op:'add',name:'旧银钥匙'}];
  memory.leaves[257].delta.items=[{op:'add',name:'旧铜钥匙'}];
  const {mergeEntities,unmergeEntity}=await import('../core.js');
  const idList=deriveState(memory,chat).items.map(x=>x.entity_id);
  const merged=mergeEntities(memory,chat,'items',idList[0],idList[1]);
  const earlier={...merged,leaves:Object.fromEntries(Object.entries(merged.leaves).filter(([key])=>Number(key)<200))};
  deriveState(earlier,chat);
  const full=deriveState(merged,chat);
  assert.equal(full.items.length,1);
  assert.equal(full.items[0].entity_id,idList[1]);
  const again=deriveState(merged,chat);
  assert.deepEqual(again.items,full.items);
  const edited=correctEntity(merged,chat,'items',idList[1],{name:'确认后的铜钥匙'});
  assert.equal(deriveState(edited,chat).items[0].name,'确认后的铜钥匙');
  assert.equal(deriveState(unmergeEntity(edited,'items','旧银钥匙'),chat).items.length,2);
});

test('injection budget diagnostics expose bounded skipped examples without changing sent text',()=>{
  const cfg=defaultSettings();cfg.injection.budget=400;
  const memory=freshMemory();
  memory.manual.summaries=[
    {id:'a',text:'简短记忆'},
    {id:'b',text:'简短记忆'},
    {id:'c',text:'超长条目'.repeat(500)}
  ];
  const details={};
  const actual=injectionText(memory,[],cfg,[],[],details);
  assert.equal(actual,injectionText(memory,[],cfg));
  const section=details.sections.find(x=>x.title==='【人工补充记忆】');
  assert.ok(section);
  assert.equal(section.skippedDuplicate,1);
  assert.equal(section.skippedBudget,1);
  assert.ok(section.skippedSamples.some(x=>x.reason==='容量不足'));
  assert.ok(section.skippedSamples.some(x=>x.reason==='重复'));
  assert.ok(section.skippedSamples.every(x=>x.preview.length<=180));
  assert.ok(!actual.includes('超长条目'));
});

test('live UI forwards field-lock flags into core corrections',()=>{
  const source=readFileSync(new URL('../index.js',import.meta.url),'utf8');
  assert.match(source,/function saveEntityCorrection\(kind,id,values,locks=null\)/);
  assert.match(source,/correctEntity\(peekMemory\(ctx\),ctx.chat,kind,id,values,locks\)/);
});

test('automatic summaries and hiding default on; existing explicit and implicit choices survive',async()=>{
 const {memorySettings}=await import('../core.js');
 assert.deepEqual([memorySettings().autoSummary,memorySettings().summary.autoHide],[true,true]);
 const old=memorySettings({summary:{delayFloors:3},api:{timeout:600}});
 assert.deepEqual([old.autoSummary,old.summary.autoHide,old.summary.delayFloors,old.api.timeoutSeconds],[true,true,3,600]);
 for(const [autoSummary,autoHide] of [[false,false],[true,false],[false,true],[true,true]]){
   const configured=memorySettings({autoSummary,summary:{autoHide,keepRecent:7}});
   assert.deepEqual([configured.autoSummary,configured.summary.autoHide,configured.summary.keepRecent],[autoSummary,autoHide,7]);
 }
});

test('only whole included narrative records or selected ancestors cover automatic hiding',async()=>{
 const {injectionTextWithinBudget,hideReadyIndices,memoryTokenBudget}=await import('../core.js');
 const chat=[{mes:'寻找钥匙',is_user:true},{mes:'林白保管唯一钥匙',is_user:false},
   {mes:'下一幕',is_user:true},{mes:'林白回到渡口',is_user:false}];
 const cfg=defaultSettings();cfg.injection.budget=16000;cfg.summary.autoHide=true;
 cfg.summary.keepRecent=0;cfg.summary.delayFloors=0;
 const count=async text=>({tokens:text.length,estimated:false});
 let m=freshMemory();
 m=commitLeaf(m,1,messageFingerprint(chat[1]),normalizeDelta({summary:'林白保管唯一钥匙。'+'细节。'.repeat(300)}),userFingerprint(chat,1),true);
 m=commitLeaf(m,3,messageFingerprint(chat[3]),normalizeDelta({summary:'林白回到渡口。'}),userFingerprint(chat,3),true);
 const small={};
 const selection=await injectionTextWithinBudget(m,chat,cfg,[],[{key:'source:1',text:'林白保管唯一钥匙'}],count,small,'',512);
 assert.deepEqual(memoryTokenBudget(cfg,512),{configured:16000,budget:128});
 assert.ok(selection.includes('回到渡口'));assert.equal(small.budgetTokens,128);
 assert.deepEqual([...small.coveredFloors],[3]);
 assert.deepEqual(hideReadyIndices(m,chat,cfg,small.coveredFloors),[2,3]);
 for(const x of chat.slice(0,2)){x.is_system=true;x.extra={story_memory_hidden:true};}
 assert.deepEqual(staleHiddenIndices(m,chat,small.coveredFloors),[0,1]);
 m.chapters.push({id:'parent',level:1,summary:'林白保管钥匙，随后回到渡口。',children:['floor:1','floor:3']});
 const compressed={};
 await injectionTextWithinBudget(m,chat,cfg,[],[],count,compressed,'',512);
 assert.deepEqual([...compressed.coveredFloors].sort((a,b)=>a-b),[1,3]);
});
