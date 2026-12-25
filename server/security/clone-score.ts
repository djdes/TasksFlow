/**
 * Защита от копирования сервиса: похоже ли поведение вошедшего на
 * автоматический обход кабинета. Здесь только подсчёт баллов по запросам за
 * последние 10 минут; что с этим делать — server/security/clone-guard.ts.
 */

export const WINDOW_MS = 10 * 60_000;
const BURST_MS = 60_000;
export const THRESHOLD = 70;
// Администратору компании доступно около 19 разделов API: ~80% и ~55%.
export const SECTIONS_HIGH = 16;
export const SECTIONS_MID = 10;
const BURST_SECTIONS = 8;
const NO_HUMAN_SECTIONS = 8;
const NO_SIGNALS_REQUESTS = 60;

const AUTOMATION_UA =
  /HeadlessChrome|Playwright|Puppeteer|Selenium|PhantomJS|python-requests|python-urllib|aiohttp|httpx|curl\/|Wget|Go-http-client|node-fetch|undici|axios\/|Scrapy|libwww|GPTBot|ClaudeBot|Claude-User|anthropic-ai|ChatGPT-User|OAI-SearchBot|PerplexityBot|CCBot|Bytespider/i;

/** Фоновые запросы самого кабинета — не разделы, которые открывает человек. */
const BACKGROUND = new Set(["auth", "app", "banners", "events", "health", "client-errors", "security", "push", "public"]);

export function isAutomationUa(userAgent: string | undefined): boolean {
  return !!userAgent && AUTOMATION_UA.test(userAgent);
}

/** `/api/tasks/12/photo` → «tasks»; у admin и root — вместе с подразделом. */
export function sectionOf(path: string): string | null {
  const [api, first, second] = path.toLowerCase().split("/").filter(Boolean);
  if (api !== "api" || !first || BACKGROUND.has(first)) return null;
  return (first === "admin" || first === "root") && second ? `${first}/${second}` : first;
}

/** Sec-Fetch-Site браузер добавляет сам; один Sec-Fetch-Mode бывает и без браузера. */
export function isBrowserRequest(headers: Record<string, unknown>): boolean {
  return typeof headers["sec-fetch-site"] === "string";
}

/** Заголовок клиента `X-UI-Signals: w=0;h=12` (client/src/lib/human-check.ts). */
export function parseSignals(header: unknown): { webdriver: boolean; human: number } | null {
  if (typeof header !== "string") return null;
  const match = /^w=([01]);h=(\d{1,9})$/.exec(header.trim());
  return match ? { webdriver: match[1] === "1", human: Number(match[2]) } : null;
}

export type Hit = {
  at: number;
  section: string | null;
  bot: boolean;
  webdriver: boolean;
  /** Нажатия и движения с прошлого запроса; null — заголовка клиента не было. */
  human: number | null;
  trap: boolean;
  /** Запрос пришёл из браузера (есть Sec-Fetch-Site). */
  browser: boolean;
};

/** `cleared` — человек уже подтвердил себя кодом: обход разделов не в счёт. */
export function scoreHits(hits: Hit[], now: number, cleared: boolean): { total: number; reasons: string[] } {
  const recent = hits.filter((h) => h.at > now - WINDOW_MS);
  const sections = new Set(recent.map((h) => h.section).filter(Boolean)).size;
  const human = recent.reduce((sum, h) => sum + (h.human ?? 0), 0);
  const signalled = recent.some((h) => h.human !== null);
  const reasons: [string, number][] = [];

  if (recent.some((h) => h.trap)) reasons.push(["trap", 100]);
  if (recent.some((h) => h.bot)) reasons.push(["automation_ua", 70]);
  if (recent.some((h) => h.webdriver)) reasons.push(["webdriver", 70]);
  if (signalled && sections >= NO_HUMAN_SECTIONS && human < 2 * sections) reasons.push(["no_human", 40]);
  if (!cleared) {
    if (sections >= SECTIONS_HIGH) reasons.push(["breadth_high", 45]);
    else if (sections >= SECTIONS_MID) reasons.push(["breadth_mid", 25]);
    // Широкий обход считаем отдельно по запросам, пришедшим ни из кабинета, ни
    // из браузера: остальные запросы того же аккаунта его не отменяют.
    const bare = new Set(recent.filter((h) => !h.browser && h.human === null).map((h) => h.section).filter(Boolean));
    if (bare.size >= SECTIONS_HIGH) reasons.push(["script_crawl", 70]);
    const burst = new Set(recent.filter((h) => h.at > now - BURST_MS).map((h) => h.section).filter(Boolean));
    if (burst.size >= BURST_SECTIONS) reasons.push(["burst", 30]);
    if (!signalled && recent.length >= NO_SIGNALS_REQUESTS) reasons.push(["no_client_signals", 30]);
  }

  return { total: reasons.reduce((sum, [, points]) => sum + points, 0), reasons: reasons.map(([name]) => name) };
}
