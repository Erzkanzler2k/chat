#!/usr/bin/env node
/**
 * E2E-сценарий приёмки чата: два браузерных контекста общаются через реальный
 * публичный MQTT-брокер.
 *
 *   npm run test:e2e                        — локальный статик-сервер из репо
 *   E2E_URL=https://... npm run test:e2e    — проверка задеплоенного сайта
 *
 * Скриншоты (desktop/mobile) кладутся в e2e-artifacts/ (в .gitignore).
 */

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import dns from 'node:dns/promises';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ARTIFACTS = path.join(ROOT, 'e2e-artifacts');
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitUntil(fn, { desc, timeout = 15000, interval = 120 }) {
  const started = Date.now();
  let lastErr = null;
  for (;;) {
    try {
      const v = await fn();
      if (v) return v;
    } catch (err) {
      lastErr = err;
    }
    if (Date.now() - started > timeout) {
      throw new Error(`Таймаут ${timeout} мс: ${desc}${lastErr ? ` (${lastErr.message})` : ''}`);
    }
    await sleep(interval);
  }
}

function startStaticServer() {
  const server = http.createServer((req, res) => {
    try {
      const url = new URL(req.url, 'http://127.0.0.1');
      let rel = decodeURIComponent(url.pathname);
      if (rel.endsWith('/')) rel += 'index.html';
      const file = path.resolve(ROOT, `.${rel}`);
      if (!file.startsWith(ROOT + path.sep)) {
        res.writeHead(403).end('forbidden');
        return;
      }
      fs.readFile(file, (err, data) => {
        if (err) {
          res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }).end('not found');
          return;
        }
        res.writeHead(200, {
          'content-type': MIME[path.extname(file)] || 'application/octet-stream',
          'cache-control': 'no-store',
        });
        res.end(data);
      });
    } catch {
      res.writeHead(400).end('bad request');
    }
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({ server, url: `http://127.0.0.1:${port}/` });
    });
  });
}

function findChromium() {
  if (process.env.CHROMIUM_PATH) return process.env.CHROMIUM_PATH;
  const base = path.join(os.homedir(), '.cache', 'ms-playwright');
  const dirs = fs.existsSync(base)
    ? fs.readdirSync(base).filter((d) => d.startsWith('chromium-')).sort().reverse()
    : [];
  const candidates = [];
  for (const d of dirs) {
    for (const sub of ['chrome-linux64/chrome', 'chrome-linux/chrome']) {
      candidates.push(path.join(base, d, sub));
    }
  }
  candidates.push('/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome');
  const found = candidates.find((p) => fs.existsSync(p));
  if (!found) throw new Error('Chromium не найден (задайте CHROMIUM_PATH)');
  return found;
}

async function runScenario(baseUrl, browser, { log, artifactsPrefix }) {
  const pageErrors = [];
  const externalRequests = [];
  const origin = new URL(baseUrl).origin;
  // уникальный суффикс прогона: история из Discord-канала (если бот запущен) не должна
  // сталкиваться с текстами прошлых прогонов
  const runId = Math.random().toString(36).slice(2, 6);
  // E2E живёт в отдельном топике: прогоны не попадают в живой чат и Discord-канал
  const testUrl = `${baseUrl}${baseUrl.includes('?') ? '&' : '?'}topic=${encodeURIComponent(`erz2k-chat/v1/test-${runId}`)}`;
  const firstText = `привет @Аня! #${runId}`;
  const replyText = `Привет, Боб #${runId}`;
  const onlineCount = async (page) => Number((await page.textContent('#onlineCount'))?.trim());

  const mk = async (label) => {
    const ctx = await browser.newContext({
      viewport: { width: 1100, height: 780 },
      locale: 'ru-RU',
    });
    const page = await ctx.newPage();
    page.on('pageerror', (e) => pageErrors.push(`${label} pageerror: ${e.message}`));
    page.on('console', (m) => {
      if (m.type() === 'error') log(`[${label} console.error] ${m.text()}`);
    });
    ctx.on('request', (r) => {
      const u = r.url();
      if (/^https?:\/\//i.test(u) && !u.startsWith(origin) && !/nekos\.best/i.test(u)) externalRequests.push(u);
    });
    return { ctx, page };
  };

  const A = await mk('A');
  const B = await mk('B');

  const enterChat = async (who, nick) => {
    const { page } = who;
    await page.goto(testUrl, { waitUntil: 'load' });
    await page.locator('#nickModal').waitFor({ state: 'visible', timeout: 10000 });
    await page.fill('#nickInput', nick);
    await page.click('#nickSubmit');
    await waitUntil(() => page.locator('#nickModal').isHidden(), { desc: `модалка закрылась у ${nick}` });
    await page.locator('#statusBtn[data-status="online"]').waitFor({ state: 'attached', timeout: 25000 });
  };

  log('1. A открывает чат, проверяет пустой ник и входит как «Аня»');
  await A.page.goto(testUrl, { waitUntil: 'load' });
  await A.page.locator('#nickModal').waitFor({ state: 'visible', timeout: 10000 });
  await A.page.click('#nickSubmit');
  await waitUntil(() => A.page.locator('#nickError').isVisible(), { desc: 'ошибка пустого ника' });
  await A.page.fill('#nickInput', 'Аня');
  await A.page.click('#nickSubmit');
  await waitUntil(() => A.page.locator('#nickModal').isHidden(), { desc: 'модалка закрылась у Ани' });
  await A.page.locator('#statusBtn[data-status="online"]').waitFor({ state: 'attached', timeout: 25000 });
  log('2. A онлайн: шапка, приветствие, счётчик');
  await waitUntil(
    async () => (await A.page.textContent('#nickBtn'))?.trim() === 'Аня',
    { desc: 'ник в шапке A' },
  );
  await waitUntil(
    async () => /Вы в чате как Аня/.test((await A.page.textContent('#messages')) || ''),
    { desc: 'приветствие A' },
  );
  await waitUntil(async () => (await onlineCount(A.page)) >= 1, { desc: 'онлайн ≥ 1 у A' });

  // если бот-мост запущен, даём ему доанонсировать присутствие (heartbeat ≤ 4 с)
  await sleep(4500);
  const baseCount = await onlineCount(A.page);
  if (!(baseCount >= 1)) throw new Error(`Некорректный базовый счётчик онлайн: ${baseCount}`);
  log(`   базовый онлайн у A: ${baseCount} (с учётом моста, если он подключён)`);

  log('3. B входит как «Боб»');
  await enterChat(B, 'Боб');
  await waitUntil(async () => (await B.page.textContent('#nickBtn'))?.trim() === 'Боб', {
    desc: 'ник в шапке B',
  });

  log('4. Участники видят друг друга в онлайне');
  await waitUntil(async () => (await onlineCount(A.page)) === baseCount + 1, {
    desc: `онлайн=${baseCount + 1} у A`, timeout: 20000,
  });
  await waitUntil(async () => (await onlineCount(B.page)) === baseCount + 1, {
    desc: `онлайн=${baseCount + 1} у B`, timeout: 20000,
  });
  await A.page.click('#onlineBtn');
  await A.page.locator('#onlinePanel').waitFor({ state: 'visible' });
  await waitUntil(
    async () => /Боб/.test((await A.page.textContent('#onlineList')) || ''),
    { desc: 'Боб в списке онлайн у A' },
  );
  await A.page.click('#onlineBtn');
  await A.page.locator('#onlinePanel').waitFor({ state: 'hidden' });

  log(`5. B шлёт «${firstText}», сразу проверяется cooldown`);
  await B.page.fill('#input', firstText);
  await B.page.press('#input', 'Enter');
  await B.page.fill('#input', 'флуд');
  await B.page.press('#input', 'Enter');
  await waitUntil(
    async () => {
      const toast = await B.page.locator('#toast').textContent();
      const val = await B.page.inputValue('#input');
      return /Не так быстро/.test(toast || '') && val === 'флуд';
    },
    { desc: 'toast cooldown и текст остался в поле у B', timeout: 3000 },
  );
  await B.page.fill('#input', '');

  log('6. A видит сообщение Боба, время и подсвеченное упоминание себя');
  const incoming = A.page.locator('.msg:not(.own)').filter({ hasText: firstText }).first();
  await incoming.waitFor({ state: 'visible', timeout: 15000 });
  const author = (await incoming.locator('.author').textContent())?.trim();
  if (author !== 'Боб') throw new Error(`Аватар/автор сообщения: ожидался «Боб», получено «${author}»`);
  const mention = (await incoming.locator('.mention.self').textContent())?.trim();
  if (mention !== '@Аня') throw new Error(`Упоминание себя не подсвечено: «${mention}»`);
  const time = (await incoming.locator('.time').textContent())?.trim();
  if (!/^\d{2}:\d{2}$/.test(time || '')) throw new Error(`Время сообщения не ЧЧ:ММ: «${time}»`);
  await waitUntil(
    async () => (await B.page.locator('.msg.own').filter({ hasText: firstText }).count()) === 1,
    { desc: 'своё сообщение у B' },
  );
  await waitUntil(
    async () => (await B.page.locator('.msg.own').filter({ hasText: 'флуд' }).count()) === 0,
    { desc: 'заблокированное сообщение не отправлено у B' },
  );

  log('7. A отвечает — B видит ответ');
  await A.page.fill('#input', replyText);
  await A.page.click('#sendBtn');
  const reply = B.page.locator('.msg:not(.own)').filter({ hasText: replyText }).first();
  await reply.waitFor({ state: 'visible', timeout: 15000 });
  const replyAuthor = (await reply.locator('.author').textContent())?.trim();
  if (replyAuthor !== 'Аня') throw new Error(`Автор ответа: ожидалась «Аня», получено «${replyAuthor}»`);
  await waitUntil(
    async () => (await A.page.locator('.msg.own').filter({ hasText: replyText }).count()) === 1,
    { desc: 'своё сообщение у A' },
  );

  log('8. Эмодзи-панель вставляет эмодзи');
  await B.page.click('#emojiBtn');
  await B.page.locator('#emojiPanel').waitFor({ state: 'visible' });
  const emoji = ((await B.page.locator('.emoji-btn').first().textContent()) || '').trim();
  if (!emoji) throw new Error('Пустой эмодзи в панели');
  await B.page.locator('.emoji-btn').first().click();
  const withEmoji = await B.page.inputValue('#input');
  if (!withEmoji.endsWith(emoji)) throw new Error(`Эмодзи не вставился: «${withEmoji}»`);
  await B.page.click('#emojiBtn');
  await B.page.locator('#emojiPanel').waitFor({ state: 'hidden' });
  await B.page.fill('#input', '');

  log('8b. Стикер из вкладки «Стикеры» уходит обоим');
  await B.page.click('#emojiBtn');
  await B.page.locator('#emojiPanel').waitFor({ state: 'visible' });
  await B.page.click('.picker-tab[data-tab="stickers"]');
  await B.page.locator('.sticker-btn').first().waitFor({ state: 'visible' });
  await B.page.locator('.sticker-btn').first().click();
  await waitUntil(async () => (await B.page.locator('.msg.own img.media-img').count()) >= 1, { desc: 'свой стикер у B', timeout: 8000 });
  const stickerSrc = await B.page.locator('.msg.own .media-img').first().getAttribute('src');
  if (!/\/media\/stickers\/[a-z_]+\.png$/.test(stickerSrc || '')) throw new Error(`Стикер src не из каталога: ${stickerSrc}`);
  await waitUntil(async () => (await A.page.locator(`.msg:not(.own) .media-img[src="${stickerSrc}"]`).count()) >= 1, { desc: 'стикер B у A', timeout: 15000 });
  await sleep(1100);

  log('8c. Гифка из вкладки «ГИФ» уходит обоим');
  await B.page.click('#emojiBtn');
  await B.page.locator('#emojiPanel').waitFor({ state: 'visible' });
  await B.page.click('.picker-tab[data-tab="gifs"]');
  await B.page.locator('.gif-chip[data-cat="local"]').click();
  await B.page.locator('.gif-btn').first().waitFor({ state: 'visible' });
  await B.page.locator('.gif-btn').first().click();
  await waitUntil(async () => (await B.page.locator('.msg.own img.media-gif').count()) >= 1, { desc: 'своя гифка у B', timeout: 8000 });
  const gifSrc = await B.page.locator('.msg.own .media-gif').first().getAttribute('src');
  if (!/\/media\/gifs\/[a-z_]+\.gif$/.test(gifSrc || '')) throw new Error(`Гифка src не из каталога: ${gifSrc}`);
  await waitUntil(async () => (await A.page.locator(`.msg:not(.own) .media-gif[src="${gifSrc}"]`).count()) >= 1, { desc: 'гифка B у A', timeout: 15000 });

  log('9. Темы и звук переключаются; ник и тема сохраняются после перезагрузки');
  const initialTheme = await B.page.evaluate(() => document.documentElement.dataset.theme);
  if (initialTheme !== 'dark') throw new Error(`Тема по умолчанию не тёмная: ${initialTheme}`);
  await B.page.click('#themeBtn');
  await waitUntil(
    () => B.page.evaluate(() => document.documentElement.dataset.theme === 'light'),
    { desc: 'тема стала light' },
  );
  await B.page.click('#soundBtn');
  await waitUntil(
    () => B.page.evaluate(() => document.getElementById('soundBtn').getAttribute('aria-pressed') === 'false'),
    { desc: 'звук выключился' },
  );
  await B.page.click('#soundBtn');
  await waitUntil(
    () => B.page.evaluate(() => document.getElementById('soundBtn').getAttribute('aria-pressed') === 'true'),
    { desc: 'звук включился' },
  );

  await B.page.reload({ waitUntil: 'load' });
  await B.page.locator('#statusBtn[data-status="online"]').waitFor({ state: 'attached', timeout: 25000 });
  await waitUntil(() => B.page.locator('#nickModal').isHidden(), { desc: 'модалка ника не показана после reload' });
  const afterReload = await B.page.evaluate(() => ({
    theme: document.documentElement.dataset.theme,
    nick: document.getElementById('nickBtn').textContent.trim(),
  }));
  if (afterReload.theme !== 'light') throw new Error(`Тема не сохранилась: ${afterReload.theme}`);
  if (afterReload.nick !== 'Боб') throw new Error(`Ник не сохранился: ${afterReload.nick}`);

  log('10. Скриншоты desktop и mobile, проверка отсутствия горизонтального скролла');
  await sleep(400);
  await A.page.screenshot({ path: `${artifactsPrefix}-desktop.png` });
  await B.page.setViewportSize({ width: 390, height: 844 });
  await sleep(500);
  const overflow = await B.page.evaluate(() => {
    const bar = document.querySelector('.topbar');
    return {
      doc: document.documentElement.scrollWidth - window.innerWidth,
      bar: bar.scrollWidth - bar.clientWidth,
    };
  });
  if (overflow.doc > 1 || overflow.bar > 1) {
    throw new Error(`Горизонтальный оверфлоу на mobile: ${JSON.stringify(overflow)}`);
  }
  await B.page.screenshot({ path: `${artifactsPrefix}-mobile.png` });

  log('11. B закрывает вкладку — A видит выход (онлайн), без системной строки в ленте');
  const sysCountBefore = await A.page.locator('.sys').filter({ hasText: 'покидает чат' }).count();
  await B.ctx.close();
  await waitUntil(async () => (await onlineCount(A.page)) === baseCount, {
    desc: `онлайн=${baseCount} у A после выхода B`, timeout: 17000, interval: 250,
  });
  const sysCountAfter = await A.page.locator('.sys').filter({ hasText: 'покидает чат' }).count();
  if (sysCountAfter !== sysCountBefore) throw new Error('в ленте появилась системная строка «покидает чат»');
  await A.page.click('#onlineBtn');
  await A.page.locator('#onlinePanel').waitFor({ state: 'visible' });
  const finalList = (await A.page.textContent('#onlineList')) || '';
  if (/Боб/.test(finalList)) throw new Error(`Боб остался в списке онлайн: ${finalList}`);
  if (!/Аня \(вы\)/.test(finalList)) throw new Error(`Свой ник не в списке онлайн: ${finalList}`);

  await A.ctx.close();

  if (externalRequests.length > 0) {
    throw new Error(`Внешние HTTP-запросы (CDN не нужен): ${externalRequests.join(', ')}`);
  }
  if (pageErrors.length > 0) {
    throw new Error(`Ошибки на страницах:\n${pageErrors.join('\n')}`);
  }
}

async function main() {
  const started = Date.now();
  const log = (msg) => console.log(`[e2e ${((Date.now() - started) / 1000).toFixed(1)}s] ${msg}`);

  let baseUrl;
  let server = null;
  if (process.env.E2E_URL) {
    const u = process.env.E2E_URL;
    baseUrl = u.endsWith('/') ? u : `${u}/`;
    log(`режим: задеплоенный сайт ${baseUrl}`);
  } else {
    const s = await startStaticServer();
    server = s.server;
    baseUrl = s.url;
    log(`режим: локальный сервер ${baseUrl}`);
  }

  fs.mkdirSync(ARTIFACTS, { recursive: true });
  const prefix = path.join(ARTIFACTS, process.env.E2E_URL ? 'live' : 'local');

  // Если у хоста есть AAAA, а IPv6 на машине не работает, Chromium виснет на IPv6-адресе.
  // Для живого режима резолвим хост в IPv4 и подсказываем адрес браузеру.
  const launchArgs = ['--no-sandbox'];
  if (process.env.E2E_URL) {
    try {
      const host = new URL(baseUrl).hostname;
      const { address } = await dns.lookup(host, { family: 4 });
      launchArgs.push(`--host-resolver-rules=MAP ${host} ${address}`);
      log(`IPv4-подсказка для chromium: ${host} → ${address}`);
    } catch { /* fallback: без правила */ }
  }

  log(`chromium: ${findChromium()}`);
  const browser = await chromium.launch({
    executablePath: findChromium(),
    headless: true,
    args: launchArgs,
  });

  try {
    await runScenario(baseUrl, browser, { log, artifactsPrefix: prefix });
    console.log(`\nE2E OK ✓  (${((Date.now() - started) / 1000).toFixed(1)}s)`);
  } catch (err) {
    console.error(`\nE2E FAIL ✗\n${err && err.stack ? err.stack : err}`);
    process.exitCode = 1;
  } finally {
    await browser.close().catch(() => {});
    if (server) server.close();
  }
}

main();
