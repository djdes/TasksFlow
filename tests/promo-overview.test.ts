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
import { chapterAt, clock, pickVideoSrc } from "../client/src/public/landing/PromoVideo";
import { OVERVIEW_ROLES, OVERVIEW_WHAT, OVERVIEW_WHO, OVERVIEW_WHY } from "../client/src/public/landing/overview-content";
import { promoVideoLd } from "../client/src/public/seo";
import { render } from "../client/src/public/entry-server";

const PUBLIC = path.join(__dirname, "../client/public");
const fileOf = (url: string) => path.join(PUBLIC, url.split("?")[0]);
const versionOf = (url: string) => new URL(url, "https://x").searchParams.get("v");
const sha10 = (...files: string[]) => {
  const h = createHash("sha256");
  for (const f of files) h.update(fs.readFileSync(f));
  return h.digest("hex").slice(0, 10);
};

describe("промо-файлы и их версии", () => {
  it("ролик 1080p и 720p, субтитры и постеры на месте, ?v= — хэш всех файлов", () => {
    // Порядок — как в writeModule (script/promo/video.mjs).
    const urls = [PROMO_VIDEO.src, PROMO_VIDEO.srcSmall, PROMO_VIDEO.captions, PROMO_VIDEO.poster, PROMO_VIDEO.posterWebp];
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

describe("лендинг", () => {
  it("SSR: блок «Обзор» с видео, листовкой и экранами обеих ролей", () => {
    const html = render("/", { featuredPosts: [], totalPosts: 0 }, "https://tasksflow.ru").appHtml.replace(/<!-- -->/g, "");
    expect(html).toContain('id="overview"');
    expect(html).toContain(OVERVIEW_WHAT.slice(0, 40));
    // Ролик в разметке не указан: файл выбирается и качается только по клику.
    expect(html).not.toContain("tasksflow-overview.mp4");
    expect(html).not.toContain("tasksflow-overview-720.mp4");
    expect(html).toContain('preload="none"');
    expect(html).toContain(`src="${PROMO_VIDEO.posterWebp}"`);
    expect(html).toContain(`href="${PROMO_LEAFLET.pdf}"`);
    for (const [title] of OVERVIEW_WHY) expect(html).toContain(title);
    for (const w of OVERVIEW_WHO) expect(html).toContain(w);
    for (const role of Object.values(OVERVIEW_ROLES)) for (const p of role.points) expect(html).toContain(p);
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

  it("VideoObject: длительность ISO 8601, адреса от origin", () => {
    const ld = promoVideoLd("https://tasksflow.ru");
    expect(ld["@type"]).toBe("VideoObject");
    expect(ld.duration).toBe(`PT${Math.floor(Math.round(PROMO_VIDEO.duration) / 60)}M${Math.round(PROMO_VIDEO.duration) % 60}S`);
    expect(ld.contentUrl).toBe(`https://tasksflow.ru${PROMO_VIDEO.src}`);
    expect(ld.thumbnailUrl).toBe(`https://tasksflow.ru${PROMO_VIDEO.poster}`);
    expect(ld.uploadDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });
});
