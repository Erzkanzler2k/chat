import test from 'node:test';
import assert from 'node:assert/strict';

import {
  normalizeDiscordMessage,
  fetchChannelHistory,
} from '../src/history-fetch.js';

/** Фейковый discord.js-канал: messages.fetch({limit, before}) → Collection (newest first). */
function fakeChannel(total) {
  const calls = [];
  const msgs = [];
  for (let i = total; i >= 1; i--) {
    msgs.push({
      id: String(1000 + i),
      channelId: '999',
      type: 0,
      author: { id: '42', username: `user${i}`, globalName: null, bot: false },
      member: null,
      guild: null,
      webhookId: null,
      content: `msg ${i}`,
      createdTimestamp: 1700000000000 + i * 1000,
      mentions: { users: new Map() },
      attachments: new Map(),
    });
  }
  const channel = {
    messages: {
      async fetch(opts) {
        calls.push({ ...opts });
        let pool = msgs;
        if (opts.before) pool = pool.filter((m) => Number(m.id) < Number(opts.before));
        const slice = pool.slice(0, opts.limit);
        return new Map(slice.map((m) => [m.id, m]));
      },
    },
  };
  return { channel, calls };
}

test('normalizeDiscordMessage: summary из discord.js-подобного сообщения', () => {
  const { channel } = fakeChannel(1);
  const raw = channel.messages.fetch({ limit: 1 }).then((col) => normalizeDiscordMessage([...col.values()][0]));
  return raw.then((n) => {
    assert.deepEqual(n, {
      id: '1001', channelId: '999', type: 0, authorId: '42', authorName: 'user1',
      bot: false, webhookId: null, content: 'msg 1', createdTimestamp: 1700000001000,
      mentions: [], attachments: [], stickers: [], embeds: [],
    });
  });
});

test('fetchChannelHistory: добирает историю страницами по 100 до лимита', async () => {
  const { channel, calls } = fakeChannel(250);
  const items = await fetchChannelHistory(channel, 250);
  assert.equal(items.length, 250);
  assert.deepEqual(calls.map((c) => c.limit), [100, 100, 50]);
  assert.equal(calls[0].before, undefined);
  assert.equal(calls[1].before, '1151'); // самый старый из первой страницы (1000+151)
  assert.equal(calls[2].before, '1051');
  // новые первыми
  for (let i = 1; i < items.length; i++) {
    assert.ok(items[i - 1].createdTimestamp >= items[i].createdTimestamp);
  }
  assert.equal(items[0].content, 'msg 250');
  assert.equal(items[249].content, 'msg 1');
});

test('fetchChannelHistory: лимит меньше страницы и меньше, чем есть в канале', async () => {
  const { channel, calls } = fakeChannel(250);
  const items = await fetchChannelHistory(channel, 30);
  assert.equal(items.length, 30);
  assert.deepEqual(calls, [{ limit: 30 }]);
  assert.equal(items[0].content, 'msg 250');
});

test('fetchChannelHistory: останавливается, когда канал кончился', async () => {
  const { channel, calls } = fakeChannel(130);
  const items = await fetchChannelHistory(channel, 500);
  assert.equal(items.length, 130);
  assert.deepEqual(calls.map((c) => c.limit), [100, 100]);
  assert.equal(items[0].content, 'msg 130');
  assert.equal(items[129].content, 'msg 1');
});

test('fetchChannelHistory: пустой канал, лимит 1 и защита от 0/мусора', async () => {
  const empty = fakeChannel(0);
  assert.deepEqual(await fetchChannelHistory(empty.channel, 100), []);
  assert.equal(empty.calls.length, 1);

  const one = fakeChannel(5);
  const single = await fetchChannelHistory(one.channel, 1);
  assert.equal(single.length, 1);
  assert.deepEqual(one.calls, [{ limit: 1 }]);

  const zero = fakeChannel(5);
  const res = await fetchChannelHistory(zero.channel, 0);
  assert.equal(res.length, 1); // трактуем как минимум 1
});
