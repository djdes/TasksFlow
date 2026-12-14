// Видео-обзор TasksFlow: сцена script/promo/video.html рендерится покадрово
// в Chromium, ffmpeg склеивает кадры с озвучкой. Порядок:
//
//   npm run build && npm run promo:shots     снимки интерфейса
//   npm run promo:voice                      озвучка (voice.sh ставит Vosk TTS)
//   npm run promo:video                      ролик, постер, субтитры
//
// Всё сразу, с листовкой, — npm run promo.
//
// Флаги: --stills 3,12.5 — только кадры в output/promo/stills (быстрая
// проверка); --poster — только постер, живой постер и модуль, ролик не
// трогать; --shorts — только вертикальные ролики (с --stills — их кадры);
// --fps 30 — частота кадров; --music <файл> — музыка под голосом (см. MUSIC);
// --out <папка> — писать ролики туда, а не в client/public/promo (проверка).
//
// Пишет client/public/promo/: tasksflow-overview.mp4 (1080p, для ПК),
// tasksflow-overview-720.mp4 (для телефонов и медленной сети — плеер выбирает
// при клике), постер .jpg (JSON-LD) и .webp (страница), живой постер
// -loop.mp4 (беззвучный цикл ~7 с под кнопкой «Смотреть»), субтитры .vtt; и
// client/src/public/promo-video.generated.ts — главы и адреса для лендинга.
// Вертикальные ролики 9:16 (SHORTS ниже) — tasksflow-short-<id>.mp4 там же.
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
const SHORTS_ONLY = args.includes('--shorts');

const VOICE = path.join(root, 'output/promo/voice');
const SHOTS = path.join(root, 'output/promo/shots');
const PUBLIC = flag('--out') ? path.resolve(flag('--out')) : path.join(root, 'client/public/promo');
const NAME = 'tasksflow-overview';

// Паузы: до первой фразы сцены, между фразами и после последней.
const LEAD = { intro: 1.4, default: 0.6 };
const TAIL = { intro: 1.1, worker: 1.4, verify: 1.5, notify: 1.1, control: 1.3, journal: 1.3, outro: 2.8, default: 0.9 };
const GAP = 0.4;

// Живой постер: кусок сцены «Фотоотчёт» без субтитров — сотрудник открывает
// задачу, снимает фото, на снимке дата и время. Хвост плавно (fade) уходит
// в начало, поэтому цикл без скачка. 960 px и CRF 23 — около 150 КБ.
const LOOP = { scene: 'worker', offset: 1.95, length: 7.5, fade: 0.6, width: 960, crf: 23 };

// Вертикальные ролики 9:16 для Shorts, VK Клипов и Reels, 20–27 с: сцены
// основного ролика в вертикальном макете (html.v) с той же озвучкой и
// субтитрами. parts — куски подряд идущих сцен; между кусками и перед
// финалом — наплыв XF секунд. Финал — первая фраза «outro» («Бесплатно для
// команды до пяти человек…») с адресом сайта и ещё HOLD секунд без звука и
// субтитра.
// hook — заголовок над устройством на весь ролик: одна мысль, две строки.
// skip — сколько секунд срезать в начале: устройство, которое въезжает в
// кадр, на первом кадре уже видно (до первой фразы паузы 0,6 с).
const SHORTS = [
  { id: 'photo', parts: [['worker', 'verify']], hook: 'Фотоотчёт: на&nbsp;каждом снимке — <em>дата и&nbsp;время</em>' },
  { id: 'reminders', parts: [['notify']], skip: 0.35, hook: 'Сервис сам напоминает, <em>что и&nbsp;когда</em> сделать' },
  { id: 'journals', parts: [['verify'], ['journal']], skip: 0.35, hook: 'Принятые задачи сами попадают <em>в&nbsp;журналы</em>' },
];
const SHORT = { outroLine: 'outro-1', xf: 0.5, hold: 1.6, crf: 24 };

// Музыка под голосом — по желанию: output/promo/music.(mp3|m4a|wav|flac|ogg)
// или --music <файл>. Только трек с лицензией на коммерческое использование,
// в git его нет. Громкость трека — db (подбирается --music-db), под фразами
// трек ещё тише (sidechaincompress по голосу), короче ролика — повторяется,
// начало и конец — плавно. Вертикальные ролики берут трек с начала.
const MUSIC = { db: Number(flag('--music-db')) || -22, fadeIn: 1.5, fadeOut: 3 };

async function findMusic() {
  const given = flag('--music');
  if (given) {
    const file = path.resolve(given);
    await fs.access(file);
    return file;
  }
  for (const ext of ['mp3', 'm4a', 'wav', 'flac', 'ogg']) {
    const file = path.join(root, `output/promo/music.${ext}`);
    try {
      await fs.access(file);
      return file;
    } catch {
      // нет такого — следующий
    }
  }
  return null;
}

/** Входы ffmpeg для музыки: бесконечный повтор, обрезает atrim в mixMusic. */
const musicInput = (file) => (file ? ['-stream_loop', '-1', '-i', file] : []);

/**
 * Голос [voice] длиной dur + музыка со входа musicIdx (null — без музыки):
 * трек тише на MUSIC.db, под фразами его прижимает компрессор по голосу.
 * Возвращает фильтры и метку итогового звука.
 */
function mixMusic(voice, dur, musicIdx, tag) {
  const mono = 'aresample=48000,aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=mono';
  if (musicIdx == null) return { filters: [], out: voice };
  const fadeOut = Math.max(0, dur - MUSIC.fadeOut).toFixed(3);
  return {
    filters: [
      `[${voice}]${mono},asplit=2[${tag}v][${tag}k]`,
      `[${musicIdx}:a]${mono},atrim=0:${dur.toFixed(3)},asetpts=PTS-STARTPTS,volume=${MUSIC.db}dB,` +
        `afade=t=in:st=0:d=${MUSIC.fadeIn},afade=t=out:st=${fadeOut}:d=${MUSIC.fadeOut}[${tag}m]`,
      `[${tag}m][${tag}k]sidechaincompress=threshold=0.02:ratio=6:attack=20:release=400[${tag}d]`,
      `[${tag}v][${tag}d]amix=inputs=2:normalize=0:duration=first[${tag}a]`,
    ],
    out: `${tag}a`,
  };
}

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
  const file = (suffix) => path.join(PUBLIC, `${NAME}${suffix}`);
  const bufs = await Promise.all(['.mp4', '-720.mp4', '.vtt', '.jpg', '.webp', '-loop.mp4'].map((x) => fs.readFile(file(x))));
  const hash = createHash('sha256');
  for (const b of bufs) hash.update(b);
  const v = hash.digest('hex').slice(0, 10);
  const [buf, small, , , , loop] = bufs;
  const mb = (b) => Math.round((b.length / 1048576) * 10) / 10;
  const chapters = tl.scenes.map((s) => `    { title: ${JSON.stringify(s.title)}, start: ${Math.round(s.start * 10) / 10} },`);
  const published = new Date((await fs.stat(file('.mp4'))).mtime).toLocaleDateString('sv-SE', { timeZone: 'Europe/Moscow' });
  const ts = `// Сгенерировано script/promo/video.mjs — руками не править.
// Видео-обзор для лендинга: файлы в client/public/promo, ?v= сбрасывает кэш
// (статика отдаётся с max-age на год).
export const PROMO_VIDEO = {
  src: "/promo/${NAME}.mp4?v=${v}",
  srcSmall: "/promo/${NAME}-720.mp4?v=${v}",
  poster: "/promo/${NAME}.jpg?v=${v}",
  posterWebp: "/promo/${NAME}.webp?v=${v}",
  captions: "/promo/${NAME}.vtt?v=${v}",
  loop: "/promo/${NAME}-loop.mp4?v=${v}",
  width: 1920,
  height: 1080,
  duration: ${Math.round(tl.duration * 10) / 10},
  published: "${published}",
  sizeMb: ${mb(buf)},
  sizeMbSmall: ${mb(small)},
  loopKb: ${Math.round(loop.length / 1024)},
  chapters: [
${chapters.join('\n')}
  ],
} as const;
`;
  await fs.writeFile(path.join(root, 'client/src/public/promo-video.generated.ts'), ts);
  return buf;
}

/**
 * Вертикальные ролики: своя страница 1080×1920 с html.v, кадры кусков
 * основного таймлайна подряд в один поток; ffmpeg режет его по кадрам и
 * склеивает наплывом (xfade), звук — те же фразы, порезанные так же
 * (acrossfade). Длины кусков звука и видео совпадают до кадра.
 */
async function renderShorts(browser, tl, setupData, music) {
  const page = await browser.newPage({ viewport: { width: 1080, height: 1920 }, deviceScaleFactor: 1 });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.goto(pathToFileURL(path.join(root, 'script/promo/video.html')).href);
  await page.evaluate((data) => window.setup(data), { ...setupData, vertical: true });
  if (errors.length) throw new Error(errors.join('\n'));
  const frame = async (t, opts) => {
    await page.evaluate((x) => window.render(x), t);
    return page.screenshot(opts);
  };
  const scene = (id) => {
    const s = tl.scenes.find((x) => x.id === id);
    if (!s) throw new Error(`Нет сцены ${id}`);
    return s;
  };
  // Финал обрезается, когда субтитр первой фразы погас и до второй фразы.
  const outro = scene('outro');
  const li = tl.lines.findIndex((l) => l.id === SHORT.outroLine);
  const last = tl.lines[li];
  const next = tl.lines[li + 1];
  const cut = Math.min(last.end + 0.3, next ? next.start - 0.12 : outro.end);

  if (STILLS) {
    const dir = path.join(root, 'output/promo/stills');
    await fs.mkdir(dir, { recursive: true });
    await page.evaluate((h) => window.setHook(h), SHORTS[0].hook);
    for (const t of STILLS) {
      const file = path.join(dir, `v${String(t).replace('.', '_')}.png`);
      await fs.writeFile(file, await frame(t, { type: 'png' }));
      console.log(path.relative(root, file));
    }
    await page.close();
    return;
  }

  const voiceInputs = tl.lines.flatMap((l) => ['-i', path.join(VOICE, `${l.id}.wav`)]);
  const delays = tl.lines.map((l, i) => `[${i + 1}:a]aresample=48000,adelay=${Math.round(l.start * 1000)}:all=1[a${i}]`);
  const mix = `${tl.lines.map((_, i) => `[a${i}]`).join('')}amix=inputs=${tl.lines.length}:normalize=0,apad[voice]`;
  for (const short of SHORTS) {
    await page.evaluate((h) => window.setHook(h), short.hook);
    const parts = [
      ...short.parts.map(([a, b], i) => ({ from: scene(a).start + (i === 0 ? short.skip ?? 0 : 0), to: scene(b ?? a).end })),
      { from: outro.start, to: cut, hold: SHORT.hold },
    ].map((p) => ({ ...p, frames: Math.round((p.to - p.from) * FPS), holdFrames: Math.round((p.hold ?? 0) * FPS) }));
    const n = parts.length;
    const { xf } = SHORT;
    const file = path.join(PUBLIC, `tasksflow-short-${short.id}.mp4`);
    // Видео: кадры кусков подряд, trim по номерам кадров, наплывы со сдвигом.
    let first = 0;
    const vTrims = parts.map((p, i) => {
      const len = p.frames + p.holdFrames;
      const f = `[v${i}in]trim=start_frame=${first}:end_frame=${first + len},setpts=PTS-STARTPTS[v${i}]`;
      first += len;
      return f;
    });
    const aTrims = parts.map((p, i) => {
      const len = (p.frames + p.holdFrames) / FPS;
      return `[a${i}in]atrim=start=${p.from.toFixed(3)}:duration=${(p.frames / FPS).toFixed(3)},asetpts=PTS-STARTPTS,apad=whole_dur=${len.toFixed(3)}[a${i}]`;
    });
    const length = parts.reduce((sum, p) => sum + (p.frames + p.holdFrames) / FPS, 0) - xf * (n - 1);
    const vChain = [];
    const aChain = [];
    let offset = 0;
    let vPrev = 'v0';
    let aPrev = 'a0';
    for (let i = 1; i < n; i++) {
      offset += (parts[i - 1].frames + parts[i - 1].holdFrames) / FPS - xf;
      const vOut = i === n - 1 ? 'vx' : `vx${i}`;
      const aOut = i === n - 1 ? 'ax' : `ax${i}`;
      vChain.push(`[${vPrev}][v${i}]xfade=transition=fade:duration=${xf}:offset=${offset.toFixed(3)}[${vOut}]`);
      aChain.push(`[${aPrev}][a${i}]acrossfade=d=${xf}:c1=tri:c2=tri[${aOut}]`);
      vPrev = vOut;
      aPrev = aOut;
    }
    const bed = mixMusic(aPrev, length, music ? tl.lines.length + 1 : null, 'm');
    const graph = [
      `[0:v]split=${n}${parts.map((_, i) => `[v${i}in]`).join('')}`,
      ...vTrims,
      ...delays,
      mix,
      `[voice]asplit=${n}${parts.map((_, i) => `[a${i}in]`).join('')}`,
      ...aTrims,
      ...vChain,
      ...aChain,
      ...bed.filters,
      `[${vPrev}]format=yuv420p[vout]`,
    ].join(';');
    const ff = spawn('ffmpeg', [
      '-y', '-v', 'error',
      '-f', 'image2pipe', '-framerate', String(FPS), '-c:v', 'mjpeg', '-i', '-',
      ...voiceInputs,
      ...musicInput(music),
      '-filter_complex', graph,
      '-map', '[vout]', '-map', `[${bed.out}]`,
      '-c:v', 'libx264', '-preset', 'slow', '-tune', 'animation', '-crf', String(SHORT.crf), '-r', String(FPS),
      '-c:a', 'aac', '-b:a', '96k', '-ac', '1', '-ar', '48000',
      '-movflags', '+faststart', file,
    ], { stdio: ['pipe', 'inherit', 'inherit'] });
    const done = once(ff, 'close');
    const put = async (t) => {
      const jpg = await frame(t, { type: 'jpeg', quality: 92 });
      if (!ff.stdin.write(jpg)) await once(ff.stdin, 'drain');
    };
    for (const p of parts) {
      for (let f = 0; f < p.frames; f++) await put(p.from + f / FPS);
      if (!p.holdFrames) continue;
      // Хвост финала: время идёт дальше (фон живой), субтитр следующей
      // фразы скрыт, звук — тишина (apad).
      await page.evaluate(() => { document.getElementById('cap').style.visibility = 'hidden'; });
      for (let f = 0; f < p.holdFrames; f++) await put(p.to + f / FPS);
      await page.evaluate(() => { document.getElementById('cap').style.visibility = ''; });
    }
    ff.stdin.end();
    const [code] = await done;
    if (code !== 0) throw new Error(`ffmpeg (${short.id}) завершился с кодом ${code}`);
    console.log(`${path.relative(root, file)}: ${((await fs.stat(file)).size / 1048576).toFixed(1)} МБ, ${length.toFixed(1)} c`);
  }
  await page.close();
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
  const setupData = { ...tl, boxes, shotsUrl: pathToFileURL(SHOTS).href + '/' };
  const music = await findMusic();
  if (music) console.log(`Музыка: ${path.relative(root, music)}, ${MUSIC.db} дБ`);
  if (SHORTS_ONLY) {
    await renderShorts(browser, tl, setupData, music);
    await browser.close();
    return;
  }
  await page.evaluate((data) => window.setup(data), setupData);
  if (errors.length) throw new Error(errors.join('\n'));
  const frame = async (t, opts) => {
    await page.evaluate((x) => window.render(x), t);
    return page.screenshot(opts);
  };
  // Постер — заставка с заголовком, без субтитра: на лендинге поверх него
  // своя подпись «Смотреть видео со звуком». JPG 1920 — для JSON-LD и
  // поисковиков, WebP 1280 (в ~3 раза легче) — для страницы.
  const poster = async () => {
    const intro = tl.scenes.find((s) => s.id === 'intro');
    await page.evaluate(() => { document.getElementById('cap').style.visibility = 'hidden'; });
    const png = await frame(intro.end - 0.8, { type: 'png' });
    const [jpg, webp] = await page.evaluate(async (b64) => {
      const img = new Image();
      img.src = `data:image/png;base64,${b64}`;
      await img.decode();
      const encode = (w, type, q) => {
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = Math.round((img.naturalHeight * w) / img.naturalWidth);
        const ctx = canvas.getContext('2d');
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        return canvas.toDataURL(type, q).split(',')[1];
      };
      return [encode(1920, 'image/jpeg', 0.82), encode(1280, 'image/webp', 0.8)];
    }, png.toString('base64'));
    await fs.writeFile(path.join(PUBLIC, `${NAME}.jpg`), Buffer.from(jpg, 'base64'));
    await fs.writeFile(path.join(PUBLIC, `${NAME}.webp`), Buffer.from(webp, 'base64'));
  };

  // Цикл: кадры [from, from + length + fade], хвост поверх головы (xfade).
  // Первый кадр — from + fade, последний — снова он же: шов не виден.
  const loop = async () => {
    const scene = tl.scenes.find((s) => s.id === LOOP.scene);
    const from = scene.start + LOOP.offset;
    const { length: L, fade: d } = LOOP;
    if (from + L + d > scene.end) throw new Error(`Цикл выходит за сцену ${LOOP.scene}`);
    await page.evaluate(() => { document.getElementById('cap').style.visibility = 'hidden'; });
    const file = path.join(PUBLIC, `${NAME}-loop.mp4`);
    const ff = spawn('ffmpeg', [
      '-y', '-v', 'error',
      '-f', 'image2pipe', '-framerate', String(FPS), '-c:v', 'mjpeg', '-i', '-',
      '-filter_complex', [
        `[0:v]scale=${LOOP.width}:-2:flags=lanczos,split=2[a][b]`,
        `[a]trim=start=${d}:end=${L + d},setpts=PTS-STARTPTS[body]`,
        `[b]trim=start=0:end=${d},setpts=PTS-STARTPTS[head]`,
        `[body][head]xfade=transition=fade:duration=${d}:offset=${L - d},format=yuv420p[v]`,
      ].join(';'),
      '-map', '[v]', '-an',
      '-c:v', 'libx264', '-preset', 'slow', '-tune', 'animation', '-crf', String(LOOP.crf), '-r', String(FPS),
      '-movflags', '+faststart', file,
    ], { stdio: ['pipe', 'inherit', 'inherit'] });
    const done = once(ff, 'close');
    const frames = Math.round((L + d) * FPS);
    for (let f = 0; f < frames; f++) {
      const jpg = await frame(from + f / FPS, { type: 'jpeg', quality: 92 });
      if (!ff.stdin.write(jpg)) await once(ff.stdin, 'drain');
    }
    ff.stdin.end();
    const [code] = await done;
    if (code !== 0) throw new Error(`ffmpeg (цикл) завершился с кодом ${code}`);
    console.log(`${path.relative(root, file)}: ${Math.round((await fs.stat(file)).size / 1024)} КБ`);
  };

  if (POSTER_ONLY) {
    await poster();
    await loop();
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
  const mp4Small = path.join(PUBLIC, `${NAME}-720.mp4`);
  // Звук: каждая фраза со своей задержкой, потом общий трек до конца ролика.
  const voiceInputs = tl.lines.flatMap((l) => ['-i', path.join(VOICE, `${l.id}.wav`)]);
  const delays = tl.lines.map((l, i) => `[${i + 1}:a]aresample=48000,adelay=${Math.round(l.start * 1000)}:all=1[a${i}]`);
  const mix = `${tl.lines.map((_, i) => `[a${i}]`).join('')}amix=inputs=${tl.lines.length}:normalize=0,apad,atrim=0:${tl.duration}[voice]`;
  const bed = mixMusic('voice', tl.duration, music ? tl.lines.length + 1 : null, 'm');
  // Один проход кадров — два файла. Интерфейс почти неподвижен, поэтому
  // tune=animation и CRF 26/25: на глаз как CRF 23, а весит ~на 40% меньше.
  const split = `[0:v]split=2[vbig][vsrc];[vsrc]scale=1280:720:flags=lanczos[vsmall];[${bed.out}]asplit=2[abig][asmall]`;
  const h264 = (crf, kbps) => [
    '-c:v', 'libx264', '-preset', 'slow', '-tune', 'animation', '-crf', String(crf), '-pix_fmt', 'yuv420p', '-r', String(FPS),
    '-c:a', 'aac', '-b:a', `${kbps}k`, '-ac', '1', '-ar', '48000',
    '-movflags', '+faststart',
  ];
  const ff = spawn('ffmpeg', [
    '-y', '-v', 'error',
    '-f', 'image2pipe', '-framerate', String(FPS), '-c:v', 'mjpeg', '-i', '-',
    ...voiceInputs,
    ...musicInput(music),
    '-filter_complex', [...delays, mix, ...bed.filters, split].join(';'),
    '-map', '[vbig]', '-map', '[abig]', ...h264(26, 96), mp4,
    '-map', '[vsmall]', '-map', '[asmall]', ...h264(25, 64), mp4Small,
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
  await loop();
  await renderShorts(browser, tl, setupData, music);
  await browser.close();

  const vtt = ['WEBVTT', '', ...tl.lines.flatMap((l, i) => [String(i + 1), `${fmt(l.start)} --> ${fmt(l.end + 0.2)}`, l.text, ''])].join('\n');
  await fs.writeFile(path.join(PUBLIC, `${NAME}.vtt`), vtt);
  const buf = await writeModule(tl);
  const small = (await fs.stat(mp4Small)).size;
  console.log(`${path.relative(root, mp4)}: ${(buf.length / 1048576).toFixed(1)} МБ, 720p: ${(small / 1048576).toFixed(1)} МБ, ${tl.duration.toFixed(1)} c, ${((Date.now() - started) / 60000).toFixed(1)} мин`);
}

await main();
