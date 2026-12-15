/**
 * Загрузка истории канала Discord (с пагинацией) и нормализация сообщений.
 * Модуль не импортирует discord.js — тестируется на фейковом канале.
 */

const PAGE_LIMIT = 100; // максимум Discord API на один запрос истории

/** discord.js Message → простой сериализуемый объект для toWebMessage(). */
export function normalizeDiscordMessage(msg) {
  const member = msg.member ?? msg.guild?.members?.cache?.get(msg.author?.id) ?? null;

  let mentions = [];
  const users = msg.mentions?.users;
  if (users && typeof users.values === 'function') {
    mentions = [...users.values()].map((u) => {
      const m = msg.guild?.members?.cache?.get(u.id);
      return { id: u.id, name: m?.displayName || u.globalName || u.username || 'user' };
    });
  }

  let attachments = [];
  const atts = msg.attachments;
  if (atts) {
    const iterable = typeof atts.values === 'function' ? [...atts.values()] : [...atts];
    attachments = iterable.map((a) => ({
      name: a?.name || '',
      url: a?.url || '',
      contentType: a?.contentType || '',
    }));
  }

  const stickers = Array.isArray(msg.stickers)
    ? msg.stickers.map((s) => ({ id: s?.id || '', format: s?.format ?? 1, url: s?.url || '' }))
    : [];
  const embeds = Array.isArray(msg.embeds)
    ? msg.embeds.map((e) => ({
      imageUrl: e?.image?.url || '',
      videoUrl: e?.video?.url || '',
      thumbnailUrl: e?.thumbnail?.url || '',
      url: e?.url || '',
      type: e?.type || '',
    }))
    : [];

  return {
    id: msg.id,
    channelId: msg.channelId,
    type: typeof msg.type === 'number' ? msg.type : Number(msg.type) || 0,
    authorId: msg.author?.id ?? '',
    authorName: member?.displayName || msg.author?.globalName || msg.author?.username || 'Discord',
    bot: Boolean(msg.author?.bot),
    webhookId: msg.webhookId || null,
    content: msg.content ?? '',
    createdTimestamp: msg.createdTimestamp,
    mentions,
    attachments,
    stickers,
    embeds,
  };
}

/**
 * Достаёт до `limit` последних сообщений канала (новые первыми), добирая
 * страницами по 100 через курсор `before`. Останавливается, когда канал кончился.
 */
export async function fetchChannelHistory(channel, limit, pageSize = PAGE_LIMIT) {
  const max = Math.max(1, Math.floor(Number(limit)) || 1);
  const perPage = Math.max(1, Math.floor(Number(pageSize)) || PAGE_LIMIT);
  const out = [];
  let before;

  while (out.length < max) {
    const batch = Math.min(perPage, max - out.length);
    const opts = { limit: batch };
    if (before !== undefined) opts.before = before;
    const col = await channel.messages.fetch(opts);
    const arr = [...col.values()].map(normalizeDiscordMessage);
    if (arr.length === 0) break;
    out.push(...arr);
    if (arr.length < batch) break; // канал кончился
    before = arr[arr.length - 1].id; // самый старый id этой страницы
  }

  return out.slice(0, max);
}
