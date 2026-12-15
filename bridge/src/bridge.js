/**
 * BridgeCore — логика моста веб-чат ↔ Discord без сети и без discord.js.
 * Раннер (index.js) вызывает handle* и исполняет возвращённые действия:
 *   discord-send  — отправить content в канал Discord;
 *   send-history  — взять историю канала, собрать buildHistoryPayloads и опубликовать;
 *   web-publish   — опубликовать payload в основной топик MQTT;
 *   publish       — опубликовать payload в topic (presence).
 */

import {
  parsePayload,
  encodeMessage,
  encodePresence,
  encodeBye,
} from '../../src/core.js';
import { formatForDiscord, toWebMessage, toHistoryMessage } from './format.js';

const MAX_SEEN = 2000;

export class BridgeCore {
  constructor({
    topic,
    historyTopicPrefix,
    bridgeId = 'discord',
    bridgeNick = 'Discord',
    historyLimit = 50,
    skipHistoryIds = [],
    ttlMs = 15000,
    selfBotId = null, // user id нашего бота в Discord (узнаётся после ready)
    now = () => Date.now(),
  }) {
    this.topic = topic;
    this.historyTopicPrefix = historyTopicPrefix;
    this.bridgeId = bridgeId;
    this.bridgeNick = bridgeNick;
    this.historyLimit = historyLimit;
    this.skipHistoryIds = new Set(skipHistoryIds);
    this.selfBotId = selfBotId;
    this.ttlMs = ttlMs;
    this.now = now;
    this.peers = new Map(); // clientId -> lastSeen
    this.seenWebIds = new Set(); // дедуп web → Discord
  }

  historyTopicFor(id) {
    return `${this.historyTopicPrefix}/${id}`;
  }

  presenceText() {
    return encodePresence(this.bridgeId, this.bridgeNick);
  }

  byeText() {
    return encodeBye(this.bridgeId);
  }

  /** Входящий payload основного топика MQTT. */
  handleMqttMessage(topic, raw, now = this.now()) {
    if (topic !== this.topic) return [];
    const obj = parsePayload(raw);
    if (!obj) return [];

    if (obj.t === 'm') {
      if (obj.from === this.bridgeId) return [];
      if (this.seenWebIds.has(obj.id)) return [];
      this.remember(obj.id);
      return [{
        type: 'discord-send',
        messageId: obj.id,
        content: formatForDiscord(obj),
      }];
    }

    if (obj.t === 'p') {
      if (obj.id === this.bridgeId) return [];
      // боты-жители (Биба/Боба) не запрашивают историю — не занимают очередь отправки
      if (this.skipHistoryIds.has(obj.id)) return [];
      const prev = this.peers.get(obj.id);
      const isNew = prev === undefined || now - prev > this.ttlMs;
      this.peers.set(obj.id, now);
      return isNew
        ? [{ type: 'send-history', peerId: obj.id, topic: this.historyTopicFor(obj.id) }]
        : [];
    }

    if (obj.t === 'b') {
      this.peers.delete(obj.id);
      return [];
    }

    if (obj.t === 'vm') {
      if (obj.from === this.bridgeId) return [];
      if (this.seenWebIds.has(obj.id)) return [];
      this.remember(obj.id);
      return [{ type: 'discord-voice', voice: obj }];
    }

    return [];
  }

  /** Нормализованное сообщение Discord (см. discord-adapter.js). */
  handleDiscordMessage(dm) {
    const web = toWebMessage(dm, { fromId: this.bridgeId });
    if (!web) return [];
    return [{ type: 'web-publish', topic: this.topic, payload: encodeMessage(web) }];
  }

  /** Присутствие моста в вебе + чистка протухших peer'ов. Вызывать раз в heartbeatMs. */
  heartbeat(now = this.now()) {
    for (const [id, last] of this.peers) {
      if (now - last > this.ttlMs) this.peers.delete(id);
    }
    return [{ type: 'publish', topic: this.topic, payload: this.presenceText() }];
  }

  /**
   * Payload'ы истории для конкретного участника.
   * discordMessages — новые первыми (как отдаёт adapter); на выходе старые→новые
   * и завершающий маркер {t:'he', count}.
   */
  buildHistoryPayloads(discordMessages, peerId) {
    const latest = Array.isArray(discordMessages)
      ? discordMessages.slice(0, this.historyLimit)
      : [];
    const ordered = [...latest].reverse();
    const payloads = [];
    for (const dm of ordered) {
      // toHistoryMessage узнаёт собственные зеркала бота (веб-сообщения),
      // чужие боты/вебхуки и служебные сообщения по-прежнему отфильтрованы
      const web = toHistoryMessage(dm, { fromId: this.bridgeId, selfBotId: this.selfBotId });
      if (web) payloads.push(encodeMessage(web));
    }
    payloads.push(JSON.stringify({ t: 'he', count: payloads.length }));
    return { topic: this.historyTopicFor(peerId), payloads };
  }

  remember(id) {
    this.seenWebIds.add(id);
    while (this.seenWebIds.size > MAX_SEEN) {
      const first = this.seenWebIds.values().next().value;
      this.seenWebIds.delete(first);
    }
  }
}
