/**
 * Защита от копирования (server/security/clone-guard.ts): подсчёт баллов и
 * весь путь «подозрительно → код на почту → неверный → верный → пускает».
 * Обычный человек и интеграции по API-ключу проверку не видят.
 */
import express from "express";
import { createServer } from "node:http";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { User } from "../shared/schema";
import { apiKeyWithoutSession, isStatelessSession } from "../server/api-key-session";
import { hashApiKey } from "../server/api-key-crypto";
import { scoreHits, sectionOf, type Hit } from "../server/security/clone-score";

const storage = {
  getApiKeyByHash: vi.fn(),
  updateApiKeyLastUsed: vi.fn(),
  getUserById: vi.fn(),
  getWorkers: vi.fn(),
};
const sendNoticeMail = vi.fn();
const sendOwnerAlert = vi.fn().mockResolvedValue(undefined);

vi.mock("../server/storage", () => ({ storage, DatabaseStorage: class {} }));
vi.mock("../server/mail", () => ({ sendTaskCompletedEmail: vi.fn() }));
vi.mock("../server/mailer", () => ({ sendMail: vi.fn(), sendNoticeMail }));
vi.mock("../server/owner-alert", () => ({ sendOwnerAlert, ownerAlertsEnabled: () => false }));
vi.mock("../server/webhook-queue", () => ({ attemptOrEnqueue: vi.fn() }));

const CHROME = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/130.0 Safari/537.36";
const HEADLESS = "Mozilla/5.0 (X11; Linux x86_64) HeadlessChrome/130.0 Safari/537.36";

const base = { createdAt: 1, bonusBalance: 0, companyId: 42, managedWorkerIds: null, position: null, isRoot: false, roleId: null, isAdmin: true, email: "boss@firma.ru" } as const;
const ADMIN = { ...base, id: 1, phone: "+79990000001", name: "Админ" } as unknown as User;
const ROOT = { ...base, id: 2, phone: "+79990000002", name: "Root", isRoot: true } as unknown as User;
const NO_CHANNEL = { ...base, id: 3, phone: "+79990000003", name: "Без почты", email: null } as unknown as User;

const KEY = "tfk_anti_clone_test_key";

async function buildApp(userId: number | null) {
  const { registerRoutes } = await import("../server/routes");
  const app = express();
  app.use(apiKeyWithoutSession);
  app.use(express.json());
  app.use((req: any, _res, next) => {
    if (!isStatelessSession(req.session)) req.session = userId ? { userId } : {};
    next();
  });
  await registerRoutes(createServer(app), app);
  return app;
}

const get = (app: express.Express, path: string, ua = CHROME, signals = "w=0;h=5") =>
  request(app).get(path).set("User-Agent", ua).set("X-UI-Signals", signals);

/** Заголовки, которые браузер сам добавляет к запросам кабинета. */
const FROM_BROWSER = { "Sec-Fetch-Site": "same-origin", "Sec-Fetch-Mode": "cors", "Sec-Fetch-Dest": "empty" };

/** Разделы администратора: 18, больше порога широкого обхода. */
const SECTIONS = ["tasks", "users", "companies", "roles", "locations", "invitations", "billing", "api-keys", "wesetup", "history", "reports", "me", "job-descriptions", "photo-matches", "quick-login", "workers", "notifications", "admin/banners"];

/** Обход разделов; адреса несуществующие — защите нужен только раздел. */
async function sweep(app: express.Express, headers: Record<string, string> | ((index: number) => Record<string, string>), { rounds = 1, pauseMs = 0, sections = SECTIONS } = {}) {
  let challenged = 0;
  for (let round = 0; round < rounds; round++) {
    for (const [index, section] of sections.entries()) {
      if (pauseMs) vi.setSystemTime(Date.now() + pauseMs);
      const r = await request(app).get(`/api/${section}/probe/probe`).set(typeof headers === "function" ? headers(index) : headers);
      if (r.body?.code === "human_check_required") challenged++;
    }
  }
  return challenged;
}

beforeEach(async () => {
  const { resetCloneGuard } = await import("../server/security/clone-guard");
  resetCloneGuard();
  process.env.ANTI_CLONE_MODE = "enforce";
  Object.values(storage).forEach((m) => m.mockReset());
  sendNoticeMail.mockReset();
  sendNoticeMail.mockResolvedValue(undefined);
  sendOwnerAlert.mockClear();
  storage.getUserById.mockImplementation(async (id: number) => [ADMIN, ROOT, NO_CHANNEL].find((u) => u.id === id));
  storage.getWorkers.mockResolvedValue([]);
  storage.updateApiKeyLastUsed.mockResolvedValue(undefined);
});

afterEach(() => {
  delete process.env.ANTI_CLONE_MODE;
  vi.useRealTimers();
});

describe("подсчёт баллов", () => {
  const now = 1_000_000_000;
  const hit = (section: string | null, extra: Partial<Hit> = {}): Hit => ({ at: now - 1000, section, bot: false, webdriver: false, human: 10, trap: false, browser: true, ...extra });
  const onboarding = ["tasks", "users", "companies", "roles", "locations", "invitations", "billing", "api-keys", "wesetup", "history", "reports", "me", "job-descriptions", "photo-matches", "quick-login"];

  it("новый администратор обходит настройки — ниже порога", () => {
    const { total } = scoreHits(onboarding.map((s) => hit(s)), now, false);
    expect(total).toBeLessThan(70);
  });

  it("обход без единого нажатия — выше порога", () => {
    const { total, reasons } = scoreHits(onboarding.map((s) => hit(s, { human: 0 })), now, false);
    expect(total).toBeGreaterThanOrEqual(70);
    expect(reasons).toContain("no_human");
  });

  it("безголовый браузер и приманка — сразу выше порога", () => {
    expect(scoreHits([hit("tasks", { bot: true })], now, false).total).toBeGreaterThanOrEqual(70);
    expect(scoreHits([hit(null, { trap: true })], now, false).total).toBeGreaterThanOrEqual(100);
  });

  it("после подтверждения обход разделов не в счёт, автоматизация — в счёт", () => {
    const crawl = [...onboarding, "notifications"].map((s) => hit(s));
    expect(scoreHits(crawl, now, true).total).toBe(0);
    expect(scoreHits([hit("tasks", { webdriver: true })], now, true).total).toBeGreaterThanOrEqual(70);
  });

  it("широкий обход без кабинета и без браузера — программа, даже неспешный", () => {
    // Растянуто на всё окно: ни всплеска, ни сотни запросов.
    const slow = SECTIONS.map((s, i) => hit(s, { human: null, browser: false, at: now - i * 30_000 - 1000 }));
    const { total, reasons } = scoreHits(slow, now, false);
    expect(reasons).toContain("script_crawl");
    expect(total).toBeGreaterThanOrEqual(70);
    expect(scoreHits(slow, now, true).total).toBe(0);
  });

  it("старая вкладка кабинета и обычный кабинет — не программа", () => {
    const oldTab = SECTIONS.map((s) => hit(s, { human: null }));
    expect(scoreHits(oldTab, now, false).reasons).not.toContain("script_crawl");
    const cabinet = SECTIONS.map((s) => hit(s, { human: 0, browser: false }));
    expect(scoreHits(cabinet, now, false).reasons).not.toContain("script_crawl");
    const narrow = SECTIONS.slice(0, 15).map((s) => hit(s, { human: null, browser: false }));
    expect(scoreHits(narrow, now, false).reasons).not.toContain("script_crawl");
  });

  it("запросы кабинета в том же окне не отменяют обход без кабинета и браузера", () => {
    const tab = [hit("tasks"), hit("users", { human: null }), hit("me", { browser: false })];
    const bare = (count: number) => SECTIONS.slice(0, count).map((s) => hit(s, { human: null, browser: false }));
    expect(scoreHits([...tab, ...bare(16)], now, false).reasons).toContain("script_crawl");
    // 15 разделов без признаков и остальные из вкладок — не тот случай.
    const rest = SECTIONS.slice(15).map((s) => hit(s));
    expect(scoreHits([...tab, ...rest, ...bare(15)], now, false).reasons).not.toContain("script_crawl");
    expect(scoreHits([...tab, ...bare(16)], now, true).reasons).not.toContain("script_crawl");
  });

  it("разделы: без номеров, фоновые запросы не в счёт", () => {
    expect(sectionOf("/api/tasks/12/photo")).toBe("tasks");
    expect(sectionOf("/api/Admin/Banners")).toBe("admin/banners");
    expect(sectionOf("/api/auth/me")).toBeNull();
    expect(sectionOf("/uploads/a.jpg")).toBeNull();
  });
});

describe("проверка «это вы»", () => {
  it("подозрительно → код на почту → неверный → верный → пускает", async () => {
    const app = await buildApp(ADMIN.id);

    const blocked = await get(app, "/api/workers", HEADLESS);
    expect(blocked.status).toBe(403);
    expect(blocked.body).toMatchObject({ code: "human_check_required", channel: "email", hint: "b***@firma.ru" });
    expect(sendOwnerAlert).toHaveBeenCalledTimes(1);

    // «Кто я» и выход проверку не видят.
    expect((await get(app, "/api/auth/me", HEADLESS)).status).toBe(200);

    const sent = await request(app).post("/api/security/check/send").send({});
    expect(sent.body).toMatchObject({ required: true, sent: true });
    const paragraphs: string[] = sendNoticeMail.mock.calls[0][1].paragraphs;
    const code = /\d{6}/.exec(paragraphs[0])![0];

    expect((await request(app).post("/api/security/check/send").send({})).status).toBe(429);

    const wrong = await request(app).post("/api/security/check/verify").send({ code: code === "000000" ? "111111" : "000000" });
    expect(wrong.status).toBe(400);
    expect(wrong.body.attemptsLeft).toBe(4);

    const right = await request(app).post("/api/security/check/verify").send({ code });
    expect(right.body).toEqual({ ok: true });
    expect((await get(app, "/api/workers")).status).toBe(200);

    // Автоматизация после подтверждения — замедление, а не блокировка.
    expect((await get(app, "/api/workers", HEADLESS)).status).toBe(200);
    const throttled = await get(app, "/api/workers", HEADLESS);
    expect(throttled.status).toBe(429);
    expect(throttled.headers["retry-after"]).toBe("2");
  });

  it("переход по приманке — следующий запрос просит подтверждения", async () => {
    const app = await buildApp(ADMIN.id);
    expect((await get(app, "/api/security/full-export")).status).toBe(404);
    expect((await get(app, "/api/workers")).status).toBe(403);
  });

  it("приманка по ссылке внутри кабинета — проверка", async () => {
    const app = await buildApp(ADMIN.id);
    expect((await get(app, "/api/security/full-export").set("Sec-Fetch-Site", "same-origin")).status).toBe(404);
    expect((await get(app, "/api/workers")).status).toBe(403);
  });

  it.each(["cross-site", "same-site", "none"])("ссылка на приманку снаружи кабинета (%s) не в счёт", async (site) => {
    const app = await buildApp(ADMIN.id);
    expect((await get(app, "/api/security/full-export").set("Sec-Fetch-Site", site)).status).toBe(404);
    expect((await get(app, "/api/workers")).status).toBe(200);
    expect(sendOwnerAlert).not.toHaveBeenCalled();
  });

  it("человек быстро и без нажатий обходит кабинет — не блокируем, сообщаем владельцу", async () => {
    const app = await buildApp(ADMIN.id);
    expect(await sweep(app, { "User-Agent": CHROME, "X-UI-Signals": "w=0;h=0", ...FROM_BROWSER })).toBe(0);
    expect(sendOwnerAlert).toHaveBeenCalledTimes(1);
    expect(sendOwnerAlert).toHaveBeenCalledWith(expect.stringContaining("не заблокирован"));
    expect(sendNoticeMail).not.toHaveBeenCalled();
  });

  const QUIET = { "User-Agent": CHROME, "X-UI-Signals": "w=0;h=0", ...FROM_BROWSER };

  it("о собственном обходе владельцу сервиса не пишем", async () => {
    expect(await sweep(await buildApp(ROOT.id), QUIET)).toBe(0);
    expect(sendOwnerAlert).not.toHaveBeenCalled();
    // Тот же обход под другим аккаунтом — сообщение есть.
    expect(await sweep(await buildApp(ADMIN.id), QUIET)).toBe(0);
    expect(sendOwnerAlert).toHaveBeenCalledTimes(1);
    expect(sendOwnerAlert).toHaveBeenCalledWith(expect.stringContaining(`#${ADMIN.id}`));
  });

  it("проверка, чей это обход, не задерживает запросы", async () => {
    storage.getUserById.mockReturnValue(new Promise(() => {}));
    expect(await sweep(await buildApp(ADMIN.id), QUIET)).toBe(0);
    expect(storage.getUserById).toHaveBeenCalledWith(ADMIN.id);
  });

  it("не удалось узнать, чей это обход, — запрос проходит, сообщение уходит", async () => {
    storage.getUserById.mockRejectedValue(new Error("db down"));
    expect(await sweep(await buildApp(ADMIN.id), QUIET)).toBe(0);
    expect(sendOwnerAlert).toHaveBeenCalledTimes(1);
    expect(sendOwnerAlert).toHaveBeenCalledWith(expect.stringContaining("не заблокирован"));
  });

  it("старая вкладка кабинета (без счётчика нажатий) обходит разделы — не проверяется", async () => {
    const app = await buildApp(ADMIN.id);
    expect(await sweep(app, { "User-Agent": CHROME, ...FROM_BROWSER }, { rounds: 4 })).toBe(0);
    expect(sendOwnerAlert).toHaveBeenCalledTimes(1);
    expect(sendOwnerAlert).toHaveBeenCalledWith(expect.stringContaining("не заблокирован"));
  });

  it("программа с обычным User-Agent обходит 16+ разделов — проверка", async () => {
    const app = await buildApp(ADMIN.id);
    expect(await sweep(app, { "User-Agent": CHROME })).toBeGreaterThan(0);
    expect(sendOwnerAlert).toHaveBeenCalledWith(expect.stringContaining("script_crawl"));
    expect((await get(app, "/api/workers")).status).toBe(403);
  });

  it("старая и новая вкладки кабинета вперемешку — не проверяются", async () => {
    const app = await buildApp(ADMIN.id);
    const oldTab = { "User-Agent": CHROME, ...FROM_BROWSER };
    // Новая вкладка в старом браузере: счётчик кабинета есть, Sec-Fetch-* нет.
    const oldBrowser = { "User-Agent": CHROME, "X-UI-Signals": "w=0;h=0" };
    expect(await sweep(app, (i) => [oldTab, QUIET, oldBrowser][i % 3], { rounds: 3 })).toBe(0);
    expect(sendNoticeMail).not.toHaveBeenCalled();
  });

  it("открытая вкладка кабинета не отменяет проверку программы", async () => {
    const app = await buildApp(ADMIN.id);
    expect((await request(app).get("/api/workers").set(QUIET)).status).toBe(200);
    expect(await sweep(app, { "User-Agent": CHROME })).toBeGreaterThan(0);
    expect(sendOwnerAlert).toHaveBeenCalledWith(expect.stringContaining("script_crawl"));
  });

  it("fetch из Node (только Sec-Fetch-Mode) — не браузер, обход проверяется", async () => {
    const app = await buildApp(ADMIN.id);
    expect(await sweep(app, { "User-Agent": CHROME, "Sec-Fetch-Mode": "cors" })).toBeGreaterThan(0);
    expect(sendOwnerAlert).toHaveBeenCalledWith(expect.stringContaining("script_crawl"));
  });

  it("неспешный обход программой — тоже проверка", async () => {
    const app = await buildApp(ADMIN.id);
    vi.useFakeTimers({ toFake: ["Date"] });
    expect(await sweep(app, { "User-Agent": CHROME }, { pauseMs: 30_000 })).toBeGreaterThan(0);
    expect(sendOwnerAlert).toHaveBeenCalledWith(expect.stringContaining("script_crawl"));
  });

  it("обычный браузер проходит", async () => {
    const app = await buildApp(ADMIN.id);
    expect((await get(app, "/api/workers")).status).toBe(200);
  });

  it("запрос по API-ключу не проверяется", async () => {
    storage.getApiKeyByHash.mockResolvedValue({ id: 1, keyHash: hashApiKey(KEY), companyId: 42, createdByUserId: ADMIN.id, revokedAt: 0 });
    const app = await buildApp(ADMIN.id);
    const r = await request(app).get("/api/workers").set("User-Agent", "python-requests/2.32").set("Authorization", `Bearer ${KEY}`);
    expect(r.status).toBe(200);
    expect(sendOwnerAlert).not.toHaveBeenCalled();
  });

  it("владельца сервиса и разрешённые аккаунты не проверяем", async () => {
    expect((await get(await buildApp(ROOT.id), "/api/workers", HEADLESS)).status).toBe(200);
    process.env.ANTI_CLONE_ALLOW_USER_IDS = String(ADMIN.id);
    try {
      expect((await get(await buildApp(ADMIN.id), "/api/workers", HEADLESS)).status).toBe(200);
    } finally {
      delete process.env.ANTI_CLONE_ALLOW_USER_IDS;
    }
  });

  it("некуда слать код — не блокируем, но сообщаем владельцу", async () => {
    const app = await buildApp(NO_CHANNEL.id);
    expect((await get(app, "/api/workers", HEADLESS)).status).toBe(200);
    expect(sendOwnerAlert).toHaveBeenCalledTimes(1);
  });

  it("письмо не ушло — не запираем", async () => {
    sendNoticeMail.mockRejectedValue(new Error("smtp down"));
    const app = await buildApp(ADMIN.id);
    expect((await get(app, "/api/workers", HEADLESS)).status).toBe(403);
    const sent = await request(app).post("/api/security/check/send").send({});
    expect(sent.body).toEqual({ required: false });
    expect((await get(app, "/api/workers", HEADLESS)).status).toBe(200);
  });

  it("observe — только журнал", async () => {
    process.env.ANTI_CLONE_MODE = "observe";
    const app = await buildApp(ADMIN.id);
    expect((await get(app, "/api/workers", HEADLESS)).status).toBe(200);
  });

  it("по умолчанию вне production выключено", async () => {
    delete process.env.ANTI_CLONE_MODE;
    const app = await buildApp(ADMIN.id);
    expect((await get(app, "/api/workers", HEADLESS)).status).toBe(200);
  });
});
