// Manage one optional global script via TavernHelper's documented tree API.
// No file access, network/model requests, chat mutations or direct helper settings writes.
export const IMPORT_MARKER='story_memory_spreset_compat_import_v1';
const SCOPE=Object.freeze({type:'global'});
const norm=s=>typeof s==='string'?s.replace(/\r\n/g,'\n').replace(/\n?$/,'\n'):'';
const title=s=>String(s??'').replace(/\s+/g,'').toLowerCase();
const own=(x,k)=>Object.prototype.hasOwnProperty.call(x,k);
const same=(a,b)=>{
  if(Object.is(a,b))return true;
  if(!a||!b||typeof a!=='object'||typeof b!=='object'||Array.isArray(a)!==Array.isArray(b))return false;
  const ak=Object.keys(a),bk=Object.keys(b);
  return ak.length===bk.length&&ak.every(k=>own(b,k)&&same(a[k],b[k]));
};
// SHA-256 is used solely for exact migration identification. A small portable
// fallback supports non-secure local/LAN HTTP where SubtleCrypto is unavailable.
export async function sourceSha256(source){
  const bytes=new TextEncoder().encode(norm(source));
  if(globalThis.crypto?.subtle){
    const hash=await globalThis.crypto.subtle.digest('SHA-256',bytes);
    return Array.from(new Uint8Array(hash),x=>x.toString(16).padStart(2,'0')).join('');
  }
  const k=[0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2];
  const h=[0x6a09e667,0xbb67ae85,0x3c6ef372,0xa54ff53a,0x510e527f,0x9b05688c,0x1f83d9ab,0x5be0cd19];
  const padded=new Uint8Array(Math.ceil((bytes.length+9)/64)*64);padded.set(bytes);padded[bytes.length]=128;
  const v=new DataView(padded.buffer),bits=bytes.length*8;v.setUint32(padded.length-8,Math.floor(bits/4294967296));v.setUint32(padded.length-4,bits>>>0);
  const w=new Uint32Array(64),r=(x,n)=>(x>>>n)|(x<<(32-n));
  for(let offset=0;offset<padded.length;offset+=64){
    for(let i=0;i<16;i++)w[i]=v.getUint32(offset+i*4);
    for(let i=16;i<64;i++){const x=w[i-15],y=w[i-2];w[i]=w[i-16]+(r(x,7)^r(x,18)^(x>>>3))+w[i-7]+(r(y,17)^r(y,19)^(y>>>10));}
    let [a,b,c,d,e,f,g,z]=h;
    for(let i=0;i<64;i++){const t1=(z+(r(e,6)^r(e,11)^r(e,25))+((e&f)^(~e&g))+k[i]+w[i])>>>0;
      const t2=((r(a,2)^r(a,13)^r(a,22))+((a&b)^(a&c)^(b&c)))>>>0;
      z=g;g=f;f=e;e=(d+t1)>>>0;d=c;c=b;b=a;a=(t1+t2)>>>0;}
    [a,b,c,d,e,f,g,z].forEach((x,i)=>{h[i]=(h[i]+x)>>>0;});
  }
  return h.map(x=>x.toString(16).padStart(8,'0')).join('');
}
function rows(trees){
  if(!Array.isArray(trees))throw Error('invalid tree');
  const all=[];
  for(let i=0;i<trees.length;i++){
    const row=trees[i];
    if(row?.type==='script')all.push({row,i,j:null});
    else if(row?.type==='folder'&&Array.isArray(row.scripts)){
      all.push({row,i,j:null,folder:true});
      for(let j=0;j<row.scripts.length;j++){if(row.scripts[j]?.type!=='script')throw Error('invalid folder');all.push({row:row.scripts[j],i,j});}
    }else throw Error('unknown tree');
  }
  return all;
}
const suspicious=(row,bundle)=>row.id===bundle.id||title(row.name)===title(bundle.name)||
  (typeof row.content==='string'&&row.content.includes(bundle.signature));
// A match is exact known normalized content, not a user-visible name or marker.
function classify(trees,bundle,recognized){
  const found=[],conflicts=[];
  for(const entry of rows(trees)){
    const {row,folder}=entry,body=norm(row.content);
    if(!folder&&(body===norm(bundle.content)||recognized.has(body))){
      if(typeof row.id!=='string'||!row.id){conflicts.push(entry);continue;}
      found.push({...entry,body,current:body===norm(bundle.content)});
    }else if(suspicious(row,bundle))conflicts.push(entry);
  }
  if(found.length>1||conflicts.length)return {status:'conflict'};
  if(!found.length)return {status:'import'};
  const selected=found[0];
  // ID uniqueness across folders/scripts is part of safe ownership.
  if(rows(trees).filter(x=>x.row.id===selected.row.id).length!==1)return {status:'conflict'};
  return {status:selected.current?'current':'update',selected};
}
function newScript(bundle){
  return {type:'script',enabled:false,name:bundle.name,id:bundle.id,content:bundle.content,
    info:bundle.info,button:{enabled:true,buttons:[]},data:{},export_with:{data:true,button:true}};
}
const abort=new Error('story-memory-script-import-aborted');
/** One attempt. Never invokes the helper write API when latest or conflict. */
export async function ensureGlobalCompatScript({helper,bundle,canWrite=()=>true,stillCurrent=()=>true,digest=sourceSha256}){
  if(!helper||typeof helper.getScriptTrees!=='function'||typeof helper.updateScriptTreesWith!=='function')return {status:'helper-unavailable',retry:true};
  let initial,known=new Set(),plan;
  try{
    initial=await helper.getScriptTrees(SCOPE);
    // Only hash likely old scripts; exact old code always includes this signature.
    for(const {row,folder} of rows(initial)){
      if(folder||typeof row.content!=='string'||!row.content.includes(bundle.signature)||norm(row.content)===norm(bundle.content))continue;
      const hash=await digest(row.content);
      if(bundle.legacySha256.includes(hash))known.add(norm(row.content));
    }
    plan=classify(initial,bundle,known);
  }catch{return {status:'read-failed',retry:true};}
  if(!stillCurrent())return {status:'cancelled'};
  if(plan.status==='conflict')return plan;
  if(plan.status==='current'){
    try{
      const latest=classify(await helper.getScriptTrees(SCOPE),bundle,known);
      return stillCurrent()&&latest.status==='current'&&latest.selected.row.id===plan.selected.row.id
        ?{status:'current',id:latest.selected.row.id}:{status:'changed-during-check'};
    }catch{return {status:'read-failed',retry:true};}
  }
  if(!canWrite())return {status:'busy',retry:true};
  let expected,selectedId;
  try{
    await helper.updateScriptTreesWith(latest=>{
      if(!stillCurrent()||!canWrite())throw abort;
      const fresh=classify(latest,bundle,known);
      // A competing import, edit, duplicate or delete is never overwritten.
      if(fresh.status!==plan.status||fresh.status==='update'&&
        (fresh.selected.row.id!==plan.selected.row.id||fresh.selected.body!==plan.selected.body))throw abort;
      if(fresh.status==='import'){
        selectedId=bundle.id;expected=[...latest,newScript(bundle)];
      }else{
        const {i,j,row}=fresh.selected;selectedId=row.id;
        const next={...row,content:bundle.content};
        expected=latest.map((item,index)=>index!==i?item:j===null?next:
          {...item,scripts:item.scripts.map((item,index)=>index===j?next:item)});
      }
      // Preserve a separate expected snapshot even if the helper normalizes or
      // mutates its updater result before persisting it.
      const write=expected;expected=structuredClone(write);
      return write;
    },SCOPE);
  }catch(error){return {status:error===abort?'changed-during-check':'write-failed'};}
  if(!stillCurrent())return {status:'cancelled'};
  try{
    const actual=await helper.getScriptTrees(SCOPE);
    if(!expected||!same(actual,expected))return {status:'readback-mismatch'};
    return {status:plan.status==='import'?'imported':'updated',id:selectedId};
  }catch{return {status:'readback-failed'};}
}
const completed=new Set(['current','imported','updated']);
/** Bounded startup retry; no reload and no repeated write after failure. */
export function createGlobalCompatImporter({bundle,getContext,getHelper=()=>globalThis.TavernHelper,
  canWrite=()=>true,notify=()=>{},waitMs=500,attempts=20,setTimer=setTimeout,clearTimer=clearTimeout,digest=sourceSha256}){
  let closed=false,started=false,timer=null,attempt=0,status='idle',last;
  const marker={version:bundle.version,sha256:bundle.sha256};
  function stop(){closed=true;if(timer!==null){clearTimer(timer);timer=null;}}
  async function run(){
    if(closed)return;
    const ctx=getContext(),settings=ctx?.extensionSettings;
    if(!settings||typeof ctx.saveSettingsDebounced!=='function'){last={status:'context-unavailable',retry:true};}
    else if(same(settings[IMPORT_MARKER],marker)){status='already-checked';return;}
    else{
      const stillCurrent=()=>!closed&&getContext()?.extensionSettings===settings;
      last=await ensureGlobalCompatScript({helper:getHelper(),bundle,canWrite,stillCurrent,digest});
      if(!stillCurrent())return;
      if(completed.has(last.status)){
        // Only exact current/readback success records the check. The official
        // helper persists its store itself; debounce ours on the same host.
        settings[IMPORT_MARKER]=marker;
        try{ctx.saveSettingsDebounced();}catch{delete settings[IMPORT_MARKER];last={status:'marker-save-failed'};}
      }
    }
    if(closed)return;
    status=last.status;
    if(last.retry&&++attempt<attempts){timer=setTimer(()=>{timer=null;void run();},waitMs);return;}
    try{notify(last);}catch{}
  }
  return {start(){if(started||closed)return;started=true;status='checking';void run().catch(()=>{status='failed';});},
    stop,status:()=>({status,attempt,last}),
    invalidate(){stop();const ctx=getContext(),settings=ctx?.extensionSettings;
      if(settings&&own(settings,IMPORT_MARKER)){delete settings[IMPORT_MARKER];try{ctx.saveSettingsDebounced?.();}catch{}}}
  };
}
