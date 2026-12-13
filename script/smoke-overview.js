// Блок «Обзор» на лендинге: видео (ничего не качает до клика, постер WebP,
// ПК играет 1080p, телефон — 720p, главы перематывают, в конце — экран
// «Начать бесплатно» и «Смотреть снова»), листовка PDF, вкладки
// «Руководитель / Сотрудник» (мышь и стрелки), снимки под тему сайта — второй
// не качается, телефон берёт малый вариант из srcset; ПК светлая и 390px
// тёмная без горизонтального вылета. API подменён: гость без сессии.
// Артефакты: output/playwright/overview-*.png.
async (page) => {
  const base = new URL(page.url()).origin;
  const failures = [];
  const check = (ok, message) => { if (!ok) failures.push(message); };
  // Событие play от клика по постеру — до того, как слать ended: onPlay снимает
  // «закончилось», и запоздалый play на медленном раннере погасил бы экран.
  const armPlayed = (tab) => tab.evaluate(() => {
    window.__ovPlayed = false;
    document.querySelector('.ov-video-el').addEventListener('play', () => { window.__ovPlayed = true; });
  });
  const waitPlayed = (tab) => tab.waitForFunction(() => window.__ovPlayed, null, { timeout: 15000 });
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
      check(!promo.some((p) => /-dark(-\d+)?\.webp$/.test(p)), `dark shots loaded in light theme: ${promo.filter((p) => p.includes('-dark')).join(', ')}`);
      await tab.locator('#ov-tab-admin').click();

      // Листовка: PDF на 2 страницы, ссылка с ?v=.
      const href = await tab.locator('.ov-leaflet').getAttribute('href');
      check(/^\/promo\/tasksflow-leaflet\.pdf\?v=/.test(href || ''), `leaflet href: ${href}`);
      const pdf = await tab.request.get(base + href);
      check(pdf.ok() && /application\/pdf/.test(pdf.headers()['content-type'] || ''), `leaflet is not a PDF: ${pdf.status()}`);
      const pdfText = (await pdf.body()).toString('latin1');
      check((pdfText.match(/\/Type\s*\/Page[^s]/g) || []).length === 2, 'leaflet is not 2 pages');
      const thumbs = await tab.locator('.ov-leaflet-pages img').evaluateAll((imgs) => imgs.map((i) => i.naturalWidth));
      check(thumbs.length === 2 && thumbs.every((w) => w > 0 && w <= 200), `leaflet thumbs are not small: ${thumbs}`);

      // Видео: постер-кнопка, затем плеер; глава «Проверка» перематывает.
      const poster = tab.locator('.ov-poster');
      await poster.scrollIntoViewIfNeeded();
      await tab.waitForFunction(() => { const i = document.querySelector('.ov-poster img'); return i && i.complete && i.naturalWidth > 0; });
      check(/\/promo\/tasksflow-overview\.webp\?v=/.test(await tab.locator('.ov-poster img').getAttribute('src') || ''), 'poster is not the WebP');
      check(await tab.locator('.ov-video-el').getAttribute('src') === null, 'video has src before play');
      await tab.screenshot({ path: 'output/playwright/overview-desktop.png' });
      const canPlay = await tab.evaluate(() => document.createElement('video').canPlayType('video/mp4; codecs="avc1.640028, mp4a.40.2"') !== '');
      await armPlayed(tab);
      await poster.click();
      await waitPlayed(tab);
      check(await poster.count() === 0, 'poster stays after click');
      check(await tab.locator('.ov-video-el').getAttribute('controls') !== null, 'video controls not shown after start');
      if (canPlay) {
        await tab.waitForFunction(() => { const v = document.querySelector('.ov-video-el'); return v && !v.paused && v.currentTime > 0.3; }, null, { timeout: 20000 });
        check(!(await tab.evaluate(() => document.querySelector('.ov-video-el').muted)), 'video started muted');
        // Начало главы — из её подписи «м:сс» (clock округляет вниз), а не
        // числом в коде: после пересборки ролика главы сдвигаются.
        const chapter = tab.locator('.ov-chapter', { hasText: 'Проверка' });
        const [mm, ss] = (await chapter.locator('.ov-chapter-time').textContent()).split(':').map(Number);
        const at = mm * 60 + ss;
        check(at > 5, `chapter «Проверка» starts at ${at}s`);
        await chapter.click();
        await tab.waitForFunction((from) => document.querySelector('.ov-video-el').currentTime >= from, at);
        const state = await tab.evaluate(() => ({ t: document.querySelector('.ov-video-el').currentTime, cur: document.querySelector('.ov-chapter[aria-current="true"]')?.textContent }));
        check(state.t < at + 3, `chapter seek landed at ${state.t}, chapter starts at ${at}`);
        check(/Проверка/.test(state.cur || ''), `current chapter: ${state.cur}`);
      }
      check(/\/promo\/tasksflow-overview\.mp4\?v=/.test(await tab.locator('.ov-video-el').getAttribute('src') || ''), 'desktop did not pick the 1080p file');
      check(!promo.some((p) => p.endsWith('-720.mp4')), 'desktop requested the 720p file');
      if (canPlay) check(promo.includes('tasksflow-overview.mp4'), 'mp4 not requested after play');

      // Конец ролика: экран с «Начать бесплатно», плеер без кнопок. Событие
      // ended шлём сами: доиграть ролик до конца Chromium на CI-раннере
      // не всегда успевает, а проверяем здесь реакцию страницы, не плеер.
      await tab.evaluate(() => {
        const v = document.querySelector('.ov-video-el');
        v.pause();
        v.dispatchEvent(new Event('ended'));
      });
      const end = tab.locator('.ov-end');
      await end.waitFor({ timeout: 10000 });
      check(await end.locator('.ov-end-primary', { hasText: 'Начать бесплатно' }).isVisible(), 'end screen has no «Начать бесплатно»');
      check(await end.locator('a[href="/demo"]').isVisible(), 'end screen has no demo link');
      check(await tab.locator('.ov-video-el').getAttribute('controls') === null, 'player controls stay over the end screen');
      await tab.locator('.ov-player').screenshot({ path: 'output/playwright/overview-end.png' });
      await end.locator('.ov-end-replay').click();
      check(await end.count() === 0, 'end screen stays after «Смотреть снова»');
      if (canPlay) {
        await tab.waitForFunction(() => { const v = document.querySelector('.ov-video-el'); return !v.paused && v.currentTime < 5; }, null, { timeout: 20000 });
      }
      await tab.evaluate(() => document.querySelector('.ov-video-el').pause());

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
      const shots = promo.filter((p) => /^(admin|worker)-.*\.webp$/.test(p));
      check(!shots.some((p) => !/-dark(-\d+)?\.webp$/.test(p)), `light shots loaded in dark theme: ${shots.join(', ')}`);
      // Телефону хватает малого варианта из srcset.
      check(shots.includes('worker-tasks-dark-480.webp') && !shots.includes('worker-tasks-dark.webp'), `phone loaded full-size shots: ${shots.join(', ')}`);
      await section.screenshot({ path: 'output/playwright/overview-390-dark.png' });

      // Телефон играет 720p.
      await tab.locator('.ov-poster').scrollIntoViewIfNeeded();
      await armPlayed(tab);
      await tab.locator('.ov-poster').click();
      await waitPlayed(tab);
      check(/\/promo\/tasksflow-overview-720\.mp4\?v=/.test(await tab.locator('.ov-video-el').getAttribute('src') || ''), 'phone did not pick the 720p file');
      await tab.evaluate(() => document.querySelector('.ov-video-el').pause());
      // Экран после ролика влезает в плеер телефона.
      await tab.evaluate(() => document.querySelector('.ov-video-el').dispatchEvent(new Event('ended')));
      await tab.locator('.ov-end').waitFor();
      const fit = await tab.evaluate(() => {
        const box = document.querySelector('.ov-player').getBoundingClientRect();
        return [...document.querySelectorAll('.ov-end :is(p, a, button)')].filter((e) => e.offsetParent).every((e) => {
          const r = e.getBoundingClientRect();
          return r.top >= box.top && r.bottom <= box.bottom && r.left >= box.left && r.right <= box.right;
        });
      });
      check(fit, 'end screen does not fit the 390px player');
      await tab.locator('.ov-player').screenshot({ path: 'output/playwright/overview-end-390-dark.png' });
      check(errors.length === 0, `390 errors: ${errors.join('; ')}`);
      await tab.close();
    }
  } finally {
    await context.close().catch(() => {});
  }
  if (failures.length) throw new Error(failures.join('\n'));
  return { checks: 'nav link, no mp4 before play, webp poster, 1080p on desktop / 720p on phone, play + chapter seek, end screen + replay, role tabs (click, arrows, focus), theme shots without the other theme, small srcset shots on phone, leaflet PDF 2 pages + small thumbs, VideoObject, 390 dark fits', failures };
}
