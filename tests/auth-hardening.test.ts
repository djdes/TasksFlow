/**
 * Защита входа и доступа:
 *   • сессия удалённого человека не живёт, без компании чужое не видно;
 *   • первый PIN по одному номеру — только обычному сотруднику;
 *   • смена почты — с паролем, прежний адрес узнаёт;
 *   • журнал действий — не для каждого сотрудника;
 *   • смена пароля закрывает остальные входы.
 */
import express from "express";
import { createServer } from "node:http";
import request from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Task, User } from "../shared/schema";
import { hashPassword } from "../server/crypto-password";

const storage = {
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
const notifyCompanyAdmins = vi.fn().mockResolvedValue(undefined);

vi.mock("../server/storage", () => ({ storage, DatabaseStorage: class {} }));
vi.mock("../server/mail", () => ({ sendTaskCompletedEmail: vi.fn() }));
vi.mock("../server/mailer", () => ({ sendMail: vi.fn(), sendNoticeMail }));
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
const MANAGER = { ...base, id: 8, phone: "+79990000008", name: "Шеф", isAdmin: false, managedWorkerIds: "[7]" } as unknown as User;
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
  notifyCompanyAdmins.mockClear();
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
