// Видео-обзор TasksFlow: сцена script/promo/video.html рендерится покадрово
// в Chromium, ffmpeg склеивает кадры с озвучкой. Порядок:
//
//   npm run build && node script/promo/capture.mjs     снимки интерфейса
//   python script/promo/voice.py --model <папка>       озвучка (см. voice.py)
//   node script/promo/video.mjs                        ролик, постер, субтитры
//
// Флаги: --stills 3,12.5 — только кадры в output/promo/stills (быстрая
// проверка); --poster — только постер и модуль, ролик не трогать;
// --fps 30 — частота кадров.
//
// Пишет client/public/promo/tasksflow-overview.{mp4,jpg,vtt} и
// client/src/public/promo-video.generated.ts — главы и адреса для лендинга.
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { launchChromium, root } from './preview.mjs';

const args = process.argv.slice(2);
const flag = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const FPS = Number(flag('--fps')) || 30;
const STILLS = flag('--stills')?.split(',').map(Number);
const POSTER_ONLY = args.includes('--poster');

const VOICE = path.join(root, 'output/promo/voice');
const SHOTS = path.join(root, 'output/promo/shots');
const PUBLIC = path.join(root, 'client/public/promo');
const NAME = 'tasksflow-overview';

// Паузы: до первой фразы сцены, между фразами и после последней.
const LEAD = { intro: 1.4, default: 0.6 };
const TAIL = { intro: 0.9, verify: 1.5, notify: 1.1, outro: 2.8, default: 0.9 };
const GAP = 0.4;

const fmt = (t) => {
  const ms = Math.round(t * 1000);
  const h = String(Math.floor(ms / 3600000)).padStart(2, '0');
  const m = String(Math.floor((ms / 60000) % 60)).padStart(2, '0');
  const s = String(Math.floor((ms / 1000) % 60)).padStart(2, '0');
  return `${h}:${m}:${s}.${String(ms % 1000).padStart(3, '0')}`;
};

async function timeline() {
  const spec = JSON.parse(await fs.readFile(path.join(root, 'script/promo/narration.json'), 'utf8'));
  const timing = JSON.parse(await fs.readFile(path.join(VOICE, 'timing.json'), 'utf8'));
  const dur = new Map(timing.lines.map((l) => [l.id, l.duration]));
  const scenes = [];
  const lines = [];
  let cursor = 0;
  for (const scene of spec.scenes) {
    const own = spec.lines.filter((l) => l.scene === scene.id);
    const start = cursor;
    let t = start + (LEAD[scene.id] ?? LEAD.default);
    for (const line of own) {
      const d = dur.get(line.id);
      if (!d) throw new Error(`Нет озвучки строки ${line.id}: запустите voice.py`);
      lines.push({ id: line.id, scene: scene.id, text: line.text, start: +t.toFixed(3), end: +(t + d).toFixed(3) });
      t += d + GAP;
    }
    const end = t - GAP + (TAIL[scene.id] ?? TAIL.default);
    scenes.push({ id: scene.id, title: scene.title, start: +start.toFixed(3), end: +end.toFixed(3) });
    cursor = end;
  }
  return { scenes, lines, duration: +cursor.toFixed(3) };
}

/**
 * client/src/public/promo-video.generated.ts: адреса с ?v= (хэш ролика,
 * субтитров и постера — статика отдаётся с max-age на год), главы, дата.
 */
async function writeModule(tl) {
  const file = (ext) => path.join(PUBLIC, `${NAME}.${ext}`);
  const [buf, vtt, jpg] = await Promise.all([fs.readFile(file('mp4')), fs.readFile(file('vtt')), fs.readFile(file('jpg'))]);
  const v = createHash('sha256').update(buf).update(vtt).update(jpg).digest('hex').slice(0, 10);
  const chapters = tl.scenes.map((s) => `    { title: ${JSON.stringify(s.title)}, start: ${Math.round(s.start * 10) / 10} },`);
  const published = new Date((await fs.stat(file('mp4'))).mtime).toLocaleDateString('sv-SE', { timeZone: 'Europe/Moscow' });
  const ts = `// Сгенерировано script/promo/video.mjs — руками не править.
// Видео-обзор для лендинга: файлы в client/public/promo, ?v= сбрасывает кэш
// (статика отдаётся с max-age на год).
export const PROMO_VIDEO = {
  src: "/promo/${NAME}.mp4?v=${v}",
  poster: "/promo/${NAME}.jpg?v=${v}",
  captions: "/promo/${NAME}.vtt?v=${v}",
  width: 1920,
  height: 1080,
  duration: ${Math.round(tl.duration * 10) / 10},
  published: "${published}",
  sizeMb: ${Math.round((buf.length / 1048576) * 10) / 10},
  chapters: [
${chapters.join('\n')}
  ],
} as const;
`;
  await fs.writeFile(path.join(root, 'client/src/public/promo-video.generated.ts'), ts);
  return buf;
}

async function main() {
  const tl = await timeline();
  const boxes = JSON.parse(await fs.readFile(path.join(SHOTS, 'boxes.json'), 'utf8'));
  const browser = await launchChromium(chromium);
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.goto(pathToFileURL(path.join(root, 'script/promo/video.html')).href);
  await page.evaluate((data) => window.setup(data), {
    ...tl,
    boxes,
    shotsUrl: pathToFileURL(SHOTS).href + '/',
  });
  if (errors.length) throw new Error(errors.join('\n'));
  const frame = async (t, opts) => {
    await page.evaluate((x) => window.render(x), t);
    return page.screenshot(opts);
  };
  // Постер — заставка с заголовком, без субтитра: на лендинге поверх него
  // своя подпись «Смотреть видео со звуком».
  const poster = async () => {
    const intro = tl.scenes.find((s) => s.id === 'intro');
    await page.evaluate(() => { document.getElementById('cap').style.visibility = 'hidden'; });
    await fs.writeFile(path.join(PUBLIC, `${NAME}.jpg`), await frame(intro.end - 0.8, { type: 'jpeg', quality: 82 }));
  };

  if (POSTER_ONLY) {
    await poster();
    await browser.close();
    await writeModule(tl);
    return;
  }

  if (STILLS) {
    const dir = path.join(root, 'output/promo/stills');
    await fs.mkdir(dir, { recursive: true });
    for (const t of STILLS) {
      const file = path.join(dir, `t${String(t).replace('.', '_')}.png`);
      await fs.writeFile(file, await frame(t, { type: 'png' }));
      console.log(path.relative(root, file));
    }
    console.log(JSON.stringify(tl.scenes.map((s) => [s.id, s.start, s.end])));
    await browser.close();
    return;
  }

  await fs.mkdir(PUBLIC, { recursive: true });
  const mp4 = path.join(PUBLIC, `${NAME}.mp4`);
  // Звук: каждая фраза со своей задержкой, потом общий трек до конца ролика.
  const voiceInputs = tl.lines.flatMap((l) => ['-i', path.join(VOICE, `${l.id}.wav`)]);
  const delays = tl.lines.map((l, i) => `[${i + 1}:a]aresample=48000,adelay=${Math.round(l.start * 1000)}:all=1[a${i}]`);
  const mix = `${tl.lines.map((_, i) => `[a${i}]`).join('')}amix=inputs=${tl.lines.length}:normalize=0,apad,atrim=0:${tl.duration}[aout]`;
  const ff = spawn('ffmpeg', [
    '-y', '-v', 'error',
    '-f', 'image2pipe', '-framerate', String(FPS), '-c:v', 'mjpeg', '-i', '-',
    ...voiceInputs,
    '-filter_complex', [...delays, mix].join(';'),
    '-map', '0:v', '-map', '[aout]',
    '-c:v', 'libx264', '-preset', 'slow', '-crf', '23', '-pix_fmt', 'yuv420p', '-r', String(FPS),
    '-c:a', 'aac', '-b:a', '128k', '-ar', '48000',
    '-movflags', '+faststart',
    mp4,
  ], { stdio: ['pipe', 'inherit', 'inherit'] });
  const done = once(ff, 'close');
  const total = Math.ceil(tl.duration * FPS);
  const started = Date.now();
  for (let f = 0; f < total; f++) {
    const jpg = await frame(f / FPS, { type: 'jpeg', quality: 92 });
    if (!ff.stdin.write(jpg)) await once(ff.stdin, 'drain');
    if (f % (FPS * 5) === 0) {
      const spent = (Date.now() - started) / 1000;
      console.log(`кадр ${f}/${total} · ${spent.toFixed(0)} c`);
    }
  }
  ff.stdin.end();
  const [code] = await done;
  if (code !== 0) throw new Error(`ffmpeg завершился с кодом ${code}`);

  await poster();
  await browser.close();

  const vtt = ['WEBVTT', '', ...tl.lines.flatMap((l, i) => [String(i + 1), `${fmt(l.start)} --> ${fmt(l.end + 0.2)}`, l.text, ''])].join('\n');
  await fs.writeFile(path.join(PUBLIC, `${NAME}.vtt`), vtt);
  const buf = await writeModule(tl);
  console.log(`${path.relative(root, mp4)}: ${(buf.length / 1048576).toFixed(1)} МБ, ${tl.duration.toFixed(1)} c, ${((Date.now() - started) / 60000).toFixed(1)} мин`);
}

await main();
