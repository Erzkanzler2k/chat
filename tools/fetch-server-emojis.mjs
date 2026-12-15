#!/usr/bin/env node
/** Забирает эмодзи Discord-сервера (по каналу DISCORD_CHANNEL_ID) через бота:
 *  пишет media/emojis/<id>.<ext> и src/server-emojis.js. Запуск:
 *  node --env-file=~/.config/erz2k-chat-bridge.env tools/fetch-server-emojis.mjs */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const token = process.env.DISCORD_TOKEN;
const ch = process.env.DISCORD_CHANNEL_ID;
if (!token || !ch) throw new Error('нужны DISCORD_TOKEN и DISCORD_CHANNEL_ID');
const auth = { Authorization: `Bot ${token}` };
const get = async (p) => {
  const r = await fetch(`https://discord.com/api/v10${p}`, { headers: auth });
  if (!r.ok) throw new Error(`${p}: HTTP ${r.status}`);
  return r.json();
};
const channel = await get(`/channels/${ch}`);
const emojis = await get(`/guilds/${channel.guild_id}/emojis`);
const dir = path.join(ROOT, 'media/emojis');
fs.mkdirSync(dir, { recursive: true });
const list = [];
for (const e of emojis) {
  const ext = e.animated ? 'gif' : 'png';
  const res = await fetch(`https://cdn.discordapp.com/emojis/${e.id}.${ext}?size=64`);
  if (!res.ok) { console.log('skip', e.name, res.status); continue; }
  fs.writeFileSync(path.join(dir, `${e.id}.${ext}`), Buffer.from(await res.arrayBuffer()));
  list.push({ id: e.id, name: e.name, animated: !!e.animated, src: `media/emojis/${e.id}.${ext}` });
}
list.sort((a, b) => a.name.localeCompare(b.name));
const js = `/** Эмодзи Discord-сервера (сгенерировано tools/fetch-server-emojis.mjs; id/name/animated/src) */\nexport const SERVER_EMOJIS = ${JSON.stringify(list, null, 2)};\n`;
fs.writeFileSync(path.join(ROOT, 'src/server-emojis.js'), js);
console.log('server emojis:', list.length, '| guild:', channel.guild_id);
