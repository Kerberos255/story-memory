// Bounded diagnostics in this browser only. Never use ST's server-backed accountStorage.
export const ARCHIVE_LOG_LIMIT=20;
const CHAT_LIMIT=48, BYTE_LIMIT=2*1024*1024;
const DATABASE='story-memory-tool-log-v1', STORE='scopes', CATALOG='catalog';
const encoder=new TextEncoder();

export function mergeArchiveLogRows(...groups){
  const rows=new Map();
  for(const group of groups)for(const row of group)
    rows.set(row.turn+':'+row.n,row);
  // Stable sort preserves the receipt order for calls made in the same millisecond.
  return [...rows.values()].sort((a,b)=>a.at-b.at).slice(-ARCHIVE_LOG_LIMIT);
}

export function retainArchiveLogCatalog(rows,key,next){
  const ordered=[next,...rows.filter(row=>row.key!==key)].sort((a,b)=>b.at-a.at);
  let bytes=0;const kept=[],removed=[];
  for(const row of ordered){
    if(kept.length>=CHAT_LIMIT||bytes+row.bytes>BYTE_LIMIT)removed.push(row.key);
    else{bytes+=row.bytes;kept.push(row);}
  }
  return {kept,removed};
}

function browserRows(value){
  return Array.isArray(value)?value.slice(-ARCHIVE_LOG_LIMIT).filter(row=>
    row&&typeof row.turn==='string'&&Number.isSafeInteger(row.n)&&Number.isFinite(row.at)&&
    Array.isArray(row.queries)&&row.queries.every(query=>typeof query==='string')&&
    typeof row.status==='string'&&typeof row.reply==='string'&&typeof row.note==='string'):[];
}

export function createBrowserArchiveLogStore(){
  let opening=null;
  function connect(){
    if(opening)return opening;
    const connection=new Promise((resolve,reject)=>{
      let settled=false;
      const finish=(db)=>{
        if(settled){db?.close();return;}
        settled=true;clearTimeout(timer);
        if(!db){reject(Error('archive log storage unavailable'));return;}
        db.onversionchange=()=>{db.close();if(opening===connection)opening=null;};
        resolve(db);
      };
      const timer=setTimeout(()=>finish(),3500);
      try{
        const request=globalThis.indexedDB.open(DATABASE,1);
        request.onupgradeneeded=()=>request.result.createObjectStore(STORE);
        request.onblocked=request.onerror=()=>finish();
        request.onsuccess=()=>finish(request.result);
      }catch{finish();}
    });
    opening=connection;
    void connection.catch(()=>{if(opening===connection)opening=null;});
    return connection;
  }
  async function transact(mode,run){
    const db=await connect();
    return new Promise((resolve,reject)=>{
      const tx=db.transaction(STORE,mode),store=tx.objectStore(STORE);
      let result;
      const fail=()=>{clearTimeout(timer);reject(Error('archive log storage failed'));};
      const abort=()=>{try{tx.abort();}catch{}fail();};
      const guard=fn=>()=>{try{fn();}catch{abort();}};
      const timer=setTimeout(abort,5000);
      tx.oncomplete=()=>{clearTimeout(timer);resolve(result);};
      tx.onabort=fail;
      guard(()=>run(store,value=>{result=value;},guard))();
    });
  }
  return {
    read:key=>transact('readonly',(store,result,guard)=>{
      const req=store.get(key);req.onsuccess=guard(()=>result(browserRows(req.result)));
    }),
    append:(key,rows)=>transact('readwrite',(store,result,guard)=>{
      const bucket=store.get(key),index=store.get(CATALOG);
      // IDB dispatches requests in order. One transaction serializes read/merge,
      // writing and eviction, including when multiple tabs use the same chat.
      index.onsuccess=guard(()=>{
        const merged=mergeArchiveLogRows(browserRows(bucket.result),rows);
        const size=encoder.encode(key+JSON.stringify(merged)).byteLength+128;
        const catalog=Array.isArray(index.result)?index.result:[];
        const last=catalog.reduce((maximum,row)=>Math.max(maximum,row.at),0);
        const {kept,removed}=retainArchiveLogCatalog(catalog,key,{key,at:Math.max(last+1,Date.now()),bytes:size});
        for(const obsolete of removed)store.delete(obsolete);
        if(!removed.includes(key))store.put(merged,key);
        store.put(kept,CATALOG);result(merged);
      });
    }),
  };
}
