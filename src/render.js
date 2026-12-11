import {WATER_POWER_GROUP,formatIntervals,duration,total,statusAt,nextChangeLabel,inIntervals,fmt,humanDate} from './lib.js';
import {nextWaterChange} from './water-widget-model.js';

export function fmtUpdated(ts,tz='Europe/Kyiv'){
  if(!ts)return null;const d=new Date(String(ts).replace(' ','T')+'Z');if(Number.isNaN(d.getTime()))return null;
  return new Intl.DateTimeFormat('uk-UA',{timeZone:tz,hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(d);
}

export function nowBlock(a,minute,manualWater=null,powerStatus=null,currentDate=null,communityLine=null){
  if(!a)return '⏳ Актуальний графік ще не завантажено.';
  const s=statusAt(a,minute);

  const manualW=manualWater&&['on','off'].includes(manualWater.state)?manualWater:null;
  const actualWater=manualW?manualW.state==='on':s.current.water;

  const powerFact=powerStatus&&['on','off'].includes(powerStatus.state)?powerStatus:null;
  const actualPower=powerFact?powerFact.state==='on':s.current.power;
  const actualBoth=actualWater&&actualPower;

  const possiblePump=inIntervals(a.pumpPossibleOutages||[],minute),poss22=inIntervals(a.possible22||[],minute);

  let waterLine;
  if(manualW){
    const t=manualW.updatedLabel?` о ${manualW.updatedLabel}`:'';
    waterLine=`💧 Вода: <b>${actualWater?'✅ є':'❌ немає'}</b> <i>(вручну${t})</i>\n🤖 За графіком вода: <b>${s.current.water?'✅ є':'❌ немає'}</b>`;
  }else{
    waterLine=`💧 Вода: <b>${s.current.water?'✅ є':'❌ немає'}</b> <i>(за графіком)</i>`;
  }

  let powerLine;
  if(powerFact){
    let source='фактично';
    let stamp='';
    if(powerFact.source==='manual'){
      source='вручну';
      stamp=powerFact.updatedLabel?`, ${powerFact.updatedLabel}`:'';
    }else if(powerFact.source==='channel'){
      const hm=Number.isFinite(powerFact.eventMinute)?fmt(powerFact.eventMinute):'';
      const datePart=powerFact.eventDate&&currentDate&&powerFact.eventDate!==currentDate?`${humanDate(powerFact.eventDate).slice(0,5)} `:'';
      stamp=hm?`, ${datePart}${hm}`:'';
    }
    powerLine=`⚡ Світло 2.2: <b>${actualPower?'✅ є':'❌ немає'}</b> <i>(${source}${stamp})</i>`;
    if(actualPower!==s.current.power)powerLine+=`\n🤖 За графіком світло: <b>${s.current.power?'✅ є':'❌ немає'}</b>`;
  }else{
    powerLine=`⚡ Світло 2.2: <b>${s.current.power?'✅ є':'❌ немає'}</b> <i>(за графіком)</i>`;
  }

  let out=`📍 <b>ЗАРАЗ</b>\n${waterLine}\n${powerLine}`;
  if(possiblePump||poss22){const x=[];if(possiblePump)x.push(WATER_POWER_GROUP);if(poss22)x.push('2.2');out+=`\n🟡 Зараз діє зона можливого відключення: <b>${x.join(', ')}</b>`;}
  if(communityLine)out+='\n'+communityLine;
  return out;
}

export function dayBlock(label,date,a,updated=null,compact=false){
  if(!a)return `📅 <b>${label} • ${humanDate(date)}</b>\n⏳ Графік ще не завантажено.`;
  let s=`📅 <b>${label} • ${humanDate(date)}</b>`;
  if(updated)s+=`\n🕒 Оновлено: <b>${updated}</b>`;
  s+=`\n\n💧 <b>Вода — ${duration(total(a.water))}</b>\n${formatIntervals(a.water)}`;
  s+=`\n\n⚡ <b>Світло 2.2 — ${duration(total(a.p22))}</b>\n${formatIntervals(a.p22)}`;
  s+=`\n\n⚡💧 <b>Вода + світло — ${duration(total(a.both))}</b>\n${formatIntervals(a.both)}`;
  if(a.best)s+=`\n\n⭐ <b>Найкраще вікно</b>\n${formatIntervals([a.best])} — <b>${duration(a.best[1]-a.best[0])}</b>`;
  const uncertainty=[];
  if(a.pumpPossibleOutages?.length)uncertainty.push(`${WATER_POWER_GROUP}: ${formatIntervals(a.pumpPossibleOutages)}`);
  if(a.possible22?.length)uncertainty.push(`2.2: ${formatIntervals(a.possible22)}`);
  if(uncertainty.length)s+=`\n\n🟡 <b>Можливі відключення</b>\n${uncertainty.join('\n')}`;
  return s;
}

export function publicText(today,tomorrow,todayData,tomorrowData,minute,todayUpdated,tomorrowUpdated,manualWater=null,powerStatus=null,communityLine=null){
  const compactDay=(label,date,a,updated)=>{
    if(!a)return `📅 <b>${label} • ${humanDate(date)}</b> · ⏳ графік очікується`;
    let x=`📅 <b>${label} • ${humanDate(date)}</b>`;
    if(updated)x+=` · 🕒 ${updated}`;
    x+=`\n💧 ${duration(total(a.water))}: ${formatIntervals(a.water)}`;
    x+=`\n⚡ ${duration(total(a.p22))}: ${formatIntervals(a.p22)}`;
    x+=`\n⚡💧 Разом ${duration(total(a.both))}: ${formatIntervals(a.both)}`;
    if(a.best)x+=`\n⭐ Найкраще: ${formatIntervals([a.best])} (${duration(a.best[1]-a.best[0])})`;
    return x;
  };
  let s=`📍 <b>Чабани • вода та світло</b>\n\n${nowBlock(todayData,minute,manualWater,powerStatus,today,communityLine)}\nℹ️ Вода залежить від світла групи <b>${WATER_POWER_GROUP}</b>; якщо його немає — діє резервний графік.\n\n${compactDay('СЬОГОДНІ',today,todayData,todayUpdated)}`;
  if(tomorrowData)s+=`\n\n${compactDay('ЗАВТРА',tomorrow,tomorrowData,tomorrowUpdated)}`;
  s+=`\n\n🔔 <b>Деталі й нагадування — у боті.</b>`;
  return s;
}

// The photo already carries the daily electricity schedule. Keep its companion
// text focused on current status and planned water availability.
export function waterPublicText(today,tomorrow,todayData,tomorrowData,minute,todayUpdated,tomorrowUpdated,manualWater=null,powerStatus=null,waterRule=null){
  const scheduled=todayData?statusAt(todayData,minute).current:null;
  const known=status=>status&&['on','off'].includes(status.state);
  const statusIcon=on=>on?'🟢':'🔴';
  const stateLabel=on=>`<b>${on?'є':'немає'}</b>`;
  let water='💧 Вода — <b>немає даних</b>';
  if(known(manualWater)){
    const stamp=manualWater.updatedLabel?` о ${manualWater.updatedLabel}`:'';
    const on=manualWater.state==='on';
    water=`💧 ${statusIcon(on)} ${on?'Вода':'Води'} ${stateLabel(on)} — вручну${stamp}`;
  }else if(scheduled)water=`💧 ${statusIcon(scheduled.water)} ${scheduled.water?'Вода':'Води'} ${stateLabel(scheduled.water)} — за графіком`;

  let power='💡 Світло — <b>немає даних</b>';
  if(known(powerStatus)){
    let source='фактично';
    if(powerStatus.source==='manual')source='вручну'+(powerStatus.updatedLabel?` о ${powerStatus.updatedLabel}`:'');
    else if(powerStatus.source==='channel'&&Number.isFinite(powerStatus.eventMinute)){
      const date=powerStatus.eventDate&&powerStatus.eventDate!==today?`${humanDate(powerStatus.eventDate)} `:'';
      source=`підтверджено ${date}о ${fmt(powerStatus.eventMinute)}`;
    }
    const on=powerStatus.state==='on';
    power=`💡 ${statusIcon(on)} ${on?'Світло':'Світла'} ${stateLabel(on)} — ${source}`;
  }else if(todayData?.p62){
    const on=inIntervals(todayData.p62,minute);
    power=`💡 ${statusIcon(on)} ${on?'Світло':'Світла'} ${stateLabel(on)} — за графіком 6.2 (лінія 2)`;
  }

  const dateLabel=date=>new Intl.DateTimeFormat('uk-UA',{timeZone:'UTC',day:'numeric',month:'long'}).format(new Date(date+'T12:00:00Z'));
  const waterDay=(label,date,data)=>{
    const heading=`📅 <b>Вода ${label} · ${dateLabel(date)}</b>`;
    if(!data)return heading+'\n⏳ Графік ще не опублікований.';
    const windows=data.water.length
      ?data.water.map(([start,end])=>`${fmt(start)}–${fmt(end)} (${duration(end-start)})`).join('\n')
      :'За графіком води немає.';
    return `${heading}\n${windows}\n<b>Разом за графіком — ${duration(total(data.water))}</b>`;
  };
  let text=`📍 <b>ЧАБАНИ | ВОДА ТА СВІТЛО</b>\n\n📡 <b>ПОТОЧНИЙ СТАН</b>\n${water}\n${power}`;
  if(todayData&&inIntervals(todayData.pumpPossibleOutages||[],minute))text+='\n🟡 Можливі зміни подачі води через відключення світла.';

  const change=nextWaterChange({water:todayData?.water??null},{water:tomorrowData?.water??null},minute);
  if(change){
    const [boundary,turnsOn]=change;
    const tomorrowChange=boundary>=1440;
    const when=`${tomorrowChange?'завтра ':''}о ${fmt(boundary%1440)}`;
    if(turnsOn){
      text+=`\n\n⏰ <b>Наступна подача води — ${when}</b>\nЗа графіком`;
      const windows=tomorrowChange?tomorrowData.water:todayData.water;
      const window=windows.find(([start])=>start===boundary%1440);
      if(window&&window[1]<1440)text+=` до ${fmt(window[1])}`;
    }else{
      text+=`\n\n⏰ <b>Вода за графіком до ${tomorrowChange?'завтра, ':''}${fmt(boundary%1440)}</b>`;
    }
  }

  text+=`\n\n${waterDay('сьогодні',today,todayData)}`;
  if(tomorrowData)text+=`\n\n${waterDay('завтра',tomorrow,tomorrowData)}`;
  if(waterRule?.intervals?.length){
    const date=waterRule.effectiveDate&&waterRule.effectiveDate!=='0001-01-01'
      ?` · з ${humanDate(waterRule.effectiveDate)}`:'';
    text+=`\n\n🔋 <b>Резервний графік води${date}</b>\nДіє під час відключення світла в групі <b>${WATER_POWER_GROUP}</b>\n<b>${formatIntervals(waterRule.intervals)}</b>`;
  }
  return text+'\n\nℹ️ Фактична наявність води може відрізнятися від графіка.\n\n⚡ <b>Графік світла 6.2 (лінія 2) — на закріпленій картинці.</b>\n🔔 <b>Деталі й нагадування — у боті.</b>';
}

export function summaryText(label,date,a){
  if(!a)return `📅 <b>${label} • ${humanDate(date)}</b>\nГрафік ще не завантажено.`;
  let s=`📅 <b>${label} • ${humanDate(date)}</b>\n💧 Вода: <b>${duration(total(a.water))}</b>\n⚡ Світло 2.2: <b>${duration(total(a.p22))}</b>\n⚡💧 Разом: <b>${duration(total(a.both))}</b>`;
  if(a.best)s+=`\n⭐ Найкраще: <b>${formatIntervals([a.best])}</b>`;
  return s;
}

export function diffText(before,after,date){
  const lines=[`🔎 <b>Що зміниться • ${humanDate(date)}</b>`];
  if(!before&&after){lines.push('Новий графік на цю дату.');}
  else if(before&&after){
    const fields=[['💧 Вода',before.water,after.water],['⚡ Світло 2.2',before.p22,after.p22],['⚡💧 Разом',before.both,after.both]];
    for(const [name,b,a] of fields){const d=total(a)-total(b);lines.push(`${name}: ${duration(total(b))} → <b>${duration(total(a))}</b>${d===0?'':` (${d>0?'+':'−'}${duration(Math.abs(d))})`}`);}
    if(JSON.stringify(before.pumpOutages)!==JSON.stringify(after.pumpOutages))lines.push(`${WATER_POWER_GROUP} відключення: ${formatIntervals(before.pumpOutages)} → <b>${formatIntervals(after.pumpOutages)}</b>`);
    if(JSON.stringify(before.off22)!==JSON.stringify(after.off22))lines.push(`2.2 відключення: ${formatIntervals(before.off22)} → <b>${formatIntervals(after.off22)}</b>`);
    if(JSON.stringify(before.pumpPossibleOutages||[])!==JSON.stringify(after.pumpPossibleOutages||[]))lines.push(`🟡 ${WATER_POWER_GROUP} можливі: ${formatIntervals(before.pumpPossibleOutages||[])} → <b>${formatIntervals(after.pumpPossibleOutages||[])}</b>`);
    if(JSON.stringify(before.possible22||[])!==JSON.stringify(after.possible22||[]))lines.push(`🟡 2.2 можливі: ${formatIntervals(before.possible22||[])} → <b>${formatIntervals(after.possible22||[])}</b>`);
  }
  return lines.join('\n');
}
