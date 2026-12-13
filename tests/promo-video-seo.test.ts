/**
 * Видео-обзор в поиске: главы ролика — Clip в JSON-LD («ключевые моменты» в Google),
 * ссылки глав `/?t=N` запускают плеер с нужной секунды, ролик — в карте сайта
 * (Google Video sitemap), `t` склеивается в Яндексе (Clean-param).
 */
import express from "express";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PROMO_VIDEO } from "../client/src/public/promo-video.generated";
import { startFromSearch } from "../client/src/public/landing/PromoVideo";
import { promoVideoClips, promoVideoLd } from "../client/src/public/seo";
import { promoVideoSitemapTag, ROBOTS_CLEAN_PARAMS, setupPublicAssets } from "../server/public-assets";

const ORIGIN = "https://tasksflow.ru";

describe("главы ролика в JSON-LD (Clip)", () => {
  const clips = promoVideoClips(ORIGIN);

  it("по Clip на главу, отрезки идут подряд и не выходят за ролик", () => {
    expect(clips).toHaveLength(PROMO_VIDEO.chapters.length);
    clips.forEach((c, i) => {
      expect(c["@type"]).toBe("Clip");
      expect(c.name).toBe(PROMO_VIDEO.chapters[i].title);
      expect(Number.isInteger(c.startOffset)).toBe(true);
      expect(c.endOffset).toBeGreaterThan(c.startOffset);
      expect(c.endOffset).toBeLessThanOrEqual(PROMO_VIDEO.duration);
      if (i > 0) expect(c.startOffset).toBe(clips[i - 1].endOffset);
    });
    expect(clips[0].startOffset).toBe(0);
  });

  it("ссылка главы — та же страница с ?t=, первая — сама главная", () => {
    expect(clips[0].url).toBe(`${ORIGIN}/`);
    for (const c of clips.slice(1)) expect(c.url).toBe(`${ORIGIN}/?t=${c.startOffset}`);
    expect(promoVideoLd(ORIGIN).hasPart).toEqual(clips);
  });

  it("ссылка главы запускает плеер с её секунды", () => {
    for (const c of clips.slice(1)) {
      expect(startFromSearch(new URL(c.url).search)).toBe(c.startOffset);
    }
  });
});

describe("startFromSearch", () => {
  it("принимает только секунды внутри ролика", () => {
    expect(startFromSearch("?t=41")).toBe(41);
    expect(startFromSearch("?utm_source=x&t=9.7")).toBe(9.7);
    expect(startFromSearch("")).toBeNull();
    expect(startFromSearch("?t=")).toBeNull();
    expect(startFromSearch("?t=-5")).toBeNull();
    expect(startFromSearch("?t=1e3")).toBeNull();
    expect(startFromSearch("?t=abc")).toBeNull();
    expect(startFromSearch(`?t=${Math.ceil(PROMO_VIDEO.duration)}`)).toBeNull();
  });
});

describe("ролик в карте сайта", () => {
  it("тег video:video с превью, файлом, длительностью в секундах и датой", () => {
    const tag = promoVideoSitemapTag(ORIGIN);
    expect(tag).toContain(`<video:thumbnail_loc>${ORIGIN}${PROMO_VIDEO.poster}</video:thumbnail_loc>`);
    expect(tag).toContain(`<video:content_loc>${ORIGIN}${PROMO_VIDEO.src}</video:content_loc>`);
    expect(tag).toContain(`<video:duration>${Math.round(PROMO_VIDEO.duration)}</video:duration>`);
    expect(tag).toContain(`<video:publication_date>${PROMO_VIDEO.published}</video:publication_date>`);
    // Описание — без markdown-звёздочек и сырых спецсимволов XML.
    const desc = tag.match(/<video:description>(.*?)<\/video:description>/)![1];
    expect(desc).not.toMatch(/[*<>]|&(?!amp;|lt;|gt;|quot;)/);
    expect(desc.length).toBeLessThanOrEqual(2048);
  });

  it("Clean-param склеивает ?t= с главной", () => {
    expect(ROBOTS_CLEAN_PARAMS.split("&")).toContain("t");
  });
});

describe("GET /sitemap.xml", () => {
  let base = "";
  let close: () => void = () => {};
  beforeAll(async () => {
    const app = express();
    setupPublicAssets(app);
    const server = app.listen(0);
    await new Promise((r) => server.once("listening", r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    close = () => server.close();
  });
  afterAll(() => close());

  it("ролик — внутри <url> главной, пространство имён video объявлено", async () => {
    const xml = await (await fetch(`${base}/sitemap.xml`)).text();
    expect(xml).toContain('xmlns:video="http://www.google.com/schemas/sitemap-video/1.1"');
    const home = xml.split("<url>").find((u) => /<loc>[^<]*\/<\/loc>/.test(u))!;
    expect(home).toContain("<video:video>");
    expect(xml.match(/<video:video>/g)).toHaveLength(1);
  });
});
