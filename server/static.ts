import express, { type Express } from "express";
import fs from "fs";
import path from "path";
import { setupPublicSsrProd } from "./ssr";
import { setupPublicAssets } from "./public-assets";
import { staticOptions } from "./static-cache";
import { isCabinetRoute } from "../shared/cabinet-routes";

export function serveStatic(app: Express) {
  const distPath = path.resolve(__dirname, "public");
  if (!fs.existsSync(distPath)) {
    throw new Error(
      `Could not find the build directory: ${distPath}, make sure to build the client first`,
    );
  }

  // SSR публичных страниц (/, /blog...) — ДО express.static, иначе static
  // с index:'index.html' отдал бы SPA index.html на "/". Регистрируем
  // GET-роуты первыми; всё остальное (assets, /login, /dashboard) идёт
  // дальше по цепочке.
  setupPublicAssets(app); // /og/:slug.svg, /sitemap.xml, /robots.txt
  setupPublicSsrProd(app);

  // Статика: assets/* — на год immutable, HTML — без кэша, promo/* с ?v= — на год,
  // без ?v= — со сверкой; правила и пояснения — server/static-cache.ts.
  app.use(express.static(distPath, staticOptions()));

  app.use("/api", (_req, res) => {
    res.status(404).json({ message: "API endpoint not found" });
  });

  // fall through to index.html if the file doesn't exist
  // Адрес, которого нет ни у сервера, ни у кабинета, — 404 с той же оболочкой:
  // человек видит «Страница не найдена», поисковик не получает «мягкий 404».
  app.use("*", (req, res) => {
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    if (!isCabinetRoute(req.baseUrl || req.path)) res.status(404);
    res.sendFile(path.resolve(distPath, "index.html"));
  });
}
