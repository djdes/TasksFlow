/**
 * /blog/rss.xml — лента блога (RSS 2.0) для Яндекс.Дзена, Feedly, Inoreader и
 * RSS-ботов в Telegram. Своего текста нет: заголовок, описание, рубрика и дата
 * статьи берутся из content/blog, как в /sitemap.xml и /llms.txt.
 */
import type { PostMeta } from "./blog";
import { CLUSTER_BY_KEY } from "@shared/blog-clusters";

/** Сколько свежих статей отдавать: читалкам нужна свежая часть, не весь архив. */
export const RSS_LIMIT = 50;

const xmlEscape = (s: string): string =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const oneLine = (s: string): string => s.replace(/\s+/g, " ").trim();

/** «2026-03-14» → RFC 822 в полдень по Москве (09:00 UTC), чтобы дата не съехала на сутки. */
export function rssDate(isoDay: string): string {
  const d = new Date(`${isoDay.slice(0, 10)}T09:00:00Z`);
  return Number.isNaN(d.getTime()) ? new Date(0).toUTCString() : d.toUTCString();
}

export function buildBlogRss(origin: string, posts: PostMeta[]): string {
  const base = origin.replace(/\/+$/, "");
  const feedUrl = `${base}/blog/rss.xml`;
  const fresh = posts.slice(0, RSS_LIMIT);
  // Дата ленты — дата самой свежей статьи, а не время запроса: иначе читалки
  // считали бы ленту обновлённой при каждом опросе.
  const lastBuild = fresh[0] ? rssDate(fresh[0].date) : new Date(0).toUTCString();

  const items = fresh
    .map((p) => {
      const url = `${base}/blog/${p.slug}`;
      const cluster = CLUSTER_BY_KEY[p.cluster]?.title;
      return [
        "    <item>",
        `      <title>${xmlEscape(oneLine(p.title))}</title>`,
        `      <link>${url}</link>`,
        `      <guid isPermaLink="true">${url}</guid>`,
        `      <description>${xmlEscape(oneLine(p.description))}</description>`,
        ...(cluster ? [`      <category>${xmlEscape(cluster)}</category>`] : []),
        `      <pubDate>${rssDate(p.date)}</pubDate>`,
        "    </item>",
      ].join("\n");
    })
    .join("\n");

  return (
    `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">\n` +
    `  <channel>\n` +
    `    <title>Блог TasksFlow</title>\n` +
    `    <link>${base}/blog</link>\n` +
    `    <description>Статьи о контроле задач, чек-листах и работе с командой.</description>\n` +
    `    <language>ru</language>\n` +
    `    <lastBuildDate>${lastBuild}</lastBuildDate>\n` +
    `    <atom:link href="${feedUrl}" rel="self" type="application/rss+xml" />\n` +
    (items ? `${items}\n` : "") +
    `  </channel>\n` +
    `</rss>\n`
  );
}
