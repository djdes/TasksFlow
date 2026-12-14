/**
 * SEO-head + JSON-LD для публичных страниц. Чистые функции (без доступа
 * к сети/окружению): принимают route + data + origin, возвращают строку
 * head-тегов для вставки в SSR-шаблон. Аналитику и сериализацию данных
 * добавляет сервер (server/ssr.ts).
 */
import type { MatchedRoute } from "./router";
import { clusterTitle } from "./clusters";
import type { BlogIndexData, ArticleData, LegalData, LandingData, PostFull } from "./types";
import { DEFAULT_PRICES, priceFor, type PlanPrice } from "@shared/billing";
import { PLANS } from "@shared/plans";
import { landingFaqWithPrice } from "./landing-faq";
import { OVERVIEW_TAGLINE, OVERVIEW_WHAT, plain } from "./landing/overview-content";
import { PROMO_VIDEO } from "./promo-video.generated";
import { INDUSTRIES, INDUSTRIES_LEAD, INDUSTRIES_PATH, INDUSTRIES_TITLE, INDUSTRY_BY_SLUG, industryPath } from "./industries";

export const SITE_NAME = "TasksFlow";
export const DEFAULT_DESCRIPTION =
  "TasksFlow — мониторинг производственных процессов: напоминания сотрудникам, фотоотчёты и выполнение задач " +
  "по каждой точке на одном экране. С WeSetup — журналы без ручного заполнения.";

function esc(s: string): string {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function jsonLd(obj: unknown): string {
  // Экранируем </script> в JSON-LD, иначе можно закрыть тег раньше времени.
  const json = JSON.stringify(obj).replace(/</g, "\\u003c");
  return `<script type="application/ld+json">${json}</script>`;
}

interface HeadInput {
  title: string;
  description: string;
  canonical: string;
  ogImage?: string;
  type?: "website" | "article";
  jsonLdBlocks?: unknown[];
  prev?: string;
  next?: string;
  /** Ролик для превью ссылки (og:video): мессенджеры, которые умеют, играют его прямо в чате. */
  video?: { url: string; width: number; height: number };
}

function renderHead(input: HeadInput): string {
  const { title, description, canonical, ogImage, type = "website", jsonLdBlocks = [], prev, next, video } = input;
  const img = ogImage || `${new URL(canonical).origin}/og/default.png`;
  return [
    `<title>${esc(title)}</title>`,
    `<meta name="description" content="${esc(description)}" />`,
    `<link rel="canonical" href="${esc(canonical)}" />`,
    ...(prev ? [`<link rel="prev" href="${esc(prev)}" />`] : []),
    ...(next ? [`<link rel="next" href="${esc(next)}" />`] : []),
    `<meta property="og:type" content="${type}" />`,
    `<meta property="og:site_name" content="${SITE_NAME}" />`,
    `<meta property="og:title" content="${esc(title)}" />`,
    `<meta property="og:description" content="${esc(description)}" />`,
    `<meta property="og:url" content="${esc(canonical)}" />`,
    `<meta property="og:image" content="${esc(img)}" />`,
    ...(img.endsWith(".png")
      ? [
          `<meta property="og:image:type" content="image/png" />`,
          `<meta property="og:image:width" content="1200" />`,
          `<meta property="og:image:height" content="630" />`,
        ]
      : []),
    ...(video
      ? [
          `<meta property="og:video" content="${esc(video.url)}" />`,
          `<meta property="og:video:secure_url" content="${esc(video.url)}" />`,
          `<meta property="og:video:type" content="video/mp4" />`,
          `<meta property="og:video:width" content="${video.width}" />`,
          `<meta property="og:video:height" content="${video.height}" />`,
        ]
      : []),
    `<meta name="twitter:card" content="summary_large_image" />`,
    `<meta name="twitter:title" content="${esc(title)}" />`,
    `<meta name="twitter:description" content="${esc(description)}" />`,
    `<meta name="twitter:image" content="${esc(img)}" />`,
    ...jsonLdBlocks.map(jsonLd),
  ].join("\n    ");
}

export function organizationLd(origin: string) {
  return {
    "@context": "https://schema.org",
    "@type": "Organization",
    name: SITE_NAME,
    url: origin,
    logo: `${origin}/favicon.png`,
    description: DEFAULT_DESCRIPTION,
  };
}

/**
 * Тарифы в разметке: «Бесплатный» (0 ₽) и платные по месячной цене из биллинга.
 * Цены берутся из тех же данных, что и страница, — сниппет не расходится с сайтом.
 */
export function softwareApplicationLd(origin: string, prices: readonly PlanPrice[] = DEFAULT_PRICES) {
  const offers: Record<string, unknown>[] = [
    { "@type": "Offer", name: PLANS.start.name, price: "0", priceCurrency: "RUB", url: `${origin}/` },
  ];
  for (const id of ["team", "business"] as const) {
    const month = priceFor(prices, id, 1);
    if (month === null) continue;
    offers.push({
      "@type": "Offer",
      name: PLANS[id].name,
      price: String(month),
      priceCurrency: "RUB",
      url: `${origin}/`,
      priceSpecification: {
        "@type": "UnitPriceSpecification",
        price: String(month),
        priceCurrency: "RUB",
        billingDuration: 1,
        billingIncrement: 1,
        unitCode: "MON",
      },
    });
  }
  const paid = offers.slice(1).map((o) => Number(o.price));
  return {
    "@context": "https://schema.org",
    "@type": "SoftwareApplication",
    name: SITE_NAME,
    applicationCategory: "BusinessApplication",
    operatingSystem: "Web, iOS, Android",
    url: origin,
    offers:
      paid.length > 0
        ? {
            "@type": "AggregateOffer",
            priceCurrency: "RUB",
            lowPrice: "0",
            highPrice: String(Math.max(...paid)),
            offerCount: offers.length,
            offers,
          }
        : offers[0],
  };
}

/**
 * Главы ролика — «ключевые моменты» в выдаче: у каждой адрес /?t=секунда,
 * по нему лендинг ставит плеер на начало главы (PromoVideo, startFromUrl).
 */
export function promoVideoClips(origin: string) {
  const { chapters, duration } = PROMO_VIDEO;
  return chapters.map((c, i) => {
    const start = Math.round(c.start);
    return {
      "@type": "Clip",
      name: c.title,
      startOffset: start,
      endOffset: Math.round(i + 1 < chapters.length ? chapters[i + 1].start : duration),
      url: `${origin}/?t=${start}`,
    };
  });
}

/** Видео-обзор с главной: сниппет с превью в поиске Яндекса и Google. */
export function promoVideoLd(origin: string) {
  const sec = Math.round(PROMO_VIDEO.duration);
  return {
    "@context": "https://schema.org",
    "@type": "VideoObject",
    name: `Обзор TasksFlow: ${OVERVIEW_TAGLINE.toLowerCase()}`,
    description: plain(OVERVIEW_WHAT),
    thumbnailUrl: `${origin}${PROMO_VIDEO.poster}`,
    contentUrl: `${origin}${PROMO_VIDEO.src}`,
    uploadDate: PROMO_VIDEO.published,
    duration: `PT${Math.floor(sec / 60)}M${sec % 60}S`,
    inLanguage: "ru",
    hasPart: promoVideoClips(origin),
  };
}

export function faqLd(items: { q: string; a: string }[]) {
  return {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: items.map((it) => ({
      "@type": "Question",
      name: it.q,
      acceptedAnswer: { "@type": "Answer", text: it.a },
    })),
  };
}

export function breadcrumbLd(items: { name: string; url: string }[]) {
  return {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: items.map((it, i) => ({
      "@type": "ListItem",
      position: i + 1,
      name: it.name,
      item: it.url,
    })),
  };
}

export function articleLd(post: PostFull, origin: string) {
  return {
    "@context": "https://schema.org",
    "@type": "BlogPosting",
    headline: post.title,
    description: post.description,
    datePublished: post.date,
    dateModified: post.date,
    image: `${origin}/og/${post.slug}.png`,
    author: { "@type": "Organization", name: SITE_NAME },
    publisher: {
      "@type": "Organization",
      name: SITE_NAME,
      logo: { "@type": "ImageObject", url: `${origin}/favicon.png` },
    },
    mainEntityOfPage: `${origin}/blog/${post.slug}`,
  };
}

/** Главная функция: head-теги для роута. */
export function buildHead(route: MatchedRoute, data: unknown, origin: string): string {
  switch (route.key) {
    case "landing":
      return renderHead({
        title: "TasksFlow — мониторинг производственных процессов и задач персонала",
        description: DEFAULT_DESCRIPTION,
        canonical: `${origin}/`,
        video: { url: `${origin}${PROMO_VIDEO.srcSmall}`, width: 1280, height: 720 },
        jsonLdBlocks: [
          organizationLd(origin),
          softwareApplicationLd(origin, (data as LandingData | undefined)?.prices ?? undefined),
          promoVideoLd(origin),
          // Вопросы — ровно те, что видны в блоке FAQ главной (тот же текст, та же цена).
          faqLd(landingFaqWithPrice((data as LandingData | undefined)?.prices ?? DEFAULT_PRICES, (data as LandingData | undefined)?.promotion ?? null)),
        ],
      });

    case "blog-index": {
      const d = data as BlogIndexData;
      const page = d?.page ?? 1;
      const totalPages = d?.totalPages ?? 1;
      const base = `${origin}/blog`;
      const pageUrl = (n: number) => (n <= 1 ? base : `${base}?page=${n}`);
      const baseTitle = "Блог TasksFlow — задачи, контроль персонала, кейсы";
      return renderHead({
        title: page > 1 ? `${baseTitle} — страница ${page}` : baseTitle,
        description:
          "Практические статьи о постановке и контроле задач, мотивации персонала и автоматизации выездных команд.",
        canonical: pageUrl(page),
        prev: page > 1 ? pageUrl(page - 1) : undefined,
        next: page < totalPages ? pageUrl(page + 1) : undefined,
        jsonLdBlocks: [
          breadcrumbLd([
            { name: "Главная", url: `${origin}/` },
            { name: "Блог", url: `${origin}/blog` },
          ]),
        ],
      });
    }

    case "blog-category": {
      const key = route.params.cluster;
      const d = data as BlogIndexData;
      const page = d?.page ?? 1;
      const totalPages = d?.totalPages ?? 1;
      const base = `${origin}/blog/category/${key}`;
      const pageUrl = (n: number) => (n <= 1 ? base : `${base}?page=${n}`);
      const baseTitle = `${clusterTitle(key)} — блог TasksFlow`;
      return renderHead({
        title: page > 1 ? `${baseTitle} — страница ${page}` : baseTitle,
        description: `Статьи раздела «${clusterTitle(key)}» в блоге TasksFlow.`,
        canonical: pageUrl(page),
        prev: page > 1 ? pageUrl(page - 1) : undefined,
        next: page < totalPages ? pageUrl(page + 1) : undefined,
        jsonLdBlocks: [
          breadcrumbLd([
            { name: "Главная", url: `${origin}/` },
            { name: "Блог", url: `${origin}/blog` },
            { name: clusterTitle(key), url: `${origin}/blog/category/${key}` },
          ]),
        ],
      });
    }

    case "blog-article": {
      const d = data as ArticleData;
      const post = d?.post;
      if (!post) {
        return renderHead({
          title: "Статья не найдена — TasksFlow",
          description: "Запрошенная статья не найдена.",
          canonical: `${origin}/blog`,
        });
      }
      const blocks: unknown[] = [
        articleLd(post, origin),
        breadcrumbLd([
          { name: "Главная", url: `${origin}/` },
          { name: "Блог", url: `${origin}/blog` },
          { name: clusterTitle(post.cluster), url: `${origin}/blog/category/${post.cluster}` },
          { name: post.title, url: `${origin}/blog/${post.slug}` },
        ]),
      ];
      if (post.faq && post.faq.length) blocks.push(faqLd(post.faq));
      return renderHead({
        title: `${post.title} — TasksFlow`,
        description: post.description,
        canonical: `${origin}/blog/${post.slug}`,
        ogImage: `${origin}/og/${post.slug}.png`,
        type: "article",
        jsonLdBlocks: blocks,
      });
    }

    case "legal": {
      const doc = (data as LegalData | null)?.doc;
      if (!doc) {
        return renderHead({
          title: "Документ не найден — TasksFlow",
          description: "Запрошенный документ не найден.",
          canonical: `${origin}/`,
        });
      }
      const url = `${origin}/${doc.slug}`;
      return renderHead({
        title: `${doc.title} — TasksFlow`,
        description: doc.description,
        canonical: url,
        jsonLdBlocks: [
          breadcrumbLd([
            { name: "Главная", url: `${origin}/` },
            { name: doc.title, url },
          ]),
        ],
      });
    }

    case "app":
      return renderHead({
        title: "Приложение TasksFlow для Android и iPhone",
        description:
          "Задачи смены, чек-листы и фотоотчёты в телефоне: уведомления о новых задачах, камера, работа при плохой связи. Как установить на Android и iPhone.",
        canonical: `${origin}/app`,
        jsonLdBlocks: [
          breadcrumbLd([
            { name: "Главная", url: `${origin}/` },
            { name: "Приложение", url: `${origin}/app` },
          ]),
        ],
      });

    case "industries": {
      const url = `${origin}${INDUSTRIES_PATH}`;
      return renderHead({
        title: `${INDUSTRIES_TITLE} — TasksFlow`,
        description: INDUSTRIES_LEAD,
        canonical: url,
        jsonLdBlocks: [
          breadcrumbLd([
            { name: "Главная", url: `${origin}/` },
            { name: "Отрасли", url },
          ]),
          {
            "@context": "https://schema.org",
            "@type": "ItemList",
            itemListElement: INDUSTRIES.map((it, i) => ({
              "@type": "ListItem",
              position: i + 1,
              name: it.name,
              url: `${origin}${industryPath(it.slug)}`,
            })),
          },
        ],
      });
    }

    case "industry": {
      const it = INDUSTRY_BY_SLUG.get(route.params.slug ?? "");
      if (!it) {
        return renderHead({
          title: "Страница не найдена — TasksFlow",
          description: "Страница не найдена.",
          canonical: `${origin}/`,
        });
      }
      const url = `${origin}${industryPath(it.slug)}`;
      return renderHead({
        title: it.title,
        description: it.description,
        canonical: url,
        ogImage: `${origin}/og/otrasli-${it.slug}.png`,
        jsonLdBlocks: [
          breadcrumbLd([
            { name: "Главная", url: `${origin}/` },
            { name: "Отрасли", url: `${origin}${INDUSTRIES_PATH}` },
            { name: it.name, url },
          ]),
          faqLd(it.faq.map((f) => ({ q: f.q, a: f.a }))),
        ],
      });
    }

    default:
      return renderHead({
        title: "Страница не найдена — TasksFlow",
        description: "Страница не найдена.",
        canonical: `${origin}/`,
      });
  }
}
