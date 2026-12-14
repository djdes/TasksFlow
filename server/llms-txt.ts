/**
 * /llms.txt — короткое описание сайта для ИИ-помощников (ChatGPT, Алиса,
 * Perplexity) в формате llmstxt.org: заголовок, цитата-описание, списки ссылок.
 *
 * Своего текста здесь нет: описание — то же, что в <meta description> главной,
 * обзор — текст блока «Обзор» с адресами видео и листовки, отрасли —
 * client/src/public/industries.ts, тарифы —
 * shared/plans.ts, вопросы — те же, что на лендинге, статьи и разделы блога —
 * content/blog, документы — список из legal.ts. Цен в файле нет: они хранятся
 * в базе и меняются акциями, актуальные — на главной (в листовке — базовые).
 */
import { DEFAULT_DESCRIPTION, SITE_NAME } from "../client/src/public/seo";
import { LANDING_FAQ } from "../client/src/public/landing-faq";
import { LEGAL_DOCS } from "../client/src/public/legal";
import { OVERVIEW_TAGLINE, OVERVIEW_WHAT, plain } from "../client/src/public/landing/overview-content";
import { PROMO_VIDEO } from "../client/src/public/promo-video.generated";
import { PROMO_LEAFLET } from "../client/src/public/promo-leaflet.generated";
import { INDUSTRIES, INDUSTRIES_PATH, industryPath } from "../client/src/public/industries";
import { CLUSTERS } from "@shared/blog-clusters";
import { PLAN_FEATURES, PLAN_IDS, PLANS } from "@shared/plans";
import type { PostMeta } from "./blog";

/** Одна строка без переводов строк: в llms.txt абзац = строка. */
function oneLine(s: string): string {
  return String(s).replace(/\s+/g, " ").trim();
}

export function buildLlmsTxt(origin: string, posts: PostMeta[]): string {
  const base = origin.replace(/\/+$/, "");
  const lines: string[] = [`# ${SITE_NAME}`, "", `> ${oneLine(DEFAULT_DESCRIPTION)}`, ""];

  lines.push(
    "## Страницы",
    "",
    `- [Главная](${base}/): обзор, возможности, тарифы с ценами, вопросы и ответы`,
    `- [Отрасли](${base}${INDUSTRIES_PATH}): кафе и рестораны, производство, склады, управляющие компании`,
    `- [Блог](${base}/blog): статьи о постановке и контроле задач`,
    ...CLUSTERS.map((c) => `- [Блог: ${oneLine(c.title)}](${base}/blog/category/${c.key})`),
    "",
  );

  const minutes = Math.round(PROMO_VIDEO.duration / 6) / 10;
  lines.push(
    "## Обзор",
    "",
    oneLine(`${OVERVIEW_TAGLINE}. ${plain(OVERVIEW_WHAT)}`),
    "",
    `- [Видео-обзор](${base}${PROMO_VIDEO.src}): ${String(minutes).replace(".", ",")} мин, с озвучкой и субтитрами`,
    `- [Листовка PDF](${base}${PROMO_LEAFLET.pdf}): 2 страницы — как это работает, экраны руководителя и сотрудника, тарифы`,
    "",
  );

  lines.push("## Отрасли", "");
  for (const it of INDUSTRIES) {
    lines.push(`- [${it.name}](${base}${industryPath(it.slug)}): ${oneLine(plain(it.lead))}`);
  }
  lines.push("");

  lines.push("## Тарифы", "");
  for (const id of PLAN_IDS) {
    lines.push(`- ${PLANS[id].name}: ${PLAN_FEATURES[id].map(oneLine).join(", ")}`);
  }
  lines.push("", `Цены — на [главной](${base}/).`, "");

  if (posts.length > 0) {
    lines.push("## Статьи", "");
    for (const p of posts) {
      lines.push(`- [${oneLine(p.title)}](${base}/blog/${p.slug}): ${oneLine(p.description)}`);
    }
    lines.push("");
  }

  lines.push("## Вопросы и ответы", "");
  for (const { q, a } of LANDING_FAQ) lines.push(`### ${oneLine(q)}`, "", oneLine(a), "");

  lines.push("## Документы", "", ...LEGAL_DOCS.map((d) => `- [${d.label}](${base}${d.path})`), "");

  return lines.join("\n");
}
