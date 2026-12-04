/**
 * robots.txt: склейка рекламных меток в Яндексе (Clean-param) и прежние запреты.
 */
import express from "express";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildRobotsTxt, ROBOTS_CLEAN_PARAMS, setupPublicAssets } from "../server/public-assets";

describe("buildRobotsTxt", () => {
  const txt = buildRobotsTxt("https://tasksflow.ru");

  it("склеивает метки рекламы и ysclid для Яндекса", () => {
    const line = txt.split("\n").find((l) => l.startsWith("Clean-param:"));
    expect(line).toBe(`Clean-param: ${ROBOTS_CLEAN_PARAMS} /`);
    for (const p of ["utm_source", "utm_campaign", "yclid", "ysclid", "gclid"]) {
      expect(ROBOTS_CLEAN_PARAMS.split("&")).toContain(p);
    }
    // Яндекс: не длиннее 500 символов
    expect(line!.length).toBeLessThanOrEqual(500);
  });

  it("сохраняет запреты кабинета и ссылку на карту сайта", () => {
    for (const rule of ["/dashboard", "/admin", "/account", "/api"]) {
      expect(txt).toContain(`Disallow: ${rule}\n`);
    }
    expect(txt).toContain("Sitemap: https://tasksflow.ru/sitemap.xml");
    expect(txt).toContain("Content-Signal: search=yes, ai-input=yes, ai-train=no");
  });
});

describe("GET /robots.txt", () => {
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

  it("отдаёт текст с Clean-param", async () => {
    const res = await fetch(`${base}/robots.txt`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toMatch(/text\/plain/);
    expect(await res.text()).toMatch(/^Clean-param: .+ \/$/m);
  });
});
