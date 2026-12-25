/**
 * Защита входа и доступа:
 *   • сессия удалённого человека не живёт, без компании чужое не видно;
 *   • первый PIN по одному номеру — только обычному сотруднику; остальным
 *     ссылка входа, не чаще раза в минуту и без выдачи адреса;
 *   • смена почты — с паролем, прежний адрес узнаёт;
 *   • журнал действий — не для каждого сотрудника;
 *   • смена пароля закрывает остальные входы.
 */
import express from "express";
import { createServer } from "node:http";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Task, User } from "../shared/schema";
import { hashPassword } from "../server/crypto-password";

const storage = {
  setMagicToken: vi.fn(),
  getApiKeyByHash: vi.fn(),
  updateApiKeyLastUsed: vi.fn(),
  getUserById: vi.fn(),
  getUserByPhone: vi.fn(),
  getUserByEmail: vi.fn(),
  getAllUsers: vi.fn(),
  getCompanyRole: vi.fn(),
  getCompanyById: vi.fn(),
  getTask: vi.fn(),
  setUserPinIfEmpty: vi.fn(),
  updateUserEmail: vi.fn(),
  updateUserPassword: vi.fn(),
  endUserSessions: vi.fn(),
};

const sendNoticeMail = vi.fn().mockResolvedValue(undefined);
const sendMail = vi.fn();
let telegramRuntime: { client: { sendMessage: ReturnType<typeof vi.fn> } } | null = null;
const notifyCompanyAdmins = vi.fn().mockResolvedValue(undefined);

vi.mock("../server/storage", () => ({ storage, DatabaseStorage: class {} }));
vi.mock("../server/mail", () => ({ sendTaskCompletedEmail: vi.fn() }));
vi.mock("../server/mailer", () => ({ sendMail, sendNoticeMail }));
vi.mock("../server/telegram", () => ({ getTelegramRuntime: () => telegramRuntime }));
vi.mock("../server/security/notify-admins", () => ({ notifyCompanyAdmins }));
vi.mock("../server/webhook-queue", () => ({ attemptOrEnqueue: vi.fn().mockResolvedValue(undefined) }));
vi.mock("../server/email-validate", () => ({
  validateEmailForAuth: vi.fn(async (e: string) => ({ ok: true, normalized: e.trim().toLowerCase() })),
  normalizeEmail: (e: string) => e.trim().toLowerCase(),
  isEmailFormat: () => true,
}));

const base = { createdAt: 1, bonusBalance: 0, companyId: 42, managedWorkerIds: null, position: null, isRoot: false, roleId: null, pinHash: null } as const;
const ADMIN = { ...base, id: 1, phone: "+79990000001", name: "Админ", isAdmin: true, email: "boss@firma.ru", passwordHash: hashPassword("secret123") } as unknown as User;
const WORKER = { ...base, id: 7, phone: "+79990000007", name: "Михаил", isAdmin: false } as unknown as User;
const MANAGER = { ...base, id: 8, phone: "+79990000008", name: "Шеф", isAdmin: false, managedWorkerIds: "[7]", email: "chef@firma.ru" } as unknown as User;
const HOMELESS = { ...base, id: 9, phone: "+79990000009", name: "Без компании", isAdmin: true, companyId: null } as unknown as User;

const TASK = { id: 100, companyId: 42, workerId: 1, verifierWorkerId: null, claimedByWorkerId: null, title: "Чужая" } as unknown as Task;

const destroy = vi.fn((cb?: () => void) => cb?.());
let sessionStore: Record<string, unknown>;

async function buildApp(userId?: number) {
  const { registerRoutes } = await import("../server/routes");
  const app = express();
  app.use(express.json());
  sessionStore = userId ? { userId, destroy } : { destroy };
  app.use((req: any, _res, next) => {
    req.session = sessionStore;
    req.sessionID = "sid-current";
    next();
  });
  await registerRoutes(createServer(app), app);
  return app;
}

function people(...list: User[]) {
  storage.getUserById.mockImplementation(async (id: number) => list.find((u) => u.id === id));
  storage.getUserByPhone.mockImplementation(async (phone: string) => list.find((u) => u.phone === phone));
}

beforeEach(() => {
  Object.values(storage).forEach((m) => m.mockReset());
  destroy.mockClear();
  sendNoticeMail.mockClear();
  sendMail.mockReset().mockResolvedValue(undefined);
  telegramRuntime = null;
  notifyCompanyAdmins.mockClear();
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

describe("сессия и компания", () => {
  it("человека удалили — 401, сессия уничтожается", async () => {
    people();
    const r = await request(await buildApp(555)).get("/api/tasks/100");
    expect(r.status).toBe(401);
    expect(destroy).toHaveBeenCalled();
  });

  it("без компании чужую задачу не прочитать", async () => {
    people(HOMELESS);
    storage.getTask.mockResolvedValue(TASK);
    const r = await request(await buildApp(HOMELESS.id)).get("/api/tasks/100");
    expect(r.status).toBe(404);
  });

  it("сотрудник не читает задачу коллеги по номеру", async () => {
    people(WORKER);
    storage.getTask.mockResolvedValue(TASK);
    const r = await request(await buildApp(WORKER.id)).get("/api/tasks/100");
    expect(r.status).toBe(404);
  });

  it("свою задачу сотрудник читает", async () => {
    people(WORKER);
    storage.getTask.mockResolvedValue({ ...TASK, workerId: WORKER.id });
    const r = await request(await buildApp(WORKER.id)).get("/api/tasks/100");
    expect(r.status).toBe(200);
  });

  it("журнал действий сотруднику закрыт", async () => {
    people(WORKER);
    const r = await request(await buildApp(WORKER.id)).get("/api/audit");
    expect(r.status).toBe(403);
  });
});

describe("первый PIN по номеру телефона", () => {
  it.each([["администратора", ADMIN], ["руководителя", MANAGER]])("аккаунт %s не занять", async (_label, target) => {
    people(target as User);
    const r = await request(await buildApp()).post("/api/auth/login").send({ phone: (target as User).phone, pin: "4826" });
    expect(r.status).toBe(403);
    expect(r.body.code).toBe("pin_claim_forbidden");
    expect(storage.setUserPinIfEmpty).not.toHaveBeenCalled();
    expect(sessionStore.userId).toBeUndefined();
  });

  it("без почты и Telegram — PIN задаётся как раньше (иначе вход закрыт совсем)", async () => {
    people({ ...MANAGER, email: null } as unknown as User);
    const r = await request(await buildApp()).post("/api/auth/login").send({ phone: MANAGER.phone });
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ step: "setup" });
  });

  const ask = (app: express.Express, phone: string | null, pin?: string) =>
    request(app).post("/api/auth/login").send(pin ? { phone, pin } : { phone });
  const TG_BOSS = { ...MANAGER, email: null, tgChatId: 555, tgStartedAt: 1 } as unknown as User;

  it("письмо со ссылкой — без адреса в ответе и не чаще раза в минуту", async () => {
    people(ADMIN);
    const app = await buildApp();
    vi.useFakeTimers({ toFake: ["Date"] });
    for (let i = 0; i < 2; i++) {
      const r = await ask(app, ADMIN.phone);
      expect(r.status).toBe(403);
      expect(r.body.message).toMatch(/отправили ссылку для входа на почту этого аккаунта/);
      expect(r.body.message).toContain("support@tasksflow.ru");
      expect(r.body.message).not.toMatch(/\*|boss|firma/);
    }
    expect(sendMail).toHaveBeenCalledTimes(1);
    expect(sendMail).toHaveBeenCalledWith(expect.objectContaining({ to: "boss@firma.ru", kind: "login-link" }));
    vi.setSystemTime(Date.now() + 61_000);
    expect((await ask(app, ADMIN.phone)).status).toBe(403);
    expect(sendMail).toHaveBeenCalledTimes(2);
  });

  it("одновременные запросы — одно письмо", async () => {
    people(ADMIN);
    sendMail.mockImplementation(() => new Promise((resolve) => setTimeout(resolve, 100)));
    const app = await buildApp();
    const [a, b] = await Promise.all([ask(app, ADMIN.phone), ask(app, ADMIN.phone)]);
    expect([a.status, b.status]).toEqual([403, 403]);
    expect(sendMail).toHaveBeenCalledTimes(1);
  });

  it("письмо не ушло — не говорим, что отправили, PIN не задаём, можно повторить сразу", async () => {
    people(ADMIN);
    sendMail.mockRejectedValue(new Error("smtp down"));
    const app = await buildApp();
    for (const pin of [undefined, "4826"]) {
      const r = await ask(app, ADMIN.phone, pin);
      expect(r.status).toBe(503);
      expect(r.body.code).toBe("login_link_failed");
      expect(r.body.message).toMatch(/Не удалось отправить/);
      expect(r.body.step).toBeUndefined();
    }
    expect(storage.setUserPinIfEmpty).not.toHaveBeenCalled();
    expect(sessionStore.userId).toBeUndefined();
    sendMail.mockResolvedValue(undefined);
    expect((await ask(app, ADMIN.phone)).status).toBe(403);
    expect(sendMail).toHaveBeenCalledTimes(3);
  });

  it("есть чат с ботом — ссылка приходит в Telegram", async () => {
    people(TG_BOSS);
    const sendMessage = vi.fn().mockResolvedValue({});
    telegramRuntime = { client: { sendMessage } };
    const r = await ask(await buildApp(), TG_BOSS.phone);
    expect(r.status).toBe(403);
    expect(r.body.message).toMatch(/в Telegram/);
    expect(sendMessage).toHaveBeenCalledWith(expect.objectContaining({ chat_id: 555 }));
    expect(sendMail).not.toHaveBeenCalled();
  });

  it("Telegram не отправил, а почты нет — ошибка с повтором, а не новый PIN", async () => {
    people(TG_BOSS);
    telegramRuntime = { client: { sendMessage: vi.fn().mockRejectedValue(new Error("tg down")) } };
    const r = await ask(await buildApp(), TG_BOSS.phone, "4826");
    expect(r.status).toBe(503);
    expect(storage.setUserPinIfEmpty).not.toHaveBeenCalled();
  });

  it("бот настроен, но ещё не подключился — тоже ошибка с повтором", async () => {
    people(TG_BOSS);
    const app = await buildApp();
    vi.stubEnv("TASKSFLOW_BOT_TOKEN", "1:test");
    const r = await ask(app, TG_BOSS.phone);
    expect(r.status).toBe(503);
  });

  it("бот не настроен и почты нет — PIN задаётся как раньше", async () => {
    people(TG_BOSS);
    const app = await buildApp();
    vi.stubEnv("TASKSFLOW_BOT_TOKEN", "");
    vi.stubEnv("TELEGRAM_BOT_TOKEN", "");
    const r = await ask(app, TG_BOSS.phone);
    expect(r.body).toEqual({ step: "setup" });
  });

  it("сотрудник задаёт PIN сам, админы узнают об этом", async () => {
    people(WORKER);
    storage.setUserPinIfEmpty.mockResolvedValue(true);
    const r = await request(await buildApp()).post("/api/auth/login").send({ phone: WORKER.phone, pin: "4826" });
    expect(r.status).toBe(200);
    expect(sessionStore.userId).toBe(WORKER.id);
    expect(notifyCompanyAdmins).toHaveBeenCalledWith(42, expect.objectContaining({ title: expect.stringMatching(/первый PIN/) }));
  });
});

describe("почта и пароль", () => {
  it("без пароля или PIN почту не сменить", async () => {
    people(ADMIN);
    const r = await request(await buildApp(ADMIN.id)).put("/api/account/email").send({ email: "new@firma.ru" });
    expect(r.status).toBe(400);
    expect(r.body.field).toBe("secret");
    expect(storage.updateUserEmail).not.toHaveBeenCalled();
  });

  it("с паролем — меняется, прежний адрес узнаёт", async () => {
    people(ADMIN);
    storage.updateUserEmail.mockResolvedValue({ ...ADMIN, email: "new@firma.ru" });
    const r = await request(await buildApp(ADMIN.id)).put("/api/account/email").send({ email: "new@firma.ru", secret: "secret123" });
    expect(r.status).toBe(200);
    expect(storage.updateUserEmail).toHaveBeenCalledWith(ADMIN.id, "new@firma.ru");
    expect(sendNoticeMail).toHaveBeenCalledWith("boss@firma.ru", expect.objectContaining({ heading: expect.stringMatching(/изменена/) }));
  });

  it("смена пароля закрывает остальные входы, текущий остаётся", async () => {
    people(ADMIN);
    const r = await request(await buildApp(ADMIN.id))
      .put("/api/account/password")
      .send({ currentPassword: "secret123", newPassword: "another456" });
    expect(r.status).toBe(200);
    expect(storage.endUserSessions).toHaveBeenCalledWith(ADMIN.id, "sid-current");
  });
});
