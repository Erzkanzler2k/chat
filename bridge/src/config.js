import { normalizeNick } from '../../src/core.js';

export const DEFAULTS = {
  brokerUrl: 'wss://broker.emqx.io:8084/mqtt',
  topic: 'erz2k-chat/v1/lobby',
  historyTopicPrefix: 'erz2k-chat/v1/hist',
  bridgeId: 'discord',
  bridgeNick: 'Discord',
  historyLimit: 50,
  historyPaceMs: 120,
  ttlMs: 15000,
  heartbeatMs: 4000,
};

/** Разбирает и валидирует окружение моста. Бросает понятную ошибку при проблемах. */
export function parseConfig(env = {}) {
  const errors = [];

  const token = String(env.DISCORD_TOKEN ?? '').trim();
  if (!token) errors.push('DISCORD_TOKEN не задан');

  const channelId = String(env.DISCORD_CHANNEL_ID ?? '').trim();
  if (!/^\d{5,25}$/.test(channelId)) {
    errors.push('DISCORD_CHANNEL_ID должен быть числовым ID канала');
  }

  let historyLimit = DEFAULTS.historyLimit;
  const rawLimit = env.HISTORY_LIMIT;
  if (rawLimit !== undefined && String(rawLimit).trim() !== '') {
    const n = Number(rawLimit);
    if (!Number.isInteger(n) || n < 1 || n > 1000) {
      errors.push('HISTORY_LIMIT должен быть целым 1..1000');
    } else {
      historyLimit = n;
    }
  }

  let historyPaceMs = DEFAULTS.historyPaceMs;
  const rawPace = env.HISTORY_PACE_MS;
  if (rawPace !== undefined && String(rawPace).trim() !== '') {
    const n = Number(rawPace);
    if (!Number.isInteger(n) || n < 50 || n > 2000) {
      errors.push('HISTORY_PACE_MS должен быть целым 50..2000');
    } else {
      historyPaceMs = n;
    }
  }

  const skipRaw = String(env.HISTORY_SKIP_IDS ?? 'cbiba,cboba');
  const skipHistoryIds = skipRaw.split(',').map((s) => s.trim()).filter(Boolean);

  if (errors.length) throw new Error(`Конфиг моста: ${errors.join('; ')}`);

  const pick = (v, fallback) => {
    const s = String(v ?? '').trim();
    return s || fallback;
  };

  return {
    token,
    channelId,
    brokerUrl: pick(env.MQTT_URL, DEFAULTS.brokerUrl),
    topic: pick(env.MQTT_TOPIC, DEFAULTS.topic),
    historyTopicPrefix: pick(env.HISTORY_TOPIC_PREFIX, DEFAULTS.historyTopicPrefix),
    bridgeId: DEFAULTS.bridgeId,
    bridgeNick: normalizeNick(env.BRIDGE_NICK) || DEFAULTS.bridgeNick,
    historyLimit,
    historyPaceMs,
    skipHistoryIds,
    ttlMs: DEFAULTS.ttlMs,
    heartbeatMs: DEFAULTS.heartbeatMs,
  };
}
