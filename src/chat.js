/**
 * ChatSession — состояние чата без DOM и сети.
 * UI-обвязка (src/app.js) вызывает методы и рендерит возвращённые действия.
 */

import {
  normalizeNick,
  validateText,
  encodePresence,
  encodeBye,
  encodeMessage,
  parsePayload,
  historyTopic,
  PresenceTracker,
  RateLimiter,
} from './core.js?v=13';

const MAX_SEEN = 2000;

export class ChatSession {
  constructor({ selfId, nick, ttlMs = 12000, cooldownMs = 1000, now = () => Date.now() }) {
    this.selfId = selfId;
    this.nick = normalizeNick(nick);
    this.now = now;
    this.seq = 0;
    this.tracker = new PresenceTracker({ selfId, ttlMs });
    this.limiter = new RateLimiter(cooldownMs);
    this.seenMessages = new Set(); // messageId -> уже обработано (дедуп + эхо)
    this.historyLoaded = false; // история из hist-топика принята до маркера he
  }

  /** Персональный топик истории (бот публикует туда последние сообщения канала). */
  historyTopic() {
    return historyTopic(this.selfId);
  }

  setNick(newNick) {
    const nick = normalizeNick(newNick);
    if (!nick) return { ok: false, reason: 'empty' };
    this.nick = nick;
    return { ok: true, nick };
  }

  presencePayload() {
    return encodePresence(this.selfId, this.nick);
  }

  byePayload() {
    return encodeBye(this.selfId);
  }

  peers() {
    return this.tracker.list();
  }

  /** Готовит исходящее сообщение; null-эффектов: cooldown/валидация не меняют состояние. */
  prepareSend(rawText, now = this.now()) {
    const v = validateText(rawText);
    if (!v.ok) return { ok: false, reason: v.reason };
    if (!this.limiter.tryAcquire(now)) return { ok: false, reason: 'cooldown' };

    const id = `${this.selfId}:${++this.seq}`;
    const message = { id, from: this.selfId, nick: this.nick, text: v.text, ts: now };
    const payload = encodeMessage(message);
    this.remember(id);
    return { ok: true, id, message, payload };
  }

  /** Разбирает входящий payload брокера и возвращает действия для UI. */
  handlePayload(raw, now = this.now()) {
    const obj = parsePayload(raw);
    if (!obj) return [];

    if (obj.t === 'p') {
      if (obj.id === this.selfId) return [];
      const { events, changed } = this.tracker.see(obj.id, obj.nick, now);
      return this._withPeers(events, changed);
    }

    if (obj.t === 'b') {
      const { events, changed } = this.tracker.leave(obj.id, now);
      return this._withPeers(events, changed);
    }

    if (obj.t === 'm') {
      if (obj.from === this.selfId) return [];
      if (this.seenMessages.has(obj.id)) return [];
      this.remember(obj.id);
      return [{
        type: 'message',
        message: { id: obj.id, from: obj.from, nick: obj.nick, text: obj.text, ts: obj.ts },
      }];
    }

    return [];
  }

  /**
   * Входящий payload из персонального топика истории.
   * До маркера {t:'he'} отдаёт {type:'history', message}; на маркере — {type:'history-end'};
   * после маркера всё игнорируется (повторная доставка истории не плодит дубли).
   */
  handleHistoryPayload(raw) {
    if (this.historyLoaded) return [];
    const obj = parsePayload(raw);
    if (!obj) return [];

    if (obj.t === 'm') {
      if (this.seenMessages.has(obj.id)) return [];
      this.remember(obj.id);
      return [{
        type: 'history',
        message: { id: obj.id, from: obj.from, nick: obj.nick, text: obj.text, ts: obj.ts },
      }];
    }

    if (obj.t === 'he') {
      this.historyLoaded = true;
      return [{ type: 'history-end', count: obj.count }];
    }

    return [];
  }

  /** Периодический вызов: снимает истёкших по TTL. */
  tick(now = this.now()) {
    const { events, changed } = this.tracker.sweep(now);
    return this._withPeers(events, changed);
  }

  remember(id) {
    this.seenMessages.add(id);
    while (this.seenMessages.size > MAX_SEEN) {
      const first = this.seenMessages.values().next().value;
      this.seenMessages.delete(first);
    }
  }

  _withPeers(events, changed) {
    if (!changed && events.length === 0) return [];
    const actions = events.map((e) => ({ type: 'system', ...e }));
    if (changed) actions.push({ type: 'peers', peers: this.tracker.list() });
    return actions;
  }
}
