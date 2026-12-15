/**
 * Ядро чата: чистые функции и классы без DOM и сети.
 * Используется и в браузере (src/app.js), и в node:test (tests/*.test.js).
 */

export const MAX_NICK = 24;
export const MAX_TEXT = 1000;
export const MAX_PAYLOAD = 8192;

/** Нормализует никнейм: строки, пробелы, управляющие символы, длина в code points. */
export function normalizeNick(raw) {
  const s = String(raw ?? '')
    .normalize('NFC')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return [...s].slice(0, MAX_NICK).join('').trim();
}

/** Проверяет и нормализует текст сообщения. Сохраняет переводы строк и табы. */
export function validateText(raw) {
  if (typeof raw !== 'string') return { ok: false, reason: 'empty' };
  const text = raw
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .trim();
  if (!text) return { ok: false, reason: 'empty' };
  if ([...text].length > MAX_TEXT) return { ok: false, reason: 'too_long' };
  return { ok: true, text };
}

const ID_RE = /^[A-Za-z0-9_.:-]{1,64}$/;

function cleanId(v) {
  return typeof v === 'string' && ID_RE.test(v) ? v : null;
}

function reqNick(v) {
  const nick = normalizeNick(v);
  if (!nick) throw new Error('empty nick');
  return nick;
}

export const HISTORY_TOPIC_PREFIX = 'erz2k-chat/v1/hist';

/** Персональный топик истории для клиента: бот публикует сюда последние сообщения канала. */
export function historyTopic(id) {
  const cid = cleanId(id);
  if (!cid) throw new Error('bad id');
  return `${HISTORY_TOPIC_PREFIX}/${cid}`;
}

/** Публикует присутствие: {t:'p', id, nick}. */
export function encodePresence(id, nick) {
  const cid = cleanId(id);
  if (!cid) throw new Error('bad id');
  return JSON.stringify({ t: 'p', id: cid, nick: reqNick(nick) });
}

/** Публикует выход: {t:'b', id}. */
export function encodeBye(id) {
  const cid = cleanId(id);
  if (!cid) throw new Error('bad id');
  return JSON.stringify({ t: 'b', id: cid });
}

/** Публикует сообщение: {t:'m', id, from, nick, text, ts}. */
export function encodeMessage({ id, from, nick, text, ts }) {
  const mid = cleanId(id);
  const cid = cleanId(from);
  if (!mid || !cid) throw new Error('bad id');
  const v = validateText(text);
  if (!v.ok) throw new Error(`bad text: ${v.reason}`);
  if (!Number.isFinite(ts) || ts <= 0) throw new Error('bad ts');
  return JSON.stringify({ t: 'm', id: mid, from: cid, nick: reqNick(nick), text: v.text, ts });
}

function toText(raw) {
  if (typeof raw === 'string') return raw;
  if (raw instanceof ArrayBuffer) return new TextDecoder().decode(new Uint8Array(raw));
  if (ArrayBuffer.isView(raw)) return new TextDecoder().decode(raw);
  return null;
}

/** Разбирает и валидирует входящий payload. Возвращает null на любой мусор. */
export function parsePayload(raw) {
  const text = toText(raw);
  if (text === null) return null;
  const rawBytes = new TextEncoder().encode(text).length;
  const isVoice = /^\s*\{\s*"t"\s*:\s*"vm"/.test(text);
  if (rawBytes > MAX_PAYLOAD && !isVoice) return null;
  let obj;
  try {
    obj = JSON.parse(text);
  } catch {
    return null;
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;

  if (obj.t === 'p' || obj.t === 'b') {
    const id = cleanId(obj.id);
    if (!id) return null;
    if (obj.t === 'b') return { t: 'b', id };
    const nick = normalizeNick(obj.nick);
    if (!nick) return null;
    return { t: 'p', id, nick };
  }

  if (obj.t === 'm') {
    const id = cleanId(obj.id);
    const from = cleanId(obj.from);
    const nick = normalizeNick(obj.nick);
    if (!id || !from || !nick) return null;
    const v = validateText(obj.text);
    if (!v.ok) return null;
    if (!Number.isFinite(obj.ts) || obj.ts <= 0) return null;
    return { t: 'm', id, from, nick, text: v.text, ts: obj.ts };
  }

  // голосовое сообщение (веб → мост): {t:'vm', id, from, nick, mime, dur, data}
  if (obj.t === 'vm') {
    const id = cleanId(obj.id);
    const from = cleanId(obj.from);
    const nick = normalizeNick(obj.nick);
    if (!id || !from || !nick) return null;
    if (typeof obj.mime !== 'string' || !/^audio\/[a-z0-9.+-]{1,30}$/i.test(obj.mime)) return null;
    if (!Number.isFinite(obj.dur) || obj.dur <= 0 || obj.dur > 60) return null;
    if (typeof obj.data !== 'string' || obj.data.length < 16 || obj.data.length > 800000) return null;
    if (!/^[A-Za-z0-9+/=]+$/.test(obj.data)) return null;
    return { t: 'vm', id, from, nick, mime: obj.mime.toLowerCase(), dur: obj.dur, data: obj.data };
  }

  // маркер конца истории: {t:'he', count:N}
  if (obj.t === 'he') {
    if (!Number.isInteger(obj.count) || obj.count < 0 || obj.count > 10000) return null;
    return { t: 'he', count: obj.count };
  }

  return null;
}

/**
 * Учёт онлайн-участников без сервера: heartbeat'ы + TTL.
 * see/leave/sweep возвращают {events, changed}; события:
 * {kind:'join', nick} | {kind:'leave', nick} | {kind:'rename', nick, oldNick}.
 */
export class PresenceTracker {
  constructor({ selfId, ttlMs = 12000 }) {
    this.selfId = selfId;
    this.ttlMs = ttlMs;
    this.peers = new Map(); // id -> { id, nick, lastSeen }
  }

  see(id, nick, now) {
    if (id === this.selfId) return { events: [], changed: false };
    const p = this.peers.get(id);
    if (!p) {
      this.peers.set(id, { id, nick, lastSeen: now });
      return { events: [{ kind: 'join', nick }], changed: true };
    }
    const oldNick = p.nick;
    p.lastSeen = now;
    if (oldNick !== nick) {
      p.nick = nick;
      return { events: [{ kind: 'rename', nick, oldNick }], changed: true };
    }
    return { events: [], changed: false };
  }

  leave(id, now) {
    if (id === this.selfId) return { events: [], changed: false };
    const p = this.peers.get(id);
    if (!p) return { events: [], changed: false };
    this.peers.delete(id);
    return { events: [{ kind: 'leave', nick: p.nick }], changed: true };
  }

  sweep(now) {
    const events = [];
    for (const [id, p] of this.peers) {
      if (now - p.lastSeen > this.ttlMs) {
        this.peers.delete(id);
        events.push({ kind: 'leave', nick: p.nick });
      }
    }
    return { events, changed: events.length > 0 };
  }

  list() {
    return [...this.peers.values()]
      .map(({ id, nick }) => ({ id, nick }))
      .sort((a, b) => {
        const byNick = a.nick.localeCompare(b.nick, 'ru', { sensitivity: 'base' });
        return byNick !== 0 ? byNick : a.id.localeCompare(b.id);
      });
  }
}

/** Не чаще одного сообщения за cooldownMs; неудачная попытка не сдвигает окно. */
export class RateLimiter {
  constructor(cooldownMs = 1000) {
    this.cooldownMs = cooldownMs;
    this.lastAt = -Infinity;
  }

  tryAcquire(now) {
    if (now - this.lastAt < this.cooldownMs) return false;
    this.lastAt = now;
    return true;
  }
}

const MENTION_RE = /(?<![\p{L}\p{N}_@])@[\p{L}\p{N}_-]{1,24}/gu;

/**
 * Режет текст на сегменты text/mention.
 * self=true, если упоминание совпадает с моим ником (или его первым словом).
 */
export function splitMentions(text, myNick) {
  const s = String(text ?? '');
  if (!s) return [];
  const my = normalizeNick(myNick).toLowerCase();
  const first = my.split(' ')[0];
  const out = [];
  let last = 0;
  for (const m of s.matchAll(MENTION_RE)) {
    if (m.index > last) {
      out.push({ type: 'text', value: s.slice(last, m.index), self: false });
    }
    const token = m[0];
    const lower = token.slice(1).toLowerCase();
    const self = Boolean(my) && (lower === my || lower === first);
    out.push({ type: 'mention', value: token, self });
    last = m.index + token.length;
  }
  if (last < s.length) out.push({ type: 'text', value: s.slice(last), self: false });
  return out;
}

/** Локальное время сообщения в формате ЧЧ:ММ. */
export function formatTime(ts) {
  const d = new Date(ts);
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

const K_NICK = 'erz2kchat.nick';
const K_THEME = 'erz2kchat.theme';
const K_SOUND = 'erz2kchat.sound';

/**
 * Безопасная обёртка над localStorage: ник, тема, звук.
 * Любые исключения storage глушатся — возвращаются дефолты.
 */
export function createStore(storage) {
  const get = (k) => {
    try {
      const v = storage.getItem(k);
      return typeof v === 'string' ? v : null;
    } catch {
      return null;
    }
  };
  const set = (k, v) => {
    try {
      storage.setItem(k, v);
    } catch {
      /* приватный режим / переполнение — молча игнорируем */
    }
  };
  const remove = (k) => {
    try {
      storage.removeItem(k);
    } catch {
      /* ignore */
    }
  };

  const getTheme = () => (get(K_THEME) === 'light' ? 'light' : 'dark');
  const getSound = () => {
    const v = get(K_SOUND);
    if (v === '0') return false;
    return true;
  };

  return {
    getNick() {
      return normalizeNick(get(K_NICK));
    },
    setNick(nick) {
      const v = normalizeNick(nick);
      if (!v) return '';
      set(K_NICK, v);
      return v;
    },
    getTheme,
    setTheme(theme) {
      if (theme !== 'light' && theme !== 'dark') return getTheme();
      set(K_THEME, theme);
      return theme;
    },
    getSound,
    setSound(on) {
      const v = Boolean(on);
      set(K_SOUND, v ? '1' : '0');
      return v;
    },
    clearNick() {
      remove(K_NICK);
    },
  };
}

const DISCORD_EMOJI_RE = /<(a?):([A-Za-z0-9_~-]{1,64}):(\d{5,25})>/g;

/**
 * Режет текст на сегменты text/emoji: Discord-разметка <:name:id> / <a:name:id>
 * (кастомные эмодзи сервера) → инлайн-эмодзи с CDN-ссылкой. Чистая функция.
 */
export function splitDiscordEmoji(text) {
  const s = String(text ?? '');
  if (!s) return [];
  const out = [];
  let last = 0;
  for (const m of s.matchAll(DISCORD_EMOJI_RE)) {
    if (m.index > last) out.push({ type: 'text', value: s.slice(last, m.index) });
    const animated = m[1] === 'a';
    const id = m[3];
    out.push({
      type: 'emoji',
      id,
      name: m[2],
      animated,
      src: `https://cdn.discordapp.com/emojis/${id}.${animated ? 'gif' : 'png'}?size=48`,
    });
    last = m.index + m[0].length;
  }
  if (last < s.length) out.push({ type: 'text', value: s.slice(last) });
  return out;
}
