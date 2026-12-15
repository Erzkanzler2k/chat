import test from 'node:test';
import assert from 'node:assert/strict';

import {
  MAX_NICK,
  normalizeNick,
  validateText,
  MAX_TEXT,
  MAX_PAYLOAD,
  encodePresence,
  encodeBye,
  encodeMessage,
  parsePayload,
  PresenceTracker,
  RateLimiter,
  splitMentions,
  formatTime,
  createStore,
  HISTORY_TOPIC_PREFIX,
  historyTopic,
  splitDiscordEmoji,
} from '../src/core.js';

test('normalizeNick: обрезает края и схлопывает внутренние пробелы', () => {
  assert.equal(normalizeNick('  Вася   Пупкин '), 'Вася Пупкин');
});

test('normalizeNick: удаляет управляющие символы', () => {
  assert.equal(normalizeNick('Аня\u0000\u0007\u007f'), 'Аня');
  assert.equal(normalizeNick('a\nb'), 'ab');
});

test('normalizeNick: пустой/невалидный → пустая строка', () => {
  assert.equal(normalizeNick(''), '');
  assert.equal(normalizeNick('   \t  '), '');
  assert.equal(normalizeNick(undefined), '');
  assert.equal(normalizeNick(null), '');
  assert.equal(normalizeNick('\u0001\u0002'), '');
});

test('normalizeNick: ограничивает длину MAX_NICK (24) code points', () => {
  assert.equal(MAX_NICK, 24);
  assert.equal(normalizeNick('я'.repeat(30)), 'я'.repeat(24));
  assert.equal(normalizeNick('  ' + 'a'.repeat(30) + '  '), 'a'.repeat(24));
  assert.equal([...normalizeNick('😀'.repeat(30))].length, 24);
});

test('normalizeNick: юникод проходит (кириллица, эмодзи, дефисы)', () => {
  assert.equal(normalizeNick('Мега-Чат_2026 😀'), 'Мега-Чат_2026 😀');
});

test('validateText: нормализует CRLF, края, управляющие символы', () => {
  assert.deepEqual(validateText('  привет\r\nмир  '), { ok: true, text: 'привет\nмир' });
  assert.deepEqual(validateText('a\u0000b\tc'), { ok: true, text: 'ab\tc' });
});

test('validateText: пустой/не строка → empty', () => {
  assert.deepEqual(validateText(''), { ok: false, reason: 'empty' });
  assert.deepEqual(validateText('   \n\t '), { ok: false, reason: 'empty' });
  assert.deepEqual(validateText(undefined), { ok: false, reason: 'empty' });
  assert.deepEqual(validateText({}), { ok: false, reason: 'empty' });
});

test('validateText: лимит 1000 code points', () => {
  assert.equal(MAX_TEXT, 1000);
  assert.deepEqual(validateText('я'.repeat(1000)), { ok: true, text: 'я'.repeat(1000) });
  assert.deepEqual(validateText('я'.repeat(1001)), { ok: false, reason: 'too_long' });
  assert.equal(validateText('😀'.repeat(1000)).ok, true);
  assert.deepEqual(validateText('😀'.repeat(1001)), { ok: false, reason: 'too_long' });
});

test('encode/parse: presence, bye, message — roundtrip', () => {
  assert.deepEqual(parsePayload(encodePresence('cabc123', '  Аня ')), {
    t: 'p', id: 'cabc123', nick: 'Аня',
  });
  assert.deepEqual(parsePayload(encodeBye('cabc123')), { t: 'b', id: 'cabc123' });
  const raw = encodeMessage({
    id: 'cabc123:1', from: 'cabc123', nick: 'Аня', text: '  привет\r\nмир  ', ts: 1700000000000,
  });
  assert.deepEqual(parsePayload(raw), {
    t: 'm', id: 'cabc123:1', from: 'cabc123', nick: 'Аня', text: 'привет\nмир', ts: 1700000000000,
  });
});

test('parsePayload: принимает Uint8Array (браузерный mqtt.js)', () => {
  const bytes = new TextEncoder().encode(encodePresence('c1', 'Боб'));
  assert.deepEqual(parsePayload(bytes), { t: 'p', id: 'c1', nick: 'Боб' });
  assert.equal(parsePayload(new Uint8Array([0xff, 0xfe, 0xfd])), null);
});

test('parsePayload: мусор и невалидные поля → null', () => {
  const bad = [
    '', 'not json', '{', '[]', 'null', '123', '"str"',
    '{"t":"x","id":"c1","nick":"a"}',
    '{"t":"p"}',
    '{"t":"p","id":"c1","nick":"   "}',
    '{"t":"p","id":"","nick":"a"}',
    '{"t":"p","id":"c1","nick":"a\u0000b"}',
    '{"t":"p","id":"c 1","nick":"a"}',
    `{"t":"p","id":"${'x'.repeat(65)}","nick":"a"}`,
    '{"t":"b"}',
    '{"t":"b","id":123}',
    '{"t":"m","id":"m1","from":"c1","nick":"a","text":"","ts":1}',
    '{"t":"m","id":"m1","from":"c1","nick":"a","text":"   ","ts":1}',
    `{"t":"m","id":"m1","from":"c1","nick":"a","text":"${'я'.repeat(1001)}","ts":1}`,
    '{"t":"m","id":"","from":"c1","nick":"a","text":"x","ts":1}',
    '{"t":"m","id":"m1","from":"","nick":"a","text":"x","ts":1}',
    '{"t":"m","id":"m1","from":"c1","nick":"","text":"x","ts":1}',
    '{"t":"m","id":"m1","from":"c1","nick":"a","text":"x","ts":"1"}',
    '{"t":"m","id":"m1","from":"c1","nick":"a","text":"x","ts":0}',
    '{"t":"m","id":"m1","from":"c1","nick":"a","text":"x"}',
    'null', 'true', '{"t":"p","id":"c1","nick":"a"} trailing',
  ];
  for (const raw of bad) assert.equal(parsePayload(raw), null, `должно быть null: ${raw}`);
  assert.equal(parsePayload(undefined), null);
  assert.equal(parsePayload(42), null);
});

test('parsePayload: отбрасывает payload больше MAX_PAYLOAD байт', () => {
  assert.equal(MAX_PAYLOAD, 8192);
  const ok = encodeMessage({ id: 'm1', from: 'c1', nick: 'a', text: 'x', ts: 1 });
  const huge = ok.replace('"x"', `"${'n'.repeat(MAX_PAYLOAD)}"`);
  assert.equal(parsePayload(huge), null);
  const hugeBytes = new TextEncoder().encode(huge);
  assert.equal(parsePayload(hugeBytes), null);
});

test('encode*: бросают на невалидных аргументах', () => {
  assert.throws(() => encodePresence('', 'Аня'));
  assert.throws(() => encodePresence('c1', '   '));
  assert.throws(() => encodeBye(''));
  assert.throws(() => encodeMessage({ id: 'm1', from: 'c1', nick: 'Аня', text: '   ', ts: 1 }));
  assert.throws(() => encodeMessage({ id: 'm1', from: 'c1', nick: '', text: 'x', ts: 1 }));
  assert.throws(() => encodeMessage({
    id: 'm1', from: 'c1', nick: 'Аня', text: 'x'.repeat(1001), ts: 1,
  }));
});

// ---------- PresenceTracker ----------

test('PresenceTracker: join/rename/leave/TTL и игнор своего id', () => {
  const t = new PresenceTracker({ selfId: 'self', ttlMs: 12000 });

  assert.deepEqual(t.see('self', 'Я', 0), { events: [], changed: false });
  assert.deepEqual(t.list(), []);

  assert.deepEqual(t.see('c1', 'Аня', 100), {
    events: [{ kind: 'join', nick: 'Аня' }], changed: true,
  });
  assert.deepEqual(t.see('c2', 'Боб', 200), {
    events: [{ kind: 'join', nick: 'Боб' }], changed: true,
  });
  // heartbeat без изменений
  assert.deepEqual(t.see('c1', 'Аня', 500), { events: [], changed: false });
  // переименование
  assert.deepEqual(t.see('c1', 'Аня К', 600), {
    events: [{ kind: 'rename', nick: 'Аня К', oldNick: 'Аня' }], changed: true,
  });

  assert.deepEqual(t.list(), [
    { id: 'c1', nick: 'Аня К' },
    { id: 'c2', nick: 'Боб' },
  ]);

  // leave известного и неизвестного
  assert.deepEqual(t.leave('c2', 700), {
    events: [{ kind: 'leave', nick: 'Боб' }], changed: true,
  });
  assert.deepEqual(t.leave('c2', 800), { events: [], changed: false });
  assert.deepEqual(t.leave('self', 800), { events: [], changed: false });

  // TTL: c1 последний раз виден на 600, ttl 12000 → жив на 12600, умирает на 12601
  assert.deepEqual(t.sweep(12600), { events: [], changed: false });
  assert.deepEqual(t.sweep(12601), {
    events: [{ kind: 'leave', nick: 'Аня К' }], changed: true,
  });
  assert.deepEqual(t.list(), []);
});

test('PresenceTracker: sweep возвращает истёкших в порядке входа', () => {
  const t = new PresenceTracker({ selfId: 'self', ttlMs: 1000 });
  t.see('a', 'Zed', 0);
  t.see('b', 'Аня', 0);
  const res = t.sweep(1001);
  assert.deepEqual(res.events, [
    { kind: 'leave', nick: 'Zed' },
    { kind: 'leave', nick: 'Аня' },
  ]);
  assert.equal(res.changed, true);
  // список отсортирован по нику без учёта регистра
  const t2 = new PresenceTracker({ selfId: 'self', ttlMs: 1000 });
  t2.see('a', 'zed', 0);
  t2.see('b', 'Аня', 0);
  assert.deepEqual(t2.list(), [{ id: 'b', nick: 'Аня' }, { id: 'a', nick: 'zed' }]);
});

// ---------- RateLimiter ----------

test('RateLimiter: пропускает первый вызов и не чаще cooldown', () => {
  const rl = new RateLimiter(1000);
  assert.equal(rl.tryAcquire(0), true);
  assert.equal(rl.tryAcquire(500), false);
  assert.equal(rl.tryAcquire(999), false);
  // неудачные попытки не сдвигают окно
  assert.equal(rl.tryAcquire(1000), true);
  assert.equal(rl.tryAcquire(1999), false);
  assert.equal(rl.tryAcquire(2000), true);
});

// ---------- splitMentions ----------

test('splitMentions: делит текст на text/mention и помечает свой ник', () => {
  assert.deepEqual(splitMentions('привет @Аня и @bob!', 'аня'), [
    { type: 'text', value: 'привет ', self: false },
    { type: 'mention', value: '@Аня', self: true },
    { type: 'text', value: ' и ', self: false },
    { type: 'mention', value: '@bob', self: false },
    { type: 'text', value: '!', self: false },
  ]);
});

test('splitMentions: без упоминаний, email и одиночная @ не считаются', () => {
  assert.deepEqual(splitMentions('просто текст', 'аня'), [
    { type: 'text', value: 'просто текст', self: false },
  ]);
  assert.deepEqual(splitMentions('почта test@mail.ru', 'аня'), [
    { type: 'text', value: 'почта test@mail.ru', self: false },
  ]);
  assert.deepEqual(splitMentions('@ и @@ и @@@', 'аня'), [
    { type: 'text', value: '@ и @@ и @@@', self: false },
  ]);
  assert.deepEqual(splitMentions('', 'аня'), []);
});

test('splitMentions: упоминание в начале строки, с новой строки и кириллица в любом регистре', () => {
  assert.deepEqual(splitMentions('@АНЯ\nпривет @Боб', 'Аня'), [
    { type: 'mention', value: '@АНЯ', self: true },
    { type: 'text', value: '\nпривет ', self: false },
    { type: 'mention', value: '@Боб', self: false },
  ]);
  // если ник с пробелом — свой матчится по первому слову
  assert.deepEqual(splitMentions('@Вася привет', 'Вася Пупкин'), [
    { type: 'mention', value: '@Вася', self: true },
    { type: 'text', value: ' привет', self: false },
  ]);
  // пустой свой ник — просто выделяем mention, не self
  assert.deepEqual(splitMentions('@anya', ''), [
    { type: 'mention', value: '@anya', self: false },
  ]);
});

// ---------- formatTime ----------

test('formatTime: локальное ЧЧ:ММ с ведущими нулями', () => {
  assert.equal(formatTime(new Date(2026, 0, 5, 9, 7).getTime()), '09:07');
  assert.equal(formatTime(new Date(2026, 0, 5, 0, 0).getTime()), '00:00');
  assert.equal(formatTime(new Date(2026, 0, 5, 23, 59).getTime()), '23:59');
});

// ---------- createStore ----------

function fakeStorage(initial = {}) {
  const m = new Map(Object.entries(initial));
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => { m.set(k, String(v)); },
    removeItem: (k) => { m.delete(k); },
    map: m,
  };
}

test('createStore: ник, тема и звук читаются/пишутся с дефолтами', () => {
  const st = createStore(fakeStorage());
  assert.equal(st.getNick(), '');
  assert.equal(st.getTheme(), 'dark');
  assert.equal(st.getSound(), true);

  assert.equal(st.setNick('  Аня  '), 'Аня');
  assert.equal(st.getNick(), 'Аня');
  assert.equal(st.setNick('   '), '');
  assert.equal(st.getNick(), 'Аня'); // пустой не затирает

  assert.equal(st.setTheme('light'), 'light');
  assert.equal(st.getTheme(), 'light');
  assert.equal(st.setTheme('neon'), 'light'); // невалидная игнорируется
  assert.equal(st.getTheme(), 'light');

  assert.equal(st.setSound(false), false);
  assert.equal(st.getSound(), false);
});

test('createStore: читает сохранённые значения и лечит мусор', () => {
  const st = createStore(fakeStorage({
    'erz2kchat.nick': '  Вася \u0000 ',
    'erz2kchat.theme': 'light',
    'erz2kchat.sound': '0',
  }));
  assert.equal(st.getNick(), 'Вася');
  assert.equal(st.getTheme(), 'light');
  assert.equal(st.getSound(), false);

  const bad = createStore(fakeStorage({
    'erz2kchat.nick': '   ',
    'erz2kchat.theme': 'blue',
    'erz2kchat.sound': 'maybe',
  }));
  assert.equal(bad.getNick(), '');
  assert.equal(bad.getTheme(), 'dark');
  assert.equal(bad.getSound(), true);
});

test('createStore: не падает, если storage бросает исключения', () => {
  const broken = {
    getItem() { throw new Error('denied'); },
    setItem() { throw new Error('denied'); },
    removeItem() { throw new Error('denied'); },
  };
  const st = createStore(broken);
  assert.equal(st.getNick(), '');
  assert.equal(st.getTheme(), 'dark');
  assert.equal(st.getSound(), true);
  assert.equal(st.setNick('Аня'), 'Аня');
  assert.equal(st.setTheme('light'), 'light');
  assert.equal(st.setSound(false), false);
});

// ---------- История (топики и служебный маркер he) ----------

test('historyTopic: персональный топик истории по id клиента', () => {
  assert.equal(HISTORY_TOPIC_PREFIX, 'erz2k-chat/v1/hist');
  assert.equal(historyTopic('cself'), 'erz2k-chat/v1/hist/cself');
  assert.throws(() => historyTopic(''));
  assert.throws(() => historyTopic('bad id/+'));
});

test('parsePayload: служебный маркер конца истории {t:"he", count}', () => {
  assert.deepEqual(parsePayload('{"t":"he","count":0}'), { t: 'he', count: 0 });
  assert.deepEqual(parsePayload('{"t":"he","count":50}'), { t: 'he', count: 50 });
  const bad = [
    '{"t":"he"}',
    '{"t":"he","count":-1}',
    '{"t":"he","count":1.5}',
    '{"t":"he","count":"3"}',
    '{"t":"he","count":999999999}',
    '{"t":"he","count":null}',
  ];
  for (const raw of bad) assert.equal(parsePayload(raw), null, raw);
});

// ---------- Кастомные эмодзи Discord в тексте ----------

test('splitDiscordEmoji: <:name:id> и <a:name:id> → инлайн-эмодзи, текст вокруг сохраняется', () => {
  assert.deepEqual(splitDiscordEmoji('привет <:tipizdecD2:502163693497483264>!'), [
    { type: 'text', value: 'привет ' },
    { type: 'emoji', id: '502163693497483264', name: 'tipizdecD2', animated: false,
      src: 'https://cdn.discordapp.com/emojis/502163693497483264.png?size=48' },
    { type: 'text', value: '!' },
  ]);
  assert.deepEqual(splitDiscordEmoji('<a:cat_1:12345678901234567>'), [
    { type: 'emoji', id: '12345678901234567', name: 'cat_1', animated: true,
      src: 'https://cdn.discordapp.com/emojis/12345678901234567.gif?size=48' },
  ]);
  assert.deepEqual(splitDiscordEmoji('просто текст'), [{ type: 'text', value: 'просто текст' }]);
  assert.deepEqual(splitDiscordEmoji(''), []);
});

test('splitDiscordEmoji: битые/похожие конструкции остаются текстом', () => {
  for (const s of [
    '<:name:123>', '<:bad name:123456789012345>', '<:name:abc>', '<a::123456789012345>',
    '<:name:123456789012345', '<b:name:123456789012345>', 'https://x/<:name:123456789012345',
  ]) {
    const parts = splitDiscordEmoji(s);
    assert.ok(parts.every((p) => p.type === 'text'), s);
  }
});
