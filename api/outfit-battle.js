const crypto = require("crypto");
const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const SUPABASE_URL = String(process.env.SUPABASE_URL || "").replace(/\/+$/, "");
const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_KEY;
const ADMIN_ID = "8785362269";
const BUCKET = "radar-outfit-battle";

function response(res,status,data){return res.status(status).json(data)}
function secureEqual(a,b){const x=Buffer.from(String(a||""));const y=Buffer.from(String(b||""));return x.length===y.length&&crypto.timingSafeEqual(x,y)}
function verifyInitData(initData){
 if(!BOT_TOKEN)throw new Error("Бот не настроен.");
 if(!initData||typeof initData!=="string")throw new Error("Открой приложение через Telegram.");
 const params=new URLSearchParams(initData);
 const hash=params.get("hash");if(!hash)throw new Error("Не удалось проверить Telegram.");
 params.delete("hash");
 const dataCheck=[...params.entries()].sort((a,b)=>a[0].localeCompare(b[0])).map(([k,v])=>k+"="+v).join("\n");
 const secret=crypto.createHmac("sha256","WebAppData").update(BOT_TOKEN).digest();
 const calculated=crypto.createHmac("sha256",secret).update(dataCheck).digest("hex");
 if(!secureEqual(hash,calculated))throw new Error("Проверка Telegram не пройдена. Открой приложение заново.");
 const authDate=Number(params.get("auth_date")||0);
 if(!authDate||Math.floor(Date.now()/1000)-authDate>86400)throw new Error("Сессия Telegram устарела. Закрой и снова открой приложение.");
 let user;try{user=JSON.parse(params.get("user")||"{}")}catch{throw new Error("Не удалось прочитать профиль Telegram.")}
 if(!user.id)throw new Error("Telegram не передал ID пользователя.");
 return user;
}
async function sb(path,options={}){
 const headers=Object.assign({"apikey":SERVICE_KEY,"Authorization":"Bearer "+SERVICE_KEY},options.headers||{});
 const r=await fetch(SUPABASE_URL+path,Object.assign({},options,{headers}));
 const text=await r.text();let data=null;try{data=text?JSON.parse(text):null}catch{data={message:text}}
 if(!r.ok)throw new Error(data?.message||data?.error||("Ошибка базы данных ("+r.status+")"));
 return data;
}
async function ensureBucket(){
 const r=await fetch(SUPABASE_URL+"/storage/v1/bucket",{method:"POST",headers:{"apikey":SERVICE_KEY,"Authorization":"Bearer "+SERVICE_KEY,"Content-Type":"application/json"},body:JSON.stringify({id:BUCKET,name:BUCKET,public:true,file_size_limit:1600000,allowed_mime_types:["image/jpeg"]})});
 if(r.ok||r.status===409)return;
 const t=await r.text();if(/already exists|duplicate/i.test(t))return;
 throw new Error("Не удалось подготовить хранилище фото.");
}
async function premiumStatus(userId){
 const rows=await sb("/rest/v1/rpc/radar_is_premium",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({p_telegram_user_id:Number(userId)})});
 return !!rows?.active;
}
async function config(){
 const rows=await sb("/rest/v1/radar_outfit_battle_config?select=*&id=eq.true&limit=1");
 return rows?.[0]||{status:"draft",prize_stars:1000,starts_at:null,ends_at:null};
}
async function entries(){
 const rows=await sb("/rest/v1/radar_outfit_battle_entries?select=telegram_user_id,username,first_name,photo_path,score,score_note,created_at&order=score.desc.nullslast,created_at.asc&limit=200");
 return (rows||[]).map(x=>Object.assign({},x,{first_name:x.username?"Участник":x.first_name,photo_url:SUPABASE_URL+"/storage/v1/object/public/"+BUCKET+"/"+x.photo_path.split("/").map(encodeURIComponent).join("/")}));
}
function admin(user){return String(user.id)===ADMIN_ID}
async function main(req,res){
 if(req.method!=="POST")return response(res,405,{error:"Метод не поддерживается."});
 if(!SUPABASE_URL||!SERVICE_KEY)return response(res,503,{error:"База конкурса не настроена."});
 try{
  const body=req.body||{};
  const user=verifyInitData(body.initData);
  const isAdmin=admin(user);
  const isPremium=isAdmin?true:await premiumStatus(user.id);
  const action=String(body.action||"");
  if(action==="init"){
   const c=await config();
   if(c.status==="active"&&c.ends_at&&Date.now()>new Date(c.ends_at).getTime()){
    await sb("/rest/v1/radar_outfit_battle_config?id=eq.true",{method:"PATCH",headers:{"Content-Type":"application/json","Prefer":"return=minimal"},body:JSON.stringify({status:"finished",updated_at:new Date().toISOString()})});
    c.status="finished";
   }
   const all=await entries();
   const own=all.find(x=>String(x.telegram_user_id)===String(user.id))||null;
   return response(res,200,{contest:c,is_admin:isAdmin,is_premium:isPremium,my_entry:own?{score:own.score,created_at:own.created_at}:null,leaderboard:all.map(({telegram_user_id,username,score_note,...x})=>x),admin_entries:isAdmin?all:undefined});
  }
  if(action==="submit"){
   if(!isPremium)return response(res,403,{error:"Участвовать в RADAR OUTFIT BATTLE могут только пользователи с активным RADAR Premium. Открой @P_radar_bot и выбери 💎 RADAR Premium."});
   const c=await config();
   if(c.status!=="active"||!c.ends_at||Date.now()>new Date(c.ends_at).getTime())return response(res,409,{error:"Приём заявок сейчас закрыт."});
   const existing=await sb("/rest/v1/radar_outfit_battle_entries?select=telegram_user_id&telegram_user_id=eq."+encodeURIComponent(user.id)+"&limit=1");
   if(existing.length)return response(res,409,{error:"Ты уже отправил фото. Повторная заявка не нужна."});
   const raw=String(body.image_base64||"").replace(/^data:image\/jpeg;base64,/i,"");
   if(!/^[A-Za-z0-9+/]+={0,2}$/.test(raw))return response(res,400,{error:"Не удалось прочитать фотографию."});
   const bytes=Buffer.from(raw,"base64");
   if(!bytes.length||bytes.length>1500000)return response(res,413,{error:"Фото должно быть меньше 1,5 МБ."});
   await ensureBucket();
   const path=String(user.id)+"/"+Date.now()+".jpg";
   const uploaded=await fetch(SUPABASE_URL+"/storage/v1/object/"+BUCKET+"/"+path,{method:"POST",headers:{"apikey":SERVICE_KEY,"Authorization":"Bearer "+SERVICE_KEY,"Content-Type":"image/jpeg","x-upsert":"false"},body:bytes});
   if(!uploaded.ok)throw new Error("Не удалось сохранить фотографию.");
   try{
    const alias=String(body.alias||"").trim();
    if(alias.length<2||alias.length>24||/[<>\u0000-\u001f]/.test(alias))throw new Error("Псевдоним должен содержать от 2 до 24 символов.");
    await sb("/rest/v1/radar_outfit_battle_entries",{method:"POST",headers:{"Content-Type":"application/json","Prefer":"return=minimal"},body:JSON.stringify({telegram_user_id:user.id,username:null,first_name:alias,photo_path:path})});
   }catch(e){
    await fetch(SUPABASE_URL+"/storage/v1/object/"+BUCKET+"/"+path,{method:"DELETE",headers:{"apikey":SERVICE_KEY,"Authorization":"Bearer "+SERVICE_KEY}});
    throw e;
   }
   return response(res,200,{ok:true});
  }
  if(action==="admin_list"||action==="admin_start"||action==="admin_finish"||action==="admin_score"||action==="admin_delete"){
   if(!isAdmin)return response(res,403,{error:"Доступ только для администратора."});
   if(action==="admin_list")return response(res,200,{contest:await config(),entries:await entries()});
   if(action==="admin_start"){
    const c=await config();if(c.status!=="draft")return response(res,409,{error:"Конкурс уже запускался."});
    const start=new Date(),end=new Date(start.getTime()+14*24*60*60*1000);
    await sb("/rest/v1/radar_outfit_battle_config?id=eq.true",{method:"PATCH",headers:{"Content-Type":"application/json","Prefer":"return=minimal"},body:JSON.stringify({status:"active",starts_at:start.toISOString(),ends_at:end.toISOString(),updated_at:start.toISOString()})});
    return response(res,200,{ok:true,starts_at:start.toISOString(),ends_at:end.toISOString()});
   }
   if(action==="admin_finish"){
    await sb("/rest/v1/radar_outfit_battle_config?id=eq.true",{method:"PATCH",headers:{"Content-Type":"application/json","Prefer":"return=minimal"},body:JSON.stringify({status:"finished",updated_at:new Date().toISOString()})});
    return response(res,200,{ok:true});
   }
   if(action==="admin_score"){
    const id=String(body.telegram_user_id||"");
    const score=Number(body.score);
    if(!/^\d{4,20}$/.test(id)||!Number.isFinite(score)||score<0||score>10)return response(res,400,{error:"Оценка должна быть от 0 до 10."});
    await sb("/rest/v1/radar_outfit_battle_entries?telegram_user_id=eq."+encodeURIComponent(id),{method:"PATCH",headers:{"Content-Type":"application/json","Prefer":"return=minimal"},body:JSON.stringify({score:Math.round(score*10)/10,updated_at:new Date().toISOString()})});
    return response(res,200,{ok:true});
   }
   if(action==="admin_delete"){
    const id=String(body.telegram_user_id||"");
    if(!/^\d{4,20}$/.test(id))return response(res,400,{error:"Некорректный ID участника."});
    const rows=await sb("/rest/v1/radar_outfit_battle_entries?select=telegram_user_id,photo_path&telegram_user_id=eq."+encodeURIComponent(id)+"&limit=1");
    if(!rows.length)return response(res,404,{error:"Карточка уже удалена."});
    await sb("/rest/v1/radar_outfit_battle_entries?telegram_user_id=eq."+encodeURIComponent(id),{method:"DELETE",headers:{"Prefer":"return=minimal"}});
    const objectPath=String(rows[0].photo_path||"").split("/").map(encodeURIComponent).join("/");
    if(objectPath){
     const removed=await fetch(SUPABASE_URL+"/storage/v1/object/"+BUCKET+"/"+objectPath,{method:"DELETE",headers:{"apikey":SERVICE_KEY,"Authorization":"Bearer "+SERVICE_KEY}});
     if(!removed.ok&&removed.status!==404)return response(res,200,{ok:true,warning:"Карточка удалена, но файл фото не удалось очистить."});
    }
    return response(res,200,{ok:true});
   }
  }
  return response(res,404,{error:"Неизвестное действие."});
 }catch(e){return response(res,400,{error:e instanceof Error?e.message:"Не удалось выполнить запрос."})}
}
module.exports=main;