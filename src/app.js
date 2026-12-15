/**
 * DOM-обвязка чата и MQTT-транспорт.
 * Вся логика сессии — в ChatSession (src/chat.js), чистые функции — в src/core.js.
 * Пользовательские данные рендерятся только через textContent / createTextNode.
 */

import {
  createStore,
  splitMentions,
  formatTime,
  normalizeNick,
  MAX_TEXT,
  splitDiscordEmoji,
} from './core.js?v=24';
import { ChatSession } from './chat.js?v=24';
import { STICKERS, GIFS, detectMedia, mediaUrl } from './media.js?v=29';
import { SERVER_EMOJIS } from './server-emojis.js?v=24';

const serverEmojiSrc = new Map(SERVER_EMOJIS.map((e) => [e.id, e.src]));

function resolveTopic() {
  // ?topic=... — изоляция тестов/отдельных комнат (мост и история слушают боевой топик)
  try {
    const t = new URLSearchParams(location.search).get('topic');
    if (t && /^[A-Za-z0-9_./-]{1,80}$/.test(t)) return t;
  } catch { /* ignore */ }
  return 'erz2k-chat/v1/lobby';
}
const TOPIC = resolveTopic();
const HEARTBEAT_MS = 4000;
const TICK_MS = 1000;
const TTL_MS = 12000;
const COOLDOWN_MS = 1000;
const MAX_ROWS = 300;
const BROKERS = [
  'wss://broker.emqx.io:8084/mqtt',
  'wss://broker.hivemq.com:8884/mqtt',
];
const EMOJIS = [
  '😀', '😃', '😄', '😁', '😆', '😅', '😂', '🤣',
  '😊', '😇', '🙂', '😉', '😍', '🥰', '😘', '😋',
  '😜', '🤪', '🤨', '🤔', '🤐', '😐', '😴', '🥵',
  '😎', '🤓', '🧐', '😢', '😭', '😤', '😡', '🤯',
  '😱', '🥳', '🤗', '🤫', '👍', '👎', '👏', '🙏',
  '🤝', '💪', '✌️', '👌', '❤️', '🔥', '✨', '💯',
  '🎉', '🚀', '👀', '💀', '🤡', '👻', '💩', '🤖',
  '⚡', '💤', '🎂', '🍕', '☕', '🌙', '☀️', '⭐',
];

const $ = (id) => document.getElementById(id);

const els = {
  statusBtn: $('statusBtn'),
  statusText: $('statusText'),
  onlineBtn: $('onlineBtn'),
  onlineCount: $('onlineCount'),
  onlinePanel: $('onlinePanel'),
  onlineList: $('onlineList'),
  nickBtn: $('nickBtn'),
  themeBtn: $('themeBtn'),
  soundBtn: $('soundBtn'),
  messages: $('messages'),
  newMsgBtn: $('newMsgBtn'),
  composer: $('composer'),
  input: $('input'),
  counter: $('counter'),
  emojiBtn: $('emojiBtn'),
  emojiPanel: $('emojiPanel'),
  toast: $('toast'),
  nickModal: $('nickModal'),
  nickForm: $('nickForm'),
  nickTitle: $('nickTitle'),
  nickInput: $('nickInput'),
  nickError: $('nickError'),
  nickSubmit: $('nickSubmit'),
};

const mqttLib = typeof window.mqtt !== 'undefined' ? window.mqtt : null;

function safeStorage() {
  try {
    return window.localStorage;
  } catch {
    return { getItem: () => null, setItem: () => {}, removeItem: () => {} };
  }
}
const store = createStore(safeStorage());

// ---------- Состояние ----------

let myNick = store.getNick();
let session = null;
let activeClient = null;
let brokerIdx = 0;
let hadConnected = false;
let fallbackTimer = null;
let connectWatchdog = null;
let heartbeatTimer = null;
let tickTimer = null;
let soundOn = store.getSound();
let emojiOpen = false;
let toastTimer = null;
let audioCtx = null;
let nickModalMode = 'first';
let historyShown = false;
// { key, own, ts } — группировка подряд идущих сообщений.
// Ключ = автор (from) + ник: у сообщений из Discord from общий 'discord',
// поэтому один from НЕ отличает авторов — без ника имена бы слипались.
let lastBubble = null;
const GROUP_MS = 5 * 60 * 1000;

// ---------- Мелкие утилиты DOM ----------

function el(tag, cls, text) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
}

function firstChar(nick) {
  return [...nick][0] || '?';
}

function hue(nick) {
  let h = 0;
  for (const ch of nick) h = (h * 31 + ch.codePointAt(0)) >>> 0;
  return h % 360;
}

// ---------- Статус / онлайн ----------

function setStatus(state, text) {
  els.statusBtn.dataset.status = state;
  els.statusText.textContent = text;
  els.statusBtn.title = text;
}

function updateOnline(peers) {
  const list = Array.isArray(peers) ? peers : [];
  els.onlineCount.textContent = String(list.length + 1);
  els.onlineList.replaceChildren();
  const me = el('li', 'online-item self', `${myNick} (вы)`);
  els.onlineList.append(me);
  for (const p of list) els.onlineList.append(el('li', 'online-item', p.nick));
}

function setOnlinePanel(open) {
  els.onlinePanel.hidden = !open;
  els.onlineBtn.setAttribute('aria-expanded', String(open));
}

function updateNickUI() {
  els.nickBtn.textContent = myNick || 'Ник';
  els.nickBtn.title = myNick ? `Сменить ник (сейчас: ${myNick})` : 'Выбрать ник';
  els.nickBtn.setAttribute('aria-label', els.nickBtn.title);
  if (myNick) document.title = `${myNick} — Чат`;
}

// ---------- Сообщения ----------

function appendRow(node) {
  els.messages.append(node);
  while (els.messages.children.length > MAX_ROWS) {
    els.messages.firstElementChild.remove();
  }
}

function nearBottom() {
  const m = els.messages;
  return m.scrollHeight - m.scrollTop - m.clientHeight < 80;
}

function scrollToBottom() {
  els.messages.scrollTop = els.messages.scrollHeight;
}

function addSystem(text) {
  if (!text) return;
  const stick = nearBottom();
  lastBubble = null; // системная строка разрывает группу сообщений
  appendRow(el('div', 'sys', text));
  if (stick) scrollToBottom();
}

function appendTextWithEmoji(parent, value) {
  for (const part of splitDiscordEmoji(value)) {
    if (part.type === 'emoji') {
      const img = document.createElement('img');
      img.className = 'emoji-img';
      img.src = serverEmojiSrc.get(part.id) || part.src;
      img.alt = `:${part.name}:`;
      img.title = `:${part.name}:`;
      img.loading = 'lazy';
      img.referrerPolicy = 'no-referrer';
      img.draggable = false;
      parent.append(img);
    } else {
      parent.append(document.createTextNode(part.value));
    }
  }
}

function addMessage(m, own, { animate = true } = {}) {
  const prev = lastBubble;
  const key = own ? 'self' : `${m.from}|${String(m.nick).toLowerCase()}`;
  const grouped = Boolean(
    prev &&
      prev.own === own &&
      prev.key === key &&
      m.ts >= prev.ts &&
      m.ts - prev.ts <= GROUP_MS,
  );
  lastBubble = { key, own, ts: m.ts };

  const row = el(
    'div',
    `msg${own ? ' own' : ''}${grouped ? ' grouped' : ''}${animate ? ' animate' : ''}`,
  );
  row.dataset.id = m.id;
  row.dataset.nick = own ? 'self' : m.nick;

  if (!own && !grouped) {
    const avatar = el('div', 'avatar', firstChar(m.nick));
    avatar.setAttribute('aria-hidden', 'true');
    avatar.style.setProperty('--avatar-h', String(hue(m.nick)));
    row.append(avatar);
  }

  const body = el('div', 'msg-body');
  const bubble = el('div', 'bubble');

  // Telegram-стиль: имя автора (у первого в группе) и время — внутри пузыря
  if (!own && !grouped) {
    const author = el('span', 'author', m.nick);
    author.style.setProperty('--author-h', String(hue(m.nick)));
    bubble.append(author);
  }

  const media = detectMedia(m.text);
  if (media) {
    bubble.classList.add('media-bubble');
    const link = el('a', 'media-link');
    link.href = media.url;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    if (media.kind === 'audio' || media.kind === 'video') {
      const av = document.createElement(media.kind);
      av.className = media.kind === 'audio' ? 'media-audio' : 'media-video';
      av.src = media.url;
      av.controls = true;
      av.preload = 'metadata';
      av.referrerPolicy = 'no-referrer';
      if (media.kind === 'video') { av.playsInline = true; av.setAttribute('playsinline', ''); }
      link.removeAttribute('target');
      link.append(av);
    } else {
      const img = document.createElement('img');
      img.className = `media-img media-${media.kind}`;
      img.src = media.url;
      img.alt = media.kind === 'gif' ? 'Гифка' : 'Картинка';
      img.loading = 'lazy';
      img.referrerPolicy = 'no-referrer';
      img.draggable = false;
      link.append(img);
    }
    if (media.caption) {
      const cap = el('div', 'media-caption');
      appendTextWithEmoji(cap, media.caption);
      bubble.append(cap);
    }
    bubble.append(link);
  } else {
    const textEl = el('div', 'bubble-text');
    const segments = splitMentions(m.text, session ? session.nick : '');
    for (const seg of segments) {
      if (seg.type === 'mention') {
        textEl.append(el('span', `mention${seg.self ? ' self' : ''}`, seg.value));
      } else {
        appendTextWithEmoji(textEl, seg.value);
      }
    }
    // сообщение только из эмодзи (кастомных или Unicode) → крупный «jumbo»-рендер
    const onlyEmoji = segments.length > 0 && segments.every((seg) => {
      if (seg.type === 'mention') return false;
      const parts = splitDiscordEmoji(seg.value);
      return parts.length > 0 && parts.every((p) => (
        p.type === 'emoji'
        || (p.type === 'text' && /^(?:\p{Extended_Pictographic}|\uFE0F|\u200D|\s)+$/u.test(p.value))
      ));
    });
    if (onlyEmoji) textEl.classList.add('only-emoji');
    bubble.append(textEl);
  }

  const time = el('time', 'time', formatTime(m.ts));
  try {
    time.dateTime = new Date(m.ts).toISOString();
  } catch { /* некорректный ts — не критично */ }
  bubble.append(time);

  body.append(bubble);
  row.append(body);
  appendRow(row);
}

/** История из персонального топика: без звука и без плашки «новые сообщения». */
function renderHistoryActions(actions) {
  if (!actions || actions.length === 0) return;
  const stick = nearBottom();
  let added = false;
  for (const a of actions) {
    if (a.type === 'history') {
      if (!historyShown) {
        appendRow(el('div', 'sys history-sep', 'История чата — последние сообщения'));
        historyShown = true;
      }
      addMessage(a.message, false, { animate: false });
      added = true;
    }
  }
  // история идёт потоком с паузами: не дёргаем скролл, если пользователь читает выше
  if (added && stick) scrollToBottom();
}

function renderActions(actions) {
  if (!actions || actions.length === 0) return;
  const stick = nearBottom();
  let hasNew = false;

  for (const a of actions) {
    if (a.type === 'system') {
      // входы/выходы/переименования в ленту не пишем (спам при мобильных
      // переподключениях) — обновляется только список онлайн
      if (a.kind === 'join') publishPresence();
    } else if (a.type === 'peers') {
      updateOnline(a.peers);
    } else if (a.type === 'message') {
      addMessage(a.message, false);
      hasNew = true;
      beep();
    }
  }

  if (hasNew) {
    if (stick) scrollToBottom();
    else els.newMsgBtn.hidden = false;
  }
}

// ---------- MQTT ----------

function makeClientId() {
  let s = '';
  for (let i = 0; i < 16; i++) s += Math.floor(Math.random() * 36).toString(36);
  return `c${s}`;
}

function publishPresence() {
  if (!session || !activeClient?.connected) return;
  activeClient.publish(TOPIC, session.presencePayload(), { qos: 0, retain: false });
}

function publishBye() {
  if (!session || !activeClient?.connected) return;
  try {
    activeClient.publish(TOPIC, session.byePayload(), { qos: 0, retain: false });
  } catch { /* ignore */ }
}

function clearConnectWatchdog() {
  clearTimeout(connectWatchdog);
  connectWatchdog = null;
}

/** Принудительное переподключение (клик по статусу, online, возврат на вкладку). */
function forceReconnect() {
  if (!session) return;
  clearTimeout(fallbackTimer);
  clearConnectWatchdog();
  try { activeClient?.end(true); } catch { /* ignore */ }
  activeClient = null;
  setStatus(hadConnected ? 'reconnecting' : 'connecting', hadConnected ? 'Переподключение…' : 'Подключение…');
  setTimeout(connectBroker, 50);
}

function connectBroker() {
  if (!session) return;
  if (!mqttLib) {
    setStatus('error', 'MQTT не загружен');
    toast('Не удалось загрузить MQTT-клиент');
    return;
  }
  clearTimeout(fallbackTimer);
  const url = BROKERS[brokerIdx % BROKERS.length];
  setStatus(
    hadConnected ? 'reconnecting' : 'connecting',
    hadConnected ? 'Переподключение…' : 'Подключение…',
  );

  let client;
  try {
    client = mqttLib.connect(url, {
      clientId: session.selfId,
      clean: true,
      keepalive: 30,
      reconnectPeriod: 3000,
      connectTimeout: 5000,
    });
  } catch (err) {
    console.warn('[mqtt] connect threw', err);
    brokerIdx = (brokerIdx + 1) % BROKERS.length;
    fallbackTimer = setTimeout(connectBroker, 1500);
    return;
  }

  activeClient = client;
  let everConnected = false;
  let givenUp = false;

  const giveUp = () => {
    if (givenUp || client !== activeClient || everConnected) return;
    givenUp = true;
    clearConnectWatchdog();
    try { client.end(true); } catch { /* ignore */ }
    brokerIdx = (brokerIdx + 1) % BROKERS.length;
    fallbackTimer = setTimeout(connectBroker, 1500);
  };

  // если сокет «завис» без error/close — принудительно переключаем брокер через 6.5 с
  clearConnectWatchdog();
  connectWatchdog = setTimeout(() => {
    if (client === activeClient && !everConnected) giveUp();
  }, 6500);

  client.on('connect', () => {
    if (client !== activeClient) return;
    everConnected = true;
    hadConnected = true;
    clearTimeout(fallbackTimer);
    clearConnectWatchdog();
    setStatus('online', 'Онлайн');
    // основной топик + персональный топик истории (бот пришлёт сюда последние сообщения)
    client.subscribe([TOPIC, session.historyTopic()], { qos: 0 }, (err) => {
      if (err) console.warn('[mqtt] subscribe error', err);
    });
    publishPresence();
  });

  client.on('reconnect', () => {
    if (client === activeClient) setStatus('reconnecting', 'Переподключение…');
  });

  client.on('offline', () => {
    if (client === activeClient && everConnected) setStatus('reconnecting', 'Переподключение…');
  });

  client.on('close', () => {
    if (client !== activeClient) return;
    if (!everConnected) giveUp();
    else setStatus('reconnecting', 'Переподключение…');
  });

  client.on('error', (err) => {
    console.warn('[mqtt] error', err && err.message ? err.message : err);
    if (!everConnected) giveUp();
  });

  client.on('message', (topic, payload) => {
    if (!session) return;
    if (topic === TOPIC) {
      renderActions(session.handlePayload(payload, Date.now()));
    } else if (topic === session.historyTopic()) {
      renderHistoryActions(session.handleHistoryPayload(payload));
    }
  });
}

// ---------- Запуск чата ----------

function startChat(nick) {
  const normalized = normalizeNick(nick);
  if (!normalized) return;
  myNick = normalized;
  store.setNick(myNick);

  session = new ChatSession({
    selfId: makeClientId(),
    nick: myNick,
    ttlMs: TTL_MS,
    cooldownMs: COOLDOWN_MS,
  });

  lastBubble = null;
  updateNickUI();
  updateOnline([]);
  addSystem(`Добро пожаловать! Вы в чате как ${myNick}`);
  hideNickModal();
  connectBroker();

  clearInterval(heartbeatTimer);
  heartbeatTimer = setInterval(publishPresence, HEARTBEAT_MS);
  clearInterval(tickTimer);
  tickTimer = setInterval(() => {
    if (!session) return;
    renderActions(session.tick(Date.now()));
  }, TICK_MS);

  els.input.focus();
}

// ---------- Модалка ника ----------

function showNickModal(mode) {
  nickModalMode = mode;
  els.nickTitle.textContent = mode === 'first' ? 'Как вас зовут?' : 'Сменить ник';
  els.nickSubmit.textContent = mode === 'first' ? 'Войти в чат' : 'Сохранить';
  els.nickInput.value = mode === 'change' ? myNick : '';
  els.nickError.hidden = true;
  els.nickModal.hidden = false;
  setTimeout(() => {
    els.nickInput.focus();
    els.nickInput.select();
  }, 30);
}

function hideNickModal() {
  els.nickModal.hidden = true;
}

els.nickForm.addEventListener('submit', (e) => {
  e.preventDefault();
  const nick = normalizeNick(els.nickInput.value);
  if (!nick) {
    els.nickError.textContent = 'Введите никнейм (до 24 символов)';
    els.nickError.hidden = false;
    els.nickInput.focus();
    return;
  }

  if (!session) {
    startChat(nick);
    return;
  }

  const old = session.nick;
  const res = session.setNick(nick);
  if (!res.ok) {
    els.nickError.textContent = 'Введите никнейм (до 24 символов)';
    els.nickError.hidden = false;
    return;
  }
  myNick = res.nick;
  store.setNick(myNick);
  hideNickModal();
  updateNickUI();
  updateOnline(session.peers());
  if (old !== res.nick) addSystem(`Вы теперь ${res.nick}`);
  publishPresence();
  els.input.focus();
});

els.nickInput.addEventListener('input', () => {
  els.nickError.hidden = true;
});

els.nickModal.addEventListener('click', (e) => {
  if (e.target === els.nickModal && session) hideNickModal();
});

els.nickBtn.addEventListener('click', () => {
  showNickModal(session ? 'change' : 'first');
});

// ---------- Composer ----------

function autoGrow() {
  els.input.style.height = 'auto';
  els.input.style.height = `${Math.min(els.input.scrollHeight, 140)}px`;
}

function updateCounter() {
  const n = [...els.input.value].length;
  els.counter.hidden = n === 0;
  els.counter.textContent = `${n}/${MAX_TEXT}`;
  els.counter.classList.toggle('over', n > MAX_TEXT);
}

function shake() {
  const wrap = els.input.closest('.input-wrap');
  if (!wrap) return;
  wrap.classList.remove('shake');
  void wrap.offsetWidth;
  wrap.classList.add('shake');
}

function sendCurrent() {
  if (!session) return;
  if (!activeClient?.connected) {
    toast('Нет соединения — сообщение не отправлено');
    return;
  }

  const res = session.prepareSend(els.input.value, Date.now());
  if (!res.ok) {
    if (res.reason === 'cooldown') {
      toast('Не так быстро — подождите секунду');
      shake();
    } else if (res.reason === 'too_long') {
      toast('Слишком длинное сообщение (макс. 1000 символов)');
    } else {
      els.input.focus();
    }
    return; // текст остаётся в поле
  }

  addMessage(res.message, true);
  scrollToBottom();
  els.newMsgBtn.hidden = true;
  els.input.value = '';
  autoGrow();
  updateCounter();
  if (emojiOpen) setEmojiOpen(false);
  activeClient.publish(TOPIC, res.payload, { qos: 0, retain: false });
  els.input.focus();
}

/** Отправка стикера/гифки: медиа-сообщение — это URL картинки (рендерится везде, превью в Discord). */
function sendMedia(entry) {
  if (!session) return;
  if (!activeClient?.connected) {
    toast('Нет соединения — не отправлено');
    return;
  }
  const url = typeof entry === 'string' ? entry : mediaUrl(entry, location.href);
  if (typeof entry === 'string' && !detectMedia(url)) {
    toast('Это не ссылка на картинку или гифку');
    return;
  }
  const res = session.prepareSend(url, Date.now());
  if (!res.ok) {
    if (res.reason === 'cooldown') {
      toast('Не так быстро — подождите секунду');
      shake();
    } else {
      toast('Не удалось отправить');
    }
    return;
  }
  addMessage(res.message, true);
  scrollToBottom();
  els.newMsgBtn.hidden = true;
  if (emojiOpen) setEmojiOpen(false);
  activeClient.publish(TOPIC, res.payload, { qos: 0, retain: false });
  els.input.focus();
}

els.input.addEventListener('input', () => {
  autoGrow();
  updateCounter();
});

els.input.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    sendCurrent();
  }
});

els.composer.addEventListener('submit', (e) => {
  e.preventDefault();
  sendCurrent();
});


// ---------- Голосовые сообщения (MediaRecorder → MQTT vm → бот → Discord-вложение) ----------
let voiceRec = null;
let voiceChunks = [];
let voiceStart = 0;
let voiceTimer = null;

async function toggleVoice() {
  if (voiceBtnEl.classList.contains('recording') && voiceRec) { voiceRec.stop(); return; }
  if (!session) return;
  if (!activeClient?.connected) { toast('Нет соединения — не отправлено'); return; }
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    const cand = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus', 'audio/mp4'];
    const mime = cand.find((m) => window.MediaRecorder && MediaRecorder.isTypeSupported(m)) || '';
    const rec = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
    voiceChunks = []; voiceRec = rec; voiceStart = Date.now();
    rec.ondataavailable = (e) => { if (e.data && e.data.size) voiceChunks.push(e.data); };
    rec.onstop = async () => {
      clearTimeout(voiceTimer);
      voiceBtnEl.classList.remove('recording');
      voiceBtnEl.setAttribute('aria-pressed', 'false');
      stream.getTracks().forEach((t) => t.stop());
      const dur = (Date.now() - voiceStart) / 1000;
      const type = (rec.mimeType || 'audio/webm').split(';')[0];
      voiceRec = null;
      if (dur < 0.4) return;
      try {
        const buf = new Uint8Array(await new Blob(voiceChunks, { type }).arrayBuffer());
        if (buf.length > 400000) { toast('Голосовое слишком длинное (макс ~30 с)'); return; }
        let bin = '';
        for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
        const payload = JSON.stringify({
          t: 'vm', id: `${session.selfId}:v${Date.now().toString(36)}`, from: session.selfId,
          nick: session.nick, mime: type, dur: Math.round(dur * 10) / 10, data: btoa(bin),
        });
        if (payload.length > 900000) { toast('Слишком большое голосовое'); return; }
        activeClient.publish(TOPIC, payload, { qos: 0, retain: false });
        toast('Отправляю голосовое…');
      } catch { toast('Не удалось отправить голосовое'); }
    };
    rec.start();
    voiceBtnEl.classList.add('recording');
    voiceBtnEl.setAttribute('aria-pressed', 'true');
    voiceTimer = setTimeout(() => { if (voiceRec && voiceRec.state === 'recording') voiceRec.stop(); }, 30000);
    toast('Запись… нажми ещё раз, чтобы отправить');
  } catch { toast('Нет доступа к микрофону'); }
}

const voiceBtnEl = $('voiceBtn');
if (voiceBtnEl) voiceBtnEl.addEventListener('click', toggleVoice);

// ---------- Прокрутка ----------

els.messages.addEventListener('scroll', () => {
  if (nearBottom()) els.newMsgBtn.hidden = true;
});

els.newMsgBtn.addEventListener('click', () => {
  els.newMsgBtn.hidden = true;
  scrollToBottom();
});

// ---------- Онлайн-панель ----------

els.onlineBtn.addEventListener('click', () => {
  setOnlinePanel(els.onlinePanel.hidden);
});

document.addEventListener('click', (e) => {
  if (els.onlinePanel.hidden) return;
  if (els.onlinePanel.contains(e.target) || els.onlineBtn.contains(e.target)) return;
  setOnlinePanel(false);
});

// ---------- Эмодзи ----------

const GIF_CATS = [['hug', 'Обнять'], ['pat', 'Погладить'], ['wave', 'Помахать'], ['smile', 'Улыбка'], ['wink', 'Подмигнуть'], ['happy', 'Радость'], ['dance', 'Танец'], ['clap', 'Аплодисменты'], ['laugh', 'Смех'], ['kiss', 'Поцелуй'], ['blush', 'Смущение'], ['cuddle', 'Обнимашки'], ['handshake', 'Рукопожатие'], ['highfive', 'Пятюня'], ['salute', 'Честь'], ['thumbsup', 'Класс'], ['nod', 'Кивок'], ['shrug', 'Пожимание'], ['think', 'Задумался'], ['sleep', 'Спать'], ['cry', 'Поплакать'], ['local', 'Свои']];
let gifCategory = GIF_CATS[0][0];
const gifCache = new Map();

async function loadGifs(cat) {
  if (cat === 'local') return GIFS.map((g) => ({ url: mediaUrl(g, location.href), title: g.name }));
  const res = await fetch(`https://nekos.best/api/v2/${cat}?amount=20`, { headers: { Accept: 'application/json' } });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = await res.json();
  return (data.results || [])
    .map((r) => ({ url: r.url, title: r.anime_name || 'Гифка' }))
    .filter((x) => typeof x.url === 'string' && /^https?:\/\//.test(x.url));
}

function renderGifTab(body) {
  const cat = gifCategory;
  const chips = el('div', 'gif-chips');
  for (const [id, label] of GIF_CATS) {
    const c = el('button', `gif-chip${id === gifCategory ? ' active' : ''}`, label);
    c.type = 'button';
    c.dataset.cat = id;
    c.addEventListener('click', () => { gifCategory = id; renderPicker(); });
    chips.append(c);
  }
  const urlWrap = el('div', 'gif-url');
  const urlInput = document.createElement('input');
  urlInput.type = 'text';
  urlInput.placeholder = 'или вставь ссылку на гифку/картинку и Enter…';
  urlInput.setAttribute('aria-label', 'Ссылка на гифку');
  urlInput.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const v = urlInput.value.trim();
    if (!detectMedia(v)) { toast('Это не ссылка на картинку или гифку'); return; }
    sendMedia(v);
  });
  urlWrap.append(urlInput);
  const grid = el('div', 'gif-grid');
  const status = el('div', 'gif-status', 'Загрузка гифок…');
  body.replaceChildren(chips, urlWrap, status, grid);
  const paint = (items) => {
    status.remove();
    grid.replaceChildren(...items.map((it) => {
      const b = el('button', 'gif-btn');
      b.type = 'button';
      b.title = it.title;
      b.setAttribute('aria-label', `Гифка: ${it.title}`);
      const img = document.createElement('img');
      img.src = it.url;
      img.alt = '';
      img.loading = 'lazy';
      img.referrerPolicy = 'no-referrer';
      img.draggable = false;
      b.append(img);
      b.addEventListener('click', () => sendMedia(it.url));
      return b;
    }));
  };
  if (gifCache.has(cat)) { paint(gifCache.get(cat)); return; }
  loadGifs(cat)
    .then((items) => {
      gifCache.set(cat, items);
      if (pickerTab === 'gifs' && gifCategory === cat && body.isConnected) paint(items);
    })
    .catch(() => { status.textContent = 'Не удалось загрузить гифки — нажми вкладку ещё раз'; });
}

let pickerTab = 'emoji';

function buildEmojiPanel() {
  const tabs = el('div', 'picker-tabs');
  tabs.setAttribute('role', 'tablist');
  for (const [id, label] of [['emoji', 'Эмодзи'], ['server', 'Сервер'], ['stickers', 'Стикеры'], ['gifs', 'ГИФ']]) {
    const b = el('button', 'picker-tab', label);
    b.type = 'button';
    b.dataset.tab = id;
    b.setAttribute('role', 'tab');
    b.addEventListener('click', () => { pickerTab = id; renderPicker(); });
    tabs.append(b);
  }
  const body = el('div', 'picker-body');
  body.id = 'pickerBody';
  els.emojiPanel.replaceChildren(tabs, body);
  renderPicker();
}

function pickerItem(cls, title, ariaLabel, entry, onPick) {
  const b = el('button', cls);
  b.type = 'button';
  b.title = title;
  b.setAttribute('aria-label', ariaLabel);
  const img = document.createElement('img');
  img.src = mediaUrl(entry, location.href);
  img.alt = '';
  img.loading = 'lazy';
  img.draggable = false;
  b.append(img);
  b.addEventListener('click', onPick);
  return b;
}

function renderPicker() {
  const body = document.getElementById('pickerBody');
  if (!body) return;
  for (const b of els.emojiPanel.querySelectorAll('.picker-tab')) {
    b.setAttribute('aria-selected', String(b.dataset.tab === pickerTab));
  }
  if (pickerTab === 'emoji') {
    body.className = 'picker-body emoji-grid';
    body.replaceChildren(...EMOJIS.map((em) => {
      const b = el('button', 'emoji-btn', em);
      b.type = 'button';
      b.setAttribute('aria-label', `Эмодзи ${em}`);
      b.addEventListener('click', () => insertEmoji(em));
      return b;
    }));
  } else if (pickerTab === 'server') {
    body.className = 'picker-body emoji-grid';
    body.replaceChildren(...SERVER_EMOJIS.map((e) => {
      const b = el('button', 'srv-emoji-btn');
      b.type = 'button';
      b.title = `:${e.name}:`;
      b.setAttribute('aria-label', `Эмодзи сервера :${e.name}:`);
      const img = document.createElement('img');
      img.src = mediaUrl({ src: e.src }, location.href);
      img.alt = '';
      img.loading = 'lazy';
      img.draggable = false;
      b.append(img);
      b.addEventListener('click', () => insertEmoji(`<${e.animated ? 'a' : ''}:${e.name}:${e.id}>`));
      return b;
    }));
  } else if (pickerTab === 'stickers') {
    body.className = 'picker-body sticker-grid';
    body.replaceChildren(...STICKERS.map((st) => pickerItem(
      'sticker-btn', st.name, `Стикер: ${st.name}`, st, () => sendMedia(st),
    )));
  } else {
    body.className = 'picker-body gif-picker';
    renderGifTab(body);
  }
}

function setEmojiOpen(open) {
  emojiOpen = Boolean(open);
  els.emojiPanel.hidden = !emojiOpen;
  els.emojiBtn.setAttribute('aria-expanded', String(emojiOpen));
  if (emojiOpen) requestAnimationFrame(() => { if (nearBottom()) scrollToBottom(); });
}

function insertEmoji(em) {
  const v = els.input.value;
  if ([...v].length + [...em].length > MAX_TEXT) {
    toast('Достигнут лимит 1000 символов');
    return;
  }
  const start = els.input.selectionStart ?? v.length;
  const end = els.input.selectionEnd ?? start;
  els.input.value = v.slice(0, start) + em + v.slice(end);
  const pos = start + em.length;
  try { els.input.setSelectionRange(pos, pos); } catch { /* ignore */ }
  els.input.focus();
  autoGrow();
  updateCounter();
}

els.emojiBtn.addEventListener('click', () => setEmojiOpen(!emojiOpen));

// ---------- Тема ----------

function applyTheme(theme) {
  const t = theme === 'light' ? 'light' : 'dark';
  document.documentElement.dataset.theme = t;
  // иконки луны/солнца переключаются CSS (html[data-theme]); обновляем подписи и theme-color
  els.themeBtn.title = t === 'dark' ? 'Включить светлую тему' : 'Включить тёмную тему';
  els.themeBtn.setAttribute('aria-label', els.themeBtn.title);
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', t === 'dark' ? '#111214' : '#f8f5ef');
  return t;
}

els.themeBtn.addEventListener('click', () => {
  const current = document.documentElement.dataset.theme === 'light' ? 'light' : 'dark';
  store.setTheme(applyTheme(current === 'dark' ? 'light' : 'dark'));
});

// ---------- Звук ----------

function applySound(on) {
  soundOn = Boolean(on);
  // иконка колокольчика/перечёркнутого переключается CSS по aria-pressed
  els.soundBtn.setAttribute('aria-pressed', String(soundOn));
  els.soundBtn.title = soundOn ? 'Звук включён' : 'Звук выключен';
  els.soundBtn.setAttribute('aria-label', els.soundBtn.title);
}

function beep() {
  if (!soundOn) return;
  try {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    if (!audioCtx) audioCtx = new AC();
    if (audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
    const t0 = audioCtx.currentTime;
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(880, t0);
    osc.frequency.exponentialRampToValueAtTime(1320, t0 + 0.09);
    gain.gain.setValueAtTime(0.0001, t0);
    gain.gain.exponentialRampToValueAtTime(0.07, t0 + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.2);
    osc.connect(gain);
    gain.connect(audioCtx.destination);
    osc.start(t0);
    osc.stop(t0 + 0.22);
  } catch { /* аудио недоступно */ }
}

els.soundBtn.addEventListener('click', () => {
  const on = store.setSound(!soundOn);
  applySound(on);
  if (on) beep();
});

// ---------- Тост / клавиши ----------

function toast(msg) {
  els.toast.textContent = msg;
  els.toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { els.toast.hidden = true; }, 2200);
}

document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  if (!els.nickModal.hidden) {
    if (session) hideNickModal();
    return;
  }
  if (emojiOpen) {
    setEmojiOpen(false);
    return;
  }
  if (!els.onlinePanel.hidden) setOnlinePanel(false);
});

// ---------- Выход со страницы ----------

window.addEventListener('pagehide', () => {
  if (!session) return;
  publishBye();
  try { activeClient?.end(); } catch { /* ignore */ }
});

// ---------- Инициализация ----------

function init() {
  applyTheme(store.getTheme());
  applySound(store.getSound());
  buildEmojiPanel();
  setStatus('connecting', 'Подключение…');
  updateNickUI();

  els.statusBtn.addEventListener('click', () => {
    if (session && !activeClient?.connected) forceReconnect();
  });
  window.addEventListener('online', () => {
    if (session && !activeClient?.connected) forceReconnect();
  });
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && session && !activeClient?.connected) forceReconnect();
  });

  if (myNick) {
    startChat(myNick);
  } else {
    showNickModal('first');
  }
}

init();
