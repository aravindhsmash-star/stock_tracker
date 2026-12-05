'use strict';
// Telegram via one shared bot (TELEGRAM_BOT_TOKEN). Users link their own chat id;
// a group can be linked for shared call alerts.

function token() { return process.env.TELEGRAM_BOT_TOKEN; }

async function tg(method, body) {
  if (!token()) return { ok: false, error: 'TELEGRAM_BOT_TOKEN is not set on the server' };
  try {
    const r = await fetch('https://api.telegram.org/bot' + token() + '/' + method, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}),
    });
    const j = await r.json().catch(() => ({}));
    return j.ok ? { ok: true, result: j.result } : { ok: false, error: j.description || ('HTTP ' + r.status) };
  } catch (e) { return { ok: false, error: String(e.message || e) }; }
}

// Telegram caps a message at 4096 characters: split on line breaks
function chunks(text, max = 3900) {
  const out = []; let cur = '';
  for (const line of String(text).split('\n')) {
    if ((cur + '\n' + line).length > max && cur) { out.push(cur); cur = line; } else cur = cur ? cur + '\n' + line : line;
  }
  if (cur) out.push(cur);
  return out;
}

async function sendTelegram(chatId, text) {
  if (!chatId) return { ok: false, error: 'No chat id' };
  let last = { ok: true };
  for (const part of chunks(text)) {
    last = await tg('sendMessage', { chat_id: chatId, text: part, disable_web_page_preview: true });
    if (!last.ok) return last;
  }
  return last;
}

// Groups the bot has seen recently (someone must post in the group after adding the bot)
async function recentGroups() {
  const r = await tg('getUpdates', { limit: 100, allowed_updates: ['message', 'my_chat_member', 'channel_post'] });
  if (!r.ok) return r;
  const seen = new Map();
  for (const u of r.result || []) {
    const chat = (u.message && u.message.chat) || (u.my_chat_member && u.my_chat_member.chat) || (u.channel_post && u.channel_post.chat);
    if (chat && (chat.type === 'group' || chat.type === 'supergroup')) seen.set(String(chat.id), { id: String(chat.id), title: chat.title || 'Group' });
  }
  return { ok: true, groups: [...seen.values()].reverse() };
}

module.exports = { sendTelegram, recentGroups };
