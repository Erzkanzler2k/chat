/**
 * Чистые преобразования между форматами веб-чата и Discord.
 * На вход для Discord-сообщений подаётся нормализованный объект от discord-adapter.js.
 */

import { normalizeNick, validateText, formatTime, MAX_TEXT } from '../../src/core.js';

const DISCORD_LIMIT = 2000;
const ALLOWED_DM_TYPES = new Set([0, 19]); // Default, Reply
const DISCORD_MENTION_RE = /<@!?(\d+)>/g;
const DM_ID_RE = /^[A-Za-z0-9_.-]{1,60}$/;

/** Веб-сообщение → текст сообщения бота в Discord: **Ник** · ЧЧ:ММ + текст. */
export function formatForDiscord(msg) {
  const nick = (normalizeNick(msg?.nick) || 'Гость').replace(/([*_`~\\])/g, '\\$1');
  const text = String(msg?.text ?? '').replace(/\r\n?/g, '\n').trim();
  const full = `**${nick}** · ${formatTime(msg.ts)}\n${text}`;
  const cps = [...full];
  return cps.length <= DISCORD_LIMIT ? full : `${cps.slice(0, DISCORD_LIMIT - 1).join('')}…`;
}

function cleanAttachmentName(name) {
  const s = String(name ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return [...s].slice(0, 120).join('') || 'без имени';
}

/**
 * Нормализованное сообщение Discord → веб-сообщение {id, from, nick, text, ts} или null.
 * Игнорирует ботов, вебхуки, служебные типы (кроме обычных и ответов), пустые
 * сообщения и невалидные поля. Упоминания <@id> → @ник, вложения → [файл: имя].
 */
export function toWebMessage(dm, { fromId = 'discord' } = {}) {
  if (!dm || typeof dm !== 'object') return null;
  if (dm.bot || dm.webhookId) return null;
  if (!ALLOWED_DM_TYPES.has(dm.type)) return null;

  const rawId = String(dm.id ?? '');
  if (!DM_ID_RE.test(rawId)) return null;

  const ts = Number(dm.createdTimestamp);
  if (!Number.isFinite(ts) || ts <= 0) return null;

  const authors = new Map(
    (dm.mentions || []).map((m) => [String(m?.id), normalizeNick(m?.name) || 'user']),
  );

  let text = String(dm.content ?? '')
    .replace(DISCORD_MENTION_RE, (_all, id) => `@${authors.get(id) ?? 'user'}`)
    .replace(/\r\n?/g, '\n')
    .trim();

  const files = (dm.attachments || []).map((a) => `[файл: ${cleanAttachmentName(a?.name)}]`);
  if (files.length) text = text ? `${text}\n${files.join('\n')}` : files.join('\n');
  if (!text) return null;

  const cps = [...text];
  if (cps.length > MAX_TEXT) text = `${cps.slice(0, MAX_TEXT - 1).join('')}…`;

  return {
    id: `d:${rawId}`,
    from: fromId,
    nick: normalizeNick(dm.authorName) || 'Discord',
    text,
    ts: Math.floor(ts),
  };
}

const MIRROR_RE = /^\*\*((?:\\.|[^*\\])+)\*\* · \d{2}:\d{2}\n([\s\S]*)$/;

/** Обратный разбор зеркала web→Discord: `**Ник** · ЧЧ:ММ\nтекст` → {nick, text} | null. */
export function parseMirrorContent(content) {
  const m = MIRROR_RE.exec(String(content ?? ''));
  if (!m) return null;
  const nick = normalizeNick(m[1].replace(/\\([\s\S])/g, '$1'));
  if (!nick) return null;
  const v = validateText(m[2]);
  if (!v.ok) return null;
  return { nick, text: v.text };
}

/**
 * Сообщение Discord для ИСТОРИИ (backfill при входе нового участника).
 * Отличается от toWebMessage тем, что узнаёт собственные зеркала бота
 * (`**Ник** · ЧЧ:ММ\nтекст`): веб-сообщения, пересланные в канал, снова
 * становятся веб-сообщениями. В живом потоке эхо бота по-прежнему игнорируется.
 */
export function toHistoryMessage(dm, { fromId = 'discord', selfBotId = null } = {}) {
  if (!dm || typeof dm !== 'object') return null;
  if (!dm.bot) return toWebMessage(dm, { fromId });

  if (!selfBotId || dm.authorId !== selfBotId || dm.webhookId) return null;
  if (!ALLOWED_DM_TYPES.has(dm.type)) return null;
  const rawId = String(dm.id ?? '');
  if (!DM_ID_RE.test(rawId)) return null;
  const ts = Number(dm.createdTimestamp);
  if (!Number.isFinite(ts) || ts <= 0) return null;
  const parsed = parseMirrorContent(dm.content);
  if (!parsed) return null;

  return {
    id: `d:${rawId}`,
    from: fromId,
    nick: parsed.nick,
    text: parsed.text,
    ts: Math.floor(ts),
  };
}
