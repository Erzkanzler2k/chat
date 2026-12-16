#!/usr/bin/env node
/**
 * Раннер моста веб-чат ↔ Discord.
 * Конфиг — из окружения (см. bridge/src/config.js и docs/DISCORD-BOT-SETUP.md).
 *   DISCORD_TOKEN        — токен бота (обязателен, не коммитить!)
 *   DISCORD_CHANNEL_ID   — ID текстового канала Discord (обязателен)
 *   MQTT_URL, MQTT_TOPIC, HISTORY_LIMIT, BRIDGE_NICK — необязательные
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import mqtt from 'mqtt';

import { parseConfig } from './config.js';
import { encodeMessage, formatTime } from '../../src/core.js';
import { fileURLToPath } from 'node:url';
import { BridgeCore } from './bridge.js';
import { startDiscord } from './discord-adapter.js';

const log = console;

function truncate(s, n) {
  const cps = [...String(s ?? '')];
  return cps.length > n ? `${cps.slice(0, n).join('')}…` : cps.join('');
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Публичный брокер EMQX режет пачку QoS 0 (~10 сообщений подряд — и хвост пропадает),
// поэтому историю шлём с паузой между сообщениями и строго по очереди (один peer за раз).
let historyChain = Promise.resolve();
let lastHistoryPublishAt = 0;

async function pacedPublish(topic, payload) {
  const wait = cfg.historyPaceMs - (Date.now() - lastHistoryPublishAt);
  if (wait > 0) await sleep(wait);
  publish(topic, payload);
  lastHistoryPublishAt = Date.now();
}

function enqueueHistory(discord, peerId) {
  historyChain = historyChain
    .then(() => sendHistory(discord, peerId))
    .catch((err) => log.error?.('[bridge] очередь истории:', err?.message || err));
  return historyChain;
}

let cfg;
try {
  cfg = parseConfig(process.env);
} catch (err) {
  console.error('[bridge]', err?.message || err);
  process.exit(1);
}

const core = new BridgeCore({
  topic: cfg.topic,
  historyTopicPrefix: cfg.historyTopicPrefix,
  bridgeId: cfg.bridgeId,
  bridgeNick: cfg.bridgeNick,
  historyLimit: cfg.historyLimit,
  skipHistoryIds: cfg.skipHistoryIds,
  ttlMs: cfg.ttlMs,
});

let client = null;
let discordCtx = null;
let heartbeatTimer = null;
let stopping = false;
let brokerIdx = 0;
let mqttWatchdog = null;
let mqttRetryTimer = null;

/** Публикуем только когда соединение живо (presence не копим в очереди). */
function publish(topic, payload) {
  if (client?.connected) client.publish(topic, payload, { qos: 0, retain: false });
}

async function sendHistory(discord, peerId) {
  try {
    const recent = await discord.fetchHistory(cfg.historyLimit);
    const { topic, payloads } = core.buildHistoryPayloads(recent, peerId);
    for (const p of payloads) await pacedPublish(topic, p);
    log.log?.(
      `[bridge] история для ${peerId}: ${payloads.length - 1} сообщ. отправлена (пауза ${cfg.historyPaceMs} мс)`,
    );
  } catch (err) {
    log.error?.('[bridge] не удалось отправить историю:', err?.message || err);
  }
}

const VOICE_EXT = { 'audio/webm': 'webm', 'audio/ogg': 'ogg', 'audio/mp4': 'mp4', 'audio/mpeg': 'mp3', 'audio/wav': 'wav' };

const execFileAsync = promisify(execFile);

/** webm/mp4/ogg → mp3 (ffmpeg): Discord показывает встроенный плеер для mp3, а не для webm. */
async function toMp3(buf, mime) {
  const base = path.join(os.tmpdir(), `erz2k-voice-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`);
  const inFile = `${base}.${VOICE_EXT[mime] || 'webm'}`;
  const outFile = `${base}.mp3`;
  try {
    fs.writeFileSync(inFile, buf);
    await execFileAsync('ffmpeg', ['-y', '-loglevel', 'error', '-i', inFile, '-vn', '-c:a', 'libmp3lame', '-b:a', '64k', outFile], { timeout: 20000 });
    const out = fs.readFileSync(outFile);
    return out.length ? out : null;
  } catch (err) {
    log.warn?.('[bridge] ffmpeg → mp3 не удался, отправляю исходник:', err?.message || err);
    return null;
  } finally {
    try { fs.unlinkSync(inFile); } catch { /* ignore */ }
    try { fs.unlinkSync(outFile); } catch { /* ignore */ }
  }
}

/** Голосовое из веба: вложение в Discord + медиа-сообщение с CDN-URL обратно в веб. */
const BROKERS = [...new Set([cfg.brokerUrl, 'wss://broker.hivemq.com:8884/mqtt'])];

function stopMqttTimers() {
  clearTimeout(mqttWatchdog);
  clearTimeout(mqttRetryTimer);
  mqttWatchdog = null;
  mqttRetryTimer = null;
}

/** Подключение к MQTT с фолбэком брокеров и watchdog (как у веб-клиента). */
function connectMqtt() {
  stopMqttTimers();
  const url = BROKERS[brokerIdx % BROKERS.length];
  log.log?.(`[bridge] MQTT подключение: ${url}`);
  const c = mqtt.connect(url, {
    clientId: `br-${Math.random().toString(36).slice(2, 12)}`,
    clean: true,
    keepalive: 30,
    reconnectPeriod: 3000,
    connectTimeout: 6000,
  });
  client = c;
  let ever = false;
  let switched = false;

  const switchBroker = () => {
    if (switched || c !== client || stopping) return;
    switched = true;
    stopMqttTimers();
    try { c.end(true); } catch { /* ignore */ }
    brokerIdx = (brokerIdx + 1) % BROKERS.length;
    mqttRetryTimer = setTimeout(connectMqtt, 1200);
  };

  mqttWatchdog = setTimeout(() => { if (c === client && !ever) switchBroker(); }, 7500);

  c.on('connect', () => {
    if (c !== client) return;
    ever = true;
    clearTimeout(mqttWatchdog);
    clearTimeout(mqttRetryTimer);
    mqttRetryTimer = null;
    log.log?.(`[bridge] MQTT подключён: ${url} (топик ${cfg.topic})`);
    c.subscribe(cfg.topic, { qos: 0 }, (err) => {
      if (err) log.error?.('[bridge] subscribe:', err?.message || err);
    });
    for (const a of core.heartbeat(Date.now())) publish(a.topic, a.payload);
  });
  c.on('reconnect', () => log.warn?.('[bridge] MQTT: переподключение…'));
  c.on('close', () => {
    if (c !== client || stopping) return;
    if (!ever) { switchBroker(); return; }
    log.warn?.('[bridge] MQTT: соединение закрыто');
    if (!mqttRetryTimer) {
      // не переподключились за 9 с — уходим на следующий брокер
      mqttRetryTimer = setTimeout(() => { if (c === client && !c.connected) switchBroker(); }, 9000);
    }
  });
  c.on('error', (err) => {
    log.error?.('[bridge] MQTT error:', err?.message || err);
    if (!ever) switchBroker();
  });
  c.on('message', (topic, payload) => {
    if (topic !== cfg.topic) return;
    const actions = core.handleMqttMessage(topic, payload, Date.now());
    if (actions.length) {
      handleMqttActions(actions).catch((err) => log.error?.('[bridge] action error:', err?.message || err));
    }
  });
}

async function transcribe(file) {
  try {
    const script = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../tools/transcribe.py');
    const { stdout } = await execFileAsync('python3', [script, file], { timeout: 90000, maxBuffer: 1024 * 1024 });
    return String(stdout || '').replace(/\s+/g, ' ').trim();
  } catch (err) {
    log.warn?.('[bridge] расшифровка не удалась:', err?.message || err);
    return '';
  }
}

async function forwardVoice(v) {
  try {
    const raw = Buffer.from(v.data, 'base64');
    const mp3 = await toMp3(raw, v.mime);
    const buf = mp3 || raw;
    const ext = mp3 ? 'mp3' : (VOICE_EXT[v.mime] || 'webm');
    // локальная расшифровка (faster-whisper, tools/transcribe.py)
    let transcript = '';
    const tmpFile = path.join(os.tmpdir(), `erz2k-vt-${Date.now()}-${Math.random().toString(36).slice(2, 6)}.${ext}`);
    try {
      fs.writeFileSync(tmpFile, buf);
      transcript = await transcribe(tmpFile);
    } finally {
      try { fs.unlinkSync(tmpFile); } catch { /* ignore */ }
    }
    if (transcript.length > 850) transcript = `${transcript.slice(0, 849)}…`;
    const header = `**${v.nick}** · ${formatTime(Date.now())}`;
    const sent = await discordCtx.sendFile(buf, `voice-${Date.now().toString(36)}.${ext}`, transcript ? `${header}\n${transcript}` : header);
    const att = typeof sent?.attachments?.first === 'function' ? sent.attachments.first() : null;
    if (att?.url && sent?.id) {
      const msg = {
        id: `d:${sent.id}`, from: 'discord', nick: v.nick,
        text: transcript ? `${att.url}\n${transcript}` : att.url, ts: Date.now(),
      };
      publish(cfg.topic, encodeMessage(msg));
    }
    log.log?.(`[bridge] голосовое ${v.nick}: ${Math.round(buf.length / 1024)} КБ, ${v.dur} с, текст ${transcript.length} симв. → Discord`);
  } catch (err) {
    const hint = /Missing Permissions/i.test(String(err?.message || err))
      ? ' — у бота нет права Attach Files: перепригласите бота с permissions=117760'
      : '';
    log.error?.('[bridge] не удалось переслать голосовое:', (err?.message || err) + hint);
  }
}

async function handleMqttActions(actions) {
  for (const a of actions) {
    if (a.type === 'discord-send') {
      try {
        await discordCtx.send(a.content);
        log.log?.(`[bridge] веб → Discord: ${truncate(a.content.replace(/\n/g, ' '), 90)}`);
      } catch (err) {
        log.error?.('[bridge] не удалось отправить в Discord:', err?.message || err);
      }
    } else if (a.type === 'send-history') {
      log.log?.(`[bridge] новый участник ${a.peerId} — отправляю историю`);
      enqueueHistory(discordCtx, a.peerId);
    } else if (a.type === 'discord-voice') {
      await forwardVoice(a.voice);
    } else if (a.type === 'web-publish' || a.type === 'publish') {
      publish(a.topic, a.payload);
    }
  }
}

// Health-watchdog: если MQTT или Discord не живы >60 с — выходим, systemd поднимет заново.
let lastMqttOkAt = Date.now();
let lastDiscordOkAt = Date.now();

setInterval(() => {
  if (stopping) return;
  if (client?.connected) lastMqttOkAt = Date.now();
  if (discordCtx?.client?.isReady?.()) lastDiscordOkAt = Date.now();
  const mqttStale = Date.now() - lastMqttOkAt > 60000;
  const discordStale = Date.now() - lastDiscordOkAt > 60000;
  if (mqttStale || discordStale) {
    log.error?.(`[bridge] health: ${mqttStale ? 'MQTT' : ''}${mqttStale && discordStale ? ' и ' : ''}${discordStale ? 'Discord' : ''} не в строю >60 с — выхожу для авторестарта`);
    process.exit(1);
  }
}, 15000).unref();

process.on('uncaughtException', (err) => {
  log.error?.('[bridge] uncaughtException:', err?.stack || err);
  process.exit(1);
});
process.on('unhandledRejection', (err) => {
  log.error?.('[bridge] unhandledRejection:', err?.stack || err);
  process.exit(1);
});

async function shutdown(signal) {
  if (stopping) return;
  stopping = true;
  log.log?.(`[bridge] ${signal}: остановка…`);
  clearInterval(heartbeatTimer);
  stopMqttTimers();
  try {
    publish(cfg.topic, core.byeText());
  } catch { /* ignore */ }
  try {
    client?.end();
  } catch { /* ignore */ }
  try {
    await discordCtx?.destroy();
  } catch { /* ignore */ }
  setTimeout(() => process.exit(0), 400).unref();
}

process.on('SIGINT', () => { shutdown('SIGINT'); });
process.on('SIGTERM', () => { shutdown('SIGTERM'); });

async function main() {
  // 1. Discord: логин, ready, проверка канала
  discordCtx = await startDiscord({
    token: cfg.token,
    channelId: cfg.channelId,
    log,
    onMessage: (dm) => {
      const actions = core.handleDiscordMessage(dm);
      for (const a of actions) publish(a.topic, a.payload);
      if (actions.length) {
        log.log?.(`[bridge] Discord → веб: ${dm.authorName}: ${truncate(dm.content, 60)}`);
      }
    },
  });

  // запоминаем id нашего бота, чтобы в истории узнавать его же зеркала веб-сообщений
  core.selfBotId = discordCtx.client?.user?.id ?? null;

  // 2. MQTT (с фолбэком брокеров)
  connectMqtt();

  handleMqttActions(core.heartbeat(Date.now())).catch(() => {});
  heartbeatTimer = setInterval(() => {
    handleMqttActions(core.heartbeat(Date.now())).catch(() => {});
  }, cfg.heartbeatMs);

  log.log?.(
    `[bridge] запущен: канал ${cfg.channelId}, история ${cfg.historyLimit} сообщ., ник моста «${cfg.bridgeNick}»`,
  );
}

main().catch((err) => {
  log.error?.('[bridge] фатально:', err?.message || err);
  process.exit(1);
});
