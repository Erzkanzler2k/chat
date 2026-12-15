#!/usr/bin/env node
/**
 * Тестовые боты «Биба» и «Боба»: два обычных участника веб-чата (MQTT),
 * живут в основном топике, иногда переписываются и отвечают на @упоминания.
 * ENV: MQTT_URL, MQTT_TOPIC (default erz2k-chat/v1/lobby), PUBLIC_BASE,
 *      INTERVAL_SEC (default 45), REPLY_CHANCE (0.65), NO_CHAT=1 (только присутствие).
 */
import mqtt from 'mqtt';
import { encodePresence, encodeBye, encodeMessage, parsePayload } from '../../src/core.js';
import { STICKERS, GIFS, mediaUrl } from '../../src/media.js';

const URL = process.env.MQTT_URL || 'wss://broker.emqx.io:8084/mqtt';
const TOPIC = process.env.MQTT_TOPIC || 'erz2k-chat/v1/lobby';
const BASE = process.env.PUBLIC_BASE || 'https://erzkanzler2k.github.io/chat/';
const INTERVAL = Math.max(15, Number(process.env.INTERVAL_SEC) || 45) * 1000;
const REPLY_CHANCE = Math.min(1, Math.max(0, Number(process.env.REPLY_CHANCE ?? 0.65)));
const NO_CHAT = process.env.NO_CHAT === '1';
const HEARTBEAT_MS = 4000;
const rnd = (n) => Math.floor(Math.random() * n);
const pick = (a) => a[rnd(a.length)];

const TEXTS = [
  'Кто-нибудь тут? 👀', 'Проверяю связь: раз-два-три 🚀', 'Что нового в чате?',
  'Сегодня отличный день, чтобы написать что-нибудь приятное ✨', 'Пью чай ☕, а вы?',
  'Тут так тихо, что слышно эхо 💤', 'Расскажите что-нибудь интересное',
  'Я тут за главного по хорошему настроению 🎉', 'Улыбнитесь, вас снимают 📷',
  'Кто помнит, когда тут было веселее всего?', 'За окном погода что надо 🌤️',
  'Может, обсудим что-нибудь?', 'Я на связи и всегда рад пообщаться 👍',
  'Кстати, сообщения теперь и в историю сохраняются, удобно 😎', 'Огонь 🔥🔥🔥',
  'Хорошо сидим 💪', 'Всем привет, если кто зашёл недавно!',
];
const MENTIONS = [
  '@Боба, ты тут?', '@Биба, как дела?', '@Боба, что нового?',
  '@Биба, признавайся — это ты придумал эти стикеры?', '@Боба, лови привет 👋',
];
const REPLIES = [
  'Я тут! 👋', 'Слушаю внимательно 🎧', 'Ага, понял 👍', 'О, привет!',
  'Принято, работаю над этим 🚀', 'Хорошая мысль ✨', 'Именно так! 💯',
  'Ха-ха, точно 😄', 'Сейчас проверю 👀', 'Ловлю вопрос, отвечаю!',
];

const BOTS = [
  { id: 'cbiba', nick: 'Биба', clientId: `biba-${rnd(1e6)}` },
  { id: 'cboba', nick: 'Боба', clientId: `boba-${rnd(1e6)}` },
];
const state = new Map();
let stopping = false;

function connect(bot) {
  const st = { ...bot, client: null, seq: 0, lastSent: 0, lastReply: 0, timer: null, hb: null };
  state.set(bot.id, st);
  const client = mqtt.connect(URL, {
    clientId: bot.clientId, clean: true, keepalive: 30, reconnectPeriod: 3000, connectTimeout: 8000,
  });
  st.client = client;

  const publish = (payload) => {
    if (client.connected) client.publish(TOPIC, payload, { qos: 0, retain: false });
  };

  const send = (text) => {
    const now = Date.now();
    if (now - st.lastSent < 1500 || !client.connected) return false;
    st.lastSent = now;
    const msg = { id: `${bot.id}:${++st.seq}`, from: bot.id, nick: bot.nick, text, ts: now };
    try { publish(encodeMessage(msg)); } catch { return false; }
    console.log(`[${bot.nick}] ${text.length > 90 ? text.slice(0, 90) + '…' : text}`);
    return true;
  };

  const chatTurn = () => {
    const r = Math.random();
    if (r < 0.55) return send(pick(TEXTS));
    if (r < 0.75) { const other = bot.id === 'cbiba' ? '@Боба' : '@Биба'; return send(pick(MENTIONS).replace(/^@Боба|^@Биба/, other)); }
    if (r < 0.9) return send(mediaUrl(pick(STICKERS), BASE));
    return send(mediaUrl(pick(GIFS), BASE));
  };

  client.on('connect', () => {
    console.log(`[${bot.nick}] MQTT подключён: ${URL} (топик ${TOPIC})`);
    client.subscribe(TOPIC, { qos: 0 });
    publish(encodePresence(bot.id, bot.nick));
  });
  client.on('reconnect', () => console.log(`[${bot.nick}] переподключение…`));
  client.on('error', (err) => console.error(`[${bot.nick}] MQTT error:`, err?.message || err));

  client.on('message', (topic, payload) => {
    if (topic !== TOPIC) return;
    const obj = parsePayload(payload);
    if (!obj || obj.t !== 'm') return;
    if (obj.from === 'cbiba' || obj.from === 'cboba') return;
    const lower = obj.text.toLowerCase();
    const myNick = bot.nick.toLowerCase();
    const wasMentioned = lower.includes(`@${myNick}`);
    if (!wasMentioned || NO_CHAT) return;
    const now = Date.now();
    if (now - st.lastReply < 4000 || Math.random() > REPLY_CHANCE) return;
    st.lastReply = now;
    setTimeout(() => {
      if (stopping) return;
      if (Math.random() < 0.2) send(mediaUrl(pick([...STICKERS, ...GIFS]), BASE));
      else send(pick(REPLIES));
    }, 1200 + rnd(1500));
  });

  st.hb = setInterval(() => publish(encodePresence(bot.id, bot.nick)), HEARTBEAT_MS);
  if (!NO_CHAT) st.timer = setInterval(chatTurn, INTERVAL + rnd(6000));
}

function shutdown(sig) {
  if (stopping) return;
  stopping = true;
  console.log(`[bots] ${sig}: остановка…`);
  for (const st of state.values()) {
    clearInterval(st.hb); clearInterval(st.timer);
    try { if (st.client?.connected) st.client.publish(TOPIC, encodeBye(st.id), { qos: 0 }); } catch { /* ignore */ }
    try { st.client?.end(); } catch { /* ignore */ }
  }
  setTimeout(() => process.exit(0), 400).unref();
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

for (const b of BOTS) connect(b);
console.log(`[bots] запущены: ${BOTS.map((b) => b.nick).join(', ')}; интервал ${INTERVAL / 1000}с; топик ${TOPIC}`);
