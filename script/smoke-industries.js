// Отрасли: с главной по карточке на страницу отрасли, «Начать бесплатно»
// ведёт к форме внизу и ставит фокус в поле, вопрос раскрывается, «Статьи по
// теме» и «Другие отрасли» без текущей; раздел /otrasli со всеми карточками,
// пункт «Отрасли» в меню, неизвестная отрасль — 404. ПК светлая, 390 и 360
// тёмная без горизонтального вылета. API подменён: гость без сессии.
// Артефакты: output/playwright/industries-*.png.
async (page) => {
  const base = new URL(page.url()).origin;
  const failures = [];
  const check = (ok, message) => { if (!ok) failures.push(message); };
  const context = await page.context().browser().newContext({ serviceWorkers: 'block' });
  try {
    const open = async (path, { width, height, theme }) => {
      const tab = await context.newPage();
      const errors = [];
      tab.on('pageerror', (e) => errors.push(e.message));
      await tab.route('**/api/**', (route) => {
        const p = new URL(route.request().url()).pathname;
        if (p === '/api/auth/me') return route.fulfill({ status: 401, json: { message: 'Не авторизован' } });
        return route.fulfill({ json: [] });
      });
      await tab.addInitScript((t) => localStorage.setItem('theme-preference', t), theme);
      await tab.setViewportSize({ width, height });
      const res = await tab.goto(base + path, { waitUntil: 'domcontentloaded' });
      return { tab, errors, status: res ? res.status() : 0 };
    };
    const noOverflow = (tab) => tab.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1);

    // ---------- ПК: главная → карточка → страница отрасли ----------
    {
      const { tab, errors } = await open('/', { width: 1280, height: 900, theme: 'light' });
      const cards = tab.locator('#industries .ind-card');
      await cards.first().waitFor();
      check((await cards.count()) === 4, `cards on landing: ${await cards.count()}`);
      check((await tab.locator('nav[aria-label="Разделы"] a', { hasText: 'Отрасли' }).getAttribute('href')) === '/otrasli', 'menu has no «Отрасли»');
      await tab.locator('#industries .ind-card', { hasText: 'Склады' }).click();
      await tab.waitForURL('**/otrasli/sklady');
      await tab.locator('h1').waitFor();
      check((await tab.locator('h1').innerText()).includes('на складе'), `h1: ${await tab.locator('h1').innerText()}`);
      check((await tab.locator('.ind-task').count()) === 5, 'not 5 typical tasks');
      check((await tab.locator('.post-card').count()) === 3, 'related articles missing');
      const others = await tab.locator('.ind-cards .ind-card').evaluateAll((a) => a.map((x) => x.getAttribute('href')));
      check(others.length === 3 && !others.includes('/otrasli/sklady'), `other industries: ${others.join(', ')}`);
      // «Начать бесплатно» — к форме внизу, фокус в поле.
      await tab.locator('.ind-actions .ind-btn.is-primary').click();
      await tab.waitForFunction(() => document.activeElement?.closest('#start'), null, { timeout: 5000 }).catch(() => {});
      check(await tab.evaluate(() => !!document.activeElement?.closest('#start')), 'start button did not focus the form');
      // Вопрос раскрывается.
      const faq = tab.locator('.faq-item').first();
      await faq.locator('summary').click();
      check(await faq.evaluate((d) => d.open), 'faq did not open');
      check(await noOverflow(tab), '1280: horizontal scroll');
      await tab.evaluate(() => document.querySelectorAll('[data-reveal]').forEach((e) => e.classList.add('in')));
      await tab.evaluate(() => scrollTo(0, 0));
      await tab.screenshot({ path: 'output/playwright/industries-sklady-1280.png' });
      check(errors.length === 0, `1280 errors: ${errors.join('; ')}`);
      await tab.close();
    }

    // ---------- Раздел /otrasli и неизвестная отрасль ----------
    {
      const { tab, errors } = await open('/otrasli', { width: 390, height: 844, theme: 'light' });
      await tab.locator('h1').waitFor();
      check((await tab.locator('.ind-card').count()) === 4, 'index: not 4 cards');
      check(await noOverflow(tab), '/otrasli 390: horizontal scroll');
      await tab.screenshot({ path: 'output/playwright/industries-index-390.png' });
      check(errors.length === 0, `index errors: ${errors.join('; ')}`);
      await tab.close();
      const missing = await open('/otrasli/kosmodrom', { width: 390, height: 844, theme: 'light' });
      check(missing.status === 404, `unknown industry status ${missing.status}`);
      await missing.tab.close();
    }

    // ---------- Телефон, тёмная тема ----------
    for (const [width, height] of [[390, 844], [360, 780]]) {
      const { tab, errors } = await open('/otrasli/upravlyayushchie-kompanii', { width, height, theme: 'dark' });
      await tab.locator('h1').waitFor();
      check(await tab.evaluate(() => document.documentElement.classList.contains('dark')), `${width}: not dark`);
      check(await noOverflow(tab), `${width} dark: horizontal scroll`);
      // Кнопки первого экрана — во всю ширину и не меньше 44 px по высоте.
      const btn = await tab.locator('.ind-actions .ind-btn').first().boundingBox();
      check(btn && btn.height >= 44 && btn.width > width * 0.8, `${width}: start button ${JSON.stringify(btn)}`);
      await tab.screenshot({ path: `output/playwright/industries-uk-${width}-dark.png` });
      check(errors.length === 0, `${width} errors: ${errors.join('; ')}`);
      await tab.close();
    }
  } finally {
    await context.close().catch(() => {});
  }
  if (failures.length) throw new Error(failures.join('\n'));
  return { checks: 'landing cards + menu link, card → page, 5 tasks, 3 related posts, other industries without current, start → form focus, faq opens, /otrasli 4 cards, unknown → 404, 390/360 dark fit', failures };
}
