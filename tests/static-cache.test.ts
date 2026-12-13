/**
 * Кэш статики (server/static-cache.ts). Файлы Vite и адреса «Обзора» с ?v= кэшируются на год.
 * Прямые ссылки на ролик и листовку без ?v= пересылают клиентам, а файлы пересобираются
 * под тем же именем. Поэтому такую ссылку браузер сверяет с сервером, а не показывает
 * старую копию из кэша.
 *
 * supertest, а не fetch: fetch из Node к запросу с If-None-Match сам добавляет
 * Cache-Control: no-cache, и сервер честно отдаёт файл заново. Браузер при сверке так не делает.
 */
import express from "express";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { staticOptions } from "../server/static-cache";

const FILES = ["promo/tasksflow-leaflet.pdf", "assets/index-Bh37p_Mr.js", "logo.png", "sw.js", "index.html"];

describe("Cache-Control статики", () => {
  const app = express();
  let dir = "";

  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "tf-static-"));
    for (const f of FILES) {
      fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
      fs.writeFileSync(path.join(dir, f), f);
    }
    app.use(express.static(dir, staticOptions()));
  });

  afterAll(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const cacheControl = async (url: string) => (await request(app).get(url)).headers["cache-control"];

  it("ролик и листовка с ?v= — на год, адрес неизменен", async () => {
    expect(await cacheControl("/promo/tasksflow-leaflet.pdf?v=a4a3a95b64")).toBe(
      "public, max-age=31536000, immutable",
    );
  });

  it("прямая ссылка без ?v= сверяется с сервером: 304, пока файл тот же", async () => {
    const res = await request(app).get("/promo/tasksflow-leaflet.pdf");
    expect(res.status).toBe(200);
    expect(res.headers["cache-control"]).toBe("public, no-cache");
    const etag = res.headers.etag;
    expect(etag).toBeTruthy();
    const again = await request(app).get("/promo/tasksflow-leaflet.pdf").set("If-None-Match", etag);
    expect(again.status).toBe(304);
  });

  it("пустой ?v= — как прямая ссылка", async () => {
    expect(await cacheControl("/promo/tasksflow-leaflet.pdf?v=")).toBe("public, no-cache");
  });

  it("прежние правила не меняются", async () => {
    expect(await cacheControl("/assets/index-Bh37p_Mr.js")).toBe("public, max-age=31536000, immutable");
    expect(await cacheControl("/index.html")).toBe("no-cache, no-store, must-revalidate");
    expect(await cacheControl("/sw.js")).toBe("no-cache");
    expect(await cacheControl("/logo.png")).toBe("public, max-age=31536000");
  });
});
