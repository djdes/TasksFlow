# Обзор на лендинге: видео, листовка, экраны

Блок «Обзор» на главной (`#overview`, ссылка «Обзор» в шапке) отвечает: что
такое TasksFlow, зачем и для кого. В нём видео-обзор с озвучкой, листовка
PDF на 2 страницы с базовыми ценами и экраны руководителя и сотрудника.
Всё это собирается скриптами из `script/promo/` из настоящего интерфейса
демо-кабинета (`/demo`). Поменялся интерфейс, тексты или цены —
пересоберите, руками картинки не рисуются.

## Что где

| Что | Код | Файлы |
| --- | --- | --- |
| Блок на лендинге | `client/src/public/landing/Overview.tsx`, `PromoVideo.tsx`, стили `.ov-*` в `public.css` | — |
| Тексты «что / зачем / для кого / роли» | `client/src/public/landing/overview-content.ts` — один текст для лендинга и листовки | — |
| Снимки интерфейса | `script/promo/capture.mjs` | `client/public/promo/{admin,worker}-*.webp` (+ `-dark`, + малые `-960` / `-480` для телефонов), `promo-shots.generated.ts` |
| Озвучка | `script/promo/narration.json` (текст), `voice.sh` (установка) и `voice.py` (синтез) | `output/promo/voice/` (не в git) |
| Видео | `script/promo/video.html` (сцена), `video.mjs` (кадры → ffmpeg) | `client/public/promo/tasksflow-overview.{mp4,jpg,webp,vtt}`, `tasksflow-overview-720.mp4`, `promo-video.generated.ts` |
| Листовка | `script/promo/leaflet.ts` | `client/public/promo/tasksflow-leaflet.pdf`, `leaflet-{1,2}.webp` (168 px), `promo-leaflet.generated.ts` |
| Цели Метрики | `client/src/public/landing/promo-goals.ts`, `trackGoal` в `analytics.ts` | — |

Модули `client/src/public/promo-*.generated.ts` руками не правят: в них
адреса файлов с `?v=<хэш>`. Статика отдаётся с `max-age` на год, и без
нового `?v=` браузер показал бы старый ролик. Тест
`tests/promo-overview.test.ts` сверяет хэши с файлами, так что забытая
перегенерация модуля роняет `npm test`.

Видео ещё попадает в JSON-LD главной (`VideoObject`, `promoVideoLd` в
`seo.ts`), а ссылки на видео и листовку — в `/llms.txt`.

## Сколько весит и что грузится

Страница при открытии ролик не качает: в SSR у `<video>` нет `src`, виден
постер WebP (~60 КБ). Файл ставится по первому клику («Смотреть» или
глава), и плеер выбирает его сам (`pickVideoSrc` в `PromoVideo.tsx`):

- ПК — `tasksflow-overview.mp4`, 1080p, H.264 CRF 26 (~5 МБ);
- экран уже 768 px, «Экономия трафика» или сеть 2G/3G —
  `tasksflow-overview-720.mp4` (~3 МБ).

Снимки интерфейса отдаются через `srcset`/`sizes`: телефон берёт малый
вариант (960 / 480 px), ПК с плотным экраном — полный. Тёмный вариант
скрыт и с `loading="lazy"` не качается. Превью листовки — по ~7 КБ.

После ролика — экран «Попробуйте на своей команде» с «Начать бесплатно»,
«Открыть демо» и «Смотреть снова».

## Цели Метрики

Блок шлёт цели (`ym reachGoal` и событие GA) только после согласия на
аналитику — без него `trackGoal` ничего не делает. Чтобы цели появились в
отчётах, в Метрике заводят цели типа «JavaScript-событие» с этими
идентификаторами (`promo-goals.ts`):

| Цель | Когда |
| --- | --- |
| `promo_video_play` | первый запуск ролика |
| `promo_video_end` | ролик досмотрен |
| `promo_video_cta` | «Начать бесплатно» на экране после ролика |
| `promo_leaflet` | открыли листовку |
| `promo_role_worker` | переключили экраны на «Сотрудник» |

## Как пересобрать

Всё сразу — сборка, снимки, озвучка, видео и листовка (~15 минут, при
первом запуске ещё скачивается модель озвучки):

```bash
npm run promo
```

По шагам. Нужна сборка: Chromium снимает UI-превью без базы, как
`npm run smoke`.

```bash
npm run build
```

```bash
npm run promo:shots      # снимки демо-кабинета: output/promo/shots + webp для лендинга
```

`node script/promo/capture.mjs --webp` только пережимает webp и модуль из
уже снятых кадров.

```bash
npm run promo:voice      # озвучка; первый запуск ставит Vosk TTS и модель
```

```bash
npm run promo:leaflet    # PDF A4 на 2 страницы; падает, если что-то не влезло
```

```bash
npm run promo:video      # ~10 минут: 93 с × 30 кадров, сразу в 1080p и 720p
```

`node script/promo/video.mjs --stills 12,50` снимает только отдельные кадры
в `output/promo/stills`: так быстро проверяют сцену. `--poster` пересобирает
постер и модуль без ролика.

Сначала нужны снимки и озвучка. Видео и листовка берут кадры из
`output/promo/shots`, этой папки в git нет.

### Озвучка

Синтезатор — Vosk TTS (лицензия Apache 2.0, коммерческое использование
разрешено), модель `vosk-model-tts-ru-0.9-multi`, голос 2. Silero и голос
Piper `ruslan` — под некоммерческими лицензиями (CC BY-NC), их не берём.
Модель весит ~750 МБ и в репозиторий не кладётся: `npm run promo:voice`
(`script/promo/voice.sh`) сам ставит venv и модель в
`~/.cache/tasksflow-promo` (или `$TASKSFLOW_PROMO_CACHE`; своя папка
модели — `$VOSK_TTS_MODEL`).

Текст озвучки и субтитров лежит в `narration.json`. `text` — то, что видно в
субтитрах. `say` — то, что произносится: ударения ставятся знаком `+`
(«Т+аскс фл+оу»). Если ударение или слово звучит плохо, правят `say`.
Сцены и длительность считаются по реальной длине фраз: поменяли текст —
пересоберите озвучку, потом видео.

## Когда пересобирать

- Поменялся вид кабинета, задач или формы → `promo:shots`, затем
  `promo:leaflet` и `promo:video`.
- Поменялись тарифы в `shared/plans.ts` или цена по умолчанию
  (`DEFAULT_PRICES`) → `promo:leaflet`. В листовке указан месяц цен; цены
  акций и цены из базы в неё не попадают, только базовые.
- Поменялся текст в `overview-content.ts` → `promo:leaflet` (лендинг
  обновится сам).
- Поменялся текст озвучки → `promo:voice`, затем `promo:video`.

Smoke блока — `script/smoke-overview.js` (`SMOKE_ONLY=overview npm run smoke`).
