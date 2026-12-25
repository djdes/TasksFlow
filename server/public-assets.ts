/**
 * Публичные ассеты/служебные эндпоинты, не требующие React-SSR:
 *   GET /og/:slug.svg  — обложка статьи (SVG), /og/:slug.png — она же для og:image
 *   GET /sitemap.xml   — карта сайта (лендинг + блог + категории + статьи)
 *   GET /robots.txt    — robots + ссылка на sitemap
 *   GET /llms.txt      — описание сайта для ИИ-помощников (server/llms-txt.ts)
 *   GET /<ключ>.txt    — ключ IndexNow (server/indexnow.ts)
 *
 * Регистрируются и в dev, и в prod (вызываются из vite.ts / static.ts).
 */
import type { Express, Request, Response } from "express";
import { getAllPosts, getPost } from "./blog";
import { coverSvg, coverPng } from "./og-cover";
import { CLUSTERS } from "@shared/blog-clusters";
import { getPublicTasksflowBaseUrl } from "./public-urls";
import { LEGAL_DOCS } from "../client/src/public/legal";
import { INDUSTRIES, INDUSTRIES_PATH, INDUSTRY_BY_SLUG, industryPath } from "../client/src/public/industries";
import { buildLlmsTxt } from "./llms-txt";
import { indexNowKey } from "./indexnow";
import { PROMO_VIDEO } from "../client/src/public/promo-video.generated";
import { OVERVIEW_TAGLINE, OVERVIEW_WHAT, plain } from "../client/src/public/landing/overview-content";

const xmlEscape = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/**
 * Видео-обзор главной в карте сайта (Google Video sitemap): робот узнаёт о ролике,
 * не запуская плеер — файл на странице грузится только по клику (preload="none").
 * Тексты — те же, что в JSON-LD (`promoVideoLd`).
 */
export function promoVideoSitemapTag(origin: string): string {
  return (
    `<video:video>` +
    `<video:thumbnail_loc>${xmlEscape(origin + PROMO_VIDEO.poster)}</video:thumbnail_loc>` +
    `<video:title>${xmlEscape(`Обзор TasksFlow: ${OVERVIEW_TAGLINE.toLowerCase()}`)}</video:title>` +
    `<video:description>${xmlEscape(plain(OVERVIEW_WHAT))}</video:description>` +
    `<video:content_loc>${xmlEscape(origin + PROMO_VIDEO.src)}</video:content_loc>` +
    `<video:duration>${Math.round(PROMO_VIDEO.duration)}</video:duration>` +
    `<video:publication_date>${PROMO_VIDEO.published}</video:publication_date>` +
    `<video:family_friendly>yes</video:family_friendly>` +
    `</video:video>`
  );
}

export function setupPublicAssets(app: Express): void {
  // Обложка статьи: /og/:slug.svg — для страниц сайта, /og/:slug.png — для
  // og:image (мессенджеры и соцсети SVG в превью не показывают).
  const pngCache = new Map<string, Buffer>();
  app.get("/og/:file", async (req: Request, res: Response) => {
    const file = req.params.file || "";
    const wantPng = /\.png$/.test(file);
    const slug = file.replace(/\.(svg|png)$/, "");
    const post = getPost(slug);
    // Обложка отрасли: /og/otrasli-<slug>.png — заголовок страницы отрасли.
    const industry = slug.startsWith("otrasli-") ? INDUSTRY_BY_SLUG.get(slug.slice("otrasli-".length)) : undefined;
    const cover = {
      title: post?.title || industry?.h1 || "Мониторинг производственных процессов",
      cluster: post?.cluster || (industry ? "otrasli" : "upravlenie"),
      // Неизвестный адрес — общая обложка: кэш не растёт от случайных slug.
      slug: post || industry ? slug : "default",
    };
    if (wantPng) {
      try {
        let png = pngCache.get(cover.slug);
        if (!png) {
          png = await coverPng(cover);
          pngCache.set(cover.slug, png);
        }
        res
          .status(200)
          .set({ "Content-Type": "image/png", "Cache-Control": "public, max-age=86400" })
          .end(png);
        return;
      } catch (err) {
        console.error("[og] PNG не собран, отдаю SVG:", err);
      }
    }
    res
      .status(200)
      .set({
        "Content-Type": "image/svg+xml; charset=utf-8",
        "Cache-Control": wantPng ? "no-store" : "public, max-age=86400",
      })
      .end(coverSvg({ ...cover, slug }));
  });

  app.get("/sitemap.xml", (req: Request, res: Response) => {
    const origin = getPublicTasksflowBaseUrl(req);
    const posts = getAllPosts();
    const urls: { loc: string; priority: string; changefreq: string; lastmod?: string; extra?: string }[] = [
      { loc: `${origin}/`, priority: "1.0", changefreq: "weekly", extra: promoVideoSitemapTag(origin) },
      { loc: `${origin}/blog`, priority: "0.8", changefreq: "daily" },
      { loc: `${origin}/app`, priority: "0.6", changefreq: "monthly" },
      // Отрасли: раздел и страница каждой отрасли.
      { loc: `${origin}${INDUSTRIES_PATH}`, priority: "0.7", changefreq: "monthly" },
      ...INDUSTRIES.map((it) => ({
        loc: `${origin}${industryPath(it.slug)}`,
        priority: "0.8",
        changefreq: "monthly",
      })),
      // Юридические документы: поисковики и проверяющие должны их находить.
      ...LEGAL_DOCS.map(({ slug }) => ({
        loc: `${origin}/${slug}`,
        priority: "0.3",
        changefreq: "yearly",
      })),
      ...CLUSTERS.map((c) => ({
        loc: `${origin}/blog/category/${c.key}`,
        priority: "0.6",
        changefreq: "weekly",
      })),
      ...posts.map((p) => ({
        loc: `${origin}/blog/${p.slug}`,
        priority: "0.7",
        changefreq: "monthly",
        lastmod: p.date,
      })),
    ];
    const xml =
      `<?xml version="1.0" encoding="UTF-8"?>\n` +
      `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:video="http://www.google.com/schemas/sitemap-video/1.1">\n` +
      urls
        .map(
          (u) =>
            `  <url><loc>${u.loc}</loc>` +
            (u.lastmod ? `<lastmod>${u.lastmod}</lastmod>` : "") +
            `<changefreq>${u.changefreq}</changefreq><priority>${u.priority}</priority>${u.extra ?? ""}</url>`,
        )
        .join("\n") +
      `\n</urlset>\n`;
    res.status(200).set({ "Content-Type": "application/xml; charset=utf-8" }).end(xml);
  });

  // Без этого маршрута адрес отдавал оболочку кабинета (HTML с кодом 200).
  app.get("/llms.txt", (req: Request, res: Response) => {
    const body = buildLlmsTxt(getPublicTasksflowBaseUrl(req), getAllPosts());
    res
      .status(200)
      .set({ "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "public, max-age=3600" })
      .end(body);
  });

  // Ключ IndexNow: Яндекс и Bing скачивают его, чтобы убедиться, что адреса
  // присылает владелец сайта. Без маршрута адрес отдал бы оболочку кабинета.
  app.get(`/${indexNowKey()}.txt`, (_req: Request, res: Response) => {
    res
      .status(200)
      .set({ "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "public, max-age=3600" })
      .end(indexNowKey());
  });

  app.get("/robots.txt", (req: Request, res: Response) => {
    const origin = getPublicTasksflowBaseUrl(req);
    res.status(200).set({ "Content-Type": "text/plain; charset=utf-8" }).end(buildRobotsTxt(origin));
  });
}

/**
 * Метки рекламы и переходов, которые Яндекс склеивает с чистым адресом
 * (`Clean-param`): без неё `/?utm_source=tg` и `/?ysclid=…` (Яндекс дописывает
 * его к ссылкам из выдачи) — отдельные страницы-дубли в индексе. Google
 * директиву пропускает. Параметры, от которых зависит страница, сюда не класть.
 * `t` — секунда видео-обзора (`/?t=41`, ссылки «ключевых моментов»): страница та же.
 */
export const ROBOTS_CLEAN_PARAMS =
  "utm_source&utm_medium&utm_campaign&utm_content&utm_term&yclid&ysclid&gclid&fbclid&etext&_openstat&t";

export function buildRobotsTxt(origin: string): string {
  return (
    `User-agent: *\n` +
    `Content-Signal: search=yes, ai-input=yes, ai-train=no\n` +
    `Allow: /$\n` +
    `Allow: /blog\n` +
    `Disallow: /dashboard\n` +
    `Disallow: /admin\n` +
    `Disallow: /account\n` +
    `Disallow: /api\n` +
    `Clean-param: ${ROBOTS_CLEAN_PARAMS} /\n` +
    `\nSitemap: ${origin}/sitemap.xml\n`
  );
}
