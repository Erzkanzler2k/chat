import test from 'node:test';
import assert from 'node:assert/strict';

import {
  encodeMessage,
  encodePresence,
  encodeBye,
  parsePayload,
  formatTime,
} from '../../src/core.js';
import { BridgeCore } from '../src/bridge.js';

const TOPIC = 'erz2k-chat/v1/lobby';
const PREFIX = 'erz2k-chat/v1/hist';
const TS = new Date(2026, 0, 5, 9, 7).getTime();

function makeCore(over = {}) {
  return new BridgeCore({
    topic: TOPIC,
    historyTopicPrefix: PREFIX,
    bridgeId: 'discord',
    bridgeNick: 'Discord',
    historyLimit: 50,
    ttlMs: 15000,
    now: () => 0,
    ...over,
  });
}

function dm(over = {}) {
  return {
    id: '111111111111111111',
    channelId: '999',
    type: 0,
    authorId: '42',
    authorName: 'Дима',
    bot: false,
    webhookId: null,
    content: 'сообщение из дискорда',
    createdTimestamp: TS,
    mentions: [],
    attachments: [],
    ...over,
  };
}

// ---------- web → Discord ----------

test('BridgeCore: web-сообщение → discord-send с форматом, дедуп по id', () => {
  const core = makeCore();
  const raw = encodeMessage({ id: 'cweb1:1', from: 'cweb1', nick: 'Аня', text: 'привет', ts: TS });
  const actions = core.handleMqttMessage(TOPIC, raw, 1000);
  assert.deepEqual(actions, [{
    type: 'discord-send',
    messageId: 'cweb1:1',
    content: `**Аня** · ${formatTime(TS)}\nпривет`,
  }]);
  // повторно тот же id — тишина
  assert.deepEqual(core.handleMqttMessage(TOPIC, raw, 1001), []);
  // свой же from (discord) не пересылаем обратно
  const own = encodeMessage({ id: 'd:1', from: 'discord', nick: 'Дима', text: 'эхо', ts: TS });
  assert.deepEqual(core.handleMqttMessage(TOPIC, own, 1002), []);
  // мусор и чужой топик — тишина
  assert.deepEqual(core.handleMqttMessage(TOPIC, '{bad', 1003), []);
  assert.deepEqual(core.handleMqttMessage('other/topic', raw, 1004), []);
});

// ---------- Presence: кто новый → отправка истории ----------

test('BridgeCore: новое присутствие → send-history, heartbeat молчит, свой id игнор', () => {
  const core = makeCore({ ttlMs: 1000 });
  const p = encodePresence('cpeer', 'Боб');

  assert.deepEqual(core.handleMqttMessage(TOPIC, p, 0), [{
    type: 'send-history',
    peerId: 'cpeer',
    topic: `${PREFIX}/cpeer`,
  }]);
  // heartbeat в пределах TTL
  assert.deepEqual(core.handleMqttMessage(TOPIC, p, 500), []);
  // TTL истёк → считаем новым участником
  assert.deepEqual(core.handleMqttMessage(TOPIC, p, 2001), [{
    type: 'send-history',
    peerId: 'cpeer',
    topic: `${PREFIX}/cpeer`,
  }]);
  // собственное присутствие моста игнорируется
  assert.deepEqual(core.handleMqttMessage(TOPIC, core.presenceText(), 3000), []);
});

test('BridgeCore: bye забывает участника — следующее присутствие снова new', () => {
  const core = makeCore({ ttlMs: 1000 });
  const p = encodePresence('cpeer', 'Боб');
  assert.equal(core.handleMqttMessage(TOPIC, p, 0).length, 1);
  assert.deepEqual(core.handleMqttMessage(TOPIC, encodeBye('cpeer'), 100), []);
  assert.equal(core.handleMqttMessage(TOPIC, p, 200).length, 1);
});

// ---------- Discord → web ----------

test('BridgeCore: сообщение Discord → web-publish с валидным payload', () => {
  const core = makeCore();
  const actions = core.handleDiscordMessage(dm({ content: 'привет веб' }), 1000);
  assert.equal(actions.length, 1);
  assert.equal(actions[0].type, 'web-publish');
  assert.equal(actions[0].topic, TOPIC);
  assert.deepEqual(parsePayload(actions[0].payload), {
    t: 'm',
    id: 'd:111111111111111111',
    from: 'discord',
    nick: 'Дима',
    text: 'привет веб',
    ts: TS,
  });
  // боты и вебхуки — тишина
  assert.deepEqual(core.handleDiscordMessage(dm({ bot: true }), 1001), []);
  assert.deepEqual(core.handleDiscordMessage(dm({ webhookId: 'w1' }), 1002), []);
});

// ---------- История ----------

test('BridgeCore.buildHistoryPayloads: порядок от старых к новым, фильтр ботов, маркер he', () => {
  const core = makeCore();
  const newest = dm({ id: '300', content: 'третье', createdTimestamp: TS + 3000 });
  const middle = dm({ id: '200', content: 'второе', createdTimestamp: TS + 2000 });
  const bot = dm({ id: '250', content: 'бот', bot: true, createdTimestamp: TS + 2500 });
  const oldest = dm({ id: '100', content: 'первое', createdTimestamp: TS + 1000 });

  const { topic, payloads } = core.buildHistoryPayloads([newest, bot, middle, oldest], 'cpeer');
  assert.equal(topic, `${PREFIX}/cpeer`);
  assert.equal(payloads.length, 4); // 3 сообщения + маркер

  const texts = payloads.slice(0, 3).map((p) => parsePayload(p).text);
  assert.deepEqual(texts, ['первое', 'второе', 'третье']);
  for (const p of payloads.slice(0, 3)) {
    const parsed = parsePayload(p);
    assert.equal(parsed.from, 'discord');
    assert.equal(parsed.nick, 'Дима');
  }
  const parsed = payloads.map((p) => parsePayload(p));
  assert.deepEqual(parsed[3], { t: 'he', count: 3 });
});

test('BridgeCore.buildHistoryPayloads: учитывает historyLimit и пустоту', () => {
  const core = makeCore({ historyLimit: 2 });
  const msgs = [
    dm({ id: '4', content: 'четвёртое' }),
    dm({ id: '3', content: 'третье' }),
    dm({ id: '2', content: 'второе' }),
  ];
  const { payloads } = core.buildHistoryPayloads(msgs, 'cpeer');
  const parsed = payloads.map((p) => parsePayload(p));
  assert.equal(parsed.length, 3);
  assert.deepEqual(parsed.slice(0, 2).map((m) => m.text), ['третье', 'четвёртое']);
  assert.deepEqual(parsed[2], { t: 'he', count: 2 });

  const empty = core.buildHistoryPayloads([dm({ bot: true })], 'cpeer');
  assert.deepEqual(empty.payloads.map((p) => parsePayload(p)), [{ t: 'he', count: 0 }]);
});

// ---------- Heartbeat / presence / bye ----------

test('BridgeCore: heartbeat объявляет присутствие и чистит протухших peer', () => {
  const core = makeCore({ ttlMs: 1000 });
  const p = encodePresence('cpeer', 'Боб');
  core.handleMqttMessage(TOPIC, p, 0);

  const hb = core.heartbeat(500);
  assert.equal(hb.length, 1);
  assert.equal(hb[0].type, 'publish');
  assert.equal(hb[0].topic, TOPIC);
  assert.deepEqual(parsePayload(hb[0].payload), { t: 'p', id: 'discord', nick: 'Discord' });
  // peer ещё жив
  assert.deepEqual(core.handleMqttMessage(TOPIC, p, 600), []);

  // после долгой паузы heartbeat чистит peer → следующее присутствие снова new
  core.heartbeat(5000);
  assert.equal(core.handleMqttMessage(TOPIC, p, 5001).length, 1);
});

test('BridgeCore: byeText — корректный выход моста', () => {
  const core = makeCore({ bridgeNick: '  Мост  ' });
  assert.deepEqual(parsePayload(core.byeText()), { t: 'b', id: 'discord' });
  assert.deepEqual(parsePayload(core.presenceText()), { t: 'p', id: 'discord', nick: 'Мост' });
  assert.equal(core.historyTopicFor('cpeer'), `${PREFIX}/cpeer`);
});

test('BridgeCore: история включает эхо своего бота (веб-сообщения) и фильтрует чужих', () => {
  const core = makeCore({ selfBotId: '999' });
  const mirror = dm({
    id: '555', bot: true, authorId: '999', content: '**Аня** · 09:07\nпривет из веба',
    createdTimestamp: TS,
  });
  const otherBot = dm({
    id: '556', bot: true, authorId: '777', content: '**Аня** · 09:07\nчужой бот',
    createdTimestamp: TS + 1000,
  });
  const human = dm({ id: '557', content: 'человек', createdTimestamp: TS + 2000 });

  // adapter отдаёт новые первыми: [human, otherBot, mirror]
  const { payloads } = core.buildHistoryPayloads([human, otherBot, mirror], 'cpeer');
  const parsed = payloads.map((p) => parsePayload(p));
  assert.deepEqual(parsed, [
    { t: 'm', id: 'd:555', from: 'discord', nick: 'Аня', text: 'привет из веба', ts: TS },
    { t: 'm', id: 'd:557', from: 'discord', nick: 'Дима', text: 'человек', ts: TS + 2000 },
    { t: 'he', count: 2 },
  ]);

  // без selfBotId эхо бота в историю не попадает (как раньше)
  const blind = makeCore();
  const res = blind.buildHistoryPayloads([human, mirror], 'cpeer');
  assert.deepEqual(res.payloads.map((p) => parsePayload(p)), [
    { t: 'm', id: 'd:557', from: 'discord', nick: 'Дима', text: 'человек', ts: TS + 2000 },
    { t: 'he', count: 1 },
  ]);
});

test('BridgeCore: skipHistoryIds — боты-жители не получают историю и не занимают очередь', () => {
  const core = makeCore({ skipHistoryIds: ['cbiba', 'cboba'] });
  assert.deepEqual(core.handleMqttMessage(TOPIC, encodePresence('cbiba', 'Биба'), 0), []);
  assert.deepEqual(core.handleMqttMessage(TOPIC, encodePresence('cuser', 'Человек'), 0).length, 1);
});
