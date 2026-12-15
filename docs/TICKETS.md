# Тикеты

Граф: T1 → T2 → T3 → T4. Каждый тикет самодостаточен, коммит на тикет.

## T1 — Каркас репозитория и документы (готово в этом коммите)

- [x] `docs/SPEC.md`, `docs/TICKETS.md`
- [x] `vendor/mqtt.min.js` (mqtt.js 5.18.0, браузерная сборка) + `vendor/mqtt.LICENSE`
- [x] `package.json` (`type: module`, скрипты `test`, `test:e2e`), `.gitignore`, `.nojekyll`
- Валидация: `node -e "import('./docs/SPEC.md')"` не нужен; проверяется структурой каталога.

## T2 — Ядро: чистые модули и юнит-тесты (TDD, red → green)

Публичные интерфейсы:

- `src/core.js`
  - `MAX_NICK = 24`, `MAX_TEXT = 1000`, `MAX_PAYLOAD = 8192`
  - `normalizeNick(raw) → string` (пустая строка, если невалидно)
  - `validateText(raw) → {ok:true,text} | {ok:false,reason:'empty'|'too_long'}`
  - `encodePresence(id, nick) / encodeBye(id) / encodeMessage({id, from, nick, text, ts}) → string`
  - `parsePayload(raw) → {t:'p',id,nick} | {t:'m',id,from,nick,text,ts} | {t:'b',id} | null`
  - `new PresenceTracker({selfId, ttlMs})` → `.see(id,nick,now)`, `.leave(id,now)`,
    `.sweep(now)`, `.list()`, методы возвращают `{events, changed}` /
    события `{kind:'join'|'leave'|'rename', nick, oldNick?}`
  - `new RateLimiter(cooldownMs)` → `.tryAcquire(now) → boolean`
  - `splitMentions(text, myNick) → [{type:'text'|'mention', value, self:boolean}]`
  - `formatTime(ts) → 'ЧЧ:ММ'`
  - `createStore(storage)` → `.getNick()/.setNick(n)/.getTheme()/.setTheme(t)/.getSound()/.setSound(b)`
- `src/chat.js`
  - `new ChatSession({selfId, nick, ttlMs, cooldownMs, now})`
  - `.setNick(nick) → {ok, nick?}`; `.presencePayload() → string`; `.byePayload() → string`
  - `.prepareSend(text, now) → {ok:true,id,message,payload} | {ok:false,reason}`
  - `.handlePayload(raw, now) → actions[]`:
    `{type:'message',message}`, `{type:'system',kind,nick,oldNick?}`,
    `{type:'peers',peers:[{id,nick}]}`
  - `.tick(now) → actions[]`; `.peers() → [{id,nick}]`

Тесты: `tests/core.test.js`, `tests/chat.test.js` (node:test, без браузера и сети).
Циклы: каждый блок поведения — сначала падающий тест (наблюдаем FAIL), затем минимальная
реализация (наблюдаем PASS). В конце `npm test` зелёный.

Критерии приёмки: `npm test` → 0 fail; покрыты все пункты интерфейсов и граничные случаи
(битый JSON, >8192 байт, пустой/длинный ник и текст, TTL, регистр `@упоминаний`, дедуп,
cooldown, смена ника, bye неизвестного id).

## T3 — UI и MQTT-транспорт (+ локальный E2E) — ГОТОВО

Статус: выполнено (коммит `T3: UI чата (index.html, styles.css, app.js), MQTT-транспорт и E2E-сценарий`).
`npm test` 31/31, `npm run test:e2e` OK (~6–8 с), скриншоты desktop/mobile проверены глазами.

- `index.html`: шапка (статус, онлайн-счётчик/список, ник, тема, звук), лента, системные
  строки, composer (textarea автовысота, Enter/Shift+Enter, счётчик 1000, кнопка, эмодзи),
  модалка ника, плашка «↓ Новые сообщения».
- `src/styles.css`: тёмная/светлая темы на CSS-переменных, адаптив/телефон, safe-area,
  `100dvh`, аккуратная типографика, без внешних шрифтов/CDN.
- `src/app.js`: mqtt.js из `vendor/`, фолбэк `broker.emqx.io` → `broker.hivemq.com`,
  reconnect, subscribe на connect, presence при join/смене ника/каждые 4 с, tick 1 с,
  bye на `pagehide`, звук WebAudio, тема, эмодзи, автоскролл, рендер только через DOM API.
- `tests/e2e.mjs` + `npm run test:e2e`: сценарий приёмки из SPEC §Критерии п.2 (два браузера,
  реальный брокер, локальный статик-сервер, скриншоты desktop/mobile).
- Критерии приёмки: локальный E2E зелёный; в коде UI нет `innerHTML` для пользовательских
  данных; `npm test` остаётся зелёным.
- Коммит: `T3: UI чата и MQTT-транспорт + E2E`.

## T4 — Деплой на GitHub Pages и продакшн-проверка — ГОТОВО

Статус: выполнено. Репозиторий `Erzkanzler2k/chat` (public), Pages из `main` → `/`,
сайт https://erzkanzler2k.github.io/chat/ (HTTP 200), живой E2E `E2E_URL=... npm run test:e2e` — OK.

- `README.md`: что это, как пользоваться, как локально запустить, ограничения/приватность,
  как задеплоить, как прогнать тесты.
- `gh repo create Erzkanzler2k/chat --public` + push `main`; включить Pages (branch `main`, `/`).
- Дождаться сборки Pages; `curl -I` → 200; прогнать Playwright-проверку против
  `https://erzkanzler2k.github.io/chat/` (два контекста, сообщение туда-обратно, онлайн-список).
- `verify-before-done`: `npm test`, `npm run test:e2e`, живой E2E, отсутствие секретов.
- Коммит: `T4: README, деплой на GitHub Pages, продакшн-проверка` (+ handoff в ответе).
