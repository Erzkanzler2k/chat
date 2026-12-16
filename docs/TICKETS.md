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

## T5 — История сообщений в вебе (клиент) — ГОТОВО

Статус: выполнено. `core.js`: `HISTORY_TOPIC_PREFIX`, `historyTopic(id)`, разбор `{t:'he',count}`;
`chat.js`: `historyTopic()`, `historyLoaded`, `handleHistoryPayload` (history/history-end, дедуп,
игнор после he); `app.js`: подписка на `[TOPIC, hist/<selfId>]`, рендер истории без звука с
разделителем; `styles.css`: `.history-sep`. Тесты: 35 юнит-тестов веба, E2E обновлён
(уникальный `#runId`, относительные счётчики онлайна под запущенный мост) — локально OK.

## T6 — Discord-мост (бот) — ГОТОВО (код, тесты, доки)

Статус: выполнено. `bridge/`: `src/config.js`, `src/format.js`, `src/bridge.js` (чистая логика),
`src/discord-adapter.js` (discord.js), `src/index.js` (раннер: Discord + MQTT + heartbeat),
`erz2k-chat-bridge.service`, `test/*.test.js` (20 тестов, red→green), `package.json`
(discord.js ^14.28.1, mqtt ^5.18.0). Доки: `docs/DISCORD-BOT-SETUP.md`, README, SPEC.
`npm test` — 55/55. Коммит: `T6: Discord-мост ...`.

## T7 — Живая настройка бота, systemd и прод-проверка — ГОТОВО

Статус: выполнено. Приложение «Chat Bridge» (1582363924819480578), бот `Электробус#1868`
приглашён, канал `#внешний_мир` (1582360869487120486). Токен — в `~/.config/erz2k-chat-bridge.env`
(600, в репо не попадает). `erz2k-chat-bridge.service` enabled+active (NRestarts=0).
Логи: «Discord готов: Электробус#1868 → канал #внешний_мир», «MQTT подключён», обмен в обе
стороны подтверждён (веб: Сарацин → Discord; Discord: Коммисар/Friday → веб). Живой скрипт
`/tmp/opencode/bridge-live.mjs`: web→Discord найден через REST API, новый контекст получил
историю с разделителем и автором «Тестsr». Прод-E2E с мостом — OK (12.3 с).

## T8 — Фикс истории: веб-эхо в зеркале бота — ГОТОВО

Статус: выполнено. `format.js`: `parseMirrorContent`, `toHistoryMessage`; `bridge.js`:
`selfBotId` + `buildHistoryPayloads` через `toHistoryMessage`; `index.js`: `core.selfBotId =
client.user.id`. Живой поток ботов по-прежнему игнорирует. Тесты: 59/59. Сервис перезапущен,
живая проверка истории (13 сообщений, веб-эхо на месте) и прод-E2E с мостом — OK.

## T9 — Полный объём истории + пауза публикации брокера + версии ассетов — ГОТОВО

Статус: выполнено. `bridge/src/history-fetch.js` (пагинация по 100, нормализация),
`bridge/src/index.js` (очередь истории + `pacedPublish`, пауза 120 мс по умолчанию),
`bridge/src/config.js` (HISTORY_LIMIT 1..1000 деф. 100, HISTORY_PACE_MS 50..2000 деф. 120),
`discord-adapter.js` (fetchHistory через пагинацию), веб: `?v=10` на ассетах и импортах,
история не дёргает скролл при чтении выше. Тесты: 64/64, локальный E2E OK.
Коммит: `T9: ...`.

## T10 — Визуальный апгрейд (тёмный премиум-минимализм) — ГОТОВО

Статус: выполнено. Гарнитура Golos Text self-hosted (OFL), терракотовый акцент,
тёплые нейтрали, SVG-спрайт иконок, логотип/favicon, карточка-шелл на десктопе,
группировка сообщений, системные строки-хайрлайны, анимация появления, обновлённые
модалка/панель онлайн/инпут/эмодзи/скроллбар/выделение/фокус, темы-токены, мобильные
брейкпоинты, `?v=11`. Детектор Impeccable: чисто, кроме намеренного `nested-cards`.
Тесты 64/64, локальный E2E OK. Коммит: `T10: визуальный апгрейд ...`.

## T11 — Telegram-стиль вместо терракоты — ГОТОВО

Статус: выполнено. Палитра и пузыри Telegram (синий акцент, `#0e1621/#17212b/#2b5278`
тёмная; белые входящие + `#eeffde` исходящие светлая), круглые аватары, имя+время внутри
пузыря, `?v=13`. Тесты 64/64, локальный E2E OK, детектор чист (кроме намеренного nested-cards).

## T12 — Эмодзи, стикеры, гифки — ГОТОВО (68/68, E2E OK)

## T13 — Без спама входов/выходов + устойчивое подключение — ГОТОВО

## T14 — Тестовые боты «Биба» и «Боба» (постоянно в основном чате) + E2E в отдельном топике — ГОТОВО

## T15 — История 50 сообщений по умолчанию + skipHistoryIds для ботов — ГОТОВО

## T16 — Фикс пустого пикера при длинной ленте (flex: 0 0 auto) — ГОТОВО

## T17 — Удаление ботов «Биба» и «Боба» (сервис, код, доки) — ГОТОВО

## T18 — Discord→веб: нативные стикеры, gif-embed (Tenor), картинки-вложения — ГОТОВО

## T19 — Фикс светлой темы при тёмной ОС (color-scheme) — ГОТОВО

## T19.1 — textarea: явный фон + appearance none, styles ?v=23 — ГОТОВО

## T20 — Кастомные эмодзи Discord (инлайн-рендер + вкладка «Сервер», 40 шт.) — ГОТОВО

## T20.1 — Эмодзи крупнее (26px инлайн, 52px jumbo), ?v=25 — ГОТОВО

## T21+T22 — ГИФ nekos.best + вставка ссылки; аудио/видео; голосовые (веб → бот → Discord) — ГОТОВО

## T22.1 — Голосовые: Attach Files (permissions=117760), честный тост, подсказка в логе — ГОТОВО

## T22.2 — Голосовые webm → mp3 на мосте (ffmpeg): плеер в Discord — ГОТОВО

## T23 — Расшифровка голосовых в текст (faster-whisper small, локально; веб+Discord+история) — ГОТОВО

## T24 — Фолбэк брокеров MQTT на мосте + watchdog (фикс «1 онлайн», пустая история) — ГОТОВО

## T25 — Авторестарт: systemd Restart=always+5с + health-watchdog (MQTT/Discord >60с → exit 1) — ГОТОВО
