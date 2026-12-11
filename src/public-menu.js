import {getEffectivePowerStatus,getRawDay,getWaterRule} from './db.js';
import {WATER_POWER_GROUP,DAY,addDays,duration,fmt,formatIntervals,humanDate,inIntervals,localNow,normalize,total} from './lib.js';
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

  const powerRow=raw.rows['6.2'];
  let powerStatus=powerRow
    ?`💡 <b>${present(!inIntervals(powerRow.intervals,minute),'Світло','Світла')}</b> · за графіком 6.2 (лінія 2)`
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

function powerGroup(group,label,raw){
  const row=raw.rows[group];
  let text=`<b>Група ${group} · ${label}</b>`;
  if(row){
    const outages=normalize(row.intervals);
    const minutesOff=total(outages);
    text+=outages.length
      ?`\n🔴 За графіком без світла\n${periodRows(outages)}`
      :'\n🟢 За графіком світло є всю добу.';
    text+=`\nЗі світлом — <b>${duration(DAY-minutesOff)}</b> · Без світла — <b>${duration(minutesOff)}</b>`;
  }else{
    text+='\n⏳ Графік світла ще очікується.';
  }
  const possible=raw.possible[group];
  if(possible?.length)text+=`\n🟡 Можливі відключення · ${formatIntervals(possible)}`;
  return text;
}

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
      text+=`\n\n🔋 <b>Резервні години води</b>\n${formatIntervals(data.fallback)}\nДіють, коли вимикають світло для насосів (група ${WATER_POWER_GROUP}).`;
    }
  }else{
    text=`💡 <b>Графік світла</b>\n📅 ${label} · ${humanDate(date)}\n\n`+
      [
        powerGroup(WATER_POWER_GROUP,'Світло для насосів',raw),
        powerGroup('2.2','Лінія 1',raw),
        powerGroup('6.2','Лінія 2',raw)
      ].join('\n\n');
  }
  const buttons=scheduleButtons(kind,day);
  return msgId?edit(env,chat,msgId,text,buttons):send(env,chat,text,{reply_markup:buttons});
}
