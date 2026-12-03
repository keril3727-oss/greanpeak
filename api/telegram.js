const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const GEMINI_KEY = process.env.GEMINI_API_KEY;
const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_KEY;
const NEW_USERS_CHAT_ID = "-1003674295085";
const ADMIN_TELEGRAM_USER_ID = "8785362269";
const OUTFIT_WEBAPP_URL = "https://profit-radar-finances-git-radar-bot-mvp-kerilasolo.vercel.app/outfit.html";

function isAdmin(user) {
  return String(user?.id || "") === ADMIN_TELEGRAM_USER_ID || String(user?.username || "").toLowerCase() === "verpot";
}

async function trackNewUser(message) {
  if (!SUPABASE_URL || !SUPABASE_KEY || !message.from?.id) return;
  try {
    const userId = Number(message.from.id);
    const startPayload = String(message.text || "").trim().split(/\\s+/, 2)[1] || "";
    const refMatch = startPayload.match(/^ref_(\\d+)$/);
    let referredBy = refMatch ? Number(refMatch[1]) : null;
    if (!Number.isSafeInteger(referredBy) || referredBy === userId) referredBy = null;
    if (referredBy) {
      const check = await fetchWithDiagnostics(SUPABASE_URL + "/rest/v1/radar_bot_users?telegram_user_id=eq." + referredBy + "&select=telegram_user_id&limit=1", { headers: { apikey: SUPABASE_KEY, authorization: "Bearer " + SUPABASE_KEY } });
      const rows = check.ok ? await check.json() : [];
      if (!Array.isArray(rows) || !rows.length) referredBy = null;
    }
    const response = await fetchWithDiagnostics(SUPABASE_URL + "/rest/v1/radar_bot_users", {
      method: "POST",
      headers: { apikey: SUPABASE_KEY, authorization: "Bearer " + SUPABASE_KEY, "content-type": "application/json", Prefer: "resolution=ignore-duplicates,return=representation" },
      body: JSON.stringify({ telegram_user_id: userId, chat_id: message.chat.id, username: message.from.username || null, first_name: message.from.first_name || null, last_name: message.from.last_name || null, referred_by: referredBy })
    });
    if (!response.ok) throw new Error("Supabase insert failed: " + response.status);
    const inserted = await response.json();
    if (!Array.isArray(inserted) || !inserted.length) return;
    const countResponse = await fetchWithDiagnostics(SUPABASE_URL + "/rest/v1/radar_bot_users?select=telegram_user_id", { method: "HEAD", headers: { apikey: SUPABASE_KEY, authorization: "Bearer " + SUPABASE_KEY, Prefer: "count=exact", Range: "0-0" } });
    const total = (countResponse.headers.get("content-range") || "").split("/")[1] || "—";
    const name = [message.from.first_name, message.from.last_name].filter(Boolean).join(" ") || "не указано";
    const username = message.from.username ? "@" + message.from.username : "не указан";
    let refLine = "";
    if (referredBy) {
      const rr = await fetchWithDiagnostics(SUPABASE_URL + "/rest/v1/radar_bot_users?telegram_user_id=eq." + referredBy + "&select=username,first_name&limit=1", { headers: { apikey: SUPABASE_KEY, authorization: "Bearer " + SUPABASE_KEY } });
      const refs = rr.ok ? await rr.json() : [];
      refLine = "\nПригласил: " + (refs[0]?.username ? "@" + refs[0].username : (refs[0]?.first_name || "ID " + referredBy));
    }
    await say(NEW_USERS_CHAT_ID, "🆕 Новый пользователь RADAR\nИмя: " + name + "\nUsername: " + username + "\nID: " + userId + refLine + "\nВсего пользователей: " + total);
  } catch (error) { console.error("RADAR user tracking error:", error.message); }
}

async function getReferralCount(userId) {
  const response = await fetchWithDiagnostics(SUPABASE_URL + "/rest/v1/radar_bot_users?referred_by=eq." + Number(userId) + "&select=telegram_user_id", { method: "HEAD", headers: { apikey: SUPABASE_KEY, authorization: "Bearer " + SUPABASE_KEY, Prefer: "count=exact", Range: "0-0" } });
  if (!response.ok) throw new Error("Не удалось получить статистику приглашений");
  const count = Number((response.headers.get("content-range") || "").split("/")[1]);
  return Number.isFinite(count) ? count : 0;
}

async function getReferralLeaderboard() {
  return supabaseRpc("radar_referral_leaderboard", {});
}

function referralLink(userId) {
  return "https://t.me/P_radar_bot?start=ref_" + Number(userId);
}

const tg = (method) => "https://api.telegram.org/bot" + BOT_TOKEN + "/" + method;

async function fetchWithDiagnostics(url, options = {}) {
  try {
    return await globalThis.fetch(url, options);
  } catch (error) {
    let host = "unknown-host";
    try { host = new URL(url).hostname; } catch (_) {}
    const method = String(options.method || "GET").toUpperCase();
    const detail = error && (error.cause?.code || error.code || error.message) || "unknown network error";
    const wrapped = new Error("Network request failed [" + method + " " + host + "]: " + detail);
    wrapped.cause = error;
    throw wrapped;
  }
}

async function telegram(method, payload) {
  const r = await fetchWithDiagnostics(tg(method), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload)
  });
  const data = await r.json();
  if (!r.ok || !data.ok) throw new Error(data.description || ("Telegram " + method + " failed"));
  return data.result;
}

async function broadcastPost(postText, photoFileId) {
  if (!SUPABASE_URL || !SUPABASE_KEY) throw new Error("База пользователей не настроена");
  let sent = 0;
  let failed = 0;
  let offset = 0;
  while (true) {
    const response = await fetchWithDiagnostics(SUPABASE_URL + "/rest/v1/radar_bot_users?select=chat_id&order=telegram_user_id.asc", {
      headers: { apikey: SUPABASE_KEY, authorization: "Bearer " + SUPABASE_KEY, Range: offset + "-" + (offset + 499) }
    });
    if (!response.ok) throw new Error("Не удалось загрузить список пользователей");
    const users = await response.json();
    if (!Array.isArray(users) || users.length === 0) break;
    for (const user of users) {
      if (!user.chat_id) continue;
      try {
        if (photoFileId) {
          await telegram("sendPhoto", { chat_id: user.chat_id, photo: photoFileId, ...(postText ? { caption: postText } : {}) });
        } else {
          await say(user.chat_id, postText);
        }
        sent++;
      } catch (error) {
        failed++;
        console.error("RADAR post delivery failed:", error.message);
      }
      await new Promise(resolve => setTimeout(resolve, 40));
    }
    offset += users.length;
    if (users.length < 500) break;
  }
  return { sent, failed };
}

async function say(chatId, text, replyMarkup) {
  return telegram("sendMessage", {
    chat_id: chatId, text,
    ...(replyMarkup ? { reply_markup: replyMarkup } : {})
  });
}

function keyboard() {
  return { keyboard: [[{ text: "🔎 Найти по фото" }], [{ text: "🔤 Поиск юзернеймов" }], [{ text: "⭐ Оценить ник" }], [{ text: "💎 RADAR Premium" }], [{ text: "🏆 OUTFIT BATTLE", web_app: { url: OUTFIT_WEBAPP_URL } }], [{ text: "ℹ️ Помощь" }]], resize_keyboard: true };
}

function startKeyboard() {
  return { keyboard: [[{ text: "☰ Меню" }]], resize_keyboard: true, is_persistent: true };
}

async function identifyImage(bytes, mimeType) {
  if (!GEMINI_KEY) throw new Error("GEMINI_KEY_MISSING");
  const base64 = Buffer.from(bytes).toString("base64");
  const prompt = [
    "Ты эксперт по визуальной идентификации одежды, обуви, сумок и аксессуаров для поиска товаров в России и Беларуси.",
    "Осмотри логотипы, надписи, бирки, ярлыки, принты, форму карманов, швы, подошву, застёжки, силуэт и другие уникальные детали.",
    "Перепиши только реально читаемый текст с фото, включая артикулы и коды. Не угадывай нечитаемые символы.",
    "Определи бренд и модель только при наличии визуальных оснований. Не путай общий тип вещи с конкретной моделью. Не выдумывай артикулы.",
    "Определи также подтип товара, предполагаемый материал, принт/узор, посадку и целевую категорию (мужская/женская/детская/унисекс) только если это видно; неизвестное оставляй пустым.",
    "Разделяй наблюдения и догадки: не выводи бренд по одному лишь стилю, не считай похожий силуэт доказательством модели. Если точная модель не подтверждается, оставь model_name и model_code пустыми.",
    "Сформируй search_terms_ru как естественный запрос для магазинов РФ/РБ: бренд (если подтверждён) + тип вещи + цвет + 2-3 уникальные детали. search_terms_en — аналогичный запрос на английском.",
    "Укажи отличительные признаки, которые поддерживают идентификацию. confidence — число от 0 до 1, уверенность именно в модели, а не в категории. Для точной модели требуй читаемый артикул/название или несколько очень характерных совпадающих деталей.",
    "Верни только JSON: {",
    '\"is_identifiable\": boolean, \"brand\": string, \"model_name\": string,',
    '\"model_code\": string, \"category\": string, \"subcategory\": string,',
    '\"color\": string, \"material\": string, \"pattern\": string, \"fit\": string, \"gender\": string,',
    '\"visible_text\": string, \"distinctive_details\": [string],',
    '\"search_terms_ru\": string, \"search_terms_en\": string,',
    '\"confidence\": number, \"exact_model_confirmed\": boolean',
    "}. exact_model_confirmed=true только при сильных подтверждениях конкретной модели или артикула."
  ].join(" ");
  // Use the currently supported model; do not let an old Vercel env override select a retired model.
  const models = ["gemini-3.8-flash", "gemini-3.1-flash-lite"];
  const safeMimeType = String(mimeType || "").startsWith("image/") ? mimeType : "image/jpeg";
  let lastError = "Image recognition failed";
  for (const model of models) {
    const url = "https://generativelanguage.googleapis.com/v1beta/models/" + encodeURIComponent(model) + ":generateContent?key=" + encodeURIComponent(GEMINI_KEY);
    // Bound each provider call so Telegram webhook never hangs until Vercel's hard timeout.
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 15000);
    try {
      const r = await fetchWithDiagnostics(url, {
        method: "POST",
        signal: controller.signal,
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }, { inline_data: { mime_type: safeMimeType, data: base64 } }] }],
          generationConfig: { temperature: 0.1, responseMimeType: "application/json" }
        })
      });
      const data = await r.json();
      if (r.ok) {
        const raw = data.candidates?.[0]?.content?.parts?.map(p => p.text || "").join("") || "";
        return JSON.parse(raw.trim());
      }
      lastError = data.error?.message || "Image recognition failed";
      const temporary = r.status === 429 || r.status >= 500 || /high demand|temporar|overload/i.test(lastError);
      if (!temporary) throw new Error(lastError);
    } catch (error) {
      lastError = error.name === "AbortError" ? "Gemini request timed out" : error.message;
    } finally {
      clearTimeout(timeout);
    }
  }
  throw new Error(lastError);
}

async function getFileBytes(fileId) {
  const infoResponse = await fetchWithDiagnostics(tg("getFile") + "?file_id=" + encodeURIComponent(fileId));
  const info = await infoResponse.json();
  if (!info.ok || !info.result?.file_path) throw new Error("Не удалось получить фотографию");
  const file = await fetchWithDiagnostics("https://api.telegram.org/file/bot" + BOT_TOKEN + "/" + info.result.file_path);
  if (!file.ok) throw new Error("Не удалось скачать фотографию");
  const type = file.headers.get("content-type") || "image/jpeg";
  const bytes = await file.arrayBuffer();
  if (bytes.byteLength > 8 * 1024 * 1024) throw new Error("Фото слишком большое. Отправь изображение меньшего размера.");
  const mimeType = type.split(";")[0].startsWith("image/") ? type.split(";")[0] : "image/jpeg";
  return { bytes, mimeType };
}

function makeSearchLinks(item) {
  const clean = (v) => String(v || "").replace(/\\s+/g, " ").trim();
  const brand = clean(item.brand);
  const model = clean(item.model_name);
  const code = clean(item.model_code);
  const category = clean(item.subcategory || item.category);
  const color = clean(item.color);
  const material = clean(item.material);
  const pattern = clean(item.pattern);
  const ru = clean(item.search_terms_ru);
  const details = Array.isArray(item.distinctive_details) ? item.distinctive_details.filter(Boolean).slice(0, 2).join(" ") : "";
  // Do not label an unverified guess as an exact-model search.
  const confirmed = item.exact_model_confirmed === true && Boolean(model || code);
  const preciseText = [brand, model, code, category].filter(Boolean).join(" ");
  const descriptiveText = [brand, ru || [category, color, material, pattern, details].filter(Boolean).join(" ")].filter(Boolean).join(" ");
  const exactQuery = encodeURIComponent(preciseText || descriptiveText || "одежда");
  const similarQuery = encodeURIComponent(descriptiveText || preciseText || "одежда");
  const shops = [
    { name: "Ozon", base: "https://www.ozon.ru/search/?text=" },
    { name: "Wildberries", base: "https://www.wildberries.ru/catalog/0/search.aspx?search=" },
    { name: "Avito", base: "https://www.avito.ru/rossiya?q=" },
    { name: "Kufar", base: "https://www.kufar.by/l?query=" }
  ];
  const links = [];
  for (const shop of shops) {
    links.push({
      text: (confirmed ? "🎯 " : "🔎 ") + shop.name + (confirmed ? " · модель" : " · поиск"),
      url: shop.base + (confirmed ? exactQuery : similarQuery)
    });
  }
  links.push({ text: "💰 Купить по лучшей цене", url: "https://t.me/radar_shmot" });
  links.push({ text: "📢 Купить рекламу", url: "https://t.me/cezazc" });
  return links;
}

async function supabaseRpc(name, body) {
  if (!SUPABASE_URL || !SUPABASE_KEY) throw new Error("Supabase billing is not configured");
  const response = await fetchWithDiagnostics(SUPABASE_URL + "/rest/v1/rpc/" + name, {
    method: "POST",
    headers: {
      apikey: SUPABASE_KEY,
      authorization: "Bearer " + SUPABASE_KEY,
      "content-type": "application/json"
    },
    body: JSON.stringify(body)
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.message || ("Supabase RPC failed: " + response.status));
  return data;
}

async function sendStarsInvoice(chatId, userId) {
  const payload = "radar_search:" + userId + ":" + Date.now();
  return telegram("sendInvoice", {
    chat_id: chatId,
    title: "Дополнительный поиск RADAR",
    description: "Один дополнительный поиск в RADAR: юзернеймы, оценка ника или поиск вещи по фото.",
    payload,
    provider_token: "",
    currency: "XTR",
    prices: [{ label: "1 поиск", amount: 5 }]
  });
}

const RADAR_PREMIUM_PLANS = {
  "0": { days: 0, stars: 400, title: "RADAR Premium — навсегда" },
  "1": { days: 1, stars: 4, title: "RADAR Premium — 1 день" },
  "7": { days: 7, stars: 15, title: "RADAR Premium — 7 дней" },
  "14": { days: 14, stars: 28, title: "RADAR Premium — 14 дней" },
  "30": { days: 30, stars: 77, title: "RADAR Premium — 30 дней" }
};

async function sendPremiumMenu(chatId, userId, notice = "") {
  let status = { active: false };
  try { status = await supabaseRpc("radar_is_premium", { p_telegram_user_id: userId }); } catch (e) {
    console.error("RADAR premium status error:", e.message);
  }
  const expiry = status?.expires_at ? new Date(status.expires_at).toLocaleString("ru-RU", { dateStyle: "medium", timeStyle: "short", timeZone: "Europe/Moscow" }) : "";
  const text = (status?.active
    ? "💎 RADAR PREMIUM АКТИВЕН\n" + (status?.is_lifetime ? "Действует: навсегда" : "Действует до: " + expiry) + "\n\nПродлить подписку можно ниже."
    : "🔥 АКЦИЯ −80% НА ВСЕ ПОДПИСКИ\n\nБезлимитный доступ ко всем поискам RADAR:\n👕 Одежда по фото\n🔎 Поиск юзернеймов\n⭐ Оценка ников\n\nАкция действует до отмены. Выбери тариф:");
  await say(chatId, (notice ? notice + "\n\n" : "") + text, { inline_keyboard: [
    [{ text: "Навсегда — 400 ⭐ (2 000 ⭐)", callback_data: "premium_buy:0" }],
    [{ text: "1 день — 4 ⭐ (19 ⭐)", callback_data: "premium_buy:1" }],
    [{ text: "7 дней — 15 ⭐ (77 ⭐)", callback_data: "premium_buy:7" }],
    [{ text: "14 дней — 28 ⭐ (138 ⭐)", callback_data: "premium_buy:14" }],
    [{ text: "30 дней — 77 ⭐ (383 ⭐)", callback_data: "premium_buy:30" }]
  ] });
}

async function sendPremiumInvoice(chatId, userId, planKey) {
  const plan = RADAR_PREMIUM_PLANS[planKey];
  if (!plan) throw new Error("Неизвестный тариф Premium.");
  const payload = "radar_premium:" + userId + ":" + plan.days + ":" + Date.now();
  return telegram("sendInvoice", {
    chat_id: chatId,
    title: plan.title,
    description: plan.days === 0 ? "Безлимитный доступ ко всем функциям RADAR навсегда." : "Безлимитный доступ ко всем функциям RADAR на " + plan.days + " дн.",
    payload,
    provider_token: "",
    currency: "XTR",
    prices: [{ label: plan.title, amount: plan.stars }]
  });
}

async function consumeRadarSearch(chatId, user) {
  const userId = user?.id;
  if (!userId) {
    await say(chatId, "Не удалось определить пользователя. Нажми /start и попробуй снова.");
    return null;
  }
  if (String(user.username || "").toLowerCase() === "verpot") {
    return { allowed: true, kind: "admin", free_remaining: "∞" };
  }
  const premiumStatus = await supabaseRpc("radar_is_premium", { p_telegram_user_id: userId });
  if (premiumStatus?.active) return { allowed: true, kind: "premium", free_remaining: "∞" };
  const quota = await supabaseRpc("radar_consume_search", { p_telegram_user_id: userId });
  if (!quota?.allowed) {
    await sendPremiumMenu(chatId, userId, "🎟 Бесплатные поиски закончились. Чтобы продолжить пользоваться RADAR без ограничений, выбери Premium:");
    return null;
  }
  return quota;
}

function usernameLengthKeyboard() {
  return { inline_keyboard: [
    [{ text: "5 букв", callback_data: "uname_len:5" }, { text: "6 букв", callback_data: "uname_len:6" }],
    [{ text: "7 букв", callback_data: "uname_len:7" }, { text: "8 букв", callback_data: "uname_len:8" }],
    [{ text: "9 букв", callback_data: "uname_len:9" }, { text: "10 букв", callback_data: "uname_len:10" }]
  ] };
}
function usernameDigitsKeyboard(length) {
  return { inline_keyboard: [
    [{ text: "Без цифр", callback_data: "uname_digits:" + length + ":0" }, { text: "С цифрами", callback_data: "uname_digits:" + length + ":1" }],
    [{ text: "↩️ Назад", callback_data: "uname_back" }]
  ] };
}
function makeUsernameCandidates(length, withDigits) {
  const consonants = "bcdfghjklmnpqrstvwxz", vowels = "aeiou";
  const pick = chars => chars[Math.floor(Math.random() * chars.length)];
  const results = new Set();
  let attempts = 0;
  while (results.size < 1 && attempts++ < 300) {
    let name = "";
    while (name.length < length) name += name.length % 2 === 0 ? pick(consonants) : pick(vowels);
    if (withDigits) name = name.slice(0, length - 2) + String(Math.floor(Math.random() * 100)).padStart(2, "0");
    if (/^[a-z][a-z0-9_]{4,31}$/.test(name)) results.add(name);
  }
  return Array.from(results);
}
async function sendUsernameCandidates(chatId, length, withDigits, user) {
  const quota = await consumeRadarSearch(chatId, user);
  if (!quota) return;
  const names = makeUsernameCandidates(length, withDigits);
  const rows = names.map(name => [{ text: "@" + name, url: "https://t.me/" + name }]);
  rows.push([{ text: "🔄 Ещё варианты", callback_data: "uname_more:" + length + ":" + (withDigits ? 1 : 0) }]);
  rows.push([{ text: "↩️ Выбрать длину", callback_data: "uname_back" }]);
  await say(chatId, "🔎 Один вариант юзернейма длиной " + length + " символов " + (withDigits ? "с цифрами" : "без цифр") +
    ":\n\n" + names.map((name, i) => (i + 1) + ". @" + name).join("\n") +
    "\n\nНажми на вариант, чтобы открыть его в Telegram. Это подбор вариантов, а не подтверждение свободного статуса — проверь возможность занять ник в настройках Telegram.",
    { inline_keyboard: rows });
}

function rateUsername(raw) {
  const username = String(raw || "").trim().replace(/^@/, "").replace(/^https?:\/\/(?:www\.)?t\.me\//i, "").replace(/\/$/, "");
  if (!/^[A-Za-z][A-Za-z0-9_]{4,31}$/.test(username)) return null;
  const lower = username.toLowerCase();
  const length = username.length;
  const hasDigits = /\d/.test(username);
  const hasUnderscore = username.includes("_");
  const repeated = /(.)\1{2,}/i.test(username);
  const alternating = /[a-z][0-9]|[0-9][a-z]/i.test(username);
  const vowelCount = (lower.match(/[aeiou]/g) || []).length;
  const pronounceability = Math.max(1, Math.min(10, Math.round(4 + vowelCount / length * 12 - (hasDigits ? 1 : 0) - (hasUnderscore ? 1 : 0))));
  const compactness = length <= 6 ? 10 : length <= 8 ? 8 : length <= 10 ? 7 : 5;
  const cleanliness = Math.max(1, 10 - (hasDigits ? 2 : 0) - (hasUnderscore ? 2 : 0) - (repeated ? 2 : 0));
  const score = Math.max(1, Math.min(10, Math.round((pronounceability + compactness + cleanliness) / 3)));
  const rarity = length <= 5 && !hasDigits && !hasUnderscore ? "Высокая потенциальная редкость" : length <= 7 && !hasDigits && !hasUnderscore ? "Выше средней" : "Обычная";
  return { username, score, pronounceability, compactness, cleanliness, rarity, hasDigits, hasUnderscore };
}

async function sendUsernameRating(chatId, raw, user) {
  const rating = rateUsername(raw);
  if (!rating) return say(chatId, "Не получилось распознать ник. Отправь в формате @username (5–32 символа, латинские буквы, цифры или подчёркивание).");
  const quota = await consumeRadarSearch(chatId, user);
  if (!quota) return;
  const link = "https://t.me/" + rating.username;
  await say(chatId,
    "⭐ ОЦЕНКА НИКА @" + rating.username + "\n\n" +
    "🏆 Общая оценка: " + rating.score + "/10\n" +
    "📖 Читаемость: " + rating.pronounceability + "/10\n" +
    "⚡ Компактность: " + rating.compactness + "/10\n" +
    "✨ Чистота написания: " + rating.cleanliness + "/10\n" +
    "💎 Потенциальная редкость: " + rating.rarity + "\n\n" +
    "Оценка рассчитана по длине и написанию ника. Это не оценка рыночной цены, не проверка доступности и не подтверждение лота на Fragment.",
    { inline_keyboard: [[{ text: "🔗 Открыть профиль", url: link }], [{ text: "⭐ Оценить другой ник", callback_data: "uname_rate_other" }]] }
  );
}

async function handlePhoto(message) {
  const chatId = message.chat.id;
  const userId = message.from?.id;
  if (!userId) return say(chatId, "Не удалось определить пользователя. Нажми /start и попробуй снова.");
  if (!GEMINI_KEY) return say(chatId, "Распознавание пока не настроено. Попробуй позже.");
  const quota = await consumeRadarSearch(chatId, message.from);
  if (!quota) return;
  await say(chatId, "📸 Фото получил. Пытаюсь определить бренд и модель…");
  let file;
  let item;
  try {
    const photo = message.photo[message.photo.length - 1];
    file = await getFileBytes(photo.file_id);
    item = await identifyImage(file.bytes, file.mimeType);
  } catch (error) {
    try {
      if (quota.kind !== "admin") await supabaseRpc("radar_refund_search", {
        p_telegram_user_id: userId,
        p_kind: quota.kind,
        p_week_start: quota.week_start
      });
    } catch (refundError) {
      console.error("RADAR search refund error:", refundError.message);
    }
    throw new Error("Поиск не выполнен. Попробуй ещё раз — попытка возвращена.");
  }
  if (!item.category && !item.model_name && !item.search_terms_ru) {
    return say(chatId, "Не получилось разобрать вещь на фото. Попробуй прислать более чёткое фото целиком и отдельно логотип или бирку.");
  }
  try {
    await logAnalyticsEvent(userId, "search_completed", {
      category: item.category || null,
      exact_model_confirmed: item.exact_model_confirmed === true,
      confidence: Math.max(0, Math.min(1, Number(item.confidence) || 0))
    });
  } catch (analyticsError) {
    console.error("RADAR analytics logging error:", analyticsError.message);
  }
  const query = [item.brand, item.model_name, item.model_code].filter(Boolean).join(" ") || [item.brand, item.category, item.color, item.search_terms_ru].filter(Boolean).join(" ");
  const keyboardRows = makeSearchLinks(item).map(button => [button]);
  keyboardRows.push([{ text: "👕 Примерить", callback_data: "tryon_coming_soon" }]);
  const confidence = Math.max(0, Math.min(1, Number(item.confidence) || 0));
  const confidenceLabel = confidence >= 0.85 ? "высокая" : confidence >= 0.6 ? "средняя" : "низкая";
  const details = Array.isArray(item.distinctive_details) ? item.distinctive_details.filter(Boolean).slice(0, 4) : [];
  await say(chatId,
    "🔎 Результат распознавания: " + (query || "модель не определена") +
    (item.category ? "\nКатегория: " + item.category : "") +
    (item.subcategory ? "\nПодтип: " + item.subcategory : "") +
    (item.color ? "\nЦвет: " + item.color : "") +
    (item.material ? "\nМатериал: " + item.material : "") +
    (item.pattern ? "\nУзор: " + item.pattern : "") +
    (item.fit ? "\nПосадка: " + item.fit : "") +
    (item.gender ? "\nЛинейка: " + item.gender : "") +
    (item.visible_text ? "\nТекст/бирка: " + String(item.visible_text).slice(0, 180) : "") +
    (details.length ? "\nОтличительные детали: " + details.join("; ") : "") +
    "\nУверенность в модели: " + confidenceLabel + " (" + Math.round(confidence * 100) + "%)" +
    (item.exact_model_confirmed === true ? "\nМодель имеет признаки точного совпадения." : "\nТочная модель пока не подтверждена — поиск по описанию.") +
    "\n\nСверяй фотографии, артикул и характеристики в магазине: похожие вещи могут выглядеть почти одинаково.",
    { inline_keyboard: keyboardRows }
  );
}


async function exactCount(path) {
  const response = await fetchWithDiagnostics(SUPABASE_URL + "/rest/v1/" + path, {
    method: "HEAD",
    headers: {
      apikey: SUPABASE_KEY,
      authorization: "Bearer " + SUPABASE_KEY,
      Prefer: "count=exact",
      Range: "0-0"
    }
  });
  if (!response.ok) throw new Error("Не удалось получить статистику: " + path);
  const total = (response.headers.get("content-range") || "").split("/")[1];
  if (!total || total === "*") throw new Error("База не вернула точный счётчик");
  return Number(total);
}

async function logAnalyticsEvent(userId, eventType, eventData = {}) {
  if (!SUPABASE_URL || !SUPABASE_KEY) return;
  const response = await fetchWithDiagnostics(SUPABASE_URL + "/rest/v1/radar_analytics_events", {
    method: "POST",
    headers: {
      apikey: SUPABASE_KEY,
      authorization: "Bearer " + SUPABASE_KEY,
      "content-type": "application/json",
      Prefer: "return=minimal"
    },
    body: JSON.stringify({
      telegram_user_id: Number(userId),
      event_type: eventType,
      event_data: eventData
    })
  });
  if (!response.ok) throw new Error("Analytics event insert failed: " + response.status);
}

async function getFullStatsText() {
  const now = new Date();
  const startToday = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())).toISOString();
  const start7d = new Date(now.getTime() - 7 * 86400000).toISOString();
  const start30d = new Date(now.getTime() - 30 * 86400000).toISOString();
  const weekStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const day = weekStart.getUTCDay();
  weekStart.setUTCDate(weekStart.getUTCDate() - ((day + 6) % 7));
  const weekIso = weekStart.toISOString();

  const [
    totalUsers, todayUsers, sevenDayUsers, thirtyDayUsers, referredUsers,
    searchesToday, searches7d, searches30d, totalCompletedEvents,
    paymentCount, referralRows
  ] = await Promise.all([
    exactCount("radar_bot_users?select=telegram_user_id"),
    exactCount("radar_bot_users?created_at=gte." + encodeURIComponent(startToday) + "&select=telegram_user_id"),
    exactCount("radar_bot_users?created_at=gte." + encodeURIComponent(start7d) + "&select=telegram_user_id"),
    exactCount("radar_bot_users?created_at=gte." + encodeURIComponent(start30d) + "&select=telegram_user_id"),
    exactCount("radar_bot_users?referred_by=not.is.null&select=telegram_user_id"),
    exactCount("radar_analytics_events?event_type=eq.search_completed&created_at=gte." + encodeURIComponent(startToday) + "&select=id"),
    exactCount("radar_analytics_events?event_type=eq.search_completed&created_at=gte." + encodeURIComponent(start7d) + "&select=id"),
    exactCount("radar_analytics_events?event_type=eq.search_completed&created_at=gte." + encodeURIComponent(start30d) + "&select=id"),
    exactCount("radar_analytics_events?event_type=eq.search_completed&select=id"),
    exactCount("radar_search_payments?select=telegram_payment_charge_id"),
    getReferralLeaderboard()
  ]);

  let offset = 0;
  let freeUsed = 0;
  let paidCredits = 0;
  let usageUsers = new Set();
  while (true) {
    const response = await fetchWithDiagnostics(SUPABASE_URL + "/rest/v1/radar_search_usage?select=telegram_user_id,free_used,paid_credits&order=week_start.asc&limit=1000&offset=" + offset, {
      headers: { apikey: SUPABASE_KEY, authorization: "Bearer " + SUPABASE_KEY }
    });
    if (!response.ok) throw new Error("Не удалось загрузить статистику поисков");
    const rows = await response.json();
    if (!Array.isArray(rows) || rows.length === 0) break;
    for (const row of rows) {
      freeUsed += Number(row.free_used || 0);
      paidCredits += Number(row.paid_credits || 0);
      usageUsers.add(Number(row.telegram_user_id));
    }
    offset += rows.length;
    if (rows.length < 1000) break;
  }

  const paymentResponse = await fetchWithDiagnostics(SUPABASE_URL + "/rest/v1/radar_search_payments?select=amount,telegram_user_id&limit=10000", {
    headers: { apikey: SUPABASE_KEY, authorization: "Bearer " + SUPABASE_KEY }
  });
  if (!paymentResponse.ok) throw new Error("Не удалось загрузить платежи");
  const paymentRows = await paymentResponse.json();
  const stars = Array.isArray(paymentRows) ? paymentRows.reduce((sum, row) => sum + Number(row.amount || 0), 0) : 0;
  const paidUsers = Array.isArray(paymentRows) ? new Set(paymentRows.map(row => Number(row.telegram_user_id))).size : 0;
  const top = (Array.isArray(referralRows) ? referralRows : []).slice(0, 5)
    .map((row, i) => (i + 1) + ". " + (row.username ? "@" + row.username : (row.first_name || "Без имени")) + " — " + Number(row.invited_count || 0))
    .join("\n");
  const trackedSearches = totalCompletedEvents;
  const derivedConsumed = freeUsed + paymentCount - paidCredits;

  return [
    "📊 ПОЛНАЯ СТАТИСТИКА RADAR",
    "",
    "👥 ПОЛЬЗОВАТЕЛИ",
    "Всего: " + totalUsers,
    "Новые сегодня: " + todayUsers,
    "Новые за 7 дней: " + sevenDayUsers,
    "Новые за 30 дней: " + thirtyDayUsers,
    "Пришли по рефералке: " + referredUsers,
    "",
    "🔎 ПОИСКИ",
    "Успешные поиски с момента включения аналитики: " + trackedSearches,
    "Успешные за сегодня: " + searchesToday,
    "Успешные за 7 дней: " + searches7d,
    "Успешные за 30 дней: " + searches30d,
    "Списано бесплатных поисков за всё время: " + freeUsed,
    "Всего оплаченных поисков по платежам: " + paymentCount,
    "Осталось платных поисков: " + paidCredits,
    "Пользователей с историей поисков: " + usageUsers.size,
    "Расчётно использовано поисков по лимитам: " + Math.max(0, derivedConsumed),
    "",
    "⭐ ОПЛАТЫ",
    "Платежей: " + paymentCount,
    "Плательщиков: " + paidUsers,
    "Получено: " + stars + " Stars",
    "",
    "🏆 ТОП ПРИГЛАШЕНИЙ",
    top || "Пока нет приглашений",
    "",
    "ℹ️ События успешного поиска учитываются с момента включения подробной аналитики. Исторический расход показан отдельно по счётчикам лимитов."
  ].join("\n");
}

module.exports = async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).json({ ok: false });
  if (!BOT_TOKEN) return res.status(503).json({ ok: false, error: "Bot is not configured" });
  const update = req.body || {};
  const callback = update.callback_query;
  if (callback?.data?.startsWith("premium_buy:")) {
    const planKey = callback.data.split(":")[1];
    await telegram("answerCallbackQuery", { callback_query_id: callback.id });
    await sendPremiumInvoice(callback.message.chat.id, callback.from.id, planKey);
    return res.status(200).json({ ok: true });
  }
  if (callback?.data?.startsWith("uname_len:")) {
    const length = Number(callback.data.split(":")[1]);
    await telegram("answerCallbackQuery", { callback_query_id: callback.id });
    if (length >= 5 && length <= 10) await say(callback.message.chat.id, "Искать юзернейм длиной " + length + " символов — с цифрами или без?", usernameDigitsKeyboard(length));
    return res.status(200).json({ ok: true });
  }
  if (callback?.data?.startsWith("uname_digits:") || callback?.data?.startsWith("uname_more:")) {
    const parts = callback.data.split(":");
    const length = Number(parts[1]), withDigits = parts[2] === "1";
    await telegram("answerCallbackQuery", { callback_query_id: callback.id, text: "Подбираю варианты…" });
    if (length >= 5 && length <= 10) await sendUsernameCandidates(callback.message.chat.id, length, withDigits, callback.from);
    return res.status(200).json({ ok: true });
  }
  if (callback?.data === "uname_rate_other") {
    await telegram("answerCallbackQuery", { callback_query_id: callback.id });
    await say(callback.message.chat.id, "Отправь ник, который хочешь оценить, например @username.");
    return res.status(200).json({ ok: true });
  }
  if (callback?.data === "uname_back") {
    await telegram("answerCallbackQuery", { callback_query_id: callback.id });
    await say(callback.message.chat.id, "Выбери длину юзернейма:", usernameLengthKeyboard());
    return res.status(200).json({ ok: true });
  }
  if (callback?.data === "get_ref_link") {
    try {
      const userId = callback.from?.id;
      const count = await getReferralCount(userId);
      await telegram("answerCallbackQuery", { callback_query_id: callback.id });
      await say(callback.message.chat.id,
        "🎁 Твоя личная ссылка для розыгрыша:\n" + referralLink(userId) +
        "\n\n👥 Приглашено друзей: " + count +
        "\n\nЗасчитываются только новые пользователи, которые впервые запускают бота по твоей ссылке."
      );
    } catch (error) {
      console.error("RADAR referral callback error:", error.message);
      await telegram("answerCallbackQuery", { callback_query_id: callback.id, text: "Не удалось получить ссылку. Попробуй ещё раз." });
    }
    return res.status(200).json({ ok: true });
  }
  if (callback?.data === "tryon_coming_soon") {
    try {
      await telegram("answerCallbackQuery", { callback_query_id: callback.id, text: "Скоро будет!" });
      if (callback.message?.chat?.id) {
        await say(callback.message.chat.id, "👕 Виртуальная примерка одежды и обуви сейчас в разработке. Пока кнопка показывает заглушку — генерация фото и оплата ещё не подключены. Когда функция будет готова, здесь можно будет примерить найденную вещь.");
      }
    } catch (error) {
      console.error("RADAR callback error:", error.message);
    }
    return res.status(200).json({ ok: true });
  }
  if (update.pre_checkout_query) {
    try {
      const query = update.pre_checkout_query;
      const searchMatch = String(query.invoice_payload || "").match(/^radar_search:(\d+):\d+$/);
      const premiumMatch = String(query.invoice_payload || "").match(/^radar_premium:(\d+):(0|1|7|14|30):\d+$/);
      const premiumPlan = premiumMatch ? RADAR_PREMIUM_PLANS[premiumMatch[2]] : null;
      const validPayload = (
        (searchMatch && Number(searchMatch[1]) === Number(query.from?.id) && query.currency === "XTR" && query.total_amount === 5) ||
        (premiumMatch && Number(premiumMatch[1]) === Number(query.from?.id) && premiumPlan && query.currency === "XTR" && query.total_amount === premiumPlan.stars)
      );
      await telegram("answerPreCheckoutQuery", {
        pre_checkout_query_id: query.id,
        ok: validPayload,
        ...(!validPayload ? { error_message: "Платёж не прошёл проверку. Закрой счёт и попробуй ещё раз." } : {})
      });
    } catch (error) {
      console.error("RADAR pre-checkout error:", error.message);
    }
    return res.status(200).json({ ok: true });
  }
  const message = update.message;
  if (!message?.chat?.id) return res.status(200).json({ ok: true });
  const chatId = message.chat.id;
  try {
    if (String(message.text || "").split("@")[0] === "/outfit" || message.text === "🏆 OUTFIT BATTLE") {
      await say(chatId, "🏆 RADAR OUTFIT BATTLE\n\nЗагрузи фото своего образа, следи за рейтингом и поборись за приз 1 000 ⭐.", { inline_keyboard: [[{ text: "Открыть мини-приложение", web_app: { url: OUTFIT_WEBAPP_URL } }]] });
    } else if (String(message.text || "").split("@")[0] === "/admin" &&
        isAdmin(message.from)) {
      await say(chatId,
        "🛠 ПАНЕЛЬ RADAR\n\nЧтобы отправить пост всем пользователям:\n\n📝 Текст: отправь /post и после команды напиши текст поста.\n\n🖼 Фото + текст: отправь фотографию, а в подписи напиши /post и текст поста.\n\nПост получат все пользователи, которые запускали бота. Перед рассылкой проверь текст — отправка начинается сразу.\n\n🏆 OUTFIT BATTLE: рейтинг, заявки и оценки доступны в мини-приложении.",
        { inline_keyboard: [[{ text: "Открыть OUTFIT BATTLE / админ", web_app: { url: OUTFIT_WEBAPP_URL } }]] }
      );
    } else if (/^\/post(?:@\w+)?(?:\s|$)/i.test(String(message.text || "")) &&
        isAdmin(message.from)) {
      const postText = String(message.text || "").replace(/^\/post(?:@\w+)?\s*/i, "").trim();
      if (!postText) {
        await say(chatId, "Напиши текст после команды, например:\n/post 🎉 Новости RADAR!");
      } else {
        const result = await broadcastPost(postText);
        await say(chatId, "✅ Пост отправлен участникам RADAR.\nДоставлено: " + result.sent + "\nНе доставлено: " + result.failed);
      }
    } else if (message.photo?.length &&
        String(message.caption || "").split("@")[0].startsWith("/post") &&
        isAdmin(message.from)) {
      const caption = String(message.caption || "").replace(/^\/post(?:@\w+)?\s*/i, "").trim();
      const photo = message.photo[message.photo.length - 1].file_id;
      const result = await broadcastPost(caption, photo);
      await say(chatId, "✅ Пост с фотографией отправлен участникам RADAR.\nДоставлено: " + result.sent + "\nНе доставлено: " + result.failed);
    } else if (message.successful_payment) {
      const payment = message.successful_payment;
      const payload = String(payment.invoice_payload || "");
      const premiumMatch = payload.match(/^radar_premium:(\d+):(0|1|7|14|30):\d+$/);
      if (premiumMatch) {
        const plan = RADAR_PREMIUM_PLANS[premiumMatch[2]];
        if (Number(premiumMatch[1]) !== Number(message.from?.id) || payment.currency !== "XTR" || !plan || payment.total_amount !== plan.stars) {
          throw new Error("Invalid RADAR Premium payment payload");
        }
        const result = await supabaseRpc("radar_activate_premium", {
          p_telegram_user_id: Number(premiumMatch[1]),
          p_charge_id: payment.telegram_payment_charge_id,
          p_amount: payment.total_amount,
          p_duration_days: plan.days
        });
        const expiry = result?.is_lifetime ? "навсегда" : (result?.expires_at ? new Date(result.expires_at).toLocaleString("ru-RU", { dateStyle: "medium", timeStyle: "short", timeZone: "Europe/Moscow" }) : "");
        await say(chatId, result?.activated
          ? "💎 RADAR Premium активирован!\\nБезлимитный доступ включён до " + expiry + "."
          : "Этот платёж уже был учтён. Проверь статус командой /premium.");
      } else {
        const match = payload.match(/^radar_search:(\d+):\d+$/);
        if (!match || Number(match[1]) !== Number(message.from?.id) || payment.currency !== "XTR" || payment.total_amount !== 5) {
          throw new Error("Invalid RADAR Stars payment payload");
        }
        const result = await supabaseRpc("radar_add_paid_search", {
          p_telegram_user_id: Number(match[1]),
          p_charge_id: payment.telegram_payment_charge_id,
          p_amount: payment.total_amount,
          p_currency: payment.currency
        });
        await say(chatId, result?.credited
          ? "⭐ Оплата получена! Добавлен 1 поиск. Теперь отправь фото вещи ещё раз."
          : "Этот платёж уже был учтён. Отправь фото вещи, чтобы продолжить.");
      }
    } else if (message.photo?.length) {
      await handlePhoto(message);
    } else if (message.text === "/start" || String(message.text || "").startsWith("/start ")) {
      await trackNewUser(message);
      await Promise.allSettled([
        telegram("setMyDescription", { description: "RADAR — поиск одежды по фото, поиск Telegram-юзернеймов и оценка ников. Используй кнопки меню, чтобы начать." }),
        telegram("setMyShortDescription", { short_description: "Поиск одежды, Telegram-юзернеймов и оценка ников. RADAR Premium — безлимит." }),
        telegram("setChatMenuButton", { chat_id: chatId, menu_button: { type: "web_app", text: "Открыть RADAR", web_app: { url: OUTFIT_WEBAPP_URL } } })
      ]);
      const firstName = String(message.from?.first_name || "").trim();
      const welcomeText =
        "Привет" + (firstName ? ", " + firstName : "") + "! 👋\n\n" +
        "Это RADAR — бот для поиска и оценки.\n\n" +
        "Нажми «☰ Меню» внизу, чтобы открыть все возможности.";
      await say(chatId, welcomeText, startKeyboard());
    } else if (String(message.text || "").split("@")[0] === "/giveaway" &&
      isAdmin(message.from)) {
      const giveawayText = "🎁 РОЗЫГРЫШ RADAR!\n\nПобедит тот, кто пригласит больше всего новых пользователей в бота.\n\n🏆 Чем больше друзей пригласишь — тем выше твои шансы на победу!\n\nНажми кнопку ниже, чтобы получить личную ссылку для приглашений.";
      const replyMarkup = { inline_keyboard: [[{ text: "🎁 Получить реферальную ссылку", callback_data: "get_ref_link" }]] };
      let sent = 0;
      let failed = 0;
      let offset = 0;
      while (true) {
        const usersResponse = await fetchWithDiagnostics(SUPABASE_URL + "/rest/v1/radar_bot_users?select=chat_id&order=telegram_user_id.asc", {
          headers: { apikey: SUPABASE_KEY, authorization: "Bearer " + SUPABASE_KEY, Range: offset + "-" + (offset + 499) }
        });
        if (!usersResponse.ok) throw new Error("Не удалось загрузить список участников для рассылки");
        const users = await usersResponse.json();
        if (!Array.isArray(users) || users.length === 0) break;
        for (const user of users) {
          if (!user.chat_id) continue;
          try {
            await say(user.chat_id, giveawayText, replyMarkup);
            sent++;
          } catch (sendError) {
            failed++;
            console.error("RADAR giveaway send failed:", sendError.message);
          }
          await new Promise(resolve => setTimeout(resolve, 40));
        }
        offset += users.length;
        if (users.length < 500) break;
      }
      await say(chatId, "✅ Пост розыгрыша отправлен участникам RADAR.\nУспешно: " + sent + "\nНе доставлено: " + failed);
    } else if (message.text === "/ref" || message.text === "🎁 Моя ссылка") {
      const inviteCount = await getReferralCount(message.from.id);
      await say(chatId, "🎁 Твоя реферальная ссылка:\n" + referralLink(message.from.id) + "\n\nПриглашено новых пользователей: " + inviteCount + "\n\nЗасчитываются только новые аккаунты, которые впервые запускают бота по твоей ссылке.");
    } else if ((["/users", "/stats"].includes(String(message.text || "").split("@")[0])) &&
      (isAdmin(message.from) || String(chatId) === NEW_USERS_CHAT_ID)) {
      await say(chatId, await getFullStatsText());
    } else if ((String(message.text || "").split("@")[0] === "/refstats" || String(message.text || "").split("@")[0] === "/refleaderboard") &&
      (isAdmin(message.from) || String(chatId) === NEW_USERS_CHAT_ID)) {
      const rows = await getReferralLeaderboard();
      const list = Array.isArray(rows) ? rows : [];
      const totalInvited = list.reduce((sum, row) => sum + Number(row.invited_count || 0), 0);
      const totalResponse = await fetchWithDiagnostics(SUPABASE_URL + "/rest/v1/radar_bot_users?select=telegram_user_id", { method: "HEAD", headers: { apikey: SUPABASE_KEY, authorization: "Bearer " + SUPABASE_KEY, Prefer: "count=exact", Range: "0-0" } });
      const totalUsers = (totalResponse.headers.get("content-range") || "").split("/")[1] || "—";
      const top = list.slice(0, 30).map((row, i) => (i + 1) + ". " + (row.username ? "@" + row.username : (row.first_name || "Без имени")) + " — " + Number(row.invited_count || 0) + " приглаш.");
      await say(chatId, "📊 Статистика розыгрыша RADAR\nВсего пользователей: " + totalUsers + "\nПришли по реферальным ссылкам: " + totalInvited + "\n\n🏆 Таблица лидеров:\n" + (top.join("\n") || "Пока приглашений нет."));
    } else if (message.text === "💎 Premium" || message.text === "💎 RADAR Premium" || String(message.text || "").split("@")[0] === "/premium") {
      await sendPremiumMenu(chatId, message.from.id);
    } else if (message.text === "⭐ Оценить ник" || message.text === "/rate") {
      const own = message.from?.username;
      if (String(message.text || "").trim() === "/rate" && own) await sendUsernameRating(chatId, "@" + own, message.from);
      else await say(chatId, "⭐ Оценка ника RADAR\n\nОтправь ник для оценки в формате @username. Можно оценить и свой, и чужой ник.");
    } else if (/^@?[A-Za-z][A-Za-z0-9_]{4,31}$/.test(String(message.text || "").trim())) {
      await sendUsernameRating(chatId, message.text, message.from);
    } else if (message.text === "🔤 Поиск юзернеймов" || message.text === "/nick" || message.text === "/usernames") {
      await say(chatId, "🔎 Поиск коротких Telegram-юзернеймов\n\nВыбери длину:", usernameLengthKeyboard());
    } else if (message.text === "/help" || message.text === "ℹ️ Помощь") {
      await say(chatId, "Отправь фото одной вещи при хорошем освещении. Лучше, если видны логотип, бирка и детали. Поиск открывается ссылками; цены и наличие нужно проверить в магазине.", keyboard());
    } else if (message.text === "☰ Меню" || message.text === "Меню") {
      await say(chatId,
        "⚡ RADAR — найди точное, придумай своё, оцени лучшее.\n" +
        "━━━━━━━━━━━━━━━━━━\n\n" +
        "🎁 ТВОЙ СТАРТ\n" +
        "3 бесплатных поиска навсегда — попробуй основные возможности RADAR. После этого отдельный поиск доступен за 5 ⭐.\n\n" +
        "🔍 ЧТО МОЖНО ДЕЛАТЬ\n\n" +
        "👕 ПОИСК ПО ФОТО\n" +
        "Загрузи снимок одежды, обуви или аксессуара. RADAR поможет определить бренд и модель и подготовит ссылки для поиска товара.\n\n" +
        "🔤 ПОИСК TELEGRAM-ЮЗЕРНЕЙМОВ\n" +
        "Подбирай короткие варианты длиной от 5 до 10 символов. Выбирай варианты с цифрами или без них.\n\n" +
        "⭐ ОЦЕНКА НИКА\n" +
        "Узнай, насколько ник запоминается, легко читается и выглядит выразительно. Получи оценку и разбор.\n\n" +
        "💎 RADAR PREMIUM\n" +
        "Безлимитный доступ ко всем трём инструментам — без оплаты за каждый отдельный поиск.\n\n" +
        "━━━━━━━━━━━━━━━━━━\n" +
        "👇 ВЫБЕРИ ИНСТРУМЕНТ ВНИЗУ И НАЧНИ.",
        keyboard()
      );
    } else if (message.text === "🔎 Найти по фото") {
      await say(chatId, "Пришли фотографию вещи одним сообщением.");
    } else {
      await say(chatId, "Чтобы начать поиск, отправь фотографию вещи.");
    }
  } catch (error) {
    console.error("RADAR bot error:", error.stack || error.message);
    await say(chatId, error.message.includes("Поиск не выполнен") ? error.message : (error.message || "Не удалось обработать запрос. Попробуй ещё раз чуть позже."));
  }
  return res.status(200).json({ ok: true });
};