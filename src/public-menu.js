import {getEffectivePowerStatus,getRawDay,getWaterRule} from './db.js';
import {DAY,addDays,duration,fmt,formatIntervals,humanDate,inIntervals,localNow,normalize,total} from './lib.js';
import {fmtUpdated} from './render.js';
import {edit,send} from './telegram.js';
import {communityWaterLine} from './water-reports.js';
import {loadWaterWidgetState,unpackIntervals,waterDay} from './water-widget-model.js';

export const PUBLIC_KEYBOARD={
  keyboard:[
    [{text:'💧 Графік води'},{text:'💡 Графік світла'}],
    [{text:'🔔 Нагадування'},{text:'📣 Повідомити про воду'}],
    [{text:'🔄 Оновити статус'},{text:'ℹ️ Допомога'}]
  ],
  resize_keyboard:true,
  is_persistent:true
};

const present=(on,subject,absent)=>on?`${subject} є`:`${absent} немає`;
const periodRows=windows=>windows.map(([start,end])=>`${fmt(start)}–${fmt(end)} (${duration(end-start)})`).join('\n');

export async function showPublicHome(env,chat){
  const now=new Date();
  const {date,minute}=localNow(now);
  const [water,power,raw]=await Promise.all([
    loadWaterWidgetState(env,0,now),getEffectivePowerStatus(env),getRawDay(env,date)
  ]);
  const waterStatus=water.c===null
    ?'💧 <b>Стан води невідомий</b>'
    :`💧 <b>${present(water.c===1,'Вода','Води')}</b> · ${water.o==='manual'?'повідомив адміністратор':'за графіком'}`;
  let next='';
  if(water.x){
    const [boundary,turnsOn]=water.x;
    const when=(boundary>=DAY?'завтра о ':'о ')+fmt(boundary%DAY);
    next=turnsOn?`Наступна подача за графіком — <b>${when}</b>`:`Завершення подачі за графіком — <b>${when}</b>`;
  }

  const powerRow=raw.rows['2.2'];
  let powerStatus=powerRow
    ?`💡 <b>${present(!inIntervals(powerRow.intervals,minute),'Світло','Світла')}</b> · за графіком`
    :'💡 <b>Поточний стан світла невідомий</b>';
  if(power.source==='manual'){
    const time=fmtUpdated(power.updatedAt);
    powerStatus=`💡 <b>${present(power.state==='on','Світло','Світла')}</b> · повідомив адміністратор${time?` о ${time}`:''}`;
  }else if(power.source==='channel'){
    const day=power.eventDate===date?'сьогодні':humanDate(power.eventDate);
    const fact=power.state==='on'?'світло з’явилося':'світло зникло';
    powerStatus+=`\nОстаннє підтвердження — ${fact} ${day} о ${fmt(power.eventMinute)}`;
  }

  const reports=communityWaterLine({on:water.a[0],off:water.a[1]});
  const waterLines=[waterStatus,next,reports].filter(Boolean).join('\n');
  const text=`📍 <b>Чабани · вода та світло</b>\n🕒 Стан на ${humanDate(date)} о ${fmt(minute)}\n\n${waterLines}\n\n${powerStatus}`;
  return send(env,chat,text,{reply_markup:PUBLIC_KEYBOARD});
}

const scheduleButtons=(kind,day)=>({inline_keyboard:[
  ['today','tomorrow'].map((value,index)=>({
    text:`${value===day?'✓ ':''}${index?'Завтра':'Сьогодні'}`,
    callback_data:`menu:${kind}:${value}`
  })),
  [{text:'⬅️ На головну',callback_data:'menu:home'}]
]});

export async function showPublicSchedule(env,chat,kind,day='today',msgId=null){
  const today=localNow().date;
  const date=day==='tomorrow'?addDays(today,1):today;
  const label=day==='tomorrow'?'Завтра':'Сьогодні';
  const raw=await getRawDay(env,date);
  let text;
  if(kind==='water'){
    const data=waterDay(raw,await getWaterRule(env,date),date);
    text=`💧 <b>Графік води</b>\n📅 ${label} · ${humanDate(date)}`;
    if(data.water===null){
      text+='\n\n⏳ Графік води ще очікується.';
    }else{
      const windows=periodRows(data.water)||'За графіком води немає.';
      text+=`\n\n${windows}\n<b>Разом за графіком — ${duration(total(data.water))}</b>`;
    }
    if(data.possible.length)text+=`\n\n🟡 Можливі зміни подачі води · ${formatIntervals(data.possible)}`;
    if(data.fallback.length){
      text+=`\n\n🔋 <b>Резервні години води</b>\n${formatIntervals(data.fallback)}\nДіють, коли вимикають світло для насосів (група 1.2).`;
    }
  }else{
    text=`💡 <b>Графік світла вдома · група 2.2</b>\n📅 ${label} · ${humanDate(date)}`;
    const row=raw.rows['2.2'];
    const outages=row?normalize(row.intervals):null;
    if(!outages){
      text+='\n\n⏳ Графік світла ще очікується.';
    }else if(outages.length){
      const minutesOff=total(outages);
      text+=`\n\n🔴 <b>За графіком без світла</b>\n${periodRows(outages)}\n\nЗі світлом — <b>${duration(DAY-minutesOff)}</b>\nБез світла — <b>${duration(minutesOff)}</b>`;
    }else{
      text+='\n\n🟢 За графіком світло є всю добу.';
    }
    const possible=raw.possible['2.2'];
    if(possible?.length)text+=`\n\n🟡 Можливі відключення · ${formatIntervals(possible)}`;
  }
  const buttons=scheduleButtons(kind,day);
  return msgId?edit(env,chat,msgId,text,buttons):send(env,chat,text,{reply_markup:buttons});
}
