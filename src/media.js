/**
 * Каталог стикеров и гифок чата (локальные файлы, без внешних API).
 * Стикеры — Microsoft Fluent Emoji 3D (MIT, media/LICENSE-fluent-emoji.txt),
 * гифки собраны из этих же картинок (ffmpeg, прозрачный фон, 160×160).
 * detectMedia — чистая функция: распознаёт сообщение-медиа по одиночной ссылке-картинке.
 */

const S = (id, name) => ({ id, name, src: `media/stickers/${id}.png` });
const G = (id, name) => ({ id, name, src: `media/gifs/${id}.gif` });

export const STICKERS = [
  S('fire', 'Огонь'),
  S('heart', 'Сердце'),
  S('rocket', 'Ракета'),
  S('party', 'Праздник'),
  S('mind_blown', 'Взрыв мозга'),
  S('star_struck', 'Звёзды в глазах'),
  S('joy', 'Слёзы радости'),
  S('heart_eyes', 'Влюблённые глаза'),
  S('rofl', 'Хохот до слёз'),
  S('wink', 'Подмигивание'),
  S('thinking', 'Задумался'),
  S('cool', 'В очках'),
  S('grin', 'Ухмылка'),
  S('cry', 'Слёзы'),
  S('smile_eyes', 'Улыбка'),
  S('eyes', 'Глаза'),
  S('sparkles', 'Искры'),
];

export const GIFS = [
  G('fire', 'Огонь'),
  G('heart', 'Сердце'),
  G('rocket', 'Ракета'),
  G('party', 'Праздник'),
  G('mind_blown', 'Взрыв мозга'),
  G('joy', 'Слёзы радости'),
  G('heart_eyes', 'Влюблённые глаза'),
  G('rofl', 'Хохот'),
  G('cry', 'Слёзы'),
  G('cool', 'В очках'),
];

export function mediaUrl(entry, base) {
  return new URL(entry.src, base).href;
}

const MEDIA_EXT_RE = /\.(gif|png|jpe?g|webp|mp3|ogg|wav|m4a|flac|opus|aac|mp4|webm|mov|m4v)$/i;

/**
 * Если весь текст сообщения — одиночная http(s)-ссылка на картинку/GIF,
 * возвращает { url, kind: 'gif'|'image' }, иначе null.
 * Отклоняет: лишний текст/пробелы, не-http(s) схемы, учётные данные в URL,
 * прочие расширения (svg/html/…), длину > 1000.
 */
export function detectMedia(text) {
  if (typeof text !== 'string') return null;
  const s = text.trim();
  if (!s || s.length > 1000) return null;
  const nl = s.indexOf('\n');
  const first = (nl === -1 ? s : s.slice(0, nl)).trim();
  const caption = nl === -1 ? '' : s.slice(nl + 1).trim();
  if (!first || /\s/.test(first)) return null;

  let u;
  try {
    u = new URL(first);
  } catch {
    return null;
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  if (u.username || u.password) return null;

  const m = MEDIA_EXT_RE.exec(u.pathname);
  if (!m) return null;
  const ext = m[1].toLowerCase();
  const AUDIO = ['mp3', 'ogg', 'wav', 'm4a', 'flac', 'opus', 'aac'];
  const VIDEO = ['mp4', 'webm', 'mov', 'm4v'];
  const kind = ext === 'gif' ? 'gif' : AUDIO.includes(ext) ? 'audio' : VIDEO.includes(ext) ? 'video' : 'image';
  const res = { url: u.href, kind };
  if (caption) res.caption = caption;
  return res;
}
