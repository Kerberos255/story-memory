import {entityNameKey,floorUserMessages} from './core.js';

const stances={knows:'知道',suspects:'怀疑',believes:'相信（未证实）',hides:'知情但隐瞒'};

export function knowledgePreviewRoles(state){
  const roles=(state?.characters||[]).filter(x=>!x.manual&&x.entity_id&&x.name);
  const counts=new Map();
  for(const role of roles){
    const key=entityNameKey(role.name);
    counts.set(key,(counts.get(key)||0)+1);
  }
  const conflicts=new Set((state?.ambiguities?.characters||[]).map(x=>entityNameKey(x.name)));
  return roles.map(role=>({
    id:role.entity_id,name:role.name,
    ambiguous:counts.get(entityNameKey(role.name))>1||
      [role.name,...(role.aliases||[])].some(name=>conflicts.has(entityNameKey(name))),
    role
  }));
}

export function knowledgePreviewRows(choice,chat){
  if(!choice||choice.ambiguous)return [];
  const sourceTexts=new Map(),rows=[];
  for(const note of choice.role.knowledge||[]){
    if(!note?.fact||!Object.hasOwn(stances,note.stance))continue;
    const floor=Number.isSafeInteger(note.sourceIndex)&&note.sourceIndex>=0&&chat[note.sourceIndex]
      ?note.sourceIndex:null;
    if(floor!==null&&!sourceTexts.has(floor)){
      sourceTexts.set(floor,[chat[floor],...floorUserMessages(chat,floor)].map(x=>String(x.mes||'')));
    }
    const verified=Boolean(note.evidence&&sourceTexts.get(floor)?.some(text=>text.includes(note.evidence)));
    const stance=note.stance==='knows'&&note.provenance==='secondhand'?'听说':stances[note.stance];
    const source=note.provenance==='firsthand'?'亲历':note.provenance==='secondhand'?'转述':'获知方式未记录';
    rows.push({fact:note.fact,stance,source,floor,verified});
  }
  return rows.reverse().sort((a,b)=>(b.floor??-1)-(a.floor??-1));
}
