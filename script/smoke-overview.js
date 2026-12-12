// Блок «Обзор» на лендинге: видео (ничего не качает до клика, играет, главы
// перематывают), листовка PDF, вкладки «Руководитель / Сотрудник» (мышь и
// стрелки), снимки под тему сайта — второй не качается; ПК светлая и 390px
// тёмная без горизонтального вылета. API подменён: гость без сессии.
// Артефакты: output/playwright/overview-*.png.
async (page) => {
  const base = new URL(page.url()).origin;
  const failures = [];
  const check = (ok, message) => { if (!ok) failures.push(message); };
  const context = await page.context().browser().newContext({ serviceWorkers: 'block' });
  try {
    const run = async ({ width, height, theme }) => {
      const tab = await context.newPage();
      const errors = [];
      const promo = [];
      tab.on('pageerror', (e) => errors.push(e.message));
      tab.on('request', (r) => { if (r.url().includes('/promo/')) promo.push(new URL(r.url()).pathname.replace('/promo/', '')); });
      await tab.route('**/api/**', (route) => {
        const path = new URL(route.request().url()).pathname;
        if (path === '/api/auth/me') return route.fulfill({ status: 401, json: { message: 'Не авторизован' } });
        return route.fulfill({ json: [] });
      });
      await tab.addInitScript((t) => localStorage.setItem('theme-preference', t), theme);
      await tab.setViewportSize({ width, height });
      await tab.goto(base + '/', { waitUntil: 'domcontentloaded' });
      const section = tab.locator('#overview');
      await section.waitFor();
      return { tab, errors, promo, section };
    };

    // ---------- ПК, светлая тема ----------
    {
      const { tab, errors, promo, section } = await run({ width: 1280, height: 800, theme: 'light' });
      await tab.locator('header nav a', { hasText: 'Обзор' }).click();
      await tab.waitForFunction(() => location.hash === '#overview');
      await section.evaluate((s) => s.querySelectorAll('[data-reveal]').forEach((e) => e.classList.add('in')));
      check(!promo.some((p) => p.endsWith('.mp4')), 'mp4 requested before play');

      // Вкладки ролей: мышь и стрелки.
      const adminPanel = tab.locator('#ov-panel-admin');
      const workerPanel = tab.locator('#ov-panel-worker');
      await adminPanel.scrollIntoViewIfNeeded();
      check(await adminPanel.isVisible() && !(await workerPanel.isVisible()), 'admin panel is not the default');
      await tab.locator('#ov-tab-worker').click();
      check(await workerPanel.isVisible() && !(await adminPanel.isVisible()), 'worker tab did not switch');
      await tab.keyboard.press('ArrowLeft');
      check(await adminPanel.isVisible(), 'ArrowLeft did not return to admin');
      check(await tab.evaluate(() => document.activeElement?.id) === 'ov-tab-admin', 'focus did not follow the tab');
      await tab.keyboard.press('ArrowRight');
      await tab.waitForFunction(() => [...document.querySelectorAll('#ov-panel-worker img')].filter((i) => i.offsetParent).every((i) => i.complete && i.naturalWidth > 0));
      check(await workerPanel.locator('img.is-light').first().isVisible(), 'light worker shot hidden in light theme');
      check(!(await workerPanel.locator('img.is-dark').first().isVisible()), 'dark worker shot visible in light theme');
      check(!promo.some((p) => /-dark\.webp/.test(p)), `dark shots loaded in light theme: ${promo.filter((p) => p.includes('-dark')).join(', ')}`);
      await tab.locator('#ov-tab-admin').click();

      // Листовка: PDF на 2 страницы, ссылка с ?v=.
      const href = await tab.locator('.ov-leaflet').getAttribute('href');
      check(/^\/promo\/tasksflow-leaflet\.pdf\?v=/.test(href || ''), `leaflet href: ${href}`);
      const pdf = await tab.request.get(base + href);
      check(pdf.ok() && /application\/pdf/.test(pdf.headers()['content-type'] || ''), `leaflet is not a PDF: ${pdf.status()}`);
      const pdfText = (await pdf.body()).toString('latin1');
      check((pdfText.match(/\/Type\s*\/Page[^s]/g) || []).length === 2, 'leaflet is not 2 pages');

      // Видео: постер-кнопка, затем плеер; глава «Проверка» перематывает.
      const poster = tab.locator('.ov-poster');
      await poster.scrollIntoViewIfNeeded();
      await tab.waitForFunction(() => { const i = document.querySelector('.ov-poster img'); return i && i.complete && i.naturalWidth > 0; });
      await tab.screenshot({ path: 'output/playwright/overview-desktop.png' });
      const canPlay = await tab.evaluate(() => document.createElement('video').canPlayType('video/mp4; codecs="avc1.640028, mp4a.40.2"') !== '');
      await poster.click();
      check(await poster.count() === 0, 'poster stays after click');
      check(await tab.locator('.ov-video-el').getAttribute('controls') !== null, 'video controls not shown after start');
      if (canPlay) {
        await tab.waitForFunction(() => { const v = document.querySelector('.ov-video-el'); return v && !v.paused && v.currentTime > 0.3; }, null, { timeout: 20000 });
        check(!(await tab.evaluate(() => document.querySelector('.ov-video-el').muted)), 'video started muted');
        await tab.locator('.ov-chapter', { hasText: 'Проверка' }).click();
        await tab.waitForFunction(() => document.querySelector('.ov-video-el').currentTime > 49);
        const state = await tab.evaluate(() => ({ t: document.querySelector('.ov-video-el').currentTime, cur: document.querySelector('.ov-chapter[aria-current="true"]')?.textContent }));
        check(state.t < 53, `chapter seek landed at ${state.t}`);
        check(/Проверка/.test(state.cur || ''), `current chapter: ${state.cur}`);
        await tab.evaluate(() => document.querySelector('.ov-video-el').pause());
      }
      check(promo.some((p) => p.endsWith('.mp4')), 'mp4 not requested after play');

      // Видео в JSON-LD главной.
      const ld = await tab.evaluate(() => [...document.querySelectorAll('script[type="application/ld+json"]')].map((s) => JSON.parse(s.textContent)));
      const video = ld.find((x) => x['@type'] === 'VideoObject');
      check(video && /^PT\d+M\d+S$/.test(video.duration) && /\.mp4\?v=/.test(video.contentUrl) && video.uploadDate, 'VideoObject JSON-LD missing or broken');
      check(errors.length === 0, `desktop errors: ${errors.join('; ')}`);
      await tab.close();
    }

    // ---------- 390px, тёмная тема ----------
    {
      const { tab, errors, promo, section } = await run({ width: 390, height: 844, theme: 'dark' });
      await section.evaluate((s) => s.querySelectorAll('[data-reveal]').forEach((e) => e.classList.add('in')));
      await section.scrollIntoViewIfNeeded();
      const widths = await tab.evaluate(() => ['.ov-player', '.ov-leaflet', '.ov-card', '.ov-ui', '.ov-panel-stage'].map((s) => {
        const r = document.querySelector(s).getBoundingClientRect();
        return [s, Math.round(r.left), Math.round(r.right)];
      }));
      for (const [s, left, right] of widths) check(left >= 0 && right <= 390, `${s} sticks out at 390px: ${left}..${right}`);
      const chapters = await tab.evaluate(() => { const ol = document.querySelector('.ov-chapters'); return { scroll: ol.scrollWidth > ol.clientWidth, right: Math.round(ol.getBoundingClientRect().right) }; });
      check(chapters.scroll && chapters.right <= 390, `chapters are not a scroll strip at 390px: ${JSON.stringify(chapters)}`);
      await tab.locator('#ov-tab-worker').click();
      await tab.locator('#ov-panel-worker').scrollIntoViewIfNeeded();
      await tab.waitForFunction(() => [...document.querySelectorAll('#ov-panel-worker img')].filter((i) => i.offsetParent).every((i) => i.complete && i.naturalWidth > 0));
      check(await tab.locator('#ov-panel-worker img.is-dark').first().isVisible(), 'dark worker shot hidden in dark theme');
      check(!promo.some((p) => /^(admin|worker)-[a-z-]+(?<!-dark)\.webp$/.test(p)), `light shots loaded in dark theme: ${promo.join(', ')}`);
      await section.screenshot({ path: 'output/playwright/overview-390-dark.png' });
      check(errors.length === 0, `390 errors: ${errors.join('; ')}`);
      await tab.close();
    }
  } finally {
    await context.close().catch(() => {});
  }
  if (failures.length) throw new Error(failures.join('\n'));
  return { checks: 'nav link, no mp4 before play, play + chapter seek, role tabs (click, arrows, focus), theme shots without the other theme, leaflet PDF 2 pages, VideoObject, 390 dark fits', failures };
}
