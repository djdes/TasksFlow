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
  const hit = (section: string | null, extra: Partial<Hit> = {}): Hit => ({ at: now - 1000, section, bot: false, webdriver: false, human: 10, trap: false, ...extra });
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
