// «История и отчёты» и «Расписание дня» на UI-превью: журнал дня с фото,
// сводка с графиком и таблицей, клавиатура на графике, просмотр фото,
// фильтр по человеку, CSV-ссылка, сохранение пояса и напоминаний; ссылка
// из «Итогов недели» (/reports?tab=summary&from=…&to=…) открывает сводку за неделю.
// API подменён фикстурами — история и сводка сервера здесь не участвуют.
async (page) => {
  const base = new URL(page.url()).origin;
  const browser = page.context().browser();
  const failures = [];
  const check = (ok, msg) => { if (!ok) failures.push(msg); };
  const admin = { id: 1, name: 'Ирина Смирнова', phone: '+79990000001', isAdmin: true, isRoot: false, companyId: 1, bonusBalance: 0, createdAt: 1, managedWorkerIds: null, hasPin: true };
  const people = [admin,
    { id: 10, name: 'Анна Петрова', phone: '+79990000010', isAdmin: false, companyId: 1, createdAt: 1, bonusBalance: 0 },
    { id: 11, name: 'Борис Кузнецов', phone: '+79990000011', isAdmin: false, companyId: 1, createdAt: 1, bonusBalance: 0 },
    { id: 12, name: 'Вера Соколова', phone: '+79990000012', isAdmin: false, companyId: 1, createdAt: 1, bonusBalance: 0 }];
  const TODAY = '2026-10-24';
  const item = (o) => ({ key: `${o.taskId}:${o.day ?? TODAY}`, day: TODAY, category: null, completedAt: null, time: null, photoUrls: [], checklist: null, price: 0, claimedByWorkerId: null, verificationStatus: null, ...o });
  const dayItems = (day) => day === TODAY ? [
    item({ taskId: 1, workerId: 10, title: 'Протереть витрину', status: 'done', time: '09:42', photoUrls: ['/uploads/p1.jpg', '/uploads/p2.jpg'], price: 150, category: 'Уборка' }),
    item({ taskId: 2, workerId: 10, title: 'Проверить сроки годности', status: 'submitted', time: '10:05', photoUrls: ['/uploads/p3.jpg'] }),
    item({ taskId: 3, workerId: 10, title: 'Пол в зале', status: 'pending' }),
    item({ taskId: 4, workerId: 11, title: 'Приёмка товара', status: 'done', time: '08:15', photoUrls: ['/uploads/p4.jpg', '/uploads/p5.jpg', '/uploads/p6.jpg', '/uploads/p7.jpg'] }),
    item({ taskId: 5, workerId: 11, title: 'Касса: сверка', status: 'claimed' }),
    item({ taskId: 6, workerId: 12, title: 'Санобработка инвентаря с очень длинным названием, которое не помещается в строку', status: 'pending', category: 'Санитария' }),
  ] : [
    item({ taskId: 1, day, workerId: 10, title: 'Протереть витрину', status: 'done', time: '09:12', photoUrls: ['/uploads/p1.jpg'], price: 150 }),
    item({ taskId: 3, day, workerId: 10, title: 'Пол в зале', status: 'missed', checklist: [{ id: 'a', title: 'Зал', done: true, photoUrls: ['/uploads/p8.jpg'] }, { id: 'b', title: 'Коридор', done: false, photoUrls: [] }] }),
    item({ taskId: 4, day, workerId: 11, title: 'Приёмка товара', status: 'done', time: '08:01', photoUrls: ['/uploads/p4.jpg'] }),
  ];
  const shift = (d, n) => { const t = new Date(d + 'T00:00:00Z'); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };
  const summary = (from, to) => {
    const days = [];
    for (let d = from; d <= to; d = shift(d, 1)) {
      const n = Number(d.slice(8));
      days.push({ day: d, done: 14 + (n * 7) % 9, missed: d === TODAY ? 0 : (n * 3) % 4 });
    }
    return { from, to, today: TODAY, timezone: 'Europe/Moscow', days,
      people: [
        { workerId: 10, name: 'Анна Петрова', done: 58, claimed: 2, missed: 2, pending: 1, bonus: 2400, photos: 61, rate: 58 / 60 },
        { workerId: 11, name: 'Борис Кузнецов', done: 41, claimed: 0, missed: 9, pending: 0, bonus: 600, photos: 40, rate: 41 / 50 },
        { workerId: 12, name: 'Вера Соколова', done: 19, claimed: 1, missed: 11, pending: 1, bonus: 0, photos: 12, rate: 19 / 30 },
      ],
      totals: { done: 118, claimed: 3, missed: 22, pending: 2, bonus: 3000 } };
  };
  const company = { id: 1, name: 'Кафе «Ромашка»', email: 'owner@example.com', timezone: 'Europe/Moscow', notify: { morning: '09:00', evening: null, digest: '20:30' }, wesetupConfigured: false };
  const svg = (hue) => `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="480"><rect width="640" height="480" fill="hsl(${hue} 60% 70%)"/><circle cx="320" cy="240" r="120" fill="hsl(${hue} 60% 45%)"/></svg>`;

  async function open(viewport, theme) {
    const context = await browser.newContext({ viewport, serviceWorkers: 'block', colorScheme: theme });
    const page = await context.newPage();
    page.setDefaultTimeout(10000);
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    const puts = [];
    const summaries = [];
    await page.route('**/uploads/**', (route) => route.fulfill({ contentType: 'image/svg+xml', body: svg((route.request().url().length * 37) % 360) }));
    await page.route('**/api/**', async (route) => {
      const url = new URL(route.request().url());
      const p = url.pathname;
      if (p === '/api/auth/me') return route.fulfill({ json: admin });
      if (p === '/api/users') return route.fulfill({ json: people });
      if (p === '/api/companies/me' && route.request().method() === 'PUT') { puts.push(JSON.parse(route.request().postData())); return route.fulfill({ json: company }); }
      if (p === '/api/companies/me') return route.fulfill({ json: company });
      if (p === '/api/history') { const day = url.searchParams.get('day') ?? TODAY; return route.fulfill({ json: { day, today: TODAY, timezone: 'Europe/Moscow', items: dayItems(day) } }); }
      if (p === '/api/reports/summary') summaries.push(url.search);
      if (p === '/api/reports/summary') return route.fulfill({ json: summary(url.searchParams.get('from') ?? shift(TODAY, -6), url.searchParams.get('to') ?? TODAY) });
      if (p === '/api/events') return route.fulfill({ status: 204, body: '' });
      return route.fulfill({ json: [] });
    });
    if (theme === 'dark') await page.addInitScript(() => localStorage.setItem('theme', 'dark'));
    return { context, page, errors, puts, summaries };
  }

  for (const [label, viewport, theme] of [['desktop', { width: 1280, height: 900 }, 'light'], ['mobile', { width: 390, height: 844 }, 'light'], ['mobile-dark', { width: 390, height: 844 }, 'dark'], ['w360', { width: 360, height: 740 }, 'light']]) {
    const { context, page, errors } = await open(viewport, theme);
    await page.goto(base + '/reports');
    await page.getByRole('heading', { name: 'Сегодня' }).waitFor();
    await page.getByText('Протереть витрину').first().waitFor();
    check(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${label}: day view overflows`);
    await page.screenshot({ path: `output/playwright/reports-${label}-day.png`, fullPage: true });
    await page.getByRole('button', { name: 'Предыдущий день' }).click();
    await page.getByRole('heading', { name: 'Вчера' }).waitFor();
    await page.getByText('пункты 1 из 2').waitFor();
    await page.screenshot({ path: `output/playwright/reports-${label}-yesterday.png`, fullPage: true });
    await page.getByRole('tab', { name: 'Сводка' }).click();
    await page.getByText('По дням', { exact: true }).waitFor();
    check(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${label}: summary overflows`);
    const col = page.locator('.report-column').nth(3);
    await col.hover();
    await page.locator('.report-tooltip').waitFor();
    await page.screenshot({ path: `output/playwright/reports-${label}-summary.png`, fullPage: true });
    await page.getByRole('radio', { name: '30 дней' }).click();
    await page.waitForFunction(() => document.querySelectorAll('.report-column').length === 30);
    await page.screenshot({ path: `output/playwright/reports-${label}-summary-30.png`, fullPage: true });
    check(errors.length === 0, `${label} errors: ${errors.join('; ')}`);
    await context.close();
  }

  // Просмотр фото и клавиатура на графике.
  {
    const { context, page, errors } = await open({ width: 1280, height: 900 }, 'light');
    await page.goto(base + '/reports');
    await page.getByRole('button', { name: /Фото 1 из 2: Протереть витрину/ }).click();
    await page.locator('.photo-viewer').waitFor();
    await page.screenshot({ path: `output/playwright/reports-viewer.png` });
    await page.keyboard.press('Escape');
    await page.locator('.photo-viewer').waitFor({ state: 'detached' });
    const focusBack = await page
      .waitForFunction(() => document.activeElement?.getAttribute('aria-label')?.startsWith('Фото 1 из 2'), null, { timeout: 2000 })
      .then(() => true, () => false);
    check(focusBack, `focus did not return to the thumbnail: ${await page.evaluate(() => document.activeElement?.outerHTML.slice(0, 120))}`);
    await page.getByRole('tab', { name: 'Сводка' }).click();
    await page.locator('.report-column[tabindex="0"]').focus();
    await page.keyboard.press('ArrowLeft');
    await page.locator('.report-tooltip').waitFor();
    const tip = await page.locator('.report-tooltip').innerText();
    check(/сделано/.test(tip), `tooltip on keyboard: ${tip}`);
    const csv = await page.getByRole('link', { name: /Excel/ }).getAttribute('href');
    check(/^\/api\/reports\/export\.csv\?from=2026-10-18&to=2026-10-24$/.test(csv), `csv href ${csv}`);
    // Фильтр по человеку из таблицы.
    await page.getByRole('button', { name: 'Борис Кузнецов' }).click();
    check(await page.locator('.reports-select').inputValue() === '11', 'person filter not applied');
    check(errors.length === 0, `viewer errors: ${errors.join('; ')}`);
    await context.close();
  }

  // Ссылка из «Итогов недели»: сводка за прошлую неделю, кнопка периода с
  // датами, CSV за ту же неделю; 360px без прокрутки (и неделя на стыке
  // месяцев — самая длинная подпись); будущая неделя — 7 дней.
  for (const [label, viewport, theme, from, to, chip, title] of [
    ['w360', { width: 360, height: 740 }, 'light', '2026-09-28', '2026-10-04', '28 сен – 4 окт', '28 сентября – 4 октября'],
    ['desktop', { width: 1280, height: 900 }, 'dark', '2026-10-12', '2026-10-18', '12–18 окт', '12–18 октября'],
  ]) {
    const { context, page, errors, summaries } = await open(viewport, theme);
    await page.goto(base + `/reports?tab=summary&from=${from}&to=${to}`);
    await page.getByText('По дням', { exact: true }).waitFor();
    const week = page.getByRole('radio', { name: chip });
    check(await week.getAttribute('aria-checked') === 'true', `${label}: week chip not checked`);
    check(await week.getAttribute('title') === title, `${label}: week chip title ${await week.getAttribute('title')}`);
    check(summaries.includes(`?from=${from}&to=${to}`), `${label}: summary requests ${summaries.join(' ')}`);
    check(await page.locator('.report-column').count() === 7, `${label}: week chart columns`);
    const csv = await page.getByRole('link', { name: /Excel/ }).getAttribute('href');
    check(csv === `/api/reports/export.csv?from=${from}&to=${to}`, `${label}: week csv href ${csv}`);
    const clipped = await page.locator('.reports-period').evaluateAll((els) => els.filter((e) => e.scrollWidth > e.clientWidth + 1).map((e) => e.textContent));
    check(clipped.length === 0, `${label}: period chip text clipped: ${clipped.join(', ')}`);
    // #root режет горизонтальную прокрутку — меряем, не вылезло ли что-то за экран.
    const sticking = await page.locator('.reports-panel').evaluate((panel) =>
      [panel, ...panel.querySelectorAll('.reports-period, .reports-kpi, .reports-csv')].filter((el) => el.getBoundingClientRect().right > innerWidth + 0.5).map((el) => el.className));
    check(sticking.length === 0, `${label}: sticks out of the screen: ${sticking.join(', ')}`);
    const rows = await page.locator('.reports-period').evaluateAll((els) => Array.from(new Set(els.map((e) => Math.round(e.getBoundingClientRect().top)))));
    // На телефоне неделя — второй строкой, на ПК все в одной.
    check(rows.length === (viewport.width <= 640 ? 2 : 1), `${label}: period chip rows (${rows.join(',')})`);
    await page.screenshot({ path: `output/playwright/reports-${label}-week-link.png`, fullPage: true });
    await page.getByRole('radio', { name: '7 дней' }).click();
    await page.waitForFunction(() => document.querySelector('.reports-csv')?.getAttribute('href')?.endsWith('from=2026-10-18&to=2026-10-24'));
    check(await page.getByRole('radio', { name: chip }).count() === 1, `${label}: week chip stays to come back`);
    check(errors.length === 0, `${label} week link errors: ${errors.join('; ')}`);
    await context.close();
  }
  {
    const { context, page, errors } = await open({ width: 390, height: 844 }, 'light');
    await page.goto(base + '/reports?tab=summary&from=2026-10-26&to=2026-11-01');
    await page.getByText('По дням', { exact: true }).waitFor();
    check(await page.getByRole('radio', { name: '7 дней' }).getAttribute('aria-checked') === 'true', 'future week link: falls back to 7 days');
    check(await page.locator('.reports-period').count() === 3, 'future week link: no week chip');
    check(errors.length === 0, `future week link errors: ${errors.join('; ')}`);
    await context.close();
  }

  // Расписание дня в настройках.
  {
    const { context, page, errors, puts } = await open({ width: 1280, height: 1000 }, 'light');
    await page.goto(base + '/admin/settings');
    await page.getByText('Расписание дня').waitFor();
    await page.locator('.schedule-settings select').selectOption('Asia/Vladivostok');
    await page.getByRole('checkbox', { name: /Перед уходом/ }).check();
    await page.getByLabel('Время: Утренняя сводка').fill('07:45');
    // Дни напоминаний: сервер их не прислал (старый) — по умолчанию все; «Только будни».
    check(await page.locator('.schedule-day[aria-pressed="true"]').count() === 7, 'all 7 days on by default');
    await page.getByRole('button', { name: 'Только будни' }).click();
    check((await page.locator('.schedule-days-summary').textContent()).trim() === 'по будням', 'weekdays summary');
    check(await page.getByRole('button', { name: 'Каждый день' }).count() === 1, 'preset flips to «Каждый день»');
    // Ночью не беспокоить: включено, придёт утром во время сводки.
    check(await page.getByRole('checkbox', { name: /Ночью не беспокоить/ }).isChecked(), 'quiet hours on by default');
    await page.getByLabel('Не беспокоить с').fill('23:00');
    check((await page.locator('.schedule-settings').textContent()).includes('придут утром, в 07:45'), 'quiet hint follows morning time');
    await page.locator('.schedule-settings').screenshot({ path: `output/playwright/reports-schedule.png` });
    await page.getByRole('button', { name: 'Сохранить расписание' }).click();
    await page.waitForTimeout(400);
    const n = puts[0]?.notify ?? {};
    check(puts.length === 1 && puts[0].timezone === 'Asia/Vladivostok' && n.morning === '07:45' && n.evening === '16:30' && n.digest === '20:30' && JSON.stringify(n.days) === '[1,2,3,4,5]' && n.quietFrom === '23:00' && puts[0].email === undefined, `PUT ${JSON.stringify(puts)}`);
    // Ночь длиннее 14 часов — кнопка выключена, объяснение рядом.
    await page.getByLabel('Не беспокоить с').fill('12:00');
    check(await page.getByRole('alert').filter({ hasText: 'длиннее 14 часов' }).count() === 1, 'long night warning');
    check(await page.getByRole('button', { name: 'Сохранить расписание' }).isDisabled(), 'save disabled on long night');
    check(errors.length === 0, `settings errors: ${errors.join('; ')}`);
    await context.close();
  }

  // Расписание на телефоне: дни в одну строку, без горизонтальной прокрутки.
  for (const theme of ['light', 'dark']) {
    const { context, page, errors } = await open({ width: 360, height: 780 }, theme);
    await page.goto(base + '/admin/settings');
    await page.getByText('Дни напоминаний').waitFor();
    await page.getByText('Дни напоминаний').scrollIntoViewIfNeeded();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    check(overflow <= 0, `schedule 360 ${theme}: horizontal overflow ${overflow}px`);
    // Ничего не вылезает за карточку (fieldset по умолчанию шире экрана).
    const sticking = await page.locator('.schedule-settings').evaluate((panel) => {
      const right = panel.getBoundingClientRect().right - parseFloat(getComputedStyle(panel).paddingRight) + 0.5;
      return Array.from(panel.querySelectorAll('*')).filter((el) => el.getBoundingClientRect().right > right).map((el) => el.className || el.tagName).slice(0, 5);
    });
    check(sticking.length === 0, `schedule 360 ${theme}: sticks out of the card: ${sticking.join(', ')}`);
    const tops = await page.locator('.schedule-day').evaluateAll((els) => Array.from(new Set(els.map((e) => Math.round(e.getBoundingClientRect().top)))));
    check(tops.length === 1, `schedule 360 ${theme}: day chips in one row (${tops.join(',')})`);
    await page.locator('.schedule-settings').screenshot({ path: `output/playwright/reports-schedule-360-${theme}.png` });
    check(errors.length === 0, `schedule 360 ${theme} errors: ${errors.join('; ')}`);
    await context.close();
  }

  if (failures.length) throw new Error(failures.join('\n'));
  return { checks: 'day journal (today/yesterday), summary 7/30 days, chart tooltip by hover and keyboard, photo viewer focus return, person filter, CSV link, weekly report link period (360, desktop dark, future week), schedule settings PUT with weekdays and quiet hours, schedule at 360 light/dark, 360/390/desktop, dark', failures };
}
