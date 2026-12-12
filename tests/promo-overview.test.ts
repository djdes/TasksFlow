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
import { chapterAt, clock } from "../client/src/public/landing/PromoVideo";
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
  it("видео, субтитры и постер на месте, ?v= — хэш всех трёх", () => {
    const files = [PROMO_VIDEO.src, PROMO_VIDEO.captions, PROMO_VIDEO.poster].map(fileOf);
    for (const f of files) expect(fs.existsSync(f), f).toBe(true);
    expect(versionOf(PROMO_VIDEO.src)).toBe(sha10(...files));
    expect(versionOf(PROMO_VIDEO.poster)).toBe(versionOf(PROMO_VIDEO.src));
    // Ролик для лендинга не должен разрастаться: грузится по клику, но с телефона.
    expect(fs.statSync(fileOf(PROMO_VIDEO.src)).size).toBeLessThan(15 * 1024 * 1024);
    expect(fs.readFileSync(fileOf(PROMO_VIDEO.captions), "utf8").startsWith("WEBVTT")).toBe(true);
  });

  it("снимки интерфейса: светлый и тёмный у каждого, ?v= — хэш файла", () => {
    for (const [name, url] of Object.entries(PROMO_SHOTS)) {
      expect(fs.existsSync(fileOf(url)), url).toBe(true);
      expect(versionOf(url), name).toBe(sha10(fileOf(url)));
      if (!name.endsWith("-dark")) expect(PROMO_SHOTS).toHaveProperty(`${name}-dark`);
    }
  });

  it("листовка: PDF на 2 страницы и превью, ?v= — хэш PDF", () => {
    const pdf = fileOf(PROMO_LEAFLET.pdf);
    expect(versionOf(PROMO_LEAFLET.pdf)).toBe(sha10(pdf));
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

describe("лендинг", () => {
  it("SSR: блок «Обзор» с видео, листовкой и экранами обеих ролей", () => {
    const html = render("/", { featuredPosts: [], totalPosts: 0 }, "https://tasksflow.ru").appHtml.replace(/<!-- -->/g, "");
    expect(html).toContain('id="overview"');
    expect(html).toContain(OVERVIEW_WHAT.slice(0, 40));
    expect(html).toContain(`src="${PROMO_VIDEO.src}"`);
    expect(html).toContain('preload="none"');
    expect(html).toContain(`href="${PROMO_LEAFLET.pdf}"`);
    for (const [title] of OVERVIEW_WHY) expect(html).toContain(title);
    for (const w of OVERVIEW_WHO) expect(html).toContain(w);
    for (const role of Object.values(OVERVIEW_ROLES)) for (const p of role.points) expect(html).toContain(p);
    for (const url of Object.values(PROMO_SHOTS)) expect(html).toContain(url);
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
