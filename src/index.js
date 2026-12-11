export {ScheduleCardRenderer} from './schedule-card-object.js';
import {previewResponse} from './schedule-card-preview.js';
import {WATER_POWER_GROUP,parsePowerMessage,extractIntervals,normalize,complement,availability,total,formatIntervals,duration,fmt,addDays,localNow,humanDate} from './lib.js';
import {ensureSchema,ensureUser,getSetting,setSetting,getManualWaterStatus,setManualWaterStatus,getManualPowerStatus,setManualPowerStatus,recordChannelPowerEvent,getEffectivePowerStatus,getPowerEvents,powerDayStats,getWaterIntervals,setWaterIntervals,getRawDay,loadDay,saveHistory,restoreHistory,saveScheduleGroup,createPending,getPending,deletePending,logChange,recentChanges,recentHistory,trackUserProfile,markNotificationsTouched,analyticsOverview,analyticsUsers,analyticsActivity} from './db.js';
import {fmtUpdated,nowBlock,dayBlock,diffText} from './render.js';
import {send,edit,answer,setupWebhook,webhookInfo,webhookSecret} from './telegram.js';
import {setupGroupPublication,refreshPublications,refreshOnePublication,checkGroupRights} from './publications.js';
import {notifyMenu,notificationCallback,notifyAll} from './notifications.js';
import {syncDtekSchedules} from './dtek-sync.js';
import {getCommunityWaterReports,saveCommunityWaterReport,pruneCommunityWaterReports,communityWaterLine,reportTimeKyiv} from './water-reports.js';
import {ensureWaterWidgetWebhook,sendWaterWidget,handleWaterWidgetQuery,getWaterWidgetDelivery} from './water-widget.js';

import {PUBLIC_KEYBOARD as KB,showPublicHome,showPublicSchedule} from './public-menu.js';

const TZ='Europe/Kyiv';
const escapeHtml=s=>String(s??'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
const isAdminUser=(id,env)=>Boolean(env.ADMIN_TELEGRAM_ID)&&String(id||'')===String(env.ADMIN_TELEGRAM_ID);

export default {
  async fetch(req,env){
    if(env.PREVIEW_MODE==='on')return previewResponse(req,env);
    const u=new URL(req.url);
    if(req.method==='GET'&&u.pathname==='/')return new Response('Chabany Water Bot: OK\nWater widget: v1.1');
    if(req.method==='GET'&&u.pathname==='/setup-webhook')return setupWebhook(u,env);
    if(req.method==='GET'&&u.pathname==='/webhook-info')return webhookInfo(env);
    if(req.method==='POST'&&u.pathname==='/telegram'){
      if(env.TELEGRAM_WEBHOOK_SECRET){const expected=await webhookSecret(env);if(req.headers.get('X-Telegram-Bot-Api-Secret-Token')!==expected)return new Response('Forbidden',{status:403});}
      await ensureSchema(env);await handle(await req.json(),env);return new Response('OK');
    }
    return new Response('Not found',{status:404});
  },
  async scheduled(c,env,ctx){
    if(env.PREVIEW_MODE==='on')return;
    ctx.waitUntil((async()=>{
    await ensureSchema(env);
    try{if(env.WATER_WIDGET_ENABLED!=='off')await ensureWaterWidgetWebhook(env);}catch{console.warn('water widget: webhook upgrade pending');}
    // Ingest confirmed DTEK schedules FIRST: personal alerts and the
    // pinned water+power dashboard must see the same new data.
    try {
      const sync=await syncDtekSchedules(env,{now:new Date(c.scheduledTime)});
      if(sync.updated.length)console.log('DTEK auto-sync updated:',sync.updated.join(', '));
    } catch(e) {
      // Temporary GitHub unavailability must never disable reminders
      // or the existing pinned dashboard.
      console.warn('DTEK auto-sync skipped:',String(e?.message||e));
    }
    await Promise.all([notifyAll(new Date(c.scheduledTime),env),refreshPublications(env),pruneCommunityWaterReports(env)]);
  })());}
};

async function handle(up,env){
  if(up.widget_query)return handleWaterWidgetQuery(up.widget_query,env);
  if(up.callback_query)return callback(up.callback_query,env);
  const m=up.message||up.channel_post;if(!m?.chat?.id)return;
  const chat=String(m.chat.id),text=(m.text||m.caption||'').trim(),privateChat=m.chat.type==='private',admin=isAdminUser(m.from?.id,env);
  if(/^\/id(?:@\w+)?$/i.test(text))return send(env,chat,`🆔 Ваш Telegram ID: <code>${m.from?.id||'невідомо'}</code>`);

  if(!privateChat){
    if(await ingestChannelPowerEvent(env,m,text))return;
    if(/^\/setupgroup(?:@\w+)?$/i.test(text)){if(m.chat.type!=='channel'&&!admin)return send(env,chat,'⛔️ Підключити групу може лише власник бота.');return setupGroupPublication(m,env);}
    if(/^\/refreshgroup(?:@\w+)?$/i.test(text)){if(m.chat.type!=='channel'&&!admin)return send(env,chat,'⛔️ Оновити табло може лише власник бота.');const r=await refreshOnePublication(env,chat,true);return send(env,chat,r?.ok?'✅ Закріплене табло відредаговано.':`❌ Не вдалося відредагувати табло.\n<code>${escapeHtml(r?.error||'невідома помилка')}</code>`);}
    if(/^\/checkgroup(?:@\w+)?$/i.test(text))return checkGroupRights(m,env);
    return;
  }

  await ensureUser(env,chat);
  const startMatch=text.match(/^\/start(?:@\w+)?(?:\s+(\S+))?$/i);
  const startLink=startMatch?.[1]?.toLowerCase();
  const startSource=startMatch?(['chabany','water-report'].includes(startLink)?'chabany':'direct'):null;
  await trackUserProfile(env,m.from,startSource);
  if(startLink==='water-report'||text==='📣 Повідомити про воду'||/^\/reportwater(?:@\w+)?$/i.test(text)){
    return communityWaterMenu(env,chat);
  }
  if(startLink==='chabany'||['🔔 Нагадування','🔔 Сповіщення'].includes(text)||text==='/notifications'){
    await markNotificationsTouched(env,chat);
    return notifyMenu(env,chat);
  }
  if(startMatch||text==='🔄 Оновити статус')return showPublicHome(env,chat);
  if(text==='💧 Графік води')return showPublicSchedule(env,chat,'water');
  if(text==='💡 Графік світла')return showPublicSchedule(env,chat,'power');
  if(['💧 Вода','💧 Стан води'].includes(text)||/^\/(dashboard|widget|waterapp|waterstatus)(?:@\w+)?$/i.test(text)){
    return sendWaterWidget(env,chat,0,KB);
  }
  if(text==='📅 Сьогодні'||text==='/today')return showDay(env,chat,localNow().date,true);
  if(text==='🌅 Завтра'||text==='/tomorrow')return showDay(env,chat,addDays(localNow().date,1),false);
  if(text==='📋 Графік'||text==='/schedule')return showRaw(env,chat,localNow().date);
  if(text==='ℹ️ Допомога'||text==='/help')return send(env,chat,
    'ℹ️ <b>Як користуватися ботом</b>\n\n'+
    `💧 <b>Графік води</b> — коли запланована подача сьогодні й завтра. Вода залежить від світла для насосів (група ${WATER_POWER_GROUP}).\n`+
    '💡 <b>Графік світла</b> — години відключень для насосів і двох ліній будинку.\n'+
    '🔔 <b>Нагадування</b> — виберіть, про що й коли попереджати.\n'+
    '📣 <b>Повідомити про воду</b> — поділіться, чи є вода у вашому будинку.\n\n'+
    'Графік показує планові години. Фактичний стан може відрізнятися.',{reply_markup:KB});
  if(/^\/syncdtek$/i.test(text)&&admin){
    try{
      const r=await syncDtekSchedules(env);
      if(r.updated.length)await refreshPublications(env,true);
      const dates=xs=>xs.length?xs.map(humanDate).join(', '):'немає';
      return send(env,chat,'🔄 <b>Синхронізація ДТЕК</b>\n\n'+
        '✅ Оновлено: '+dates(r.updated)+'\n'+
        '🔁 Без змін: '+dates(r.unchanged)+'\n'+
        '⏳ Чекаємо підтвердження: '+dates(r.missing)+'\n\n'+
        `💧 Вода: підгрупа ${WATER_POWER_GROUP}\n⚡ Світло: лінія 1 — 2.2, лінія 2 — 6.2`);
    }catch(e){
      return send(env,chat,'❌ Помилка синхронізації ДТЕК: <code>'+
        escapeHtml(String(e?.message||e))+'</code>');
    }
  }
  if(/^\/admin$/i.test(text)&&admin)return adminMenu(env,chat);
  if(/^\/analytics$/i.test(text))return admin?analyticsHome(env,chat):send(env,chat,'⛔️ Команда недоступна.');
  if((/^\/water$/i.test(text)||text==='💧 Вода зараз')&&admin)return manualWaterMenu(env,chat);
  if((/^\/power$/i.test(text)||text==='⚡ Світло зараз')&&admin)return manualPowerMenu(env,chat);

  const waterMessage=/водопостачан|графік\s+води|вода/iu.test(text)&&!/\b1\.2\b|\b2\.2\b/.test(text);
  if(waterMessage){if(!admin)return readOnly(env,chat);const xs=extractIntervals(text);if(xs.length)return previewWater(env,chat,xs,text);}
  const p=parsePowerMessage(text);
  if(p){if(!admin)return readOnly(env,chat);return previewPower(env,chat,p,text);}
  if(admin&&text.length>20)return send(env,chat,`⚠️ Не вдалося розпізнати графік. Перевір дату та наявність блоків груп ${WATER_POWER_GROUP} / 2.2.`,{reply_markup:KB});
}

function parseChannelPowerFact(text='',telegramDate=null){
  let state=null;
  if(/світло\s+зникло/iu.test(text))state='off';
  else if(/світло\s+з[’'ʼ]?явил(?:ось|ося)/iu.test(text))state='on';
  if(!state)return null;

  const base=localNow(telegramDate?new Date(Number(telegramDate)*1000):new Date(),TZ);
  const hm=text.match(/\b([01]?\d|2[0-3]):([0-5]\d)\b/u);
  const minute=hm?(Number(hm[1])*60+Number(hm[2])):base.minute;
  return {state,eventDate:base.date,eventMinute:minute};
}

async function ingestChannelPowerEvent(env,m,text){
  if(!text)return false;
  const fact=parseChannelPowerFact(text,m.date);
  if(!fact)return false;

  const linked=await env.DB.prepare('SELECT group_chat_id FROM publications WHERE group_chat_id=?').bind(String(m.chat.id)).first();
  if(!linked)return false;

  await recordChannelPowerEvent(env,{
    chatId:String(m.chat.id),
    messageId:Number(m.message_id),
    state:fact.state,
    eventDate:fact.eventDate,
    eventMinute:fact.eventMinute,
    sourceText:text
  });
  const label=fact.state==='on'?'💡 Світло фактично з’явилось':'🔴 Світло фактично зникло';
  await logChange(env,fact.eventDate,`${label} о ${fmt(fact.eventMinute)}`);
  await refreshPublications(env,true);
  return true;
}

async function readOnly(env,chat){return send(env,chat,'ℹ️ Оновлювати графік може тільки адміністратор. Вам доступні перегляд і персональні нагадування.',{reply_markup:KB});}

async function projectedDay(env,p){
  const raw=await getRawDay(env,p.date),groups={[WATER_POWER_GROUP]:raw.rows[WATER_POWER_GROUP]?.intervals??null,'2.2':raw.rows['2.2']?.intervals??null},possible={[WATER_POWER_GROUP]:raw.possible[WATER_POWER_GROUP]||[],'2.2':raw.possible['2.2']||[]};
  for(const item of p.items){groups[item.group]=normalize(item.intervals);possible[item.group]=normalize(item.possibleIntervals||[]);}
  if(!groups[WATER_POWER_GROUP]||!groups['2.2'])return null;
  const fallback=await getWaterIntervals(env,p.date),pumpPower=complement(groups[WATER_POWER_GROUP]),p22=complement(groups['2.2']),a=availability(pumpPower,p22,fallback);
  return {...a,pumpPower,p22,pumpOutages:groups[WATER_POWER_GROUP],off22:groups['2.2'],pumpPossibleOutages:possible[WATER_POWER_GROUP],possible22:possible['2.2']};
}
function validatePower(p,projected,today){
  const warnings=[];
  if(p.date<today)warnings.push('Дата графіка вже минула — публікацію заблоковано.');
  if(p.date>addDays(today,7))warnings.push('Дата графіка більш ніж на 7 днів уперед — перевір дату.');
  if(p.kind==='full'&&p.items.length<2)warnings.push('У повному графіку знайдено не обидві потрібні групи.');
  if(!projected)warnings.push(`Немає повної пари ${WATER_POWER_GROUP} + 2.2 для розрахунку.`);
  for(const item of p.items)if(total(item.intervals)>=1380)warnings.push(`Група ${item.group}: відключення майже на всю добу — перевір дані.`);
  return warnings;
}
async function previewPower(env,chat,p,sourceText){
  const today=localNow().date,before=await loadDay(env,p.date),after=await projectedDay(env,p),warnings=validatePower(p,after,today),auto=await getSetting(env,'auto_publish','0'),payload={type:'power',date:p.date,kind:p.kind,items:p.items,sourceText};
  if(before&&after){
    const beforeState=JSON.stringify([before.pumpOutages,before.off22,before.pumpPossibleOutages||[],before.possible22||[]]);
    const afterState=JSON.stringify([after.pumpOutages,after.off22,after.pumpPossibleOutages||[],after.possible22||[]]);
    if(beforeState===afterState)warnings.push('Новий графік не змінює поточні дані.');
  }
  let preview=after?diffText(before,after,p.date):`⚠️ <b>Не можу повністю порахувати ${humanDate(p.date)}</b>`;
  if(after)preview+=`\n\n${dayBlock('ПІСЛЯ ОНОВЛЕННЯ',p.date,after,null,true)}`;
  if(warnings.length)preview+=`\n\n⚠️ <b>Перевір перед публікацією</b>\n• ${warnings.map(escapeHtml).join('\n• ')}`;
  const id=await createPending(env,chat,payload,warnings,preview);
  const fatal=!after||(p.kind==='full'&&p.items.length<2)||p.date<today;
  if(fatal)return send(env,chat,preview,{reply_markup:{inline_keyboard:[[{text:'❌ Скасувати',callback_data:`cancel:${id}`}],[{text:'⚙️ Адмін-панель',callback_data:'adm:home'}]]}});
  if(auto==='1'&&!warnings.length)return publishPending(env,chat,id,true);
  return send(env,chat,preview,{reply_markup:{inline_keyboard:[[{text:'✅ Опублікувати',callback_data:`pub:${id}`},{text:'❌ Скасувати',callback_data:`cancel:${id}`}],[{text:'⚙️ Адмін-панель',callback_data:'adm:home'}]]}});
}
async function previewWater(env,chat,xs,sourceText){
  const dm=String(sourceText||'').match(/\b(\d{1,2})\.(\d{1,2})\.(20\d{2})\b/);
  const effectiveDate=dm?`${dm[3]}-${dm[2].padStart(2,'0')}-${dm[1].padStart(2,'0')}`:localNow().date;
  const old=await getWaterIntervals(env,effectiveDate);
  const payload={type:'water',date:effectiveDate,intervals:xs,sourceText};
  const preview=`💧 <b>Новий резервний графік води</b>\n📅 Діє з: <b>${humanDate(effectiveDate)}</b>\n\nБуло: ${formatIntervals(old)}\nСтане: <b>${formatIntervals(xs)}</b>`;
  const id=await createPending(env,chat,payload,[],preview);
  return send(env,chat,preview,{reply_markup:{inline_keyboard:[[{text:'✅ Опублікувати',callback_data:`pub:${id}`},{text:'❌ Скасувати',callback_data:`cancel:${id}`}]]}});
}
async function publishPending(env,chat,id,auto=false){
  const row=await getPending(env,id,chat);if(!row)return send(env,chat,'⚠️ Цей попередній перегляд уже неактуальний.');
  const payload=JSON.parse(row.payload_json);
  if(payload.type==='water'){
    await saveHistory(env,payload.date||localNow().date,'water_update','Оновлення резервного графіка води');await setWaterIntervals(env,payload.intervals,payload.sourceText||'',payload.date||localNow().date);const summary=`💧 Резервний графік води з ${humanDate(payload.date||localNow().date)}: ${formatIntervals(payload.intervals)}`;await logChange(env,null,summary);await deletePending(env,id);await refreshPublications(env,true);return send(env,chat,`✅ Опубліковано.\n${summary}`,{reply_markup:KB});
  }
  if(payload.items.some(item=>item.group!==WATER_POWER_GROUP&&item.group!=='2.2')){
    await deletePending(env,id);
    return send(env,chat,`⚠️ Підгрупу насосів змінено на ${WATER_POWER_GROUP}. Перешли актуальний графік.`);
  }
  const before=await loadDay(env,payload.date);await saveHistory(env,payload.date,'schedule_update','Перед оновленням графіка');for(const item of payload.items)await saveScheduleGroup(env,payload.date,item.group,item.intervals,item.possibleIntervals||[],payload.sourceText||'');const after=await loadDay(env,payload.date),summary=diffText(before,after,payload.date);await logChange(env,payload.date,summary.replace(/<[^>]+>/g,''));await deletePending(env,id);await refreshPublications(env,true);return send(env,chat,`✅ <b>Опубліковано</b>${auto?' автоматично':''}.\n📌 Закріплене табло синхронізовано.\n\n${summary}`,{reply_markup:KB});
}

async function showDay(env,chat,date,withNow){const a=await loadDay(env,date);if(!a)return send(env,chat,`📅 <b>${humanDate(date)}</b>\nГрафік ще не завантажено.`,{reply_markup:KB});const now=localNow(),[manual,power,community]=await Promise.all([getManualWaterStatus(env),getEffectivePowerStatus(env),withNow&&date===now.date?getCommunityWaterReports(env):Promise.resolve(null)]),manualView={...manual,updatedLabel:fmtUpdated(manual?.updatedAt,TZ)},powerView={...power,updatedLabel:fmtUpdated(power?.updatedAt,TZ)};let s=withNow&&date===now.date?`${nowBlock(a,now.minute,manualView,powerView,now.date,communityWaterLine(community))}\n\n`:'';s+=dayBlock(date===now.date?'СЬОГОДНІ':'ЗАВТРА',date,a,fmtUpdated(a.updatedAt,TZ));return send(env,chat,s,{reply_markup:KB});}
async function showRaw(env,chat,date){const a=await loadDay(env,date);if(!a)return send(env,chat,'Графік ще не завантажено.',{reply_markup:KB});let s=`📋 <b>${humanDate(date)}</b>\n${WATER_POWER_GROUP} відключення: ${formatIntervals(a.pumpOutages)}\n2.2 відключення: ${formatIntervals(a.off22)}`;if(a.pumpPossibleOutages.length||a.possible22.length)s+=`\n\n🟡 Можливі:\n${WATER_POWER_GROUP}: ${formatIntervals(a.pumpPossibleOutages)}\n2.2: ${formatIntervals(a.possible22)}`;return send(env,chat,s,{reply_markup:KB});}

async function communityWaterMenu(env,chat,msgId=null){
  const stats=await getCommunityWaterReports(env),last=reportTimeKyiv(stats.latestAt);
  const details=last?'\n🕒 Останнє повідомлення: <b>'+last+'</b>':'';
  const text='💧 <b>Стан води • Чабани</b>\n\n'+communityWaterLine(stats)+details+
    '\n\nОцінка за повідомленнями різних користувачів за останні 45 хвилин. Один користувач враховується один раз. Для висновку потрібно хоча б 2 узгоджені повідомлення.'+
    '\n\n⚠️ Це слова мешканців, а не перевірений стан водопроводу. У різних будинках вода може бути по-різному.'+
    '\n\n<b>Як зараз у вас?</b>';
  const kb={inline_keyboard:[
    [{text:'💧 Вода є',callback_data:'wr:on'},{text:'🚱 Води немає',callback_data:'wr:off'}],
    [{text:'🔄 Оновити повідомлення',callback_data:'wr:view'}],
    [{text:'⬅️ На головну',callback_data:'menu:home'}]
  ]};
  return msgId?edit(env,chat,msgId,text,kb):send(env,chat,text,{reply_markup:kb});
}

async function adminMenu(env,chat,msgId=null){
  const [auto,water,power]=await Promise.all([getSetting(env,'auto_publish','0'),getManualWaterStatus(env),getEffectivePowerStatus(env)]);
  const waterLabel=water.state==='on'?'✅ вода є':water.state==='off'?'❌ води немає':'🤖 за графіком';
  const powerLabel=power.state==='on'?`✅ світло є (${power.source==='manual'?'вручну':'факт'})`:power.state==='off'?`❌ світла немає (${power.source==='manual'?'вручну':'факт'})`:'🤖 за графіком';
  const text=`👑 <b>Адмін-панель</b>\n\nПублікація: <b>${auto==='1'?'автоматична':'через попередній перегляд'}</b>\n💧 Вода зараз: <b>${waterLabel}</b>\n⚡ Світло зараз: <b>${powerLabel}</b>\n\n🤖 Підтверджені графіки ДТЕК підтягуються автоматично кожні 5 хв.\n🔄 Ручна перевірка: /syncdtek\n\nДля ручного уточнення графіка його все ще можна переслати сюди.`;
  const kb={inline_keyboard:[
    [{text:'💧 Вода зараз',callback_data:'adm:water'},{text:'⚡ Світло зараз',callback_data:'adm:power'}],
    [{text:'📊 Аналітика',callback_data:'adm:analytics'},{text:'📊 Факт світла',callback_data:'adm:powerstats'}],
    [{text:'➕ Оновити графік',callback_data:'adm:update'}],
    [{text:'📅 Сьогодні',callback_data:'adm:today'},{text:'🌅 Завтра',callback_data:'adm:tomorrow'}],
    [{text:'🧪 Чернетка',callback_data:'adm:pending'},{text:'🧾 Останні зміни',callback_data:'adm:changes'}],
    [{text:'↩️ Відкотити',callback_data:'adm:rollback'}],
    [{text:'📌 Оновити канал',callback_data:'adm:refresh'},{text:'🩺 Статус системи',callback_data:'adm:status'}],
    [{text:`${auto==='1'?'✅':'☑️'} Автопублікація`,callback_data:'adm:auto'}]
  ]};
  return msgId?edit(env,chat,msgId,text,kb):send(env,chat,text,{reply_markup:kb});
}

async function manualWaterMenu(env,chat,msgId=null){
  const manual=await getManualWaterStatus(env);
  const label=manual.state==='on'?'✅ <b>Вода є — вручну</b>':manual.state==='off'?'❌ <b>Води немає — вручну</b>':'🤖 <b>За графіком</b>';
  const when=manual.state!=='auto'&&manual.updatedAt?`\nОновлено вручну: <b>${fmtUpdated(manual.updatedAt,TZ)}</b>`:'';
  const text=`💧 <b>Фактичний стан води</b>\n\nРежим: ${label}${when}\n\nАвтоматичний графік продовжує рахуватися завжди. Якщо виставити стан вручну, у блоці <b>ЗАРАЗ</b> буде показано фактичний ручний стан і окремо — що прогнозує графік.`;
  const kb={inline_keyboard:[
    [{text:'💧 Вода є',callback_data:'water:on'},{text:'🚱 Води немає',callback_data:'water:off'}],
    [{text:'🤖 За графіком',callback_data:'water:auto'}],
    [{text:'⬅️ Адмін-панель',callback_data:'adm:home'}]
  ]};
  return msgId?edit(env,chat,msgId,text,kb):send(env,chat,text,{reply_markup:kb});
}

async function manualPowerMenu(env,chat,msgId=null){
  const power=await getEffectivePowerStatus(env);
  let label='🤖 <b>За графіком</b>';
  let detail='';
  if(power.source==='manual'){
    label=power.state==='on'?'✅ <b>Світло є — вручну</b>':'❌ <b>Світла немає — вручну</b>';
    if(power.updatedAt)detail=`\nОновлено вручну: <b>${fmtUpdated(power.updatedAt,TZ)}</b>`;
  }else if(power.source==='channel'){
    label=power.state==='on'?'📡 <b>Світло є — факт із каналу</b>':'📡 <b>Світла немає — факт із каналу</b>';
    detail=`\nОстання фактична подія: <b>${power.eventDate===localNow().date?'':humanDate(power.eventDate)+' • '}${fmt(power.eventMinute)}</b>`;
  }
  const text=`⚡ <b>Фактичний стан світла</b>\n\nРежим: ${label}${detail}\n\n<b>Авто</b> означає: спочатку беру останню подію «Світло зникло / Світло з'явилось» із підключеного каналу. Якщо таких подій ще немає — використовую графік 2.2.\n\nРучний стан діє до наступної фактичної події з каналу або доки не натиснеш «Авто».`;
  const kb={inline_keyboard:[
    [{text:'⚡ Світло є',callback_data:'power:on'},{text:'🔴 Світла немає',callback_data:'power:off'}],
    [{text:'📡 Авто: канал → графік',callback_data:'power:auto'}],
    [{text:'📊 Події сьогодні',callback_data:'adm:powerstats'}],
    [{text:'⬅️ Адмін-панель',callback_data:'adm:home'}]
  ]};
  return msgId?edit(env,chat,msgId,text,kb):send(env,chat,text,{reply_markup:kb});
}

async function powerStatsMenu(env,chat,msgId=null){
  const n=localNow();
  const [stats,events]=await Promise.all([powerDayStats(env,n.date,n.minute),getPowerEvents(env,n.date,12)]);
  let text=`📊 <b>Фактичне світло • ${humanDate(n.date)}</b>\n`;
  if(!stats.known){
    text+='\nПоки немає зафіксованих подій. Після нових повідомлень «Світло зникло / Світло з\'явилось» статистика почне збиратися автоматично.';
  }else{
    text+=`\n⚡ Було світло: <b>${duration(stats.onMinutes)}</b>\n🔴 Без світла: <b>${duration(stats.offMinutes)}</b>\n📡 Подій зафіксовано: <b>${events.length}</b>\n\n<b>Останні перемикання:</b>`;
    for(const e of events.slice(0,8)){
      const icon=e.state==='on'?'💡':'🔴',verb=e.state==='on'?'з’явилось':'зникло',src=e.source==='manual'?'вручну':'канал';
      text+=`\n${icon} ${fmt(Number(e.event_minute))} — світло ${verb} <i>(${src})</i>`;
    }
    text+='\n\n<i>Статистика рахується за зафіксованими перемиканнями після запуску цієї функції.</i>';
  }
  const kb={inline_keyboard:[[{text:'⚡ Керування світлом',callback_data:'adm:power'}],[{text:'⬅️ Адмін-панель',callback_data:'adm:home'}]]};
  return msgId?edit(env,chat,msgId,text,kb):send(env,chat,text,{reply_markup:kb});
}


function analyticsDateStart(daysBack){
  return addDays(localNow().date,-daysBack);
}
function sourceLabel(s){
  return s==='chabany'?'📍 канал':s==='direct'?'🔗 напряму':'❔ старий/невідомо';
}
function userDisplay(u){
  const name=[u.first_name,u.last_name].filter(Boolean).join(' ').trim();
  const who=name?escapeHtml(name):`ID <code>${escapeHtml(u.chat_id)}</code>`;
  const username=u.username?` @${escapeHtml(u.username)}`:'';
  return `${who}${username}`;
}
async function analyticsHome(env,chat,msgId=null){
  const n=localNow(),start7=analyticsDateStart(6),start30=analyticsDateStart(29);
  const a=await analyticsOverview(env,env.ADMIN_TELEGRAM_ID,n.date,start7,start30);
  const p=a.profile||{},r=a.reminders||{},s=a.sent||{};
  const text=`📊 <b>Аналітика бота</b>\n\n👥 Користувачів: <b>${Number(p.total||0)}</b>\n🆕 Нових: сьогодні <b>${Number(p.new_today||0)}</b> · 7 днів <b>${Number(p.new_7||0)}</b> · 30 днів <b>${Number(p.new_30||0)}</b>\n🟢 Активні: сьогодні <b>${Number(p.active_today||0)}</b> · 7 днів <b>${Number(p.active_7||0)}</b> · 30 днів <b>${Number(p.active_30||0)}</b>\n\n📍 Прийшли з каналу: <b>${Number(p.from_channel||0)}</b>\n🔗 Напряму: <b>${Number(p.direct||0)}</b>\n❔ Старі/невідоме джерело: <b>${Number(p.unknown_source||0)}</b>\n\n🔔 Активні нагадування: <b>${Number(r.active_any||0)}</b>\n⚙️ Відкривали налаштування нагадувань: <b>${Number(p.touched_notifications||0)}</b>\n📨 Відправлено нагадувань: <b>${Number(s.total_sent||0)}</b> · сьогодні <b>${Number(s.sent_today||0)}</b>\n\n<i>Ім’я та @username старих користувачів підтягнуться, коли вони знову відкриють або використають бота.</i>`;
  const kb={inline_keyboard:[
    [{text:'👥 Користувачі',callback_data:'ana:users:0'},{text:'🔔 Нагадування',callback_data:'ana:reminders'}],
    [{text:'📅 Активність 7 днів',callback_data:'ana:activity'}],
    [{text:'⬅️ Адмін-панель',callback_data:'adm:home'}]
  ]};
  return msgId?edit(env,chat,msgId,text,kb):send(env,chat,text,{reply_markup:kb});
}

async function analyticsUsersMenu(env,chat,msgId,offset=0){
  const limit=8,data=await analyticsUsers(env,env.ADMIN_TELEGRAM_ID,limit,Math.max(0,offset));
  let text=`👥 <b>Користувачі</b> — ${data.total}\n`;
  if(!data.users.length)text+='\nНемає користувачів.';
  data.users.forEach((u,i)=>{
    const alerts=[];
    if(Number(u.water_alerts))alerts.push('💧');
    if(Number(u.both_alerts))alerts.push('⚡💧');
    if(Number(u.morning_summary))alerts.push('🌅');
    if(Number(u.evening_summary))alerts.push('🌙');
    const seen=u.last_seen_date?`${humanDate(u.last_seen_date)} ${Number.isFinite(Number(u.last_seen_minute))?fmt(Number(u.last_seen_minute)):''}`:'—';
    text+=`\n\n<b>${offset+i+1}.</b> ${userDisplay(u)}\n   ${sourceLabel(u.source)} · 🔔 ${alerts.length?alerts.join(' '):'вимкнено'}${u.lead_minutes?` · ${u.lead_minutes} хв`:''}\n   🕒 ${seen}`;
  });
  const nav=[];
  if(offset>0)nav.push({text:'⬅️',callback_data:`ana:users:${Math.max(0,offset-limit)}`});
  if(offset+limit<data.total)nav.push({text:'➡️',callback_data:`ana:users:${offset+limit}`});
  const kb={inline_keyboard:[...(nav.length?[nav]:[]),[{text:'📊 Огляд',callback_data:'ana:home'}],[{text:'⬅️ Адмін-панель',callback_data:'adm:home'}]]};
  return edit(env,chat,msgId,text,kb);
}

async function analyticsRemindersMenu(env,chat,msgId){
  const n=localNow(),a=await analyticsOverview(env,env.ADMIN_TELEGRAM_ID,n.date,analyticsDateStart(6),analyticsDateStart(29));
  const r=a.reminders||{},s=a.sent||{};
  const text=`🔔 <b>Аналітика нагадувань</b>\n\n✅ Хоч одне активне: <b>${Number(r.active_any||0)}</b>\n💧 Вода: <b>${Number(r.water_on||0)}</b>\n⚡💧 Вода + світло: <b>${Number(r.both_on||0)}</b>\n⚠️ Перед завершенням: <b>${Number(r.end_on||0)}</b>\n🌅 Ранкове зведення: <b>${Number(r.morning_on||0)}</b>\n🌙 Графік на завтра: <b>${Number(r.evening_on||0)}</b>\n\n⏱ <b>Попередження</b>\n15 хв — <b>${Number(r.lead15||0)}</b>\n30 хв — <b>${Number(r.lead30||0)}</b>\n60 хв — <b>${Number(r.lead60||0)}</b>\n\n📨 Відправлено: всього <b>${Number(s.total_sent||0)}</b> · сьогодні <b>${Number(s.sent_today||0)}</b> · 7 днів <b>${Number(s.sent_7||0)}</b>`;
  return edit(env,chat,msgId,text,{inline_keyboard:[[{text:'📊 Огляд',callback_data:'ana:home'}],[{text:'⬅️ Адмін-панель',callback_data:'adm:home'}]]});
}

async function analyticsActivityMenu(env,chat,msgId){
  const start=analyticsDateStart(6),data=await analyticsActivity(env,env.ADMIN_TELEGRAM_ID,start);
  const n=localNow(),newMap=Object.fromEntries(data.newByDay.map(x=>[x.day,Number(x.c)])),actMap=Object.fromEntries(data.activeByDay.map(x=>[x.day,Number(x.c)]));
  let text='📅 <b>Активність за 7 днів</b>\n\n';
  for(let i=6;i>=0;i--){
    const d=addDays(n.date,-i);
    text+=`${humanDate(d).slice(0,5)}  🆕 <b>${newMap[d]||0}</b> · 🟢 <b>${actMap[d]||0}</b>\n`;
  }
  text+='\n🆕 — нові користувачі\n🟢 — взаємодіяли з ботом цього дня';
  return edit(env,chat,msgId,text,{inline_keyboard:[[{text:'📊 Огляд',callback_data:'ana:home'}],[{text:'⬅️ Адмін-панель',callback_data:'adm:home'}]]});
}

async function showPending(env,chat,msgId=null){
  const row=await env.DB.prepare('SELECT * FROM pending_updates WHERE admin_chat_id=? ORDER BY id DESC LIMIT 1').bind(String(chat)).first();
  if(!row){
    const text='🧪 <b>Чернетка</b>\n\nЗараз немає графіка, що очікує публікації.';
    const kb={inline_keyboard:[[{text:'⬅️ Адмін-панель',callback_data:'adm:home'}]]};
    return msgId?edit(env,chat,msgId,text,kb):send(env,chat,text,{reply_markup:kb});
  }
  const text=`🧪 <b>Чернетка #${row.id}</b>\n\n${row.preview_text||'Попередній перегляд недоступний.'}`;
  const kb={inline_keyboard:[[{text:'✅ Опублікувати',callback_data:`pub:${row.id}`},{text:'❌ Скасувати',callback_data:`cancel:${row.id}`}],[{text:'⬅️ Адмін-панель',callback_data:'adm:home'}]]};
  return msgId?edit(env,chat,msgId,text,kb):send(env,chat,text,{reply_markup:kb});
}

async function systemStatus(env,chat,msgId){
  const now=localNow(),tomorrow=addDays(now.date,1);
  const [pubs,users,todayDay,tomorrowDay,lastSuccess,lastResult,widgetDelivery]=await Promise.all([
    env.DB.prepare('SELECT COUNT(*) AS c FROM publications').first(),
    env.DB.prepare('SELECT COUNT(*) AS c FROM notification_settings').first(),
    loadDay(env,now.date),
    loadDay(env,tomorrow),
    getSetting(env,'dtek_auto_last_success'),
    getSetting(env,'dtek_auto_last_result'),
    getWaterWidgetDelivery(env)
  ]);
  let syncText='⏳ Нову синхронізацію ще не підтверджено';
  if(lastSuccess){
    const parsed=new Date(lastSuccess);
    if(!Number.isNaN(parsed.getTime())){
      const age=Math.round((Date.now()-parsed.getTime())/60000);
      const fresh=age>=0&&age<=15;
      syncText=(fresh?'✅':'⚠️')+' Остання перевірка ДТЕК: '+
        escapeHtml(fmtUpdated(lastSuccess,TZ))+
        ' ('+Math.max(age,0)+' хв тому)';
    }
  }
  let confirmation='';
  try{
    const result=JSON.parse(lastResult||'null');
    if(result?.missing?.length)confirmation=
      '\n⏳ Без нового підтвердження: '+
      result.missing.map(humanDate).join(', ');
  }catch{}
  const text='🩺 <b>Статус системи</b>\n\n'+
    'База D1: ✅\n'+
    '💧⚡ Графік сьогодні: '+(todayDay?'✅':'❌')+'\n'+
    '🌅 Графік завтра: '+(tomorrowDay?'✅':'⏳')+'\n\n'+
    syncText+confirmation+'\n'+
    '📡 Автооновлення: '+(env.DTEK_AUTO_SYNC==='off'?'вимкнено':'кожні 5 хв')+'\n\n'+
    'Підключених каналів/груп: <b>'+(pubs?.c||0)+'</b>\n'+
    'Користувачів сповіщень: <b>'+(users?.c||0)+'</b>\n\n'+
    'Картка води: '+(env.WATER_WIDGET_ENABLED==='off'?'вимкнена':widgetDelivery?.status==='sent'?'✅ Telegram підтвердив надсилання':widgetDelivery?.status==='blocked'?'⛔ Telegram обмежив доступ':widgetDelivery?.status==='failed'?'⚠️ Помилка надсилання':'ще немає підтвердженого надсилання')+
    (widgetDelivery?.code?'\n<code>'+escapeHtml(widgetDelivery.code)+'</code>':'');
  return edit(env,chat,msgId,text,{
    inline_keyboard:[[{text:'⬅️ Назад',callback_data:'adm:home'}]]
  });
}
async function changesMenu(env,chat,msgId){const rows=await recentChanges(env,5);let s='🧾 <b>Останні зміни</b>\n';if(!rows.length)s+='\nПоки немає.';else for(const r of rows)s+=`\n\n${r.schedule_date?humanDate(r.schedule_date):'Вода'}\n${escapeHtml(r.summary_text).slice(0,700)}`;return edit(env,chat,msgId,s,{inline_keyboard:[[{text:'⬅️ Назад',callback_data:'adm:home'}]]});}
async function rollbackMenu(env,chat,msgId){const rows=await recentHistory(env,5),kb=rows.map(r=>[{text:`↩️ #${r.id} ${r.schedule_date?humanDate(r.schedule_date):''}`,callback_data:`rb:${r.id}`}]);kb.push([{text:'⬅️ Назад',callback_data:'adm:home'}]);return edit(env,chat,msgId,'↩️ <b>Відкат</b>\nОберіть попередню версію:',{inline_keyboard:kb});}
async function replaceWithDay(env,chat,msgId,date){const a=await loadDay(env,date),text=a?dayBlock(date===localNow().date?'СЬОГОДНІ':'ЗАВТРА',date,a,fmtUpdated(a.updatedAt,TZ)):`📅 ${humanDate(date)}\nГрафік ще не завантажено.`;return edit(env,chat,msgId,text,{inline_keyboard:[[{text:'⬅️ Назад',callback_data:'adm:home'}]]});}

async function callback(q,env){
  const chat=String(q.message?.chat?.id||'');if(!chat)return;const admin=isAdminUser(q.from?.id,env);if(q.message?.chat?.type!=='private')return answer(env,q.id);await ensureUser(env,chat);await trackUserProfile(env,q.from,null);const d=q.data||'';
  if(d==='menu:home'){
    await answer(env,q.id);
    return showPublicHome(env,chat);
  }
  const schedule=d.match(/^menu:(water|power):(today|tomorrow)$/);
  if(schedule){
    await answer(env,q.id);
    return showPublicSchedule(env,chat,schedule[1],schedule[2],q.message.message_id);
  }
  if(d==='wr:view'){await answer(env,q.id);return communityWaterMenu(env,chat,q.message.message_id);}
  if(d==='wr:on'||d==='wr:off'){
    if(!q.from?.id)return answer(env,q.id,'Не можу визначити користувача');
    const saved=await saveCommunityWaterReport(env,q.from.id,d==='wr:on'?'on':'off');
    await answer(env,q.id,saved?'Дякуємо! Враховано.':'Ви вже повідомляли нещодавно.');
    await communityWaterMenu(env,chat,q.message.message_id);
    if(saved)await refreshPublications(env);
    return;
  }
  if(d.startsWith('pub:')){await answer(env,q.id);if(!admin)return;return publishPending(env,chat,d.split(':')[1]);}
  if(d.startsWith('cancel:')){if(!admin)return answer(env,q.id,'Недоступно');await deletePending(env,d.split(':')[1]);await answer(env,q.id,'Скасовано');return edit(env,chat,q.message.message_id,'❌ Публікацію скасовано.',null);}
  if(d.startsWith('adm:')){if(!admin){await answer(env,q.id,'Недоступно');return;}await answer(env,q.id);const a=d.split(':')[1];if(a==='home')return adminMenu(env,chat,q.message.message_id);if(a==='water')return manualWaterMenu(env,chat,q.message.message_id);if(a==='power')return manualPowerMenu(env,chat,q.message.message_id);if(a==='powerstats')return powerStatsMenu(env,chat,q.message.message_id);if(a==='analytics')return analyticsHome(env,chat,q.message.message_id);if(a==='update')return edit(env,chat,q.message.message_id,'➕ <b>Оновлення графіка</b>\n\nПросто перешли сюди нове повідомлення з графіком або змінами. Я спочатку покажу попередній перегляд і різницю.',{inline_keyboard:[[{text:'⬅️ Назад',callback_data:'adm:home'}]]});if(a==='today')return replaceWithDay(env,chat,q.message.message_id,localNow().date);if(a==='tomorrow')return replaceWithDay(env,chat,q.message.message_id,addDays(localNow().date,1));if(a==='pending')return showPending(env,chat,q.message.message_id);if(a==='changes')return changesMenu(env,chat,q.message.message_id);if(a==='rollback')return rollbackMenu(env,chat,q.message.message_id);if(a==='refresh'){await refreshPublications(env,true);return edit(env,chat,q.message.message_id,'✅ Закріплене табло оновлено.',{inline_keyboard:[[{text:'⬅️ Назад',callback_data:'adm:home'}]]});}if(a==='status')return systemStatus(env,chat,q.message.message_id);if(a==='auto'){const cur=await getSetting(env,'auto_publish','0');await setSetting(env,'auto_publish',cur==='1'?'0':'1');return adminMenu(env,chat,q.message.message_id);}}
  if(d.startsWith('rb:')){if(!admin)return answer(env,q.id,'Недоступно');await answer(env,q.id);const id=d.split(':')[1];return edit(env,chat,q.message.message_id,`⚠️ Відкотити графік до версії <b>#${id}</b>?`,{inline_keyboard:[[{text:'✅ Так, відкотити',callback_data:`rbc:${id}`},{text:'❌ Ні',callback_data:'adm:rollback'}]]});}
  if(d.startsWith('rbc:')){if(!admin)return;await answer(env,q.id);const id=d.split(':')[1],snap=await restoreHistory(env,id);if(!snap)return edit(env,chat,q.message.message_id,'❌ Версію не знайдено.',null);await refreshPublications(env,true);return edit(env,chat,q.message.message_id,`✅ Відкат виконано для ${humanDate(snap.date)}.`,{inline_keyboard:[[{text:'⬅️ Адмін-панель',callback_data:'adm:home'}]]});}
  if(d.startsWith('water:')){
    if(!admin)return answer(env,q.id,'Недоступно');
    const state=d.split(':')[1];
    if(!['on','off','auto'].includes(state))return answer(env,q.id,'Невідомий режим');
    await setManualWaterStatus(env,state);
    const label=state==='on'?'💧 Вода є (вручну)':state==='off'?'🚱 Води немає (вручну)':'🤖 Повернуто автоматичний стан за графіком';
    await logChange(env,localNow().date,label);
    await refreshPublications(env,true);
    await answer(env,q.id,'Оновлено');
    return manualWaterMenu(env,chat,q.message.message_id);
  }
  if(d.startsWith('power:')){
    if(!admin)return answer(env,q.id,'Недоступно');
    const state=d.split(':')[1];
    if(!['on','off','auto'].includes(state))return answer(env,q.id,'Невідомий режим');
    const effective=await setManualPowerStatus(env,state);
    const label=state==='on'?'⚡ Світло є (вручну)':state==='off'?'🔴 Світла немає (вручну)':effective.source==='channel'?'📡 Авто: використовую останній факт із каналу':'🤖 Авто: використовую графік 2.2';
    await logChange(env,localNow().date,label);
    await refreshPublications(env,true);
    await answer(env,q.id,'Оновлено');
    return manualPowerMenu(env,chat,q.message.message_id);
  }
  if(d.startsWith('ana:')){
    if(!admin)return answer(env,q.id,'Недоступно');
    await answer(env,q.id);
    const parts=d.split(':');
    if(parts[1]==='home')return analyticsHome(env,chat,q.message.message_id);
    if(parts[1]==='users')return analyticsUsersMenu(env,chat,q.message.message_id,Number(parts[2]||0));
    if(parts[1]==='reminders')return analyticsRemindersMenu(env,chat,q.message.message_id);
    if(parts[1]==='activity')return analyticsActivityMenu(env,chat,q.message.message_id);
  }
  if(d.startsWith('n:')){await markNotificationsTouched(env,chat);await answer(env,q.id);return notificationCallback(env,chat,q.message.message_id,d);}
}
