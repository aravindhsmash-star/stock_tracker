'use strict';
// Telegram alerts via a bot. Set TELEGRAM_BOT_TOKEN; each user saves their chat id in the page.

async function sendTelegram(chatId, text) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token || !chatId) return { ok: false, error: 'Telegram not configured' };
  try {
    const r = await fetch('https://api.telegram.org/bot' + token + '/sendMessage', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: chatId, text, disable_web_page_preview: true }),
    });
    const j = await r.json().catch(() => ({}));
    return j.ok ? { ok: true } : { ok: false, error: j.description || ('HTTP ' + r.status) };
  } catch (e) { return { ok: false, error: String(e.message || e) }; }
}

module.exports = { sendTelegram };
