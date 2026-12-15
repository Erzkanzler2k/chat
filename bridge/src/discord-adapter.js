/**
 * Тонкая обёртка над discord.js: логин, целевой канал, нормализация сообщений.
 * Вся логика моста — в bridge.js/format.js (там нет зависимости от discord.js).
 */

import { Client, Events, GatewayIntentBits, PermissionFlagsBits } from 'discord.js';
import { normalizeDiscordMessage, fetchChannelHistory } from './history-fetch.js';

export { normalizeDiscordMessage };

const READY_TIMEOUT_MS = 30000;

function intentHint(err) {
  const s = String(err?.message || err);
  if (/disallowed intents|4014/i.test(s)) {
    return ' (включите Message Content Intent: Developer Portal → Bot → Privileged Gateway Intents → Message Content Intent → Save)';
  }
  return '';
}

/**
 * Запускает Discord-клиента, ждёт ready и проверяет целевой канал.
 * Возвращает { client, channel, send(content), fetchHistory(limit), destroy() }.
 */
export async function startDiscord({ token, channelId, onMessage, log = console }) {
  const client = new Client({
    intents: [
      GatewayIntentBits.Guilds,
      GatewayIntentBits.GuildMessages,
      GatewayIntentBits.MessageContent,
    ],
  });

  let channel = null;

  const ctx = {
    client,
    get channel() {
      return channel;
    },
    async send(content) {
      if (!channel) throw new Error('канал Discord ещё не готов');
      return channel.send({
        content,
        allowedMentions: { parse: [], repliedUser: false },
      });
    },
    async sendFile(buffer, name, content = '') {
      if (!channel) throw new Error('канал Discord ещё не готов');
      return channel.send({ files: [{ attachment: buffer, name }], content: content || undefined, allowedMentions: { parse: [] } });
    },
    async fetchHistory(limit) {
      if (!channel) return [];
      // пагинация по 100: отдаём всю доступную историю канала до limit (новые первыми)
      return fetchChannelHistory(channel, limit);
    },
    async destroy() {
      try {
        await client.destroy();
      } catch { /* ignore */ }
    },
  };

  const ready = new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`Discord не прислал ready за ${READY_TIMEOUT_MS / 1000} с (токен/сеть/интенты?)`));
    }, READY_TIMEOUT_MS);

    client.once(Events.ClientReady, async (c) => {
      clearTimeout(timer);
      try {
        const ch = await c.channels.fetch(channelId);
        if (!ch || typeof ch.isTextBased !== 'function' || !ch.isTextBased()) {
          throw new Error(`канал ${channelId} не найден, не текстовый или бот его не видит`);
        }
        const perms = ch.permissionsFor?.(c.user);
        if (perms) {
          const need = [
            ['ViewChannel', PermissionFlagsBits.ViewChannel],
            ['SendMessages', PermissionFlagsBits.SendMessages],
            ['ReadMessageHistory', PermissionFlagsBits.ReadMessageHistory],
          ];
          const missing = need.filter(([, bit]) => !perms.has(bit)).map(([name]) => name);
          if (missing.length) {
            throw new Error(
              `у бота нет прав в канале: ${missing.join(', ')} — перепригласите бота по ссылке из docs/DISCORD-BOT-SETUP.md`,
            );
          }
        }
        channel = ch;
        log.log?.(`[bridge] Discord готов: ${c.user.tag} → канал #${ch.name ?? channelId}`);
        resolve(ctx);
      } catch (err) {
        reject(err);
      }
    });
  });

  client.on(Events.MessageCreate, (msg) => {
    if (!channel || msg.channelId !== channelId) return;
    try {
      onMessage(normalizeDiscordMessage(msg));
    } catch (err) {
      log.error?.('[bridge] ошибка обработки сообщения Discord:', err?.message || err);
    }
  });

  client.on(Events.ShardDisconnect, () => log.warn?.('[bridge] Discord: соединение потеряно, переподключаюсь…'));
  client.on(Events.ShardResume, () => log.log?.('[bridge] Discord: соединение восстановлено'));
  client.on(Events.Error, (err) => log.error?.('[bridge] Discord error:', err?.message || err));

  try {
    await client.login(token);
  } catch (err) {
    await ctx.destroy();
    throw new Error(`Discord login: ${err?.message || err}${intentHint(err)}`);
  }

  try {
    return await ready;
  } catch (err) {
    await ctx.destroy();
    throw err;
  }
}
