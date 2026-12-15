/**
 * Чистые преобразования между форматами веб-чата и Discord.
 * На вход для Discord-сообщений подаётся нормализованный объект от discord-adapter.js.
 */

import { normalizeNick, formatTime, MAX_TEXT } from '../../src/core.js';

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
