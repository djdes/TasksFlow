// Защита от повторных фото на UI-превью (server/photo-match):
//  1) админ на ПК, «На проверке»: подпись «Похоже на фото от 12.11 · …» с
//     миниатюрами «Новое» и «Прежнее», просмотр во весь экран, значок на фото
//     и в очереди; у задачи без пометки — ничего; «Совпадает с фото-примером»;
//  2) главная админа: значок «Похожее фото» на карточке, пометка в окне задачи;
//  3) телефон 390 и тёмная 360: «На проверке» и шторка задачи без
//     горизонтальной прокрутки;
//  4) сотрудник-исполнитель пометок не запрашивает и не видит.
// API подменён фикстурами — сервер, БД и отпечатки не участвуют.
async (page) => {
  const base = new URL(page.url()).origin;
  const browser = page.context().browser();
  const failures = [];
  const check = (ok, msg) => { if (!ok) failures.push(msg); };
  const now = Math.floor(Date.now() / 1000);
  const shots = 'output/playwright';
  const access = (extra) => ({ userId: 0, kind: 'employee', roleId: null, roleName: 'Сотрудник', isAdmin: false, manageTasks: false, manageUsers: false, verifyTasks: false, viewReports: false, requiresApproval: false, taskScope: [], reviewScope: [], reportScope: [], ...extra });
  const person = (id, name, extra = {}) => ({ id, name, phone: `+7999000${String(id).padStart(4, '0')}`, isAdmin: false, isRoot: false, companyId: 1, bonusBalance: 0, createdAt: now - 86400 * 20, managedWorkerIds: null, position: null, hasPin: true, locationId: null, roleId: null, email: null, ...extra });
  const admin = person(1, 'Ирина', { isAdmin: true, access: access({ userId: 1, kind: 'admin', isAdmin: true, manageTasks: true, manageUsers: true, verifyTasks: true, viewReports: true, taskScope: null, reviewScope: null, reportScope: null }) });
  const worker = person(7, 'Илья Кузнецов', { position: 'Продавец', access: access({ userId: 7, taskScope: [7] }) });
  const anna = person(8, 'Анна Петрова', { position: 'Продавец' });
  const people = [admin, worker, anna];
  const task = (id, title, extra = {}) => ({
    id, title, workerId: 7, requiresPhoto: true, photoUrl: null, photoUrls: [], examplePhotoUrl: null, examplePhotoUrls: [],
    isCompleted: false, weekDays: null, monthDay: null, isRecurring: false, price: 0, category: null, description: null,
    companyId: 1, journalLink: null, createdAt: now - 3600, completedAt: null, claimedByWorkerId: null,
    verificationStatus: 'submitted', verifierWorkerId: null, checklist: [], dueDate: null, ...extra,
  });
  const showcase = task(10, 'Протереть витрину', { photoUrl: '/uploads/new.jpg', photoUrls: ['/uploads/new.jpg', '/uploads/second.jpg'], examplePhotoUrl: '/uploads/example.jpg', examplePhotoUrls: ['/uploads/example.jpg'] });
  const floor = task(11, 'Пол в зале', { photoUrl: '/uploads/floor.jpg', photoUrls: ['/uploads/floor.jpg'] });
  const fridge = task(12, 'Холодильник с напитками', { photoUrl: '/uploads/fridge.jpg', photoUrls: ['/uploads/fridge.jpg'], examplePhotoUrl: '/uploads/fridge-example.jpg', examplePhotoUrls: ['/uploads/fridge-example.jpg'] });
  const awaiting = [showcase, floor, fridge];
  const MATCH_TEXT = 'Похоже на фото от 12.11 · «Выложить витрину» · Анна Петрова';
  const matches = {
    matches: [
      { taskId: 10, itemId: null, photoUrl: '/uploads/new.jpg', at: now - 600, kind: 'result', distance: 1, text: MATCH_TEXT,
        previous: { photoUrl: '/uploads/old.jpg', at: now - 86400 * 3, taskId: 9, taskTitle: 'Выложить витрину', userName: 'Анна Петрова', sameTask: false } },
      { taskId: 12, itemId: null, photoUrl: '/uploads/fridge.jpg', at: now - 300, kind: 'example', distance: 0, text: 'Совпадает с фото-примером',
        previous: { photoUrl: '/uploads/fridge-example.jpg', at: now - 86400 * 9, taskId: 12, taskTitle: 'Холодильник с напитками', userName: null, sameTask: true } },
    ],
  };
  // Фото — цветные SVG вместо файлов: у каждого адреса свой цвет.
  const svg = (url) => {
    const hue = [...url].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 7);
    return `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="800"><rect width="600" height="800" fill="hsl(${hue},55%,70%)"/><rect x="60" y="120" width="480" height="40" fill="hsl(${hue},40%,35%)"/><rect x="60" y="360" width="480" height="40" fill="hsl(${hue},40%,35%)"/><circle cx="300" cy="600" r="90" fill="hsl(${(hue + 120) % 360},60%,50%)"/></svg>`;
  };

  async function open(me, viewport, theme = 'light') {
    const context = await browser.newContext({ viewport, serviceWorkers: 'block', isMobile: viewport.width < 500, hasTouch: viewport.width < 500 });
    await context.addInitScript((t) => { localStorage.setItem('tf_onboarded_v1', 'true'); localStorage.setItem('theme-preference', t); }, theme);
    const tab = await context.newPage();
    tab.setDefaultTimeout(10000);
    const errors = [];
    tab.on('pageerror', (e) => errors.push(e.message));
    const calls = [];
    await tab.route('**/uploads/**', (route) => route.fulfill({ contentType: 'image/svg+xml', body: svg(new URL(route.request().url()).pathname) }));
    await tab.route('**/api/**', async (route) => {
      const p = new URL(route.request().url()).pathname;
      if (p !== '/api/events') calls.push(p);
      if (p === '/api/auth/me') return route.fulfill({ json: me });
      if (p === '/api/users') return route.fulfill({ json: people });
      if (p === '/api/companies/me') return route.fulfill({ json: { id: 1, name: 'Кафе', planInfo: { id: 'team', name: 'Стандарт', maxUsers: 30, locations: false, until: null, enforced: true }, photo: { stamp: true, cameraOnly: false }, wesetupConfigured: false, taskBonus: 0 } });
      if (p === '/api/tasks') return route.fulfill({ json: me.isAdmin ? awaiting : [floor] });
      if (p === '/api/tasks/awaiting-verification') return route.fulfill({ json: me.isAdmin ? awaiting : [] });
      if (p === '/api/photo-matches') return route.fulfill({ json: matches });
      if (p === '/api/roles') return route.fulfill({ json: { roles: [], employeeApproval: false } });
      if (p === '/api/push/config') return route.fulfill({ json: { web: { enabled: false, publicKey: null }, apns: { enabled: false } } });
      if (p === '/api/me/telegram') return route.fulfill({ json: { connected: false, botConfigured: false } });
      if (p === '/api/app/info') return route.fulfill({ json: { android: { apk: null, playUrl: null, rustoreUrl: null }, ios: { appStoreUrl: null } } });
      if (/^\/api\/tasks\/\d+\/reviewers$/.test(p)) return route.fulfill({ json: { required: true, reviewers: [] } });
      if (p === '/api/events') return route.fulfill({ status: 204, body: '' });
      return route.fulfill({ json: [] });
    });
    return { context, tab, errors, calls };
  }
  const noOverflow = (tab) => tab.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1);
  // Снимок после коротких анимаций (появление окна, раскрытие группы), не дольше 1,5 с.
  const settle = (tab) => tab.evaluate(() => Promise.race([
    Promise.all(document.getAnimations()
      .filter((a) => a.effect?.getTiming().iterations !== Infinity)
      .map((a) => a.finished.catch(() => {}))),
    new Promise((resolve) => setTimeout(resolve, 1500)),
  ]));

  // ---------- 1. «На проверке» на ПК ----------
  {
    const { context, tab, errors } = await open(admin, { width: 1280, height: 900 });
    try {
      await tab.goto(base + '/admin/verification');
      const note = tab.getByTestId('photo-match-note');
      await note.waitFor();
      check((await note.innerText()).includes(MATCH_TEXT), `подпись: ${await note.innerText()}`);
      const thumbs = note.locator('.photo-match-shot');
      check(await thumbs.count() === 2, `миниатюр ${await thumbs.count()}, ждали 2`);
      check((await thumbs.allInnerTexts()).join('|') === 'Новое|Прежнее', `подписи миниатюр: ${(await thumbs.allInnerTexts()).join('|')}`);
      check(await note.locator('img').evaluateAll((imgs) => imgs.every((i) => i.complete && i.naturalWidth > 0)), 'миниатюры не загрузились');
      // Значок на крупном фото, на миниатюре ленты и в очереди — только у задачи с пометкой.
      check(await tab.locator('.verify-shot-flag').count() === 1, 'нет значка на фото сотрудника');
      check(await tab.locator('.verify-thumb[data-flagged]').count() === 1, 'миниатюра ленты не помечена');
      const flags = tab.getByTestId('verify-queue-flag');
      check(await flags.count() === 2, `значков в очереди ${await flags.count()}, ждали 2`);
      check(await tab.locator('.verify-queue-item').nth(1).getByTestId('verify-queue-flag').count() === 0, 'значок у задачи без пометки');
      await settle(tab);
      await tab.screenshot({ path: `${shots}/photo-match-verify-1280.png` });
      // Прежнее фото — во весь экран, Escape закрывает.
      await note.getByRole('button', { name: 'Прежнее фото: открыть на весь экран' }).click();
      const viewer = tab.locator('.photo-viewer');
      await viewer.waitFor();
      check((await viewer.locator('.photo-viewer-title').innerText()).includes('Прежнее фото'), 'просмотр: не та подпись');
      await tab.keyboard.press('Escape');
      await viewer.waitFor({ state: 'hidden' });
      // Следующая задача без пометки — подписи нет.
      await tab.locator('.verify-queue-item').nth(1).click();
      await tab.getByRole('heading', { name: 'Пол в зале' }).waitFor();
      check(await tab.getByTestId('photo-match-note').count() === 0, 'пометка у задачи без совпадения');
      // Совпадение с фото-примером.
      await tab.locator('.verify-queue-item').nth(2).click();
      await tab.getByRole('heading', { name: 'Холодильник с напитками' }).waitFor();
      const exampleNote = tab.getByTestId('photo-match-note');
      check((await exampleNote.innerText()).includes('Совпадает с фото-примером'), 'нет «Совпадает с фото-примером»');
      check((await exampleNote.locator('.photo-match-shot').allInnerTexts()).join('|') === 'Новое|Пример', 'нет миниатюры «Пример»');
      check(errors.length === 0, `проверка: ${errors.join('; ')}`);
    } finally {
      await context.close();
    }
  }

  // ---------- 2. Главная админа: значок на карточке и пометка в окне задачи ----------
  {
    const { context, tab, errors } = await open(admin, { width: 1280, height: 900 });
    try {
      await tab.goto(base + '/dashboard');
      // Задачи сгруппированы по людям — раскрываем группу исполнителя.
      await tab.locator('summary.worker-section-header', { hasText: 'Илья Кузнецов' }).click();
      await tab.getByTestId('task-photo-match').first().waitFor();
      check(await tab.getByTestId('task-photo-match').count() === 2, `значков на карточках ${await tab.getByTestId('task-photo-match').count()}, ждали 2`);
      check(await tab.locator('[data-testid="task-photo-match"][title="Фото похоже на присланное раньше"]').count() === 1, 'нет подсказки «похоже на присланное раньше»');
      check(await tab.locator('[data-testid="task-photo-match"][title="Фото совпадает с фото-примером"]').count() === 1, 'нет подсказки «совпадает с фото-примером»');
      await tab.locator('.task-card', { hasText: 'Протереть витрину' }).scrollIntoViewIfNeeded();
      await settle(tab);
      await tab.screenshot({ path: `${shots}/photo-match-dashboard-1280.png` });
      await tab.goto(base + '/dashboard?task=10');
      const dialog = tab.getByRole('dialog');
      await dialog.getByTestId('photo-match-note').waitFor();
      check((await dialog.getByTestId('photo-match-note').innerText()).includes(MATCH_TEXT), 'окно задачи: нет подписи');
      await settle(tab);
      await tab.screenshot({ path: `${shots}/photo-match-task-1280.png` });
      check(errors.length === 0, `главная: ${errors.join('; ')}`);
    } finally {
      await context.close();
    }
  }

  // ---------- 3. Телефон 390 и тёмная 360 ----------
  for (const [viewport, theme, name] of [[{ width: 390, height: 844 }, 'light', '390'], [{ width: 360, height: 780 }, 'dark', 'dark-360']]) {
    const { context, tab, errors } = await open(admin, viewport, theme);
    try {
      await tab.goto(base + '/admin/verification');
      const note = tab.getByTestId('photo-match-note');
      await note.waitFor();
      await note.scrollIntoViewIfNeeded();
      check(await noOverflow(tab), `${name}: горизонтальная прокрутка на «На проверке»`);
      const box = await note.boundingBox();
      check(box && box.x >= 0 && box.x + box.width <= viewport.width + 0.5, `${name}: пометка шире экрана`);
      await tab.screenshot({ path: `${shots}/photo-match-verify-${name}.png` });
      await tab.goto(base + '/dashboard?task=10');
      const sheetNote = tab.getByRole('dialog').getByTestId('photo-match-note');
      await sheetNote.waitFor();
      await settle(tab);
      await sheetNote.scrollIntoViewIfNeeded();
      check(await noOverflow(tab), `${name}: горизонтальная прокрутка в шторке`);
      await tab.screenshot({ path: `${shots}/photo-match-sheet-${name}.png` });
      check(errors.length === 0, `${name}: ${errors.join('; ')}`);
    } finally {
      await context.close();
    }
  }

  // ---------- 4. Сотрудник-исполнитель ----------
  {
    const { context, tab, errors, calls } = await open(worker, { width: 390, height: 844 });
    try {
      await tab.goto(base + '/dashboard');
      await tab.locator('.task-card').first().waitFor();
      await tab.goto(base + '/dashboard?task=11');
      await tab.getByRole('dialog').waitFor();
      check(!calls.includes('/api/photo-matches'), 'сотрудник запросил пометки фото');
      check(await tab.getByTestId('photo-match-note').count() === 0, 'сотрудник видит пометку');
      check(await tab.getByTestId('task-photo-match').count() === 0, 'сотрудник видит значок');
      check(errors.length === 0, `сотрудник: ${errors.join('; ')}`);
    } finally {
      await context.close();
    }
  }

  // ---------- 5. Демо: пометка у одной задачи «На проверке» ----------
  {
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, serviceWorkers: 'block' });
    await context.addInitScript(() => localStorage.setItem('tf_onboarded_v1', 'true'));
    const tab = await context.newPage();
    tab.setDefaultTimeout(12000);
    const errors = [];
    tab.on('pageerror', (e) => errors.push(e.message));
    try {
      await tab.goto(base + '/demo');
      await tab.waitForURL('**/dashboard');
      await tab.goto(base + '/admin/verification');
      const flag = tab.getByTestId('verify-queue-flag');
      await flag.first().waitFor();
      check(await flag.count() === 1, `демо: значков в очереди ${await flag.count()}, ждали 1`);
      await tab.locator('.verify-queue-item', { has: flag }).click();
      const note = tab.getByTestId('photo-match-note');
      await note.waitFor();
      check(/^Похоже на фото от \d\d\.\d\d/.test(await note.locator('.photo-match-text').innerText()), `демо: подпись ${await note.innerText()}`);
      await settle(tab);
      await tab.screenshot({ path: `${shots}/photo-match-demo-1280.png` });
      check(errors.length === 0, `демо: ${errors.join('; ')}`);
    } finally {
      await context.close();
    }
  }

  if (failures.length) throw new Error(failures.join('\n'));
  return { checks: 'verification note + thumbnails + viewer + flags (1280), example match, dashboard badge + task dialog, 390 and dark 360 without overflow, worker never requests matches, demo flag', failures };
}
