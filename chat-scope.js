// SillyTavern's current chat ID is a filename, not a global identifier.
export function chatScopeKey(ctx){
  const chatId=ctx?.getCurrentChatId?.();
  if(chatId==null||chatId==='')return '';
  const groupId=ctx.groupId;
  if(groupId!=null&&groupId!=='')return JSON.stringify(['group',String(groupId),String(chatId)]);
  const characterId=ctx.characterId;
  const character=ctx.characters?.[characterId]?.avatar??characterId??null;
  return JSON.stringify(['character',character==null?null:String(character),String(chatId)]);
}
