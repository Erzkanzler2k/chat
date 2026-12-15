import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { STICKERS, GIFS, mediaUrl, detectMedia } from '../src/media.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('каталог: стикеры и гифки существуют на диске, id уникальны, GIF валидные', () => {
  assert.ok(STICKERS.length >= 10, 'мало стикеров');
  assert.ok(GIFS.length >= 8, 'мало гифок');
  for (const list of [STICKERS, GIFS]) {
    const ids = new Set();
    for (const e of list) {
      assert.ok(e.id && e.name && e.src, JSON.stringify(e));
      assert.ok(!ids.has(e.id), `дубль id ${e.id}`);
      ids.add(e.id);
      const file = path.join(ROOT, e.src);
      assert.ok(fs.existsSync(file), `нет файла ${e.src}`);
      const buf = fs.readFileSync(file);
      assert.ok(buf.length > 500, `${e.src} слишком мал`);
      if (e.src.endsWith('.gif')) {
        const sig = buf.subarray(0, 6).toString('ascii');
        assert.ok(sig === 'GIF89a' || sig === 'GIF87a', `не GIF: ${e.src} (${sig})`);
      } else {
        const sig = buf.subarray(1, 4).toString('ascii');
        assert.equal(sig, 'PNG', `не PNG: ${e.src}`);
      }
    }
  }
});

test('mediaUrl: абсолютная ссылка от базового URL страницы', () => {
  assert.equal(
    mediaUrl({ src: 'media/stickers/fire.png' }, 'https://erzkanzler2k.github.io/chat/'),
    'https://erzkanzler2k.github.io/chat/media/stickers/fire.png',
  );
  assert.equal(
    mediaUrl({ src: 'media/gifs/heart.gif' }, 'http://127.0.0.1:8000/'),
    'http://127.0.0.1:8000/media/gifs/heart.gif',
  );
});

test('detectMedia: одиночная ссылка на картинку/GIF распознаётся', () => {
  assert.deepEqual(detectMedia('https://example.com/a.png'), {
    url: 'https://example.com/a.png', kind: 'image',
  });
  assert.deepEqual(detectMedia('  http://example.com/stickers/fire.PNG?x=1  '), {
    url: 'http://example.com/stickers/fire.PNG?x=1', kind: 'image',
  });
  assert.deepEqual(detectMedia('https://example.com/media/gifs/heart.gif'), {
    url: 'https://example.com/media/gifs/heart.gif', kind: 'gif',
  });
  assert.equal(detectMedia('https://example.com/pic.webp').kind, 'image');
  assert.equal(detectMedia('https://example.com/pic.jpeg').kind, 'image');
});

test('detectMedia: текст, лишние слова, другие расширения и схемы — null', () => {
  const bad = [
    '', '   ', 'привет', 'https://example.com/a.png и ещё текст',
    'ftp://example.com/a.png', 'javascript:alert(1)//.png', 'data:image/png;base64,AAAA',
    'https://example.com/file.svg', 'https://example.com/page', 'https://example.com/',
    'https://user:pass@example.com/a.png', 'не ссылка https://example.com/a.png',
    `https://example.com/${'a'.repeat(1000)}.png`,
    'file:///tmp/a.png',
  ];
  for (const s of bad) assert.equal(detectMedia(s), null, JSON.stringify(s));
  assert.equal(detectMedia(undefined), null);
  assert.equal(detectMedia(42), null);
});

test('detectMedia: URL + перевод строки + подпись (расшифровка голосового)', () => {
  assert.deepEqual(detectMedia('https://cdn.discordapp.com/a/voice.mp3\nПривет, это голосовое'), {
    url: 'https://cdn.discordapp.com/a/voice.mp3', kind: 'audio', caption: 'Привет, это голосовое',
  });
  assert.deepEqual(detectMedia('https://cdn.discordapp.com/a/voice.mp3'), {
    url: 'https://cdn.discordapp.com/a/voice.mp3', kind: 'audio',
  });
  assert.equal(detectMedia('не ссылка\nhttps://cdn.discordapp.com/a/voice.mp3'), null);
});
