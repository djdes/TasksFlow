/**
 * Видео-обзор в поиске: ролик — в карте сайта (Google Video sitemap), ссылки глав
 * `/?t=N` (Clip в JSON-LD, tests/promo-overview.test.ts) склеиваются с главной
 * в Яндексе (Clean-param).
 */
import express from "express";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PROMO_VIDEO } from "../client/src/public/promo-video.generated";
import { promoVideoSitemapTag, ROBOTS_CLEAN_PARAMS, setupPublicAssets } from "../server/public-assets";

const ORIGIN = "https://tasksflow.ru";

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
