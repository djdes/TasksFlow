/**
 * Блок «Обзор» на лендинге и промо-материалы (script/promo): файлы на месте,
 * ?v= в адресах совпадает с содержимым (статика кэшируется на год — без этого
 * новый ролик или снимок не дошёл бы до браузера), главы видео согласованы,
 * SSR рендерит обе роли, видео есть в JSON-LD.
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { PROMO_VIDEO } from "../client/src/public/promo-video.generated";
import { PROMO_SHOTS } from "../client/src/public/promo-shots.generated";
import { PROMO_LEAFLET } from "../client/src/public/promo-leaflet.generated";
import { canPlayLoop, chapterAt, clock, pickVideoSrc, startFromUrl } from "../client/src/public/landing/PromoVideo";
import {
  OVERVIEW_ROLES,
  OVERVIEW_TAGLINE,
  OVERVIEW_TITLE,
  OVERVIEW_WHAT,
  OVERVIEW_WHO,
  OVERVIEW_WHO_LEAD,
  OVERVIEW_WHO_NOTE,
  OVERVIEW_WHY,
  plain,
  richParts,
} from "../client/src/public/landing/overview-content";
import { promoVideoClips, promoVideoLd } from "../client/src/public/seo";
import { SETAP, SETAP_SITE, setap } from "../script/promo/setap";
import { render } from "../client/src/public/entry-server";

const PUBLIC = path.join(__dirname, "../client/public");
const fileOf = (url: string) => path.join(PUBLIC, url.split("?")[0]);
const versionOf = (url: string) => new URL(url, "https://x").searchParams.get("v");
/** Все тексты «Обзора» с разметкой **жирного**. */
const RICH_TEXTS = [
  OVERVIEW_TITLE,
  OVERVIEW_WHAT,
  OVERVIEW_WHO_LEAD,
  OVERVIEW_WHO_NOTE,
  ...OVERVIEW_WHY.map(([, text]) => text),
  ...Object.values(OVERVIEW_ROLES).flatMap((r) => r.points),
];
/** Текст с **жирным** есть в HTML: обычные куски — как есть, жирные — в <strong>. */
const expectRich = (html: string, text: string) => {
  for (const p of richParts(text)) expect(html).toContain(p.bold ? `<strong>${p.text}</strong>` : p.text);
};
/** Ширина и высота видеодорожки MP4 — из её tkhd (числа 16.16). */
const mp4Size = (buf: Buffer): [number, number] | null => {
  for (let i = buf.indexOf("tkhd"); i >= 0; i = buf.indexOf("tkhd", i + 4)) {
    const at = i + 4 + (buf[i + 4] === 1 ? 88 : 76);
    const w = buf.readUInt32BE(at) / 65536;
    const h = buf.readUInt32BE(at + 4) / 65536;
    if (w && h) return [w, h];
  }
  return null;
};
const sha10 = (...files: string[]) => {
  const h = createHash("sha256");
  for (const f of files) h.update(fs.readFileSync(f));
  return h.digest("hex").slice(0, 10);
};

describe("промо-файлы и их версии", () => {
  it("ролик 1080p и 720p, субтитры, постеры и живой постер на месте, ?v= — хэш всех файлов", () => {
    // Порядок — как в writeModule (script/promo/video.mjs).
    const urls = [PROMO_VIDEO.src, PROMO_VIDEO.srcSmall, PROMO_VIDEO.captions, PROMO_VIDEO.poster, PROMO_VIDEO.posterWebp, PROMO_VIDEO.loop];
    const files = urls.map(fileOf);
    for (const f of files) expect(fs.existsSync(f), f).toBe(true);
    const v = sha10(...files);
    for (const u of urls) expect(versionOf(u), u).toBe(v);
    // Ролики не должны разрастаться: грузятся по клику, но и с телефона.
    const big = fs.statSync(fileOf(PROMO_VIDEO.src)).size;
    const small = fs.statSync(fileOf(PROMO_VIDEO.srcSmall)).size;
    expect(big).toBeLessThan(8 * 1024 * 1024);
    expect(small).toBeLessThan(big);
    expect(Math.abs(big / 1024 / 1024 - PROMO_VIDEO.sizeMb)).toBeLessThan(0.1);
    expect(Math.abs(small / 1024 / 1024 - PROMO_VIDEO.sizeMbSmall)).toBeLessThan(0.1);
    // Постер на странице — WebP, лёгкий; JPG — только для JSON-LD.
    expect(fs.statSync(fileOf(PROMO_VIDEO.posterWebp)).size).toBeLessThan(150 * 1024);
    expect(fs.readFileSync(fileOf(PROMO_VIDEO.captions), "utf8").startsWith("WEBVTT")).toBe(true);
    // Живой постер играет сам, когда плеер на виду, — он обязан быть лёгким.
    const loop = fs.statSync(fileOf(PROMO_VIDEO.loop)).size;
    expect(loop).toBeLessThan(400 * 1024);
    expect(Math.abs(loop / 1024 - PROMO_VIDEO.loopKb)).toBeLessThan(1);
  });

  it("вертикальные ролики 9:16: 1080×1920, лёгкие, заголовок — коротко и по-деловому", () => {
    const code = fs.readFileSync(path.join(__dirname, "../script/promo/video.mjs"), "utf8");
    const block = code.match(/const SHORTS = \[([\s\S]*?)\n\];/)?.[1] ?? "";
    const ids = [...block.matchAll(/id: '([a-z-]+)'/g)].map((m) => m[1]);
    expect(ids).toEqual(["photo", "reminders", "journals"]);
    for (const id of ids) {
      const file = path.join(PUBLIC, "promo", `tasksflow-short-${id}.mp4`);
      expect(fs.existsSync(file), file).toBe(true);
      const buf = fs.readFileSync(file);
      expect(buf.length, file).toBeLessThan(4 * 1024 * 1024);
      expect(mp4Size(buf), file).toEqual([1080, 1920]);
    }
    // Две строки над устройством; без премии, WeSetup и разговорного тона.
    const hooks = [...block.matchAll(/hook: '([^']+)'/g)].map((m) => m[1].replace(/<[^>]+>/g, "").replace(/&nbsp;/g, " "));
    expect(hooks).toHaveLength(ids.length);
    for (const h of hooks) {
      expect(h.length, h).toBeLessThanOrEqual(50);
      expect(h, h).not.toMatch(/преми|WeSetup|проверишь|знакомо\?/i);
    }
  });

  it("снимки интерфейса: светлый и тёмный, полный и малый вариант, ?v= — хэш файла", () => {
    for (const [name, shot] of Object.entries(PROMO_SHOTS)) {
      const variants = shot.srcSet.split(", ").map((part) => part.split(" ")[0]);
      expect(variants, name).toHaveLength(2);
      expect(variants[1], name).toBe(shot.src);
      for (const url of variants) {
        expect(fs.existsSync(fileOf(url)), url).toBe(true);
        expect(versionOf(url), url).toBe(sha10(fileOf(url)));
      }
      // Малый вариант — правда меньше.
      expect(fs.statSync(fileOf(variants[0])).size, name).toBeLessThan(fs.statSync(fileOf(shot.src)).size);
      if (!name.endsWith("-dark")) expect(PROMO_SHOTS).toHaveProperty(`${name}-dark`);
    }
  });

  it("листовка: PDF на 2 страницы и маленькие превью, ?v= — хэш PDF и превью", () => {
    const pdf = fileOf(PROMO_LEAFLET.pdf);
    const previews = PROMO_LEAFLET.pages.map(fileOf);
    expect(versionOf(PROMO_LEAFLET.pdf)).toBe(sha10(pdf, ...previews));
    for (const p of PROMO_LEAFLET.pages) expect(versionOf(p)).toBe(versionOf(PROMO_LEAFLET.pdf));
    for (const f of previews) expect(fs.statSync(f).size, f).toBeLessThan(20 * 1024);
    const text = fs.readFileSync(pdf).toString("latin1");
    expect(text.startsWith("%PDF-")).toBe(true);
    expect(text.match(/\/Type\s*\/Page[^s]/g)).toHaveLength(2);
    expect(PROMO_LEAFLET.pages).toHaveLength(2);
    for (const p of PROMO_LEAFLET.pages) expect(fs.existsSync(fileOf(p)), p).toBe(true);
    expect(Math.abs(fs.statSync(pdf).size / 1024 - PROMO_LEAFLET.sizeKb)).toBeLessThan(1);
  });
});

describe("главы видео", () => {
  const { chapters, duration } = PROMO_VIDEO;

  it("с нуля, по возрастанию и внутри ролика", () => {
    expect(chapters[0].start).toBe(0);
    for (let i = 1; i < chapters.length; i++) expect(chapters[i].start).toBeGreaterThan(chapters[i - 1].start);
    expect(chapters[chapters.length - 1].start).toBeLessThan(duration);
  });

  it("chapterAt: текущая глава по времени, граница — уже следующая", () => {
    expect(chapterAt(0)).toBe(0);
    expect(chapterAt(chapters[1].start - 0.5)).toBe(0);
    expect(chapterAt(chapters[1].start)).toBe(1);
    expect(chapterAt(duration)).toBe(chapters.length - 1);
  });

  it("clock: минуты и секунды", () => {
    expect(clock(0)).toBe("0:00");
    expect(clock(9.9)).toBe("0:09");
    expect(clock(93)).toBe("1:33");
    expect(clock(-1)).toBe("0:00");
  });
});

describe("какой ролик играть", () => {
  it("ПК — 1080p, телефон — 720p", () => {
    expect(pickVideoSrc(1440)).toBe(PROMO_VIDEO.src);
    expect(pickVideoSrc(768)).toBe(PROMO_VIDEO.src);
    expect(pickVideoSrc(767)).toBe(PROMO_VIDEO.srcSmall);
    expect(pickVideoSrc(390)).toBe(PROMO_VIDEO.srcSmall);
  });

  it("экономия трафика и медленная сеть — 720p и на ПК", () => {
    expect(pickVideoSrc(1440, { saveData: true })).toBe(PROMO_VIDEO.srcSmall);
    for (const t of ["slow-2g", "2g", "3g"]) expect(pickVideoSrc(1440, { effectiveType: t }), t).toBe(PROMO_VIDEO.srcSmall);
    expect(pickVideoSrc(1440, { effectiveType: "4g", saveData: false })).toBe(PROMO_VIDEO.src);
    expect(pickVideoSrc(1440, null)).toBe(PROMO_VIDEO.src);
  });
});

describe("глава из поиска и живой постер", () => {
  it("startFromUrl: ?t=41 — секунда старта; мусор, ноль и хвост ролика — 0", () => {
    expect(startFromUrl("?t=41")).toBe(41);
    expect(startFromUrl("?utm_source=ya&t=9.7")).toBe(9.7);
    for (const bad of ["", "?t=", "?t=0", "?t=-5", "?t=1e3", "?t=abc", "?t=41s", `?t=${Math.ceil(PROMO_VIDEO.duration)}`]) {
      expect(startFromUrl(bad), bad).toBe(0);
    }
  });

  it("canPlayLoop: без движения, при экономии трафика и на медленной сети — картинка", () => {
    expect(canPlayLoop(undefined, false)).toBe(true);
    expect(canPlayLoop({ effectiveType: "4g" }, false)).toBe(true);
    expect(canPlayLoop(undefined, true)).toBe(false);
    expect(canPlayLoop({ saveData: true }, false)).toBe(false);
    expect(canPlayLoop({ effectiveType: "3g" }, false)).toBe(false);
  });

  it("главы — «ключевые моменты» (Clip): адрес /?t=начало, конец — начало следующей", () => {
    const clips = promoVideoClips("https://tasksflow.ru");
    expect(clips).toHaveLength(PROMO_VIDEO.chapters.length);
    clips.forEach((c, i) => {
      expect(c["@type"]).toBe("Clip");
      expect(c.name).toBe(PROMO_VIDEO.chapters[i].title);
      expect(c.url).toBe(`https://tasksflow.ru/?t=${c.startOffset}`);
      expect(c.endOffset).toBeGreaterThan(c.startOffset);
      if (i > 0) expect(c.startOffset).toBe(clips[i - 1].endOffset);
      // Ссылка из выдачи открывает ролик ровно с этой главы.
      expect(startFromUrl(`?t=${c.startOffset}`)).toBe(i === 0 ? 0 : c.startOffset);
    });
    expect(clips.at(-1)!.endOffset).toBe(Math.round(PROMO_VIDEO.duration));
    expect(promoVideoLd("https://tasksflow.ru").hasPart).toEqual(clips);
  });

  it("og:video на главной — лёгкий 720p, мессенджеры играют его в превью", () => {
    const head = render("/", { featuredPosts: [], totalPosts: 0 }, "https://tasksflow.ru").head;
    expect(head).toContain(`<meta property="og:video" content="https://tasksflow.ru${PROMO_VIDEO.srcSmall}" />`);
    expect(head).toContain('<meta property="og:video:type" content="video/mp4" />');
    expect(head).toContain('<meta property="og:video:width" content="1280" />');
  });
});

describe("лендинг", () => {
  it("SSR: блок «Обзор» с видео, листовкой и экранами обеих ролей", () => {
    const html = render("/", { featuredPosts: [], totalPosts: 0 }, "https://tasksflow.ru").appHtml.replace(/<!-- -->/g, "");
    expect(html).toContain('id="overview"');
    // Суть сервиса — «мониторинг производственных процессов», заголовок с акцентом цветом.
    expect(html).toContain(OVERVIEW_TAGLINE);
    for (const p of richParts(OVERVIEW_TITLE)) expect(html).toContain(p.bold ? `<span class="text-primary">${p.text}</span>` : p.text);
    expectRich(html, OVERVIEW_WHAT);
    // Ролик в разметке не указан: файл выбирается и качается только по клику.
    expect(html).not.toContain("tasksflow-overview.mp4");
    expect(html).not.toContain("tasksflow-overview-720.mp4");
    expect(html).toContain('preload="none"');
    expect(html).toContain(`src="${PROMO_VIDEO.posterWebp}"`);
    expect(html).toContain(`href="${PROMO_LEAFLET.pdf}"`);
    for (const [title, text] of OVERVIEW_WHY) {
      expect(html).toContain(title);
      expectRich(html, text);
    }
    for (const w of OVERVIEW_WHO) expect(html).toContain(w);
    expectRich(html, OVERVIEW_WHO_LEAD);
    expectRich(html, OVERVIEW_WHO_NOTE);
    for (const role of Object.values(OVERVIEW_ROLES)) for (const p of role.points) expectRich(html, p);
    // Звёздочки разметки до страницы не доходят.
    expect(html).not.toContain("**");
    for (const shot of Object.values(PROMO_SHOTS)) {
      expect(html).toContain(`src="${shot.src}"`);
      expect(html).toContain(`srcSet="${shot.srcSet}"`);
    }
    for (const p of PROMO_LEAFLET.pages) expect(html).toContain(p);
    // Экран после ролика появляется только по событию ended.
    expect(html).not.toContain("ov-end");
    // Неактивная вкладка есть в разметке, но скрыта.
    expect(html).toMatch(/id="ov-panel-worker"[^>]*hidden/);
  });

  it("первый экран и блоки — про мониторинг; премия — только опцией в тарифах", () => {
    const html = render("/", { featuredPosts: [], totalPosts: 0 }, "https://tasksflow.ru").appHtml.replace(/<!-- -->/g, "");
    const h1 = html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/)?.[1] ?? "";
    expect(h1).toContain("Напоминаем каждому.");
    expect(h1).toContain("Показываем результат.");
    expect(html).toContain("при проверке выясняется обратное");
    // Не разговорно и не «в полях»: деловой тон, как у «Обзора».
    expect(html).not.toMatch(/Контролируйте смену|«в полях»|сделал, честно|кто молодец/);
    // Премия — одна строка в составе тарифа, без сумм на макетах («Премиум» — название тарифа).
    expect(html.match(/преми(?!ум)/gi) ?? []).toHaveLength(1);
    expect(html).not.toMatch(/\+\d+\s*₽/);
    expect(html).toContain("Запись внесена");
  });

  it("VideoObject: длительность ISO 8601, адреса от origin", () => {
    const ld = promoVideoLd("https://tasksflow.ru");
    expect(ld["@type"]).toBe("VideoObject");
    expect(ld.duration).toBe(`PT${Math.floor(Math.round(PROMO_VIDEO.duration) / 60)}M${Math.round(PROMO_VIDEO.duration) % 60}S`);
    expect(ld.contentUrl).toBe(`https://tasksflow.ru${PROMO_VIDEO.src}`);
    expect(ld.thumbnailUrl).toBe(`https://tasksflow.ru${PROMO_VIDEO.poster}`);
    expect(ld.uploadDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(ld.name).toContain(OVERVIEW_TAGLINE.toLowerCase());
    expect(ld.description).toBe(plain(OVERVIEW_WHAT));
    expect(ld.description).not.toContain("*");
  });
});

describe("тон текстов «Обзора» и ролика", () => {
  const narration = JSON.parse(fs.readFileSync(path.join(__dirname, "../script/promo/narration.json"), "utf8")) as {
    lines: { text: string; say?: string }[];
  };
  const texts = [...RICH_TEXTS, ...narration.lines.flatMap((l) => [l.text, l.say ?? ""])];

  it("деловой (B2B): без разговорного «а проверишь — нет» и «знакомо?»", () => {
    for (const t of texts) expect(t, t).not.toMatch(/проверишь|знакомо\?|жмёт|нажал/i);
  });

  it("премия — опция компании, не суть сервиса: в текстах и озвучке её нет", () => {
    for (const t of texts) expect(t, t).not.toMatch(/преми/i);
  });
});

describe("СЕТАП в ролике и листовке", () => {
  const narration = JSON.parse(fs.readFileSync(path.join(__dirname, "../script/promo/narration.json"), "utf8")) as {
    lines: { id: string; text: string; say?: string }[];
  };
  const read = (file: string) => fs.readFileSync(path.join(__dirname, "..", file), "utf8");

  it("в субтитрах и озвучке — «СЕТАП» с ударением на «а», не WeSetup", () => {
    for (const l of narration.lines) {
      expect(l.text, l.id).not.toContain("WeSetup");
      expect(l.say ?? "", l.id).not.toMatch(/WeSetup|ви\s+с\+?етап|с\+етап/i);
    }
    const line = narration.lines.find((l) => l.text.includes(SETAP));
    expect(line, "фраза про журналы").toBeDefined();
    expect(line?.say).toContain("сет+ап");
  });

  it("озвучка без латиницы, у слова через дефис ударение в каждой части", () => {
    // Такого слова нет в словаре синтезатора: без «+» он читает его без ударения.
    for (const l of narration.lines) {
      const spoken = l.say ?? l.text;
      expect(spoken, l.id).not.toMatch(/[A-Za-z]/);
      for (const word of spoken.match(/[а-яё+]+(?:-[а-яё+]+)+/gi) ?? []) {
        for (const part of word.split("-")) expect(part, `${l.id}: ${word}`).toContain("+");
      }
    }
  });

  it("листовка: WeSetup → «СЕТАП (wesetup.ru)», жирное на месте; лендинг не меняется", () => {
    const text = setap(OVERVIEW_WHAT);
    expect(text).not.toContain("WeSetup");
    expect(text).toContain(`**${SETAP}** (${SETAP_SITE})`);
    expect(richParts(text).filter((p) => p.bold).map((p) => p.text)).toContain(SETAP);
    expect(OVERVIEW_WHAT).toContain("WeSetup");
  });

  it("на экране ролика и в листовке WeSetup нет — только в комментариях", () => {
    for (const file of ["script/promo/video.html", "script/promo/leaflet.ts"]) {
      const code = read(file)
        .replace(/<!--[\s\S]*?-->/g, "")
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .replace(/^\s*\/\/.*$/gm, "");
      expect(code, file).not.toContain("WeSetup");
    }
    const video = read("script/promo/video.html");
    expect(video).toContain(`<b>${SETAP}</b>${SETAP_SITE}`);
    expect(video).toContain(`'Интеграция с ${SETAP}', '${SETAP_SITE}'`);
  });

  it("ролик — в палитре лендинга: светлый фон, а не тёмный со свечением, как у WeSetup", () => {
    const bg = read("script/promo/video.html").match(/--bg:\s*#([0-9a-f]{6})/i)?.[1];
    expect(bg, "--bg в :root").toBeDefined();
    const [r, g, b] = [0, 2, 4].map((i) => parseInt(bg!.slice(i, i + 2), 16) / 255);
    expect(0.2126 * r + 0.7152 * g + 0.0722 * b).toBeGreaterThan(0.9);
  });
});

describe("тексты «Обзора»: разметка **жирного**", () => {
  it("richParts делит текст на обычные и жирные куски, plain убирает звёздочки", () => {
    expect(richParts("Сервис **сам напоминает** каждому")).toEqual([
      { text: "Сервис ", bold: false },
      { text: "сам напоминает", bold: true },
      { text: " каждому", bold: false },
    ]);
    expect(richParts("**нет?**")).toEqual([{ text: "нет?", bold: true }]);
    expect(plain("А с **WeSetup** — **журналы**")).toBe("А с WeSetup — журналы");
  });

  it("richParts не даёт тире начать строку, а «а», «с», «и» — повиснуть в её конце", () => {
    const nb = "\u00A0";
    expect(richParts("А с **WeSetup** — **журналы**")).toEqual([
      { text: `А${nb}с${nb}`, bold: false },
      { text: "WeSetup", bold: true },
      { text: `${nb}— `, bold: false },
      { text: "журналы", bold: true },
    ]);
    expect(richParts("**Руководитель — на компьютере**")[0].text).toBe(`Руководитель${nb}— на компьютере`);
    expect(richParts("Снял фото, нажал «Готово» — и всё")[0].text).toBe(`Снял фото, нажал «Готово»${nb}— и${nb}всё`);
    // Слова длиннее буквы и пробел после тире не трогаем.
    expect(richParts("Видит только свои задачи")[0].text).toBe("Видит только свои задачи");
  });

  it("звёздочки парные, жирное есть и не пустое", () => {
    for (const t of RICH_TEXTS) {
      expect((t.match(/\*\*/g) ?? []).length % 2, t).toBe(0);
      expect(t, t).not.toMatch(/\*\*\s*\*\*/);
      expect(t.replace(/\*\*/g, ""), t).not.toContain("*");
    }
    expect(richParts(OVERVIEW_WHAT).some((p) => p.bold)).toBe(true);
  });
});
