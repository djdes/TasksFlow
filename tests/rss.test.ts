/**
 * /blog/rss.xml — лента блога RSS 2.0 из content/blog.
 */
import express from "express";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildBlogRss, rssDate, RSS_LIMIT } from "../server/rss";
import { setupPublicAssets } from "../server/public-assets";
import { getAllPosts, type PostMeta } from "../server/blog";

const ORIGIN = "https://tasksflow.ru";

const post = (over: Partial<PostMeta>): PostMeta => ({
  slug: "s",
  title: "T",
  description: "D",
  date: "2026-03-14",
  cluster: "upravlenie",
  tags: [],
  readingMins: 1,
  ...over,
});

describe("buildBlogRss", () => {
  const posts = getAllPosts();
  const xml = buildBlogRss(`${ORIGIN}/`, posts);

  it("RSS 2.0 с self-ссылкой и свежими статьями блога", () => {
    expect(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>\n<rss version="2.0"')).toBe(true);
    expect(xml).toContain(`<atom:link href="${ORIGIN}/blog/rss.xml" rel="self"`);
    expect(posts.length).toBeGreaterThan(0);
    const items = xml.match(/<item>/g) ?? [];
    expect(items.length).toBe(Math.min(posts.length, RSS_LIMIT));
    expect(xml).toContain(`<link>${ORIGIN}/blog/${posts[0].slug}</link>`);
  });

  it("дата ленты — дата самой свежей статьи, а не время запроса", () => {
    expect(xml).toContain(`<lastBuildDate>${rssDate(posts[0].date)}</lastBuildDate>`);
  });

  it("экранирует спецсимволы и не ломает XML", () => {
    const x = buildBlogRss(ORIGIN, [post({ title: "Чек-лист <A> & «B»", description: 'Сказал "да"' })]);
    expect(x).toContain("<title>Чек-лист &lt;A&gt; &amp; «B»</title>");
    expect(x).toContain("<description>Сказал &quot;да&quot;</description>");
    expect(x).not.toMatch(/&(?!amp;|lt;|gt;|quot;)/);
  });

  it("рубрика — название кластера, дата в RFC 822 без сдвига дня", () => {
    const x = buildBlogRss(ORIGIN, [post({})]);
    expect(x).toContain("<category>Управление и контроль задач</category>");
    expect(x).toContain("<pubDate>Sat, 14 Mar 2026 09:00:00 GMT</pubDate>");
  });

  it("пустой блог — валидная лента без статей", () => {
    const x = buildBlogRss(ORIGIN, []);
    expect(x).not.toContain("<item>");
    expect(x).toContain("</channel>");
  });
});

describe("GET /blog/rss.xml", () => {
  const app = express();
  setupPublicAssets(app);
  let server: ReturnType<typeof app.listen>;
  let base = "";
  beforeAll(async () => {
    await new Promise<void>((resolve) => { server = app.listen(0, resolve); });
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => server.close());

  it("отдаёт RSS, а не HTML приложения", async () => {
    const r = await fetch(`${base}/blog/rss.xml`);
    expect(r.status).toBe(200);
    expect(r.headers.get("content-type")).toMatch(/^application\/rss\+xml/);
    const body = await r.text();
    expect(body).toContain('<rss version="2.0"');
    expect(body).not.toContain("<!DOCTYPE");
  });
});
