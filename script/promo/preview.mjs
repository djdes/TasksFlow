// Общее для генераторов промо: поднять UI-превью (script/preview-ui.mjs) на
// свободном порту и дождаться ответа. Нужна сборка: npm run build.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

export async function startPreview(port = Number(process.env.PROMO_PORT) || 5311) {
  if (!fs.existsSync(path.join(root, 'dist/server/entry-server.js'))) {
    throw new Error('Нет сборки: сначала npm run build');
  }
  // Вывод превью не нужен, а открытый pipe держал бы конвейер (| tail) после выхода.
  const child = spawn(process.execPath, ['script/preview-ui.mjs'], { cwd: root, env: { ...process.env, PORT: String(port) }, stdio: 'ignore' });
  process.once('exit', () => child.kill());
  const origin = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 60; i++) {
    try {
      if ((await fetch(origin + '/')).ok) return { origin, stop: () => child.kill() };
    } catch {
      // ещё стартует
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  child.kill();
  throw new Error(`UI-превью не поднялось на ${origin}`);
}

/**
 * Chromium как в run-smoke.mjs: PLAYWRIGHT_CHROMIUM_PATH, иначе свой браузер
 * Playwright, а в облачном контейнере Claude (другая версия) — /opt/pw-browsers.
 */
export async function launchChromium(chromium) {
  const executablePath = process.env.PLAYWRIGHT_CHROMIUM_PATH || undefined;
  const cloudChromium = '/opt/pw-browsers/chromium';
  return chromium.launch({ executablePath }).catch((e) => {
    if (executablePath || !/Executable doesn't exist/.test(String(e.message)) || !fs.existsSync(cloudChromium)) throw e;
    return chromium.launch({ executablePath: cloudChromium });
  });
}

/**
 * Снимки интерфейса для лендинга (client/public/promo, светлая и тёмная
 * тема) и их ширины в px: большая — для ПК, малая — для телефонов (srcset).
 */
export const LANDING_SHOTS = {
  'admin-tasks': [1440, 960],
  'admin-verify': [1440, 960],
  'worker-tasks': [780, 480],
  'worker-task': [780, 480],
};

/** Файл варианта: большая ширина — name.webp, малая — name-<ширина>.webp. */
export const shotFile = (name, width, big) => (width === big ? `${name}.webp` : `${name}-${width}.webp`);

/**
 * client/src/public/promo-shots.generated.ts — src и srcSet каждого снимка
 * с ?v=<хэш файла>: статика отдаётся с max-age на год, новый снимок должен
 * дойти сразу.
 */
export function writeShotsModule() {
  const lines = [];
  for (const [name, widths] of Object.entries(LANDING_SHOTS)) {
    for (const theme of ['', '-dark']) {
      const id = `${name}${theme}`;
      const url = (w) => {
        const file = shotFile(id, w, widths[0]);
        const v = createHash('sha256').update(fs.readFileSync(path.join(root, 'client/public/promo', file))).digest('hex').slice(0, 10);
        return `/promo/${file}?v=${v}`;
      };
      const srcSet = [...widths].reverse().map((w) => `${url(w)} ${w}w`).join(', ');
      lines.push(`  "${id}": { src: "${url(widths[0])}", srcSet: "${srcSet}" },`);
    }
  }
  const ts = `// Сгенерировано script/promo/capture.mjs — руками не править.
// Снимки демо-кабинета для блока «Обзор»: src — для ПК, srcSet — с малым
// вариантом для телефонов; ?v= сбрасывает кэш статики.
export const PROMO_SHOTS = {
${lines.join('\n')}
} as const;
`;
  fs.writeFileSync(path.join(root, 'client/src/public/promo-shots.generated.ts'), ts);
}
