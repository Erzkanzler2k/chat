import test from 'node:test';
import assert from 'node:assert/strict';

import { parseConfig, DEFAULTS } from '../src/config.js';

const OK_ENV = {
  DISCORD_TOKEN: 'tok-123',
  DISCORD_CHANNEL_ID: '123456789012345678',
};

test('parseConfig: дефолты при минимальном окружении', () => {
  const cfg = parseConfig(OK_ENV);
  assert.equal(cfg.token, 'tok-123');
  assert.equal(cfg.channelId, '123456789012345678');
  assert.equal(cfg.brokerUrl, DEFAULTS.brokerUrl);
  assert.equal(cfg.topic, 'erz2k-chat/v1/lobby');
  assert.equal(cfg.historyTopicPrefix, 'erz2k-chat/v1/hist');
  assert.equal(cfg.bridgeId, 'discord');
  assert.equal(cfg.bridgeNick, 'Discord');
  assert.equal(cfg.historyLimit, 50);
  assert.equal(cfg.ttlMs, 15000);
  assert.equal(cfg.heartbeatMs, 4000);
});

test('parseConfig: без токена или с кривым ID канала — понятная ошибка', () => {
  assert.throws(() => parseConfig({ DISCORD_CHANNEL_ID: '123456789012345678' }), /DISCORD_TOKEN/);
  assert.throws(() => parseConfig({ DISCORD_TOKEN: 'tok' }), /DISCORD_CHANNEL_ID/);
  assert.throws(
    () => parseConfig({ DISCORD_TOKEN: 'tok', DISCORD_CHANNEL_ID: 'not-a-channel' }),
    /DISCORD_CHANNEL_ID/,
  );
  assert.throws(
    () => parseConfig({ DISCORD_TOKEN: '   ', DISCORD_CHANNEL_ID: '123' }),
    /DISCORD_TOKEN/,
  );
});

test('parseConfig: переопределения и валидация HISTORY_LIMIT', () => {
  const cfg = parseConfig({
    ...OK_ENV,
    MQTT_URL: 'wss://example.test:1884/mqtt',
    MQTT_TOPIC: 'custom/topic',
    HISTORY_LIMIT: '10',
    BRIDGE_NICK: '  Мост  ',
  });
  assert.equal(cfg.brokerUrl, 'wss://example.test:1884/mqtt');
  assert.equal(cfg.topic, 'custom/topic');
  assert.equal(cfg.historyLimit, 10);
  assert.equal(cfg.bridgeNick, 'Мост');

  for (const bad of ['0', '101', '1.5', 'abc', '-3']) {
    assert.throws(() => parseConfig({ ...OK_ENV, HISTORY_LIMIT: bad }), /HISTORY_LIMIT/, bad);
  }
  assert.equal(parseConfig({ ...OK_ENV, BRIDGE_NICK: '   ' }).bridgeNick, 'Discord');
});
