/**
 * Отраслевые страницы (/otrasli, /otrasli/<slug>): маршруты, тексты, SSR и
 * разметка, карта сайта, /llms.txt и обложки ссылок. Тексты — из
 * client/src/public/industries.ts, общие для страницы, поиска и ИИ-помощников.
 */
import fs from "node:fs";
import path from "node:path";
import express from "express";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { render, matchRoute } from "../client/src/public/entry-server";
import { INDUSTRIES, INDUSTRIES_PATH, industryPath } from "../client/src/public/industries";
import { plain } from "../client/src/public/landing/overview-content";
import { loadRouteData } from "../server/public-data";
import { setupPublicAssets } from "../server/public-assets";
import { buildLlmsTxt } from "../server/llms-txt";
import { getAllPosts } from "../server/blog";

const ORIGIN = "https://tasksflow.ru";
const strip = (html: string) => html.replace(/<!-- -->/g, "");

/** Все тексты отрасли одной строкой — для проверок тона. */
function allText(it: (typeof INDUSTRIES)[number]): string {
  return [
    it.name, it.short, it.title, it.description, it.h1, it.lead,
    ...it.pains,
    ...it.tasks.flatMap((t) => [t.title, t.when, t.proof]),
    ...it.benefits.flatMap((b) => [b.title, b.text]),
    ...it.faq.flatMap((f) => [f.q, f.a]),
  ].join("\n");
}

describe("маршруты отраслей", () => {
  it("раздел, страница отрасли и неизвестный адрес", () => {
    expect(matchRoute(INDUSTRIES_PATH)).toEqual({ key: "industries", params: {} });
    expect(matchRoute(`${INDUSTRIES_PATH}/`)).toEqual({ key: "industries", params: {} });
    expect(matchRoute("/otrasli/sklady")).toEqual({ key: "industry", params: { slug: "sklady" } });
    expect(matchRoute("/otrasli/sklady/")).toEqual({ key: "industry", params: { slug: "sklady" } });
    expect(matchRoute("/otrasli/kosmodrom").key).toBe("not-found");
    expect(matchRoute("/otrasli/sklady/lishnee").key).toBe("not-found");
  });
});

describe("тексты отраслей", () => {
  it("четыре отрасли с уникальными адресами", () => {
    expect(INDUSTRIES.map((i) => i.slug)).toEqual(["kafe-i-restorany", "proizvodstvo", "sklady", "upravlyayushchie-kompanii"]);
    for (const it of INDUSTRIES) expect(it.slug).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
  });

  it.each(INDUSTRIES.map((i) => [i.name, i] as const))("%s: полный набор блоков и разумные длины", (_name, it) => {
    expect(it.pains).toHaveLength(3);
    expect(it.tasks).toHaveLength(5);
    expect(it.benefits).toHaveLength(4);
    expect(it.faq).toHaveLength(3);
    expect(it.related).toHaveLength(3);
    expect(it.title.length).toBeLessThanOrEqual(80);
    expect(it.description.length).toBeGreaterThan(100);
    expect(it.description.length).toBeLessThanOrEqual(200);
    expect(it.short.length).toBeLessThanOrEqual(100);
  });

  it.each(INDUSTRIES.map((i) => [i.name, i] as const))("%s: деловой тон, премия не навязывается", (_name, it) => {
    const text = allText(it);
    // Премия — опция компании; «Премиум» — это название тарифа.
    expect(text).not.toMatch(/преми(?!ум)/i);
    expect(text).not.toMatch(/\+\d+\s*₽/);
    expect(text).not.toMatch(/а проверишь|честно|кто молодец|в полях/i);
    // Звёздочки разметки — парные.
    expect((it.lead.match(/\*\*/g) ?? []).length % 2).toBe(0);
    for (const b of it.benefits) expect((b.text.match(/\*\*/g) ?? []).length % 2).toBe(0);
  });

  it("статьи по теме есть в блоге", () => {
    for (const it of INDUSTRIES) {
      for (const slug of it.related) {
        expect(fs.existsSync(path.join(process.cwd(), "content", "blog", `${slug}.md`)), `${it.slug} → ${slug}`).toBe(true);
      }
    }
  });
});

describe("SSR отраслей", () => {
  it("страница отрасли: h1, задачи, вопросы, статьи; head с крошками, FAQ и обложкой", async () => {
    const it = INDUSTRIES[0];
    const data = await loadRouteData("industry", { slug: it.slug });
    const r = render(industryPath(it.slug), data, ORIGIN);
    const html = strip(r.appHtml);
    expect(r.routeKey).toBe("industry");
    expect(html).toContain(`<h1`);
    expect(html).toContain(it.h1);
    for (const t of it.tasks) expect(html).toContain(t.title);
    for (const f of it.faq) expect(html).toContain(f.q);
    // Жирное из **звёздочек** — <strong>, без самих звёздочек.
    expect(html).not.toContain("**");
    expect(html).toContain("<strong>");
    // Статьи по теме — в порядке industries.ts.
    const related = (data as { related: { slug: string }[] }).related.map((p) => p.slug);
    expect(related).toEqual(it.related);
    for (const slug of it.related) expect(html).toContain(`href="/blog/${slug}"`);
    // Другие отрасли — без текущей.
    for (const other of INDUSTRIES) {
      if (other.slug !== it.slug) expect(html).toContain(`href="${industryPath(other.slug)}"`);
    }
    // Форма входа — внизу страницы, к ней ведёт «Начать бесплатно».
    expect(html).toContain('id="start"');
    expect(html).toContain("Войти или зарегистрироваться");

    expect(r.head).toContain(`<title>${it.title}</title>`);
    expect(r.head).toContain(`<link rel="canonical" href="${ORIGIN}${industryPath(it.slug)}" />`);
    expect(r.head).toContain(`${ORIGIN}/og/otrasli-${it.slug}.png`);
    expect(r.head).toContain('"@type":"BreadcrumbList"');
    expect(r.head).toContain('"@type":"FAQPage"');
  });

  it("раздел «Отрасли»: все карточки и список в разметке", () => {
    const r = render(INDUSTRIES_PATH, null, ORIGIN);
    const html = strip(r.appHtml);
    expect(r.routeKey).toBe("industries");
    for (const it of INDUSTRIES) {
      expect(html).toContain(`href="${industryPath(it.slug)}"`);
      expect(html).toContain(it.name);
    }
    expect(r.head).toContain(`<link rel="canonical" href="${ORIGIN}${INDUSTRIES_PATH}" />`);
    expect(r.head).toContain('"@type":"ItemList"');
  });

  it("неизвестная отрасль — 404-страница, а не пустой шаблон", () => {
    const r = render("/otrasli/kosmodrom", null, ORIGIN);
    expect(r.routeKey).toBe("not-found");
  });

  it("главная ведёт на все отрасли", () => {
    const html = strip(render("/", { featuredPosts: [], totalPosts: 0 }, ORIGIN).appHtml);
    expect(html).toContain('id="industries"');
    for (const it of INDUSTRIES) expect(html).toContain(`href="${industryPath(it.slug)}"`);
  });
});

describe("карта сайта, обложки и /llms.txt", () => {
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

  it("sitemap.xml содержит раздел и все отрасли", async () => {
    const xml = await (await fetch(`${base}/sitemap.xml`)).text();
    expect(xml).toContain(`/otrasli</loc>`);
    for (const it of INDUSTRIES) expect(xml).toContain(`${industryPath(it.slug)}</loc>`);
  });

  it("обложка отрасли — своя, с её заголовком; чужой slug — общая", async () => {
    const svg = await (await fetch(`${base}/og/otrasli-sklady.svg`)).text();
    expect(svg).toContain("Контроль задач персонала на складе");
    const unknown = await (await fetch(`${base}/og/otrasli-kosmodrom.svg`)).text();
    expect(unknown).toContain("Мониторинг производственных процессов");
  });

  it("/llms.txt: раздел «Отрасли» со ссылкой на каждую", () => {
    const txt = buildLlmsTxt(`${ORIGIN}/`, getAllPosts());
    expect(txt).toContain("## Отрасли\n");
    expect(txt).toContain(`- [Отрасли](${ORIGIN}${INDUSTRIES_PATH}): `);
    for (const it of INDUSTRIES) {
      expect(txt).toContain(`- [${it.name}](${ORIGIN}${industryPath(it.slug)}): ${plain(it.lead)}`);
    }
    expect(txt).not.toContain("**");
  });
});
