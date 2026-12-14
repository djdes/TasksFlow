// Лендинг, «Коммерческое предложение» в блоке тарифов: форма грузится только
// по требованию; кнопка открывает окно с фокусом в первом поле; проверка полей
// до отправки (поле с ошибкой, без запроса); строка-предпросмотр тарифа и цены;
// PDF скачивается с кириллическим именем из filename*, тело запроса — числа;
// цели Метрики kp_open и kp_download; «Скачать ещё раз» без второго запроса;
// Escape закрывает и возвращает фокус на кнопку; ответы сервера 400 (поле),
// 429, 503 и обрыв сети — понятным текстом. 390px тёмная: шторка, поля 16px,
// без горизонтального вылета. API подменён: /api/public/proposal отдаёт
// заготовленный PDF, настоящий сервер и цены из базы здесь не проверяются
// (их проверяет tests/proposal.test.ts). Артефакты: output/playwright/proposal-*.png.
async (page) => {
  const base = new URL(page.url()).origin;
  const failures = [];
  const check = (ok, message) => { if (!ok) failures.push(message); };
  const { readFile } = await import('node:fs/promises');
  const PDF = Buffer.from('%PDF-1.7\n1 0 obj << /Type /Catalog >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n', 'latin1');
  const FILE = 'КП TasksFlow — Кофейня «Зерно».pdf';
  const pdfReply = (route) => route.fulfill({
    status: 200,
    headers: {
      'Content-Type': 'application/pdf',
      'Content-Disposition': `attachment; filename="TasksFlow-KP-20261214-7F3A.pdf"; filename*=UTF-8''${encodeURIComponent(FILE)}`,
    },
    body: PDF,
  });
  const context = await page.context().browser().newContext({ serviceWorkers: 'block', acceptDownloads: true });
  try {
    const open = async ({ width, height, theme, replies }) => {
      const tab = await context.newPage();
      const errors = [];
      const sent = [];
      const chunks = [];
      tab.on('pageerror', (e) => errors.push(e.message));
      tab.on('request', (r) => { if (/proposal-modal/.test(r.url())) chunks.push(r.url()); });
      await tab.route('**/api/**', (route) => {
        const req = route.request();
        const path = new URL(req.url()).pathname;
        if (path === '/api/auth/me') return route.fulfill({ status: 401, json: { message: 'Не авторизован' } });
        if (path === '/api/public/proposal' && req.method() === 'POST') {
          sent.push(req.postDataJSON());
          const reply = replies[sent.length - 1] ?? pdfReply;
          return reply(route);
        }
        return route.fulfill({ json: [] });
      });
      await tab.addInitScript((t) => {
        localStorage.setItem('theme-preference', t);
        // Счётчик «с согласием»: цели копятся в массив, скрипты не грузятся.
        window.__goals = [];
        // Имя файла — из download у ссылки: Chromium без UTF-8 локали (LANG
        // пустой) сам подменяет кириллическое имя на «download».
        window.__saved = [];
        const click = HTMLAnchorElement.prototype.click;
        HTMLAnchorElement.prototype.click = function () {
          if (this.download) window.__saved.push(this.download);
          return click.call(this);
        };
        window.__tfAnalyticsStarted = true;
        window.__tfAnalyticsIds = { ym: '100500' };
        window.ym = (...args) => { if (args[1] === 'reachGoal') window.__goals.push(args[2]); };
      }, theme);
      await tab.setViewportSize({ width, height });
      await tab.goto(base + '/', { waitUntil: 'domcontentloaded' });
      const section = tab.locator('#pricing');
      await section.waitFor();
      await section.evaluate((s) => s.querySelectorAll('[data-reveal]').forEach((e) => e.classList.add('in')));
      const button = section.locator('.kp-cta-btn');
      await button.scrollIntoViewIfNeeded();
      return { tab, errors, sent, chunks, button, dialog: tab.getByRole('dialog') };
    };
    const goals = (tab) => tab.evaluate(() => window.__goals.slice());
    const saved = (tab) => tab.evaluate(() => window.__saved.slice());
    // suggestedFilename — FILE, а в контейнере без UTF-8 локали — запасное «download».
    const named = (download) => [FILE, 'download'].includes(download.suggestedFilename());
    const active = (tab) => tab.evaluate(() => ({ id: document.activeElement?.id || '', cls: document.activeElement?.className || '', tag: document.activeElement?.tagName }));

    // ---------- ПК, светлая тема ----------
    {
      const replies = [
        pdfReply,
        (route) => route.fulfill({ status: 400, json: { message: 'Проверьте ИНН: 10 цифр у организации, 12 — у ИП', field: 'inn' } }),
        (route) => route.fulfill({ status: 429, json: { message: 'Слишком много запросов. Повторите через несколько минут.' } }),
      ];
      const { tab, errors, sent, chunks, button, dialog } = await open({ width: 1280, height: 800, theme: 'light', replies });
      check(await button.isVisible(), 'button «Коммерческое предложение» is not visible in #pricing');
      check(/Коммерческое предложение/.test(await button.textContent()), 'button text');
      check(await tab.locator('#pricing .plan-card').count() === 3, 'plan cards are missing next to the button');
      check(chunks.length === 0, `form chunk loaded before interaction: ${chunks.join(', ')}`);

      await button.click();
      await dialog.waitFor();
      check(chunks.length > 0, 'form chunk was not loaded lazily on open');
      check(await dialog.getByText('Коммерческое предложение', { exact: true }).isVisible(), 'dialog title');
      check(!(await dialog.evaluate((d) => d.hasAttribute('data-mobile-sheet'))), 'desktop opened a mobile sheet');
      await tab.waitForFunction(() => document.activeElement?.id === 'kp-company');
      check((await goals(tab)).includes('kp_open'), 'goal kp_open was not sent');

      // Проверка до отправки: поле с ошибкой, фокус на нём, запроса нет.
      await dialog.getByRole('button', { name: 'Скачать PDF' }).click();
      check(await dialog.getByText('Укажите название компании').isVisible(), 'empty company: no error text');
      check(await tab.locator('#kp-company').getAttribute('aria-invalid') === 'true', 'empty company: aria-invalid');
      check((await active(tab)).id === 'kp-company', 'empty company: focus did not move to the field');
      await tab.locator('#kp-company').fill('Кофейня «Зерно»');
      check(!(await dialog.getByText('Укажите название компании').isVisible()), 'company error stays after typing');
      await dialog.getByRole('button', { name: 'Скачать PDF' }).click();
      check((await active(tab)).id === 'kp-employees', 'no employees: focus did not move to the field');
      check(/Укажите число сотрудников/.test(await dialog.locator('#kp-error-employees').textContent()), 'no employees: no error text');
      // Только цифры; предпросмотр — тариф и цена на сотрудника (цены по умолчанию: 990 ₽).
      await tab.locator('#kp-employees').pressSequentially('1a2');
      check(await tab.locator('#kp-employees').inputValue() === '12', 'employees field accepts letters');
      const preview = (await dialog.locator('.kp-preview').textContent()).replace(/\s+/g, ' ');
      check(/«Стандарт» — 990 ₽ в месяц, 82,50 ₽ на сотрудника/.test(preview), `preview: ${preview}`);
      await tab.locator('#kp-locations').fill('3');
      const business = (await dialog.locator('.kp-preview').textContent()).replace(/\s+/g, ' ');
      check(/«Премиум»/.test(business), `3 points should suggest «Премиум»: ${business}`);
      await tab.locator('#kp-locations').fill('1');
      await tab.locator('#kp-inn').fill('123');
      await dialog.getByRole('button', { name: 'Скачать PDF' }).click();
      check(await dialog.getByText(/Проверьте ИНН/).isVisible(), 'bad INN: no error text');
      check(sent.length === 0, `invalid form reached the server: ${sent.length}`);
      await tab.locator('#kp-inn').fill('7707083893');
      await tab.screenshot({ path: 'output/playwright/proposal-desktop-form.png' });

      // Скачивание: имя из filename*, тело запроса — нормализованные числа.
      const [download] = await Promise.all([tab.waitForEvent('download'), dialog.getByRole('button', { name: 'Скачать PDF' }).click()]);
      check(named(download), `download name: ${download.suggestedFilename()}`);
      check(JSON.stringify(await saved(tab)) === JSON.stringify([FILE]), `file name from filename*: ${JSON.stringify(await saved(tab))}`);
      const file = await readFile(await download.path());
      check(file.subarray(0, 5).toString('latin1') === '%PDF-', 'downloaded file is not a PDF');
      check(JSON.stringify(sent[0]) === JSON.stringify({ company: 'Кофейня «Зерно»', employees: 12, locations: 1, inn: '7707083893' }), `request body: ${JSON.stringify(sent[0])}`);
      await dialog.getByText('Предложение готово').waitFor();
      check((await dialog.textContent()).includes(FILE), 'done view does not name the file');
      check((await goals(tab)).includes('kp_download'), 'goal kp_download was not sent');
      await tab.screenshot({ path: 'output/playwright/proposal-desktop-done.png' });
      const [again] = await Promise.all([tab.waitForEvent('download'), dialog.getByRole('button', { name: 'Скачать ещё раз' }).click()]);
      check(named(again), 'second download name');
      check((await saved(tab)).length === 2 && (await saved(tab))[1] === FILE, 'second download lost the file name');
      check(sent.length === 1, '«Скачать ещё раз» sent a second request');

      // Escape закрывает окно и возвращает фокус на кнопку.
      await tab.keyboard.press('Escape');
      await dialog.waitFor({ state: 'hidden' });
      check(/kp-cta-btn/.test((await active(tab)).cls), `focus did not return to the button: ${JSON.stringify(await active(tab))}`);

      // Снова открыли — форма с введённым; ответ 400 с полем и 429 — текстом.
      await button.click();
      await dialog.waitFor();
      check(await tab.locator('#kp-company').inputValue() === 'Кофейня «Зерно»', 'form values lost after reopening');
      await dialog.getByRole('button', { name: 'Скачать PDF' }).click();
      await dialog.getByText(/Проверьте ИНН/).waitFor();
      check(await tab.locator('#kp-inn').getAttribute('aria-invalid') === 'true', 'server 400: field is not marked');
      await dialog.getByRole('button', { name: 'Скачать PDF' }).click();
      await dialog.getByText('Слишком много запросов. Повторите через несколько минут.').waitFor();
      check(sent.length === 3, `requests: ${sent.length}`);
      check((await goals(tab)).filter((g) => g === 'kp_download').length === 1, 'kp_download sent for a failed request');
      await tab.keyboard.press('Escape');
      check(errors.length === 0, `desktop errors: ${errors.join('; ')}`);
      await tab.close();
    }

    // ---------- 390px, тёмная тема: шторка ----------
    {
      const replies = [
        (route) => route.abort('failed'),
        (route) => route.fulfill({ status: 503, json: { message: 'Не удалось подготовить предложение. Повторите через минуту или напишите нам.' } }),
        pdfReply,
      ];
      const { tab, errors, sent, button, dialog } = await open({ width: 390, height: 844, theme: 'dark', replies });
      const cta = await tab.locator('.kp-cta').boundingBox();
      check(cta && cta.x >= 0 && cta.x + cta.width <= 390, `CTA sticks out at 390px: ${JSON.stringify(cta)}`);
      await tab.screenshot({ path: 'output/playwright/proposal-390-dark-cta.png' });
      await button.click();
      await dialog.waitFor();
      check(await dialog.evaluate((d) => d.hasAttribute('data-mobile-sheet')), 'phone did not open a sheet');
      // Клавиатура не выпрыгивает сама: фокус не в поле.
      check((await active(tab)).tag !== 'INPUT', 'phone focused an input on open');
      check(await tab.locator('#kp-company').evaluate((i) => getComputedStyle(i).fontSize) === '16px', 'sheet inputs are not 16px (iOS zoom)');
      await tab.locator('#kp-company').fill('ООО "Ромашка"');
      await tab.locator('#kp-employees').fill('4');
      const preview = (await dialog.locator('.kp-preview').textContent()).replace(/\s+/g, ' ');
      check(/«Бесплатный» — 0 ₽/.test(preview), `free plan preview: ${preview}`);
      const submit = dialog.getByRole('button', { name: 'Скачать PDF' });
      await submit.click();
      await dialog.getByText('Нет связи с сервером. Проверьте интернет и повторите.').waitFor();
      await submit.click();
      await dialog.getByText(/Не удалось подготовить предложение/).waitFor();
      const [download] = await Promise.all([tab.waitForEvent('download'), submit.click()]);
      check(named(download), `phone download name: ${download.suggestedFilename()}`);
      check((await saved(tab))[0] === FILE, `phone file name: ${JSON.stringify(await saved(tab))}`);
      check(sent[2]?.company === 'ООО «Ромашка»' && sent[2]?.employees === 4, `phone request: ${JSON.stringify(sent[2])}`);
      await dialog.getByText('Предложение готово').waitFor();
      const box = await dialog.boundingBox();
      check(box && box.x >= 0 && box.x + box.width <= 390 + 0.5, `sheet sticks out: ${JSON.stringify(box)}`);
      await tab.screenshot({ path: 'output/playwright/proposal-390-dark-done.png' });
      await dialog.getByRole('button', { name: 'Изменить данные' }).click();
      await tab.locator('#kp-company').waitFor();
      await tab.screenshot({ path: 'output/playwright/proposal-390-dark-form.png' });
      const overflow = await tab.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      check(overflow <= 0, `horizontal scroll at 390px: ${overflow}px`);
      await tab.keyboard.press('Escape');
      await dialog.waitFor({ state: 'hidden' });
      check(errors.length === 0, `390 errors: ${errors.join('; ')}`);
      await tab.close();
    }
  } finally {
    await context.close().catch(() => {});
  }
  if (failures.length) throw new Error(failures.join('\n'));
  return { checks: 'lazy form chunk, focus in first field, client validation without request, digits only, plan preview, PDF download with filename*, request body, goals kp_open/kp_download, download again without request, Escape returns focus, reopen keeps values, 400 field / 429 / network / 503 messages, 390 dark sheet 16px inputs no overflow', failures };
}
