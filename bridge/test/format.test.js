import test from 'node:test';
import assert from 'node:assert/strict';

import {
  formatForDiscord,
  toWebMessage,
  parseMirrorContent,
  toHistoryMessage,
} from '../src/format.js';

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

// ---------- История: обратный разбор своего эха бота ----------

test('parseMirrorContent: разбирает **Ник** · ЧЧ:ММ\\nтекст обратно в ник и текст', () => {
  assert.deepEqual(parseMirrorContent('**Аня** · 09:07\nпривет\nмир'), {
    nick: 'Аня', text: 'привет\nмир',
  });
  assert.deepEqual(parseMirrorContent('**a\\*b\\_c\\`d\\~e\\\\f** · 23:59\nx'), {
    nick: 'a*b_c`d~e\\f', text: 'x',
  });
  const bad = [
    'просто текст',
    '**Аня** без времени\nx',
    '** · 09:07\nx',
    '**   ** · 09:07\nx',
    '**Аня** · 9:07\nx',
    '**Аня** · 09:07\n   ',
    '**Аня** · 09:07\n',
    '',
  ];
  for (const s of bad) assert.equal(parseMirrorContent(s), null, JSON.stringify(s));
});

test('parseMirrorContent: текст с ведущими/хвостовыми пробелами нормализуется как validateText', () => {
  assert.deepEqual(parseMirrorContent('**Аня** · 09:07\n  привет  '), { nick: 'Аня', text: 'привет' });
});

test('toHistoryMessage: своё эхо бота распознаётся, чужие боты, вебхуки и мусор — нет', () => {
  const selfBotId = '999';
  const mirror = dm({
    id: '555',
    bot: true,
    authorId: selfBotId,
    authorName: 'Электробус',
    content: '**Аня** · 09:07\nпривет из веба',
  });
  assert.deepEqual(toHistoryMessage(mirror, { selfBotId }), {
    id: 'd:555',
    from: 'discord',
    nick: 'Аня',
    text: 'привет из веба',
    ts: TS,
  });

  // эхо без id/ts и неверного типа — null
  assert.equal(toHistoryMessage(dm({ ...mirror, id: 'bad id' }), { selfBotId }), null);
  assert.equal(toHistoryMessage(dm({ ...mirror, createdTimestamp: 0 }), { selfBotId }), null);
  assert.equal(toHistoryMessage(dm({ ...mirror, type: 7 }), { selfBotId }), null);
  // другой бот с похожим текстом — null
  assert.equal(toHistoryMessage(dm({ ...mirror, authorId: '777' }), { selfBotId }), null);
  // своё сообщение, но не в формате зеркала (например, служебное) — null
  assert.equal(toHistoryMessage(dm({ ...mirror, content: 'просто текст бота' }), { selfBotId }), null);
  // без selfBotId эхо вообще не распознаётся (обычный фильтр ботов)
  assert.equal(toHistoryMessage(mirror, {}), null);
  // сообщение человека проходит как обычно
  assert.deepEqual(
    toHistoryMessage(dm({ content: 'привет' }), { selfBotId }),
    toWebMessage(dm({ content: 'привет' }), { fromId: 'discord' }),
  );
  // вебхук и обычный бот — null
  assert.equal(toHistoryMessage(dm({ webhookId: '1', content: '**Аня** · 09:07\nx' }), { selfBotId }), null);
});

// ---------- Медиа из Discord: стикеры, gif-embed, картинки-вложения ----------

test('toWebMessage: нативный Discord-стикер → URL картинки (gif/png), lottie — игнор', () => {
  const gif = toWebMessage(dm({ content: '', stickers: [{ id: '111', format: 4 }] }));
  assert.equal(gif.text, 'https://media.discordapp.net/stickers/111.gif?size=160');
  const png = toWebMessage(dm({ content: '', stickers: [{ id: '222', format: 1 }] }));
  assert.equal(png.text, 'https://media.discordapp.net/stickers/222.png?size=160');
  const direct = toWebMessage(dm({ content: '', stickers: [{ id: '3', format: 1, url: 'https://media.discordapp.net/stickers/3.png' }] }));
  assert.equal(direct.text, 'https://media.discordapp.net/stickers/3.png');
  assert.equal(toWebMessage(dm({ content: '', stickers: [{ id: '444', format: 3 }] })), null);
});

test('toWebMessage: gif-embed (Tenor) и картинка-вложение → URL картинки', () => {
  const gif = toWebMessage(dm({ content: '', embeds: [{ imageUrl: 'https://media.tenor.com/abc.gif', type: 'gifv' }] }));
  assert.equal(gif.text, 'https://media.tenor.com/abc.gif');
  const thumb = toWebMessage(dm({ content: '', embeds: [{ thumbnailUrl: 'https://media.tenor.com/t.png' }] }));
  assert.equal(thumb.text, 'https://media.tenor.com/t.png');
  const img = toWebMessage(dm({ content: '', attachments: [{ name: 'cat.PNG', url: 'https://cdn.discordapp.com/attachments/1/2/cat.png', contentType: 'image/png' }] }));
  assert.equal(img.text, 'https://cdn.discordapp.com/attachments/1/2/cat.png');
  // .mp4-embed → видео-URL (воспроизводится в вебе), pdf остаётся файлом
  assert.equal(toWebMessage(dm({ content: '', embeds: [{ imageUrl: 'https://media.tenor.com/a.mp4' }] })).text, 'https://media.tenor.com/a.mp4');
  // вложение-аудио/голосовое (ogg) → URL для <audio>
  assert.equal(toWebMessage(dm({ content: '', attachments: [{ name: 'voice-message.ogg', url: 'https://cdn.discordapp.com/attachments/1/2/voice.ogg', contentType: 'audio/ogg' }] })).text, 'https://cdn.discordapp.com/attachments/1/2/voice.ogg');
  assert.equal(toWebMessage(dm({ content: '', attachments: [{ name: 'doc.pdf', url: 'https://cdn.discordapp.com/x.pdf', contentType: 'application/pdf' }] })).text, '[файл: doc.pdf]');
});
