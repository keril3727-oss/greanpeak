module.exports = async function handler(req, res) {
  const url = new URL(req.url, "https://localhost");
  if (url.searchParams.get("key") !== "radar-activate-2026-11-29-7f3c91a6") {
    return res.status(404).json({ ok: false });
  }
  const token = process.env.TELEGRAM_BOT_TOKEN;
  const secret = process.env.TELEGRAM_WEBHOOK_SECRET;
  if (!token || !secret) {
    return res.status(500).json({ ok: false, error: "Missing Telegram environment variables" });
  }
  const webhookUrl = "https://profit-radar-finances-git-radar-bot-mvp-kerilasolo.vercel.app/api/telegram";
  const response = await fetch("https://api.telegram.org/bot" + token + "/setWebhook", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      url: webhookUrl,
      secret_token: secret,
      allowed_updates: ["message", "callback_query", "pre_checkout_query"]
    })
  });
  const result = await response.json();
  return res.status(response.ok ? 200 : 502).json({ ok: response.ok, telegram: result });
};