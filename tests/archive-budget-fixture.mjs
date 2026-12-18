import {commitLeaf,defaultSettings,freshMemory,messageFingerprint,normalizeDelta,userFingerprint} from '../core.js';

export const request='我回到雾港钟塔，请查灰潮领航员、银羽巡查员、海图编号04、潮纹铜印章和交接路线。';
export const named=['灰潮领航员','银羽巡查员','海图编号04','潮纹铜印章','交接路线'];
const account='西港报时后交接账册。领航员沿堤岸逐站查看封签，比对船名和货单；记录最后一次更改、到场见证人和未确定的登岸时刻。';
const detail='角落的旧蜡印有细小缺口，旁边写了第一次交接的标记与港口名字。记录里还有保管方式、重新查阅的条件和下一次交接前应做的核对。';
const details=i=>detail.repeat(6)+'卷内详注 '+i;
const key=i=>String(i).padStart(2,'0');

export function budgetFixture({related=true,long=true,decorate=false}={}){
  const chat=[],cfg=defaultSettings(),f=i=>'floor:'+(2*i+1);
  cfg.autoSummary=false;cfg.summary.keepRecent=0;cfg.summary.delayFloors=0;cfg.retrieval.enabled=false;
  let memory=freshMemory();const recent=[];
  for(let i=0;i<48;i++){
    const index=2*i+1,ref=key(i),last=i>=45;
    const ai={is_user:false,mes:'合成对白 '+ref,swipe_id:0};
    const user={is_user:true,mes:'合成输入 '+ref};
    if(decorate)for(const row of [user,ai])Object.assign(row,{name:row.is_user?'测试员':'Seraphina',
      is_system:false,send_date:'2026-01-01T00:00:00.000Z',extra:{}});
    chat.push(user,ai);
    const summary='楼层记录 '+ref+'：'+(long?account.repeat(52):'守灯人核对写有路径的货单。');
    const data={summary,time:'2025/07/26 08:'+ref};
    if(!last){
      data.items=[{name:'海图编号'+ref,description:details(ref),...(related&&i<25?{owner:'主角'}:{owner:'看守人'})}];
      data.scenes=[{name:'偏港仓库'+ref,description:details(ref)}];
      data.characters=[{name:i===11?'灰潮领航员':i===12?'银羽巡查员':'偏港联系人'+ref,description:details(ref)}];
      data.plans=[{name:'旧约记录'+ref,status:'等待消息',description:details(ref)}];
    }
    if(related&&last){
      data.location='雾港钟塔';
      data.items=[{name:i===47?'潮纹铜印章':'钟塔备件'+ref,owner:'主角',description:details(ref)}];
      data.characters=Array.from({length:5},(_,j)=>({name:'钟塔守灯员'+ref+'号'+j,presence:'present',description:details(ref)}));
      if(i===47){
        data.scenes=[{name:'雾港钟塔',description:details(ref)}];
        data.plans=[{name:'交接路线',status:'进行中',description:details(ref)}];
      }
    }
    memory=commitLeaf(memory,index,messageFingerprint(ai),normalizeDelta(data),userFingerprint(chat,index),true);
    if(last)recent.push(index);
  }
  for(let i=0;i<12;i++){
    const id='chapter-'+i;
    memory.chapters.push({id,level:1,children:[f(i*2),f(i*2+1)],
      summary:'回顾记录 '+key(i)+'：'+(long?account.repeat(39):'西港旧章整理完毕。')});
  }
  if(!decorate)chat.push({is_user:true,mes:related?request:'还有新的船来吗？'});
  return {chat,memory,cfg,recent};
}
