// SPreset 精准工具消费补丁 v1.1.0 (剧情记忆通用兼容版)
// 适配经验证的 SPreset 浏览器 inject.js（ST 1.19.1；严格检查源码指纹）；不追加请求、不修改预设/工具配置。
// 酒馆助手全局脚本。请在没有生成任务时安装/停用。更新 SPreset 前停用此补丁并刷新。
export function SPresetSelectiveToolCompat() {
  'use strict';
  const W = parent.window;
  const KEY = '__SPresetSelectiveToolCompat';
  // 只保护剧情记忆自身的真实查档工具；其他已识别工具沿用 SPreset 的 Stage0 消费规则。
  const PROTECTED = new Set(['story_memory_lookup']);
  const EXPECTED = {"wrapSPresetOutputGenerator":[4275,"f904f7cf"],"consumeSPresetToolCallsFromResponse":[4735,"d3b3be89"],"formatSPresetToolCalls":[872,"f38b3790"],"createSPresetOutputPreprocessingSession":[2691,"a1123af4"],"appendSPresetResponseText":[1198,"3e2830c0"],"appendSPresetToolArgumentText":[314,"5e666350"],"hookSPresetStreamingOutputPreprocessing":[1343,"7d6fe043"],"installSPresetOutputFetchHook":[3633,"aa9c26f7"]};
  const streamName = 'wrapSPresetOutputGenerator', jsonName = 'consumeSPresetToolCallsFromResponse';
  if (W[KEY]) { console.warn('[SPreset selective] 已存在实例，请勿重复开启；先查看 status()'); return; }

  let originals, streamPatch, jsonPatch, timer, stopped = false, waiting = 0, reason = 'waiting';
  const counters = {streamRuns:0,jsonRuns:0,consumed:0,preserved:0,passedThrough:0,failed:0};
  function hash(s) {
    let h = 0x811c9dc5;
    for (let i=0;i<s.length;i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
    return (h>>>0).toString(16).padStart(8,'0');
  }
  function match(fn, fingerprint) {
    if (typeof fn !== 'function') return false;
    const s = Function.prototype.toString.call(fn).replace(/\r\n?/g,'\n');
    return s.length === fingerprint[0] && hash(s) === fingerprint[1];
  }
  const attached = () => !!originals && !stopped && W[streamName] === streamPatch && W[jsonName] === jsonPatch;
  // A later plugin may delegate through our functions. Identity determines the
  // status/rollback decision, not whether the still-in-chain guard is safe to use.
  const active = () => !!originals && !stopped && W[KEY] === state;
  const correctRealm = () => W === W.window && typeof W.Function === 'function' &&
    Object.keys(EXPECTED).every(k => typeof W[k] === 'function' && W.Function.prototype.isPrototypeOf(W[k]));
  const protectedName = name => PROTECTED.has(name);
  const own = (x,k) => x!=null&&Object.prototype.hasOwnProperty.call(x,k);
  const object = x => !!x&&typeof x==='object'&&!Array.isArray(x);
  function completeArgument(v) {
    if(typeof v!=='string')return v!==undefined&&v!==null;
    const raw=v.trim();
    if(!raw)return false;
    try { JSON.parse(raw);return true; } catch { return !/^[[{"]/.test(raw); }
  }
  // Match the provider call representations recognized by SPreset's original
  // formatter. Reject unknown or ambiguous leaves and malformed partial JSON.
  function inspectCalls(value) {
    const list=[],seen=new WeakSet(),ids=new Set();
    function add(name,args,id) {
      if(typeof name!=='string'||!name||!completeArgument(args))return false;
      if(id!=null&&id!==''){if(typeof id!=='string'||ids.has(id))return false;ids.add(id);}
      list.push(name);return true;
    }
    function visit(x) {
      if(x==null)return true; // sparse/null provider slots
      if(Array.isArray(x)){if(seen.has(x))return false;seen.add(x);return x.every(visit);}
      if(!object(x)||seen.has(x))return false;
      seen.add(x);
      const shapes=[
        object(x.function)&&own(x.function,'arguments'),
        object(x.functionCall),
        own(x,'args')&&(own(x,'name')||own(x,'id')),
        own(x,'input')&&(x.type==='tool_use'||own(x,'name')||own(x,'id')),
        own(x,'arguments')&&own(x,'name'),
        object(x.function_call)
      ];
      const containers=['tool_calls','toolCalls','calls'].filter(k=>own(x,k));
      if(shapes.filter(Boolean).length+containers.length!==1)return false;
      if(shapes[0])return add(x.function.name,x.function.arguments,x.id);
      if(shapes[1])return visit(x.functionCall);
      if(shapes[2])return add(x.name,x.args,x.id);
      if(shapes[3])return add(x.name,x.input,x.id);
      if(shapes[4])return add(x.name,x.arguments,x.id);
      if(shapes[5])return visit(x.function_call);
      return visit(x[containers[0]]);
    }
    return visit(value)?list:null;
  }
  function split(calls) {
    if(!Array.isArray(calls))return null;
    const selected=[],rest=calls.slice(),seen=new Set();let nativeCount=0;
    for(let i=0;i<calls.length;i++){
      if(!(i in calls)||calls[i]==null)continue;
      const c=calls[i];
      // Selective deletion is only proven for the normalized OpenAI shape.
      if(!object(c)||c.type!=='function'||typeof c.id!=='string'||!c.id||seen.has(c.id)||
        typeof c.function?.name!=='string'||!c.function.name||
        typeof c.function.arguments!=='string'||!completeArgument(c.function.arguments))return null;
      seen.add(c.id);
      if(protectedName(c.function.name))nativeCount++;
      else{selected.push(c);delete rest[i];}
    }
    return selected.length?{selected,selectedCount:selected.length,rest,nativeCount}:null;
  }
  function splitStream(calls) {
    const names=inspectCalls(calls);
    if(!names?.length)return null;
    // No lookup anywhere: preserve SPreset's original whole-batch behavior.
    if(!names.some(protectedName))return {selected:calls,selectedCount:names.length,rest:[],nativeCount:0};
    // Mixed calls are selectively consumed only in a single verified primary OAI choice.
    if(!Array.isArray(calls)||!Array.isArray(calls[0]))return null;
    for(let i=1;i<calls.length;i++)if(i in calls&&
      (!Array.isArray(calls[i])||calls[i].some(x=>x!=null)))return null;
    const p=split(calls[0]);
    if(!p)return null;
    const rest=calls.slice();rest[0]=p.rest;
    return {...p,rest};
  }
  function countProtected(calls) {
    return inspectCalls(calls)?.filter(protectedName).length||0;
  }
  // SPreset accepts any string from its formatter, including an intentionally
  // empty output. The generic compatibility changes only lookup consumption.
  const acceptText = t => typeof t==='string';

  // Inspect every source the original non-stream consumer can remove. Never
  // delegate if a mirrored/native representation is ambiguous or includes lookup.
  function responseCallNames(data) {
    if(!object(data))return null;
    const sources=[];
    function add(x){if(x!=null)sources.push(x);}
    function parts(x){
      if(!Array.isArray(x))return;
      for(const part of x)if(part?.functionCall!=null)add(part);
    }
    parts(data.responseContent?.parts);
    if(Array.isArray(data.content))for(const part of data.content)if(part?.type==='tool_use')add(part);
    if(Array.isArray(data.choices))for(const c of data.choices){
      add(c?.message?.tool_calls);add(c?.message?.function_call);add(c?.tool_calls);add(c?.function_call);
    }
    if(Array.isArray(data.candidates))for(const c of data.candidates)parts(c?.content?.parts);
    add(data.message?.tool_calls);
    const names=[];
    for(const source of sources){const parsed=inspectCalls(source);if(!parsed)return null;names.push(...parsed);}
    return names;
  }
  function cancelled(receiver) {
    return !!(receiver?.isStopped || receiver?.isFinished || receiver?.abortController?.signal?.aborted);
  }

  function makeStream(orig) {
    return function selectiveOutputGenerator(originalGenerator, settings) {
      // Consume OFF, output processing OFF or changed plugin chain: leave SPreset's exact path.
      if (!active() || !settings?.enabled || !settings.consumeToolCalls) return orig.apply(this, arguments);
      return async function* (...args) {
        if (!active()) { yield* orig.call(W, originalGenerator, settings).apply(this,args); return; }
        counters.streamRuns++;
        const main = W.createSPresetOutputPreprocessingSession(settings.script, { stream:true, channel:'main' });
        const swipeSessions = new Map();
        let lastPacket, lastRaw = '', lastText = '', lastSwipes = [];
        for await (const packet of originalGenerator.apply(this,args)) {
          const p = packet && typeof packet === 'object' ? packet : {text:String(packet ?? '')};
          const result = await main.updateCumulative(p.text);
          const swipes = Array.isArray(p.swipes) ? [] : p.swipes;
          if (Array.isArray(p.swipes)) {
            for (let i=0;i<p.swipes.length;i++) {
              if (!swipeSessions.has(i)) swipeSessions.set(i,
                W.createSPresetOutputPreprocessingSession(settings.script,{stream:true,channel:'swipe:'+i}));
              swipes.push((await swipeSessions.get(i).updateCumulative(p.swipes[i])).output);
            }
          }
          lastPacket = p; lastRaw = p.text == null ? '' : String(p.text);
          lastText = result.output; lastSwipes = Array.isArray(swipes) ? swipes : [];
          // ST 1.19.1 assigns each packet's toolCalls; it executes only after EOF.
          // Do not consume, split or mutate the original cumulative array mid-stream.
          yield {...p,text:lastText,...(Array.isArray(swipes)?{swipes}:{})};
        }
        if (cancelled(this) || !lastPacket) return;
        let partition, attempted = false, consumed = false, failed = false;
        let lastToolCalls = lastPacket.toolCalls;
        if (active() && !main.snapshot().failed) {
          partition = splitStream(lastToolCalls);
          if (partition) {
            attempted = true;
            try {
              const text = await W.formatSPresetToolCalls(partition.selected,settings,{stream:true,channel:'main'});
              if (cancelled(this)) return;
              if (active() && acceptText(text)) {
                const result = await main.updateCumulative(W.appendSPresetToolArgumentText(lastRaw,text));
                failed = result.failed;
                consumed = !failed;
              } else failed = true;
            } catch { failed = true; }
          }
        }
        const final = await main.finish();
        const finalSwipes = [...lastSwipes];
        for (const [i,session] of swipeSessions) finalSwipes[i]=(await session.finish()).output;
        if (cancelled(this)) return;
        if (attempted && (failed || final.failed || !active())) {
          counters.failed++; consumed = false; failed = true;
        }
        counters.preserved += consumed ? partition.nativeCount : countProtected(lastToolCalls);
        if (consumed) counters.consumed += partition.selectedCount;
        else counters.passedThrough++;
        const output = failed ? lastText : final.output;
        const swipesChanged = finalSwipes.some((v,i)=>v!==lastSwipes[i]);
        // A successful split needs a final packet even if formatter text/hold is unchanged.
        // Never replay token logprobs in the bookkeeping packet.
        if (consumed || output !== lastText || swipesChanged) yield {
          ...lastPacket,text:output,...(Array.isArray(lastPacket.swipes)?{swipes:finalSwipes}:{}),
          ...(consumed?{toolCalls:partition.rest}:{}),logprobs:null
        };
      };
    };
  }
  function makeJSON(orig) {
    return async function selectiveOutputJSON(data, settings) {
      if (!active() || !settings?.enabled || !settings.consumeToolCalls) return orig.apply(this,arguments);
      counters.jsonRuns++;
      // Explicit truncation/error endings are not complete tool calls, even
      // if an argument fragment happens to be parseable JSON.
      const endings=[data?.stop_reason,...(Array.isArray(data?.choices)?data.choices.map(c=>c?.finish_reason):[]),
        ...(Array.isArray(data?.candidates)?data.candidates.map(c=>c?.finishReason):[])];
      if(endings.some(x=>typeof x==='string'&&/^(length|max_tokens|content_filter|safety|error|cancelled)$/i.test(x))){
        counters.passedThrough++;return null;
      }
      const names=responseCallNames(data);
      if(!names?.length){counters.passedThrough++;return null;}
      // Verified entire response has no lookup: use the original implementation
      // for all provider shapes, preserving formatting and metadata semantics.
      if(!names.some(protectedName)){
        try{const out=await orig.apply(this,arguments);if(out)counters.consumed+=names.length;return out;}
        catch(error){counters.failed++;throw error;}
      }
      // With lookup present, normalize only a single, proven primary OAI choice.
      // Mixed native providers or duplicated mirrors pass through unchanged.
      if(!Array.isArray(data.choices)||data.responseContent!=null||data.candidates!=null||
          data.content!=null||data.message!=null){
        counters.preserved+=names.filter(protectedName).length;counters.passedThrough++;return null;
      }
      const main = data.choices.filter(c=>c?.index===0), choice = main[0];
      if (main.length!==1 || !choice?.message || choice.finish_reason!=='tool_calls' ||
          data.choices.some(c=>c?.tool_calls!=null || c?.function_call!=null || c?.message?.function_call!=null ||
            (c!==choice && c?.message?.tool_calls!=null && (!Array.isArray(c.message.tool_calls)||c.message.tool_calls.length)))) {
        counters.preserved+=names.filter(protectedName).length;counters.passedThrough++; return null;
      }
      const calls = choice.message.tool_calls;
      const partition = split(calls);
      if (!partition) {
        counters.preserved += names.filter(protectedName).length;
        counters.passedThrough++; return null;
      }
      try {
        const text = await W.formatSPresetToolCalls(partition.selected,settings,{stream:false,channel:'choice:0'});
        if (!active() || !acceptText(text)) throw new Error('safe fallback');
        const message = {...choice.message,content:W.appendSPresetResponseText(choice.message.content,text)};
        if (partition.nativeCount) message.tool_calls = partition.rest.filter(Boolean);
        else delete message.tool_calls;
        const out = {...choice,message,finish_reason:partition.nativeCount?'tool_calls':'stop'};
        counters.consumed+=partition.selectedCount; counters.preserved+=partition.nativeCount;
        return {...data,choices:data.choices.map(c=>c===choice?out:c)};
      } catch { counters.failed++; counters.passedThrough++; return null; }
    };
  }
  function clear() { if (timer!=null) { clearTimeout(timer);timer=null; } }
  function install() {
    clear();
    if (stopped || W[KEY]!==state) return state.status();
    if (originals) {
      if (!attached()) reason='hooks-changed';
      return state.status();
    }
    try {
      // SPreset's window.versionNumber is the SillyTavern host version, not its own.
      // 10000 is only the initial/default or failed /version lookup value.
      if (W.versionNumber==null || W.versionNumber===10000 || Object.keys(EXPECTED).some(k=>typeof W[k]!=='function')) {
        reason='waiting-for-spreset'; return state.status();
      }
      if (W.versionNumber!==11901) { reason='unsupported-st-version'; return state.status(); }
      if (Object.entries(EXPECTED).some(([k,fp])=>!match(W[k],fp))) {
        reason='source-mismatch'; return state.status();
      }
      if (!correctRealm()) { reason='wrong-realm'; return state.status(); }
      // Classic-script declarations are writable properties on the same Window.
      // Reject rather than overwriting an accessor, a different version or another hook.
      for (const name of [streamName,jsonName]) {
        if (Object.getOwnPropertyDescriptor(W,name)?.writable!==true) {
          reason='not-writable'; return state.status();
        }
      }
      originals={[streamName]:W[streamName],[jsonName]:W[jsonName]};
      streamPatch=makeStream(originals[streamName]); jsonPatch=makeJSON(originals[jsonName]);
      W[streamName]=streamPatch; W[jsonName]=jsonPatch;
      if (!attached()) throw new Error('installation verification failed');
      reason='installed';
    } catch {
      if (originals) {
        if (W[streamName]===streamPatch) W[streamName]=originals[streamName];
        if (W[jsonName]===jsonPatch) W[jsonName]=originals[jsonName];
      }
      originals=null; reason='realm-or-install-failed';
    }
    return state.status();
  }
  const state = {
    version:'1.1.0-story-memory',
    install,
    status:()=>({version:'1.1.0-story-memory',status:reason,active:active()&&attached(),
      sourceVersion:W.versionNumber??null,streamHook:!!streamPatch&&W[streamName]===streamPatch,
      jsonHook:!!jsonPatch&&W[jsonName]===jsonPatch,
      sameRealm:active()?true:correctRealm(),protectedTools:[...PROTECTED],...counters}),
    uninstall() {
      clear();stopped=true;reason='uninstalled';
      try { window.removeEventListener('unload',state.uninstall); window.removeEventListener('pagehide',state.uninstall); } catch {}
      if (W[KEY]!==state) return state.status();
      if (originals) {
        if (W[streamName]===streamPatch) W[streamName]=originals[streamName];
        if (W[jsonName]===jsonPatch) W[jsonName]=originals[jsonName];
      }
      delete W[KEY];return state.status();
    },
  };
  W[KEY]=state;
  try { window.addEventListener('unload',state.uninstall,{once:true}); window.addEventListener('pagehide',state.uninstall,{once:true}); } catch {}
  function boot() {
    const result=install();
    if (!result.active && result.status==='waiting-for-spreset' && waiting++<20) timer=setTimeout(boot,500);
  }
  boot(); // one bounded 10s startup window; later load: call .install() manually.
}

// The helper stores script source as data; this module never runs the patch itself.
export const SPRESET_COMPAT_BUNDLE=Object.freeze({id:'e814bdb4-1b12-4cde-8bbf-74dc04628501',name:'SPreset 精准工具消费补丁',version:'1.1.0-story-memory',signature:'__SPresetSelectiveToolCompat',sha256:'8cf0355e02859155787ccb8b0f06bace74ba3cebc39c6ce5bb1c043be2354556',legacySha256:Object.freeze(['f7af4c7edebac1db178855e3c6529cd7e50abc6d6c73938c108c3ec9f03e7c44','72a6cc22841593605ca1196aa115f6273665fc44e7ae3078c5d1f7b5546ffa6c']),info:'剧情记忆的可选 SPreset 兼容补丁。仅保护查剧情档案工具原生执行；首次导入默认关闭。需匹配已验证 SPreset 源码与酒馆版本。',content:'('+SPresetSelectiveToolCompat.toString()+')();\n'});
