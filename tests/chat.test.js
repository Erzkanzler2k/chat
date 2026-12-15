import test from 'node:test';
import assert from 'node:assert/strict';

import {
  encodePresence,
  encodeBye,
  encodeMessage,
  parsePayload,
} from '../src/core.js';
import { ChatSession } from '../src/chat.js';

const SELF = 'cself';
const PEER = 'cpeer';

function makeSession(opts = {}) {
  return new ChatSession({
    selfId: SELF,
    nick: ' Аня ',
    ttlMs: 12000,
    cooldownMs: 1000,
    now: () => 0,
    ...opts,
  });
}

test('ChatSession: ник нормализуется, payload присутствия и выхода', () => {
  const s = makeSession();
  assert.equal(s.nick, 'Аня');
  assert.deepEqual(parsePayload(s.presencePayload()), { t: 'p', id: SELF, nick: 'Аня' });
  assert.deepEqual(parsePayload(s.byePayload()), { t: 'b', id: SELF });
});

test('ChatSession: prepareSend — валидация, payload, cooldown', () => {
  const s = makeSession();
  const r1 = s.prepareSend('  привет  ', 1000);
  assert.equal(r1.ok, true);
  assert.equal(r1.id, `${SELF}:1`);
  assert.deepEqual(r1.message, {
    id: `${SELF}:1`, from: SELF, nick: 'Аня', text: 'привет', ts: 1000,
  });
  assert.deepEqual(parsePayload(r1.payload), { t: 'm', ...r1.message });

  // cooldown 1 с
  assert.deepEqual(s.prepareSend('ещё', 1500), { ok: false, reason: 'cooldown' });
  assert.deepEqual(s.prepareSend('ещё', 1999), { ok: false, reason: 'cooldown' });
  const r2 = s.prepareSend('ещё', 2000);
  assert.equal(r2.ok, true);
  assert.equal(r2.id, `${SELF}:2`);
});

test('ChatSession: невалидный текст не тратит cooldown и даёт причину', () => {
  const s = makeSession();
  assert.deepEqual(s.prepareSend('   ', 0), { ok: false, reason: 'empty' });
  assert.deepEqual(s.prepareSend('x'.repeat(1001), 0), { ok: false, reason: 'too_long' });
  assert.equal(s.prepareSend('ок', 10).ok, true);
});

test('ChatSession: входящее присутствие — join/rename/heartbeat/bye и peers', () => {
  const s = makeSession();
  const join = s.handlePayload(encodePresence(PEER, 'Боб'), 100);
  assert.deepEqual(join, [
    { type: 'system', kind: 'join', nick: 'Боб' },
    { type: 'peers', peers: [{ id: PEER, nick: 'Боб' }] },
  ]);

  // heartbeat без изменений → тишина
  assert.deepEqual(s.handlePayload(encodePresence(PEER, 'Боб'), 500), []);
  assert.deepEqual(s.peers(), [{ id: PEER, nick: 'Боб' }]);

  // переименование
  assert.deepEqual(s.handlePayload(encodePresence(PEER, 'Боб 2'), 600), [
    { type: 'system', kind: 'rename', nick: 'Боб 2', oldNick: 'Боб' },
    { type: 'peers', peers: [{ id: PEER, nick: 'Боб 2' }] },
  ]);

  // свой presence игнорируется
  assert.deepEqual(s.handlePayload(encodePresence(SELF, 'Аня'), 700), []);

  // bye
  assert.deepEqual(s.handlePayload(encodeBye(PEER), 800), [
    { type: 'system', kind: 'leave', nick: 'Боб 2' },
    { type: 'peers', peers: [] },
  ]);
  // повторный/неизвестный bye — тишина
  assert.deepEqual(s.handlePayload(encodeBye(PEER), 900), []);
  assert.deepEqual(s.handlePayload(encodeBye('cunknown'), 900), []);
});

test('ChatSession: tick убирает истёкших по TTL', () => {
  const s = makeSession();
  s.handlePayload(encodePresence(PEER, 'Боб'), 100);
  assert.deepEqual(s.tick(12100), []); // 12100 - 100 = 12000, ещё жив
  assert.deepEqual(s.tick(12101), [
    { type: 'system', kind: 'leave', nick: 'Боб' },
    { type: 'peers', peers: [] },
  ]);
  assert.deepEqual(s.peers(), []);
});

test('ChatSession: входящие сообщения, дедупликация, игнор своего и мусора', () => {
  const s = makeSession();
  const raw = encodeMessage({ id: 'm1', from: PEER, nick: 'Боб', text: 'привет', ts: 5000 });
  assert.deepEqual(s.handlePayload(raw, 5000), [
    {
      type: 'message',
      message: { id: 'm1', from: PEER, nick: 'Боб', text: 'привет', ts: 5000 },
    },
  ]);
  // дубль того же id — тишина
  assert.deepEqual(s.handlePayload(raw, 5001), []);
  // сообщение от себя (эхо) — тишина
  const own = encodeMessage({ id: 'own1', from: SELF, nick: 'Аня', text: 'моё', ts: 5002 });
  assert.deepEqual(s.handlePayload(own, 5002), []);
  // мусор — тишина
  assert.deepEqual(s.handlePayload('{bad', 5003), []);
  assert.deepEqual(s.handlePayload('{"t":"b"}', 5004), []);
  // следующий нормальный id проходит
  const raw2 = encodeMessage({ id: 'm2', from: PEER, nick: 'Боб', text: 'ещё', ts: 5005 });
  assert.equal(s.handlePayload(raw2, 5005).length, 1);
});

test('ChatSession: setNick обновляет ник и presence, пустой ник отклоняется', () => {
  const s = makeSession();
  assert.deepEqual(s.setNick('  Боб 2 '), { ok: true, nick: 'Боб 2' });
  assert.equal(s.nick, 'Боб 2');
  assert.deepEqual(parsePayload(s.presencePayload()), { t: 'p', id: SELF, nick: 'Боб 2' });
  assert.deepEqual(s.setNick('   '), { ok: false, reason: 'empty' });
  assert.equal(s.nick, 'Боб 2');
});

test('ChatSession: собственные сообщения добавляются в дедупликацию', () => {
  const s = makeSession();
  const r = s.prepareSend('привет', 1000);
  assert.equal(r.ok, true);
  // если брокер/сеть продублирует наше же сообщение — не показываем второй раз
  assert.deepEqual(s.handlePayload(r.payload, 1001), []);
});

// ---------- История сообщений (персональный топик hist/<selfId>) ----------

test('ChatSession: история — сообщения и маркер конца, затем тишина', () => {
  const s = makeSession();
  assert.equal(s.historyLoaded, false);
  assert.equal(s.historyTopic(), `erz2k-chat/v1/hist/${SELF}`);

  const h1 = encodeMessage({ id: 'd:1', from: 'discord', nick: 'Дима', text: 'был тут', ts: 1000 });
  const h2 = encodeMessage({ id: 'd:2', from: 'cold', nick: 'Аня', text: 'я тоже', ts: 1500 });
  assert.deepEqual(s.handleHistoryPayload(h1), [
    { type: 'history', message: { id: 'd:1', from: 'discord', nick: 'Дима', text: 'был тут', ts: 1000 } },
  ]);
  // дубль того же сообщения в истории — игнор
  assert.deepEqual(s.handleHistoryPayload(h1), []);
  assert.equal(s.handleHistoryPayload(h2).length, 1);

  assert.deepEqual(s.handleHistoryPayload('{"t":"he","count":2}'), [
    { type: 'history-end', count: 2 },
  ]);
  assert.equal(s.historyLoaded, true);

  // после конца истории новые payload'ы из hist-топика игнорируются
  const h3 = encodeMessage({ id: 'd:3', from: 'discord', nick: 'Дима', text: 'поздно', ts: 2000 });
  assert.deepEqual(s.handleHistoryPayload(h3), []);
  assert.deepEqual(s.handleHistoryPayload('{"t":"he","count":0}'), []);
});

test('ChatSession: история не дублирует уже показанные живые сообщения и игнорирует мусор', () => {
  const s = makeSession();
  const live = encodeMessage({ id: 'd:9', from: 'discord', nick: 'Дима', text: 'привет', ts: 5000 });
  assert.equal(s.handlePayload(live, 5000).length, 1);
  assert.deepEqual(s.handleHistoryPayload(live), []);

  assert.deepEqual(s.handleHistoryPayload('{bad'), []);
  assert.deepEqual(s.handleHistoryPayload(encodePresence('cpeer', 'Боб')), []);
  assert.deepEqual(s.handleHistoryPayload(encodeBye('cpeer')), []);
  // живое сообщение с id из истории тоже не дублируется
  const h = encodeMessage({ id: 'd:10', from: 'cold', nick: 'Аня', text: 'раз', ts: 100 });
  assert.equal(s.handleHistoryPayload(h).length, 1);
  assert.deepEqual(s.handlePayload(h, 6000), []);
});
