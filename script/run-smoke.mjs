// UI smoke без playwright-cli: поднимает script/preview-ui.mjs (без БД — API
// подменяют сами сценарии) и прогоняет script/smoke-*.js в задокументированном
// порядке, каждую группу в своей браузерной сессии.
// Нужна свежая сборка: npm run build && npm run smoke.
// PORT — порт превью (по умолчанию 5301); PLAYWRIGHT_CHROMIUM_PATH — свой chromium.
// Скриншоты сценариев: output/playwright/.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const port = Number(process.env.PORT) || 5301;
const base = `http://127.0.0.1:${port}`;
const SCRIPT_TIMEOUT_MS = 4 * 60 * 1000;

// Единственный список сценариев: AGENTS.md ссылается сюда, а не перечисляет их.
// Каждая группа — своя браузерная сессия. Порядок внутри группы важен:
// workspace, details и extra идут после smoke-motion в той же сессии.
const SESSIONS = [
  // Вход под сотрудником, возврат, две вкладки, ошибки и 360–390px.
  ['script/smoke-impersonation.js'],
  // Движение кабинета, затем регрессия сводки, фильтров и карточек задач.
  ['script/smoke-motion.js', 'script/smoke-workspace.js'],
  // Details и extra: прокрутка и touch-свайп, SSR-вход, холодный старт,
  // обучение сотрудника.
  ['script/smoke-motion.js', 'script/smoke-motion-details.js', 'script/smoke-motion-extra.js'],
  // PIN: вход, блокировка, PIN от руководителя, регистрация с согласием.
  // Свои контексты и фикстуры API, отдельная сессия.
  ['script/smoke-pin.js'],
  // QR быстрого входа: сотрудник и PIN, общий планшет, руководитель,
  // А4 и этикетка 58 × 40 мм (размеры и одна страница в PDF).
  ['script/smoke-quick-login.js'],
  // Журнал дня, сводка с графиком, CSV; расписание дня — дни напоминаний,
  // «Ночью не беспокоить», 360px.
  ['script/smoke-reports.js'],
  // Фото: сжатие, «только камера», очередь без сети.
  ['script/smoke-photo.js'],
  // Точки, тарифы, root «Компании» с «Людьми»: поиск, правка, роль, PIN,
  // блокировка, выход, удаление, 390px.
  ['script/smoke-company.js'],
  // Демо-кабинет без сервера: очередь проверки, «Дублировать», пункт
  // чек-листа без фото.
  ['script/smoke-demo.js'],
  // Приложение: манифест, /app, офлайн-страница, push на устройстве.
  ['script/smoke-pwa.js'],
  // Тариф и оплата: форма тарифов, Робокасса (подменена), возврат с оплаты,
  // автопродление, промокоды, счёт для юрлиц с реквизитами, ссылки на счёт и
  // УПД; root «Касса», «Цены», «Промокоды», отметка оплаты по счёту.
  ['script/smoke-billing.js'],
  // Меню слева на ПК: разделы по ролям, счётчик проверки, подсветка, sticky,
  // 1024/1023px; Ctrl+K, клавиша N, падение страницы при живом меню, шторка
  // на телефоне.
  ['script/smoke-sidebar.js'],
  // «Роли и права» (заготовка «Руководитель», проверка у «Сотрудника»),
  // сотрудник с должностью и ролью, ограничения руководителя на 390px, время
  // напоминания в задаче, «Уведомления» в аккаунте.
  ['script/smoke-roles.js'],
  // «Новая задача»: разовая по умолчанию (фото проблемы, «Устранить до»),
  // регулярная, ответственный — список с поиском; 360 тёмная, 390, ПК.
  ['script/smoke-quick-task.js'],
  // Премия за задачу: «+30 ₽» справа у карточки, прибавка у баланса после
  // выполнения, «Премия за задачу» в настройках и в новой задаче.
  ['script/smoke-bonus.js'],
  // Уведомление сотрудникам: колокольчик в шапке и пункт меню, только свои
  // люди, заготовки, итог Дошло / Не дошло; 1280, 390, тёмная 360.
  ['script/smoke-broadcast.js'],
  // Должностная инструкция: вкладки «Текст / Word / Excel», файл уходит после
  // создания сотрудника, статус в строке, окно «Инструкция», «Повторить»;
  // ПК и тёмная 390.
  ['script/smoke-job-description.js'],
  // Лендинг, блок «Обзор»: видео не качается до клика, играет и листается
  // главами; листовка PDF на 2 страницы; вкладки ролей (стрелки, фокус);
  // снимки под тему без второй темы; JSON-LD видео; 390px тёмная.
  ['script/smoke-overview.js'],
  // Отрасли: карточки на главной и пункт меню, страница отрасли (задачи,
  // статьи, другие отрасли, «Начать бесплатно» → форма), /otrasli, 404;
  // ПК, 390 и 360 тёмная.
  ['script/smoke-industries.js'],
  // Лендинг, «Коммерческое предложение» в тарифах: форма по требованию,
  // проверка полей, предпросмотр тарифа, PDF с кириллическим именем, цели
  // Метрики, ошибки 400/429/503 и сети; 390px тёмная — шторка.
  ['script/smoke-proposal.js'],
  // Защита от повторных фото: «На проверке» — подпись «Похоже на фото от …»,
  // миниатюры «Новое / Прежнее», значки на фото и в очереди, фото-пример;
  // значок на карточке и пометка в окне задачи; 390 и тёмная 360; сотрудник
  // пометок не запрашивает.
  ['script/smoke-photo-match.js'],
];

// SMOKE_ONLY=billing — только сессии, где есть такой сценарий (для отладки).
const only = process.env.SMOKE_ONLY?.trim();
const RUN = only ? SESSIONS.filter((files) => files.some((f) => f.includes(only))) : SESSIONS;

process.chdir(root);
if (!fs.existsSync('dist/server/entry-server.js') || !fs.existsSync('dist/public/index.html')) {
  console.error('Нет сборки: сначала выполните npm run build');
  process.exit(1);
}
fs.mkdirSync('output/playwright', { recursive: true });

const preview = spawn(process.execPath, ['script/preview-ui.mjs'], {
  cwd: root,
  env: { ...process.env, PORT: String(port) },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let previewLog = '';
preview.stdout.on('data', (chunk) => { previewLog += chunk; });
preview.stderr.on('data', (chunk) => { previewLog += chunk; });
const stopPreview = () => { if (preview.exitCode === null) preview.kill('SIGTERM'); };
process.on('exit', stopPreview);

async function waitForPreview() {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    if (preview.exitCode !== null) throw new Error(`Превью завершилось с кодом ${preview.exitCode}:\n${previewLog}`);
    try {
      const response = await fetch(`${base}/login`);
      if (response.ok) return;
    } catch { /* ещё не слушает */ }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(`Превью не ответило за 20 с:\n${previewLog}`);
}

function withTimeout(promise, ms, label) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label}: таймаут ${ms / 1000} с`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

let failed = 0;
let browser;
try {
  await waitForPreview();
  const executablePath = process.env.PLAYWRIGHT_CHROMIUM_PATH || undefined;
  // Облачный контейнер Claude держит Chromium своей версии Playwright в
  // /opt/pw-browsers, а проект закрепляет другую — как в visual-check/shots.mjs.
  const cloudChromium = '/opt/pw-browsers/chromium';
  browser = await chromium.launch({ executablePath }).catch((e) => {
    if (executablePath || !/Executable doesn't exist/.test(String(e.message)) || !fs.existsSync(cloudChromium)) throw e;
    return chromium.launch({ executablePath: cloudChromium });
  });
  for (const [index, scripts] of RUN.entries()) {
    console.log(`— сессия ${index + 1}: ${scripts.map((s) => path.basename(s)).join(' → ')}`);
    // Service worker перехватывал бы навигации и ассеты мимо page.route —
    // его проверяет smoke-pwa.js в своём контексте.
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, serviceWorkers: 'block' });
    const page = await context.newPage();
    await page.goto(`${base}/dashboard`);
    for (const file of scripts) {
      const started = Date.now();
      // Сценарии — выражение `async (page) => {...}`, как для playwright-cli run-code.
      const run = (0, eval)(fs.readFileSync(file, 'utf8'));
      try {
        const result = await withTimeout(run(page), SCRIPT_TIMEOUT_MS, file);
        const summary = JSON.stringify(result ?? null);
        console.log(`PASS ${file} ${Date.now() - started}ms ${summary.length > 300 ? `${summary.slice(0, 300)}…` : summary}`);
      } catch (error) {
        failed += 1;
        const message = error instanceof Error ? error.message : String(error);
        console.log(`FAIL ${file} ${Date.now() - started}ms ${message.split('\n').slice(0, 8).join(' | ')}`);
      }
    }
    await context.close();
  }
} catch (error) {
  failed += 1;
  console.error(error instanceof Error ? error.message : error);
} finally {
  await browser?.close().catch(() => {});
  stopPreview();
}

console.log(failed ? `Smoke: упало ${failed}` : 'Smoke: всё прошло');
process.exit(failed ? 1 : 0);
