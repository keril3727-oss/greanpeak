(()=>{
const $=id=>document.getElementById(id);
const tg=window.Telegram&&window.Telegram.WebApp;
tg?.ready();tg?.expand();
const initData=tg?.initData||"";
let isAdmin=false,isPremium=false,contest=null,myEntry=null,selectedFile=null;
const contestOpen=()=>contest?.status==="active"&&contest?.ends_at&&Date.now()<new Date(contest.ends_at).getTime();
const esc=s=>String(s??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
async function api(action,data={}){
 const r=await fetch("/api/outfit-battle",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({action,initData,...data})});
 const d=await r.json().catch(()=>({error:"Ошибка ответа сервера"}));
 if(!r.ok)throw new Error(d.error||"Ошибка запроса ("+r.status+")");
 return d;
}
function showStatus(){
 const el=$("contestStatus");
 if(!contest){el.textContent="Не удалось загрузить данные конкурса.";return}
 if(contest.status==="draft"){el.textContent="Конкурс скоро начнётся — ждём запуска администратором.";return}
 if(contest.status==="finished"){el.textContent="Конкурс завершён. Итоговый рейтинг ниже.";return}
 const end=new Date(contest.ends_at).getTime(),left=end-Date.now();
 if(left<=0){el.textContent="Время конкурса закончилось. Ожидаем подведение итогов.";return}
 const days=Math.floor(left/86400000),hours=Math.floor((left%86400000)/3600000),mins=Math.floor((left%3600000)/60000);
 el.textContent="До окончания: "+days+" дн. "+hours+" ч. "+mins+" мин.";
}
function drawLeaderboard(rows){
 const el=$("leaderboard");
 if(!rows?.length){el.innerHTML='<div class="empty">Пока нет участников. Стань первым!</div>';return}
 el.innerHTML=rows.map((x,i)=>{
 const name=x.first_name||"Участник";
 const score=x.score===null||x.score===undefined?'<span class="score pending">Ожидает оценки</span>':'<span class="score">'+Number(x.score).toFixed(1)+'/10</span>';
 const rankClass=i===0?"gold":i===1?"silver":i===2?"bronze":"";
 return '<article class="entry"><div class="rank '+rankClass+'">'+(i+1)+'</div><img src="'+esc(x.photo_url)+'" alt="Образ участника"><div><div class="entry-name">'+esc(name)+'</div><div class="entry-meta">Участник конкурса</div></div>'+score+'</article>';
 }).join("");
}
function drawAdmin(rows){
 const el=$("adminEntries");
 if(!rows?.length){el.innerHTML='<div class="empty">Заявок пока нет.</div>';return}
 el.innerHTML=rows.map(x=>{
 const name=x.first_name||"Участник";
 const val=x.score===null||x.score===undefined?"":Number(x.score).toFixed(1);
 return '<article class="admin-entry"><img src="'+esc(x.photo_url)+'" alt=""><div><strong>'+esc(name)+'</strong><small>ID: '+esc(x.telegram_user_id)+' · '+new Date(x.created_at).toLocaleString("ru-RU")+'</small><div class="score-row"><input type="number" min="0" max="10" step="0.1" value="'+val+'" placeholder="0–10" data-score="'+esc(x.telegram_user_id)+'"><button data-save-score="'+esc(x.telegram_user_id)+'">Сохранить оценку</button></div><button class="delete-entry" data-delete-entry="'+esc(x.telegram_user_id)+'">Удалить карточку</button></div></article>';
 }).join("");
}
async function load(){
 try{
  if(!initData){$("leaderboard").innerHTML='<div class="empty">Открой мини-приложение через Telegram-бота RADAR.</div>';$("submitPhoto").disabled=true;return}
  const d=await api("init");
  contest=d.contest;isAdmin=!!d.is_admin;isPremium=!!d.is_premium;myEntry=d.my_entry||null;
  $("contestStatus").textContent="";
  showStatus();
  $("adminContestStatus").textContent=contest.status==="draft"?"Конкурс ещё не запущен.":"Статус: "+(contest.status==="active"?"идёт":"завершён")+".";
  document.querySelector(".admin-tab").hidden=!isAdmin;
  $("startContest").hidden=!(isAdmin&&contest.status==="draft");
  $("finishContest").hidden=!(isAdmin&&contest.status==="active");
  drawLeaderboard(d.leaderboard||[]);
  if(!isPremium){
   $("submitStatus").textContent="🔒 Участие доступно только пользователям с активным RADAR Premium. Открой @P_radar_bot и выбери 💎 RADAR Premium.";
   $("submitPhoto").disabled=true;
   $("photo").disabled=true;$("alias").disabled=true;
  }else{
   $("photo").disabled=false;$("alias").disabled=false;
   if(myEntry){
    $("submitStatus").textContent="Твоя фотография уже участвует. Повторная заявка не нужна.";
    $("submitPhoto").disabled=true;
   }else if(!contestOpen()){
    $("submitStatus").textContent=contest.status==="draft"?"Отправка откроется после запуска конкурса.":"Конкурс завершён.";
    $("submitPhoto").disabled=true;
   }else{$("submitStatus").textContent="Можно отправить одну фотографию."; $("submitPhoto").disabled=!selectedFile}
  }
  if(isAdmin)drawAdmin(d.admin_entries||[]);
 }catch(e){$("leaderboard").innerHTML='<div class="empty">'+esc(e.message)+'</div>'}
}
async function compress(file){
 const bmp=await createImageBitmap(file);
 const scale=Math.min(1,1440/Math.max(bmp.width,bmp.height));
 const canvas=document.createElement("canvas");
 canvas.width=Math.round(bmp.width*scale);canvas.height=Math.round(bmp.height*scale);
 const ctx=canvas.getContext("2d");ctx.drawImage(bmp,0,0,canvas.width,canvas.height);bmp.close();
 const blob=await new Promise(resolve=>canvas.toBlob(resolve,"image/jpeg",.78));
 if(!blob)throw new Error("Не удалось обработать фото.");
 if(blob.size>1500000)throw new Error("Фото слишком большое. Выбери другое изображение.");
 return await new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(String(reader.result).split(",")[1]);reader.onerror=()=>reject(new Error("Не удалось прочитать фото."));reader.readAsDataURL(blob)});
}
$("photo").addEventListener("change",()=>{
 const file=$("photo").files?.[0];selectedFile=file||null;
 if(file){$("preview").src=URL.createObjectURL(file);$("preview").hidden=false;$("submitPhoto").disabled=!(isPremium&&contestOpen()&&!myEntry);$("submitStatus").textContent="Фото выбрано. Нажми «Отправить на конкурс»."}
 else{$("preview").hidden=true;$("submitPhoto").disabled=true}
});
$("submitPhoto").onclick=async()=>{
 if(!selectedFile)return;
 $("submitPhoto").disabled=true;$("submitStatus").textContent="Подготавливаем фото и отправляем…";
 try{const alias=$("alias").value.trim();
 if(alias.length<2||alias.length>24){$("submitStatus").textContent="Укажи псевдоним от 2 до 24 символов."; $("submitPhoto").disabled=false;return}
 const image=await compress(selectedFile);await api("submit",{image_base64:image,alias});$("submitStatus").textContent="Готово! Твоя заявка добавлена в рейтинг.";$("photo").value="";selectedFile=null;await load()}
 catch(e){$("submitStatus").textContent=e.message;$("submitPhoto").disabled=false}
};
$("refresh").onclick=load;
document.querySelector(".tabs").addEventListener("click",e=>{
 const b=e.target.closest("[data-tab]");if(!b)return;
 document.querySelectorAll(".tab").forEach(x=>x.classList.toggle("active",x===b));
 document.querySelectorAll(".view").forEach(x=>x.classList.toggle("active",x.id===b.dataset.tab));
});
$("startContest").onclick=async()=>{
 if(!confirm("Запустить конкурс на 14 дней с призом 1 000 Stars?"))return;
 $("startContest").disabled=true;
 try{await api("admin_start");await load()}catch(e){$("adminContestStatus").textContent=e.message;$("startContest").disabled=false}
};
$("finishContest").onclick=async()=>{
 if(!confirm("Завершить конкурс сейчас?"))return;
 try{await api("admin_finish");await load()}catch(e){$("adminContestStatus").textContent=e.message}
};
$("adminEntries").addEventListener("click",async e=>{
 const del=e.target.closest("[data-delete-entry]");
 if(del){
  const id=del.dataset.deleteEntry;
  if(!confirm("Удалить карточку этого участника из конкурса? Фото тоже будет удалено."))return;
  del.disabled=true;
  try{await api("admin_delete",{telegram_user_id:id});$("adminContestStatus").textContent="Карточка удалена.";await load()}
  catch(err){$("adminContestStatus").textContent=err.message;del.disabled=false}
  return;
 }
 const b=e.target.closest("[data-save-score]");if(!b)return;
 const id=b.dataset.saveScore,input=document.querySelector('[data-score="'+id+'"]'),score=Number(input.value);
 if(input.value.trim()===""||!Number.isFinite(score)||score<0||score>10){$("adminContestStatus").textContent="Укажи оценку от 0 до 10.";return}
 b.disabled=true;
 try{await api("admin_score",{telegram_user_id:id,score});$("adminContestStatus").textContent="Оценка сохранена." ;await load()}
 catch(err){$("adminContestStatus").textContent=err.message;b.disabled=false}
});
load();
setInterval(showStatus,30000);
})();