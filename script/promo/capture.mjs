// Снимки интерфейса для лендинга, листовки и видео — из демо-кабинета (/demo)
// на UI-превью, без сервера и базы. Часы подменены: понедельник, 14 декабря
// 2026, у руководителя — 12:40 (полдня сделано), у сотрудника — 08:10 (смена
// начинается), поэтому на экранах всегда есть и сделанное, и несделанное.
//
//   npm run build && node script/promo/capture.mjs
//   node script/promo/capture.mjs --webp   только webp из готовых снимков
//
// Пишет:
//   output/promo/shots/*.png — 2x, для видео и листовки (в git не идут);
//   client/public/promo/*.webp — для лендинга (светлая и тёмная тема) и
//   client/src/public/promo-shots.generated.ts с их адресами.
import { chromium } from 'playwright';
import fs from 'node:fs/promises';
import path from 'node:path';
import { LANDING_SHOTS, launchChromium, root, shotFile, startPreview, writeShotsModule } from './preview.mjs';

const SHOTS = path.join(root, 'output/promo/shots');
const PUBLIC = path.join(root, 'client/public/promo');
const ADMIN_TIME = '2026-12-14T12:40:00+03:00';
const WORKER_TIME = '2026-12-14T08:10:00+03:00';
const DESKTOP = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };
// Полоса «Демо: всё понарошку» на снимках не нужна.
const HIDE_DEMO = '.demo-bar{display:none!important}:root{--demo-bar-h:0px!important}';
// Всплывашки («Фотография загружена») закрывают шапку — для части кадров прячем.
const HIDE_TOASTS = '[role="region"][aria-label^="Notifications"]{display:none!important}';
// Премия за задачу — по желанию компании, а не часть каждой задачи: на снимках
// компания без премий (см. noBonus). Баланс в шапке сотрудника кабинет
// показывает всегда, даже 0 ₽, — его прячем.
const HIDE_BONUS = '[data-testid="bonus-badge"]{display:none!important}';

/**
 * Демо отвечает из памяти вкладки (demo-api.ts), поэтому премии обнуляем в
 * разобранных ответах: премия задачи, баланс сотрудника и премия компании по
 * умолчанию — 0. Дальше кабинет сам рисует всё как у компании без премий:
 * без «+100 ₽» у задач, без строки премии в форме и её счётчика.
 */
function noBonus() {
  const json = Response.prototype.json;
  const zero = (v) => {
    if (Array.isArray(v)) v.forEach(zero);
    else if (v && typeof v === 'object') {
      for (const [k, x] of Object.entries(v)) {
        const money = (k === 'price' && 'title' in v) || k === 'bonusBalance' || k === 'taskBonus';
        if (money && typeof x === 'number') v[k] = 0;
        else zero(x);
      }
    }
    return v;
  };
  Response.prototype.json = async function () {
    return zero(await json.call(this));
  };
}

/** «Фото» витрины — та же рисованная сцена, что у демо-эталона (demo-data.ts). */
function showcaseSvg(variant) {
  const hue = 200;
  const h2 = (hue + 25 + variant * 17) % 360;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="600" viewBox="0 0 800 600">
<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="hsl(${hue} 55% 78%)"/><stop offset="1" stop-color="hsl(${h2} 50% 52%)"/></linearGradient></defs>
<rect width="800" height="600" fill="url(#g)"/>
<rect x="${120 + variant * 30}" y="190" width="420" height="260" rx="28" fill="hsl(${hue} 45% 32% / .55)"/>
<circle cx="${590 - variant * 20}" cy="200" r="86" fill="hsl(${h2} 70% 88% / .7)"/>
<rect x="0" y="520" width="800" height="80" fill="rgb(0 0 0 / .35)"/>
<text x="32" y="570" font-family="system-ui, sans-serif" font-size="34" font-weight="600" fill="#fff">витрина</text>
</svg>`;
}

/**
 * Лендинг: webp из PNG-снимков (2x) — большой для ПК и малый для телефонов
 * (ширины — LANDING_SHOTS), затем модуль с адресами. Отдельно, без съёмки:
 * node script/promo/capture.mjs --webp.
 */
async function landingWebp(browser) {
  const conv = await browser.newPage();
  const toWebp = async (name, width, big) => {
    const png = await fs.readFile(path.join(SHOTS, `${name}.png`));
    const data = await conv.evaluate(async ([b64, w]) => {
      const img = new Image();
      img.src = `data:image/png;base64,${b64}`;
      await img.decode();
      const h = Math.round((img.naturalHeight * w) / img.naturalWidth);
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(img, 0, 0, w, h);
      return canvas.toDataURL('image/webp', 0.86).split(',')[1];
    }, [png.toString('base64'), width]);
    const file = path.join(PUBLIC, shotFile(name, width, big));
    await fs.writeFile(file, Buffer.from(data, 'base64'));
    console.log('  ', path.relative(root, file), `${Math.round(Buffer.byteLength(data, 'base64') / 1024)} КБ`);
  };
  for (const [name, widths] of Object.entries(LANDING_SHOTS)) {
    for (const theme of ['', '-dark']) {
      for (const w of widths) await toWebp(`${name}${theme}`, w, widths[0]);
    }
  }
  await conv.close();
  writeShotsModule();
}

async function main() {
  if (process.argv.includes('--webp')) {
    const browser = await launchChromium(chromium);
    try {
      await landingWebp(browser);
    } finally {
      await browser.close();
    }
    return;
  }
  await fs.mkdir(SHOTS, { recursive: true });
  await fs.mkdir(PUBLIC, { recursive: true });
  const preview = await startPreview();
  const browser = await launchChromium(chromium);
  const errors = [];
  try {
    const open = async ({ viewport, role, time, theme = 'light', scale = 2 }) => {
      const context = await browser.newContext({
        viewport,
        deviceScaleFactor: scale,
        serviceWorkers: 'block',
        colorScheme: theme,
        isMobile: viewport.width < 500,
        hasTouch: viewport.width < 500,
        reducedMotion: 'reduce',
      });
      await context.clock.setFixedTime(new Date(time));
      await context.addInitScript(([r, t]) => {
        localStorage.setItem('tf_onboarded_v1', 'true');
        localStorage.setItem('theme-preference', t);
        sessionStorage.setItem('tf_demo_role', r);
      }, [role, theme]);
      await context.addInitScript(noBonus);
      const page = await context.newPage();
      page.setDefaultTimeout(15000);
      page.on('pageerror', (e) => errors.push(`${role}/${theme}: ${e.message}`));
      await page.goto(preview.origin + '/demo');
      await page.waitForURL('**/dashboard');
      await page.addStyleTag({ content: HIDE_DEMO + HIDE_BONUS });
      await page.getByRole('heading', { name: 'Задачи', exact: true }).waitFor().catch(() => {});
      return { context, page };
    };
    const go = async (page, url) => {
      await page.goto(preview.origin + url);
      await page.addStyleTag({ content: HIDE_DEMO + HIDE_BONUS });
    };
    // Шрифты и картинки догружены, анимации отыграли.
    const settle = async (page, ms = 700) => {
      await page.evaluate(() => document.fonts.ready);
      await page.waitForTimeout(ms);
    };
    // Рамки элементов (CSS px окна) — по ним видео ставит подсветку и «касание».
    // Подсветка вырезает элемент целиком, поэтому отмечаем поле, строку или
    // карточку, а не текст внутри: иначе вырез режет строку пополам.
    const boxes = {};
    const shot = async (page, name, marks = {}) => {
      await settle(page);
      const file = path.join(SHOTS, `${name}.png`);
      await page.screenshot({ path: file });
      const found = {};
      for (const [key, locator] of Object.entries(marks)) {
        const box = await locator.boundingBox().catch(() => null);
        if (!box) throw new Error(`${name}: не найден ${key}`);
        found[key] = Object.fromEntries(Object.entries(box).map(([k, v]) => [k, Math.round(v)]));
      }
      boxes[name] = { viewport: page.viewportSize(), marks: found };
      console.log('  ', path.relative(root, file));
      return file;
    };

    // ---------- Руководитель, ПК ----------
    for (const theme of ['light', 'dark']) {
      const { context, page } = await open({ viewport: DESKTOP, role: 'admin', time: ADMIN_TIME, theme });
      const sfx = theme === 'dark' ? '-dark' : '';
      await page.locator('.app-sidebar-count').waitFor();
      await shot(page, `admin-tasks${sfx}`, {
        review: page.getByText('На проверке: 1'),
        date: page.getByText('Понедельник, 14 декабря'),
        done: page.getByText('Сделано', { exact: true }).first(),
        first: page.getByText('Анна Петрова').first(),
        last: page.getByText('Ольга Смирнова').first(),
        summary: page.locator('.shift-summary').first(),
        rowFirst: page.locator('.worker-section-header').filter({ hasText: 'Анна Петрова' }).first(),
        rowLast: page.locator('.worker-section-header').filter({ hasText: 'Ольга Смирнова' }).first(),
      });
      await go(page, '/admin/verification');
      const accept = page.getByRole('button', { name: /Принять/ }).first();
      await accept.waitFor();
      const photos = page.locator('.verify-shot-frame');
      await shot(page, `admin-verify${sfx}`, {
        title: page.getByText('Проверить сроки годности в холодильнике').first(),
        etalon: photos.nth(0),
        fact: photos.nth(1),
        accept,
        reject: page.getByRole('button', { name: /Вернуть/ }).first(),
      });
      if (theme === 'light') {
        await accept.click();
        await page.getByText('Всё проверено').waitFor();
        await shot(page, 'admin-verify-done', { done: page.getByText('Всё проверено') });
        await go(page, '/reports');
        await page.getByText('Журнал дня').first().waitFor();
        await shot(page, 'admin-reports', {
          tabs: page.getByText('Журнал дня').first(),
          first: page.getByText('Анна Петрова').filter({ visible: true }).first(),
          thumb: page.locator('img').filter({ visible: true }).first(),
          second: page.getByText('Денис Орлов').filter({ visible: true }).first(),
        });
        await go(page, '/tasks/new');
        const title = page.getByPlaceholder('Что сделать?');
        await title.waitFor();
        const form = () => ({
          title,
          photo: page.locator('.photo-slot-add').first(),
          worker: page.getByTestId('worker-picker'),
          due: page.getByTestId('due-trigger'),
          more: page.getByTestId('task-more-toggle'),
          create: page.getByRole('button', { name: 'Создать', exact: true }),
        });
        await shot(page, 'admin-new-empty', form());
        await title.fill('Протереть витрину и выложить выпечку');
        await page.getByTestId('worker-picker').click();
        await page.getByRole('checkbox', { name: /Анна Петрова/ }).click();
        await page.keyboard.press('Escape');
        await page.getByTestId('due-trigger').click();
        await page.getByTestId('due-today').click();
        await page.mouse.move(5, 5);
        await shot(page, 'admin-new-filled', form());
        await page.getByTestId('task-kind-recurring').click();
        await shot(page, 'admin-new-recurring', {
          tab: page.getByTestId('task-kind-recurring'),
          schedule: page.getByTestId('schedule-trigger'),
          question: page.getByTestId('task-question-add'),
        });
      }
      await context.close();
    }

    // ---------- Сотрудник, телефон ----------
    for (const theme of ['light', 'dark']) {
      const { context, page } = await open({ viewport: PHONE, role: 'worker', time: WORKER_TIME, theme });
      const sfx = theme === 'dark' ? '-dark' : '';
      const row = page.getByText('Выложить витрину', { exact: false }).nth(1);
      await row.waitFor();
      await shot(page, `worker-tasks${sfx}`, {
        start: page.getByTestId('worker-start'),
        first: page.locator('.task-card').filter({ hasText: 'Выложить витрину' }).first(),
        second: page.locator('.task-card').filter({ hasText: 'Почистить кофемашину' }).first(),
      });
      await row.click();
      const sheet = page.getByRole('dialog');
      await sheet.getByText('Фото результата').first().waitFor();
      await shot(page, `worker-task${sfx}`, { photo: sheet.getByText('Фото результата').last(), sheet });
      if (theme === 'light') {
        // Фото «с камеры»: рисованная витрина, как эталон в демо.
        const photoPage = await context.newPage();
        await photoPage.setViewportSize({ width: 800, height: 600 });
        await photoPage.setContent(`<body style="margin:0">${showcaseSvg(1)}</body>`);
        const photo = await photoPage.screenshot({ type: 'jpeg', quality: 90 });
        await photoPage.close();
        await sheet.locator('input[type="file"]').first().setInputFiles({ name: 'vitrina.jpg', mimeType: 'image/jpeg', buffer: photo });
        await sheet.locator('img').first().waitFor();
        const hidden = await page.addStyleTag({ content: HIDE_TOASTS });
        const done = sheet.getByRole('button', { name: /^Готово/ });
        await shot(page, 'worker-task-photo', { done, thumb: sheet.locator('img').first() });
        await hidden.evaluate((el) => el.remove());
        await done.click();
        await sheet.waitFor({ state: 'hidden' });
        await page.getByRole('button', { name: 'Дальше' }).waitFor();
        await shot(page, 'worker-done-toast', { next: page.getByRole('button', { name: 'Дальше' }) });
        await page.addStyleTag({ content: HIDE_TOASTS });
        await shot(page, 'worker-done', { count: page.getByText('Сегодня · 1 задача') });
      }
      await context.close();
    }

    // ---------- Вход сотрудника: телефон и PIN ----------
    {
      const context = await browser.newContext({ viewport: PHONE, deviceScaleFactor: 2, serviceWorkers: 'block', isMobile: true, hasTouch: true, reducedMotion: 'reduce' });
      const page = await context.newPage();
      page.on('pageerror', (e) => errors.push(`login: ${e.message}`));
      await page.route('**/api/**', (route) => route.fulfill({ status: 401, json: { message: 'Не авторизован' } }));
      await page.goto(preview.origin + '/login');
      await page.locator('input').first().waitFor();
      await shot(page, 'worker-login');
      await context.close();
    }
    await fs.writeFile(path.join(SHOTS, 'boxes.json'), JSON.stringify(boxes, null, 2));

    await landingWebp(browser);
  } finally {
    await browser.close();
    preview.stop();
  }
  if (errors.length) {
    console.error('Ошибки на странице:\n' + errors.join('\n'));
    process.exitCode = 1;
  }
}

await main();
