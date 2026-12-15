import test from 'node:test';
import assert from 'node:assert/strict';

import { formatForDiscord, toWebMessage } from '../src/format.js';

const TS = new Date(2026, 0, 5, 9, 7).getTime();

function dm(over = {}) {
  return {
    id: '123456789012345678',
    channelId: '999',
    type: 0,
    authorId: '42',
    authorName: 'Дима',
    bot: false,
    webhookId: null,
    content: 'привет',
    createdTimestamp: TS,
    mentions: [],
    attachments: [],
    ...over,
  };
}

// ---------- web → Discord ----------

test('formatForDiscord: жирный ник, время и текст', () => {
  assert.equal(
    formatForDiscord({ nick: '  Аня  ', text: 'привет\nмир', ts: TS }),
    '**Аня** · 09:07\nпривет\nмир',
  );
});

test('formatForDiscord: экранирует разметку в нике и не превышает 2000 символов', () => {
  assert.equal(
    formatForDiscord({ nick: 'a*b_c`d', text: 'x', ts: TS }),
    '**a\\*b\\_c\\`d** · 09:07\nx',
  );
  const long = formatForDiscord({ nick: 'Аня', text: 'я'.repeat(3000), ts: TS });
  assert.equal([...long].length, 2000);
  assert.ok(long.endsWith('…'));
});

// ---------- Discord → web ----------

test('toWebMessage: обычное сообщение → web-сообщение', () => {
  assert.deepEqual(
    toWebMessage(dm({ content: '  привет всем  ', authorName: '  Дима  ' })),
    {
      id: 'd:123456789012345678',
      from: 'discord',
      nick: 'Дима',
      text: 'привет всем',
      ts: TS,
    },
  );
});

test('toWebMessage: ответ (type 19) проходит, служебные и чужие типы — нет', () => {
  const reply = toWebMessage(dm({ type: 19, content: 'ответ' }));
  assert.equal(reply.text, 'ответ');
  for (const type of [1, 6, 7, 8, 19 + 1, 99]) {
    assert.equal(toWebMessage(dm({ type, content: 'x' })), null, `type=${type}`);
  }
});

test('toWebMessage: боты, вебхуки и пустые сообщения игнорируются', () => {
  assert.equal(toWebMessage(dm({ bot: true })), null);
  assert.equal(toWebMessage(dm({ webhookId: '555' })), null);
  assert.equal(toWebMessage(dm({ content: '   ' })), null);
  assert.equal(toWebMessage(dm({ content: '', attachments: [] })), null);
  assert.equal(toWebMessage(null), null);
  assert.equal(toWebMessage(dm({ createdTimestamp: 0 })), null);
  assert.equal(toWebMessage(dm({ id: 'bad id with spaces' })), null);
});

test('toWebMessage: Discord-упоминания → @ник, неизвестные → @user', () => {
  const msg = toWebMessage(dm({
    content: '<@123> привет, <@!456> и <@999>!',
    mentions: [
      { id: '123', name: 'Аня' },
      { id: '456', name: 'Боб' },
    ],
  }));
  assert.equal(msg.text, '@Аня привет, @Боб и @user!');
});

test('toWebMessage: вложения → пометки [файл: имя], имена чистятся', () => {
  const only = toWebMessage(dm({
    content: '',
    attachments: [{ name: 'photo.png' }],
  }));
  assert.equal(only.text, '[файл: photo.png]');

  const mixed = toWebMessage(dm({
    content: 'смотри',
    attachments: [{ name: 'a.png' }, { name: 'b\u0000   c.pdf' }, { name: '' }],
  }));
  assert.equal(mixed.text, 'смотри\n[файл: a.png]\n[файл: b c.pdf]\n[файл: без имени]');

  const longName = toWebMessage(dm({
    content: '',
    attachments: [{ name: 'я'.repeat(300) + '.png' }],
  }));
  assert.ok([...longName.text].length <= 120 + '[файл: ]'.length);
});

test('toWebMessage: длинный текст обрезается до 1000 code points с многоточием', () => {
  const msg = toWebMessage(dm({ content: 'я'.repeat(1500) }));
  assert.equal([...msg.text].length, 1000);
  assert.ok(msg.text.endsWith('…'));
});

test('toWebMessage: ник нормализуется, пустой → Discord', () => {
  assert.equal(toWebMessage(dm({ authorName: '   ' })).nick, 'Discord');
  assert.equal(toWebMessage(dm({ authorName: 'я'.repeat(40) })).nick.length, 24);
});
