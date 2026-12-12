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
| Снимки интерфейса | `script/promo/capture.mjs` | `client/public/promo/{admin,worker}-*.webp` (+ `-dark`), `promo-shots.generated.ts` |
| Озвучка | `script/promo/narration.json` (текст), `voice.py` (синтез) | `output/promo/voice/` (не в git) |
| Видео | `script/promo/video.html` (сцена), `video.mjs` (кадры → ffmpeg) | `client/public/promo/tasksflow-overview.{mp4,jpg,vtt}`, `promo-video.generated.ts` |
| Листовка | `script/promo/leaflet.ts` | `client/public/promo/tasksflow-leaflet.pdf`, `leaflet-{1,2}.webp`, `promo-leaflet.generated.ts` |

Модули `client/src/public/promo-*.generated.ts` руками не правят: в них
адреса файлов с `?v=<хэш>`. Статика отдаётся с `max-age` на год, и без
нового `?v=` браузер показал бы старый ролик. Тест
`tests/promo-overview.test.ts` сверяет хэши с файлами, так что забытая
перегенерация модуля роняет `npm test`.

Видео ещё попадает в JSON-LD главной (`VideoObject`, `promoVideoLd` в
`seo.ts`), а ссылки на видео и листовку — в `/llms.txt`.

## Как пересобрать

Нужна сборка: Chromium снимает UI-превью без базы, как `npm run smoke`.

```bash
npm run build
```

```bash
npm run promo:shots      # снимки демо-кабинета: output/promo/shots + webp для лендинга
```

```bash
npm run promo:leaflet    # PDF A4 на 2 страницы; падает, если что-то не влезло
```

```bash
npm run promo:video      # ~10 минут: 93 с × 30 кадров, затем ffmpeg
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
Модель весит ~750 МБ и в репозиторий не кладётся. Установка — в шапке
`script/promo/voice.py`.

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
- Поменялся текст озвучки → `voice.py`, затем `promo:video`.

Smoke блока — `script/smoke-overview.js` (`SMOKE_ONLY=overview npm run smoke`).
