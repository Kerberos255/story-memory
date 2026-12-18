import {chatScopeKey} from './chat-scope.js';

const stableText=(value,max=512)=>typeof value==='string'&&value.length>0&&value.length<=max;
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

export function archiveAccountScope(host){
  // getCurrentUserHandle() falls back to 'default-user' even before an
  // authenticated profile is loaded. Never use that fallback for an account.
  if(host?.accountsEnabled===false)return ['single'];
  const profile=host?.currentUser;
  return host?.accountsEnabled===true&&stableText(profile?.handle,200)&&
    Number.isSafeInteger(profile.created)&&profile.created>0?['account',profile.handle,profile.created]:null;
}

export function createArchiveLogScope(readHost){
  let next=0;const temporary=new WeakMap();
  return ctx=>{
    const metadata=ctx?.chatMetadata,chat=ctx?.getCurrentChatId?.();
    if(!stableText(chat)||!metadata||typeof metadata!=='object')return null;
    const account=archiveAccountScope(readHost?.());
    const group=ctx.groupId;
    const isGroup=group!=null&&group!=='';
    const card=ctx.characters?.[ctx.characterId]?.avatar;
    const owner=isGroup&&(stableText(group,512)||Number.isSafeInteger(group))?['group',String(group)]:
      !isGroup&&stableText(card,512)&&card!=='none'?['card',card]:null;
    const integrity=metadata.integrity;
    // The native integrity UUID distinguishes a replaced file and is refreshed
    // by ST when creating a branch. We never mint or write one to chat metadata.
    if(account&&owner&&stableText(integrity,40)&&uuid.test(integrity))
      return {key:'chat:'+JSON.stringify([account,owner,chat,integrity.toLowerCase()]),persistent:true};
    // Legacy or partially loaded hosts may record diagnostics for this open
    // chat object only. A subsequently verified identity cannot inherit them.
    const view=JSON.stringify([account,chatScopeKey(ctx)]);
    const local=temporary.get(metadata);
    if(local?.view===view)return local.scope;
    const scope={key:'page:'+(++next),persistent:false};
    temporary.set(metadata,{view,scope});return scope;
  };
}
