// Живой голос вместо синтезатора. Диктор читает каждую фразу narration.json
// отдельным файлом: output/promo/voice-live/<id>.wav (или .flac, .mp3,
// .m4a, .aac, .ogg, .opus) — intro-1.wav, intro-2.wav, …
//
//   node script/promo/voice-live.mjs --script   текст для диктора (script.md)
//   npm run promo:voice-live                     записи → озвучка ролика
//   npm run promo:video                          ролик, постер, вертикальные ролики
//
// Фразы без записи остаются от синтезатора: сначала npm run promo:voice (или
// запишите все фразы). Каждая запись: моно 48 кГц, гул ниже 70 Гц срезан,
// тишина по краям — прочь (остаётся 90 мс воздуха), громкость −20 LUFS и пик
// не выше −1,5 dBTP — EBU R128 в два прохода (loudnorm, linear), как у
// синтезатора (RMS −20 dBFS). Итог — output/promo/voice/<id>.wav и
// длительности в timing.json (source: "live"): по ним video.mjs раскладывает
// сцены, субтитры и звук, поэтому темп диктора ролик примет как есть.
//
// Флаги: --live <папка> — записи, --voice <папка> — куда писать (для проверки
// на копии, не трогая озвучку ролика).
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { root } from './preview.mjs';

const args = process.argv.slice(2);
const flag = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const LIVE = path.resolve(flag('--live') ?? path.join(root, 'output/promo/voice-live'));
const VOICE = path.resolve(flag('--voice') ?? path.join(root, 'output/promo/voice'));
const EXT = ['wav', 'flac', 'mp3', 'm4a', 'aac', 'ogg', 'opus'];

// Моно до замера громкости: стерео с одинаковыми каналами меряется на 3 LU
// громче, чем звучит после сведения в моно.
const TRIM_END = 'silenceremove=start_periods=1:start_threshold=-45dB:start_silence=0.09';
const PRE = `aformat=channel_layouts=mono,highpass=f=70,${TRIM_END},areverse,${TRIM_END},areverse`;
const LOUD = 'loudnorm=I=-20:TP=-1.5:LRA=11';

function run(cmd, argv) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, argv, { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.on('data', (d) => { err += d; });
    p.on('error', reject);
    p.on('close', (code) => (code === 0 ? resolve({ out, err }) : reject(new Error(`${cmd} ${code}: ${err.slice(-600)}`))));
  });
}

async function exists(p) {
  try {
    await fs.access(p);
    return true;
  } catch {
    return false;
  }
}

async function recordingOf(id) {
  for (const ext of EXT) {
    const p = path.join(LIVE, `${id}.${ext}`);
    if (await exists(p)) return p;
  }
  return null;
}

/** Ударения из say («Т+аскс», «сет+ап») — знаком над гласной: «Та́скс», «сета́п». */
function stressMarks(text) {
  return text.replace(/\+([аеёиоуыэюяАЕЁИОУЫЭЮЯ])/g, '$1́');
}

const sec = (x) => x.toFixed(1).replace('.', ',');

async function writeScript(spec, timing) {
  const dur = new Map((timing?.lines ?? []).map((l) => [l.id, l.duration]));
  const title = new Map(spec.scenes.map((s) => [s.id, s.title]));
  const rows = spec.lines.map((l) => {
    // say без ударений — подсказка синтезатору (кавычки, двоеточия), диктору не нужна.
    const read = l.say?.includes('+') ? `<br>Читать: ${stressMarks(l.say)}` : '';
    const d = dur.get(l.id);
    return `| ${l.id}.wav | ${title.get(l.scene) ?? l.scene} | ${l.text}${read} | ${d ? `≈ ${sec(d)}` : '—'} |`;
  });
  const total = [...dur.values()].reduce((a, b) => a + b, 0);
  const md = `# Текст для диктора: видео-обзор TasksFlow

Тон деловой и спокойный, без рекламного напора: ролик для руководителей.
Ориентир темпа — колонка «Темп, с» (так читает синтезатор${total ? `, всего ${sec(total)} с речи` : ''}).
Попадать точно не нужно: ролик подстроится под длину записей.

Каждая фраза — отдельный файл с именем из первой колонки. Лучше WAV или
FLAC 48 кГц, моно; MP3 и M4A тоже подойдут. Тишина по краям не мешает, её
срежут; без музыки, эффектов и шумоподавления «до вакуума». Дубль, который
не понравился, просто перезапишите тем же именем.

Ударения: TasksFlow — «Та́скс фло́у», СЕТАП — «сета́п» (ударение на «а»).

Готовые файлы — в \`output/promo/voice-live/\`, затем \`npm run promo:voice-live\`
и \`npm run promo:video\`.

| Файл | Сцена | Текст | Темп, с |
| --- | --- | --- | --- |
${rows.join('\n')}
`;
  await fs.mkdir(LIVE, { recursive: true });
  const file = path.join(LIVE, 'script.md');
  await fs.writeFile(file, md);
  console.log(md);
  console.log(`→ ${path.relative(root, file)}`);
}

/** Запись → WAV 48 кГц моно, −20 LUFS: замер, затем линейная поправка. */
async function processRecording(input, output) {
  const probe = await run('ffmpeg', ['-hide_banner', '-nostats', '-i', input, '-af', `${PRE},${LOUD}:print_format=json`, '-f', 'null', '-']);
  const json = probe.err.match(/\{[^{}]*"input_i"[^{}]*\}/g)?.pop();
  if (!json) throw new Error(`Не удалось замерить громкость: ${path.relative(root, input)}`);
  const m = JSON.parse(json);
  if (!Number.isFinite(Number(m.input_i))) throw new Error(`В записи нет звука: ${path.relative(root, input)}`);
  const measured = `measured_I=${m.input_i}:measured_TP=${m.input_tp}:measured_LRA=${m.input_lra}:measured_thresh=${m.input_thresh}:offset=${m.target_offset}:linear=true`;
  await run('ffmpeg', ['-y', '-v', 'error', '-i', input, '-af', `${PRE},${LOUD}:${measured},aresample=48000`, '-ac', '1', '-ar', '48000', '-c:a', 'pcm_s16le', output]);
  const { out } = await run('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', output]);
  const duration = Number(out.trim());
  if (!(duration > 0.2)) throw new Error(`После обрезки тишины почти ничего не осталось: ${path.relative(root, input)}`);
  return { duration: Math.round(duration * 1000) / 1000, loudness: Number(m.input_i) };
}

async function main() {
  const spec = JSON.parse(await fs.readFile(path.join(root, 'script/promo/narration.json'), 'utf8'));
  const timingFile = path.join(VOICE, 'timing.json');
  const timing = (await exists(timingFile)) ? JSON.parse(await fs.readFile(timingFile, 'utf8')) : null;
  if (args.includes('--script')) return writeScript(spec, timing);

  const found = [];
  for (const line of spec.lines) {
    const file = await recordingOf(line.id);
    if (file) found.push({ line, file });
  }
  if (!found.length) {
    console.log(`Живых записей нет (${path.relative(root, LIVE)}/<id>.wav) — остаётся синтезатор.`);
    return;
  }
  const old = new Map((timing?.lines ?? []).map((l) => [l.id, l]));
  const live = new Set(found.map((f) => f.line.id));
  const missing = [];
  for (const line of spec.lines) {
    if (live.has(line.id)) continue;
    if (!old.has(line.id) || !(await exists(path.join(VOICE, `${line.id}.wav`)))) missing.push(line.id);
  }
  if (missing.length) {
    throw new Error(`Нет ни записи, ни синтезатора для: ${missing.join(', ')}. Запишите их или запустите npm run promo:voice.`);
  }
  await fs.mkdir(VOICE, { recursive: true });
  const fresh = new Map();
  for (const { line, file } of found) {
    const r = await processRecording(file, path.join(VOICE, `${line.id}.wav`));
    const was = old.get(line.id)?.duration;
    fresh.set(line.id, { id: line.id, duration: r.duration, source: 'live' });
    const delta = was ? ` (было ${sec(was)} с)` : '';
    console.log(`${line.id.padEnd(10)} ${sec(r.duration).padStart(5)} с${delta}  ${r.loudness.toFixed(1)} → −20 LUFS  ${path.relative(root, file)}`);
  }
  const lines = spec.lines.map((l) => fresh.get(l.id) ?? { ...old.get(l.id), id: l.id });
  await fs.writeFile(timingFile, JSON.stringify({ ...(timing ?? {}), lines }, null, 2));
  const tts = spec.lines.length - fresh.size;
  console.log(`Живой голос: ${fresh.size} из ${spec.lines.length}${tts ? `, синтезатор: ${tts}` : ''}. Дальше — npm run promo:video.`);
}

await main();
