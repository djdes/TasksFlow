/**
 * Защита от повторных фото: GET /api/photo-matches (кто видит пометку) и
 * подчистка отпечатков, когда удаляют фото или задачу (routes/task-photos.ts,
 * services/task-delete.ts). Хранилище отпечатков — в памяти.
 */
import express from "express";
import { createServer } from "node:http";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Task, User } from "../shared/schema";
import type { FingerprintRow, FingerprintStore } from "../server/photo-match/store";

const storage = {
  getApiKeyByHash: vi.fn(),
  updateApiKeyLastUsed: vi.fn(),
  getUserById: vi.fn(),
  getTask: vi.fn(),
  getTasks: vi.fn(),
  getAllUsers: vi.fn(),
  getCompanyById: vi.fn(),
  getCompanyRole: vi.fn(),
  listCompanyRoles: vi.fn(),
  updateTask: vi.fn(),
  deleteTask: vi.fn(),
  transitionTaskToUncompleted: vi.fn(),
  updateUserBalance: vi.fn(),
};

vi.mock("../server/storage", () => ({ storage }));
vi.mock("../server/mail", () => ({ sendTaskCompletedEmail: vi.fn() }));
vi.mock("../server/audit-log", () => ({ recordAudit: vi.fn() }));
// Маршрут удаления фото стирает файл с диска — в тесте только делаем вид.
vi.mock("fs/promises", async (importOriginal) => ({
  ...(await importOriginal<typeof import("fs/promises")>()),
  unlink: vi.fn().mockResolvedValue(undefined),
}));

const { configurePhotoMatch, photoMatchIdle } = await import("../server/photo-match");
const { removeTask } = await import("../server/services/task-delete");

async function buildApp(sessionUserId?: number) {
  const { registerRoutes } = await import("../server/routes");
  const app = express();
  app.use(express.json());
  app.use((req: any, _res, next) => {
    req.session = sessionUserId ? { userId: sessionUserId } : {};
    next();
  });
  await registerRoutes(createServer(app), app);
  return app;
}

const COMPANY = 42;
const NOV12 = Math.floor(Date.UTC(2026, 10, 12, 7, 0) / 1000);

const user = (id: number, extra: Partial<User> = {}): User =>
  ({
    id,
    phone: `+7999000000${id}`,
    name: `Человек ${id}`,
    isAdmin: false,
    createdAt: 1,
    bonusBalance: 0,
    companyId: COMPANY,
    managedWorkerIds: null,
    position: null,
    ...extra,
  }) as User;

const ADMIN = user(1, { name: "Ирина", isAdmin: true });
const WORKER = user(7, { name: "Илья Кузнецов" });
const ANNA = user(8, { name: "Анна Петрова" });

const TASK = {
  id: 100,
  title: "Протереть витрину",
  workerId: 7,
  requiresPhoto: true,
  photoUrl: "/uploads/new.jpg",
  photoUrls: ["/uploads/new.jpg", "/uploads/second.jpg"],
  examplePhotoUrl: null,
  examplePhotoUrls: null,
  checklist: null,
  isCompleted: false,
  isRecurring: false,
  price: 0,
  companyId: COMPANY,
  verificationStatus: "submitted",
  verifierWorkerId: null,
  claimedByWorkerId: null,
} as unknown as Task;
const PREVIOUS = { ...TASK, id: 101, title: "Выложить витрину", workerId: 8, photoUrl: "/uploads/old.jpg", photoUrls: ["/uploads/old.jpg"], isCompleted: true } as Task;

function fingerprintRow(partial: Partial<FingerprintRow> & { id: number; taskId: number; photoUrl: string }): FingerprintRow {
  return {
    companyId: COMPANY,
    itemId: null,
    userId: null,
    kind: "result",
    hash: "0".repeat(64),
    createdAt: NOV12,
    matchKind: null,
    matchTaskId: null,
    matchUserId: null,
    matchPhotoUrl: null,
    matchCreatedAt: null,
    matchDistance: null,
    ...partial,
  };
}

let rows: FingerprintRow[];
let store: FingerprintStore;
const savedFlag = process.env.PHOTO_MATCH_DISABLED;

beforeEach(() => {
  delete process.env.PHOTO_MATCH_DISABLED;
  for (const fn of Object.values(storage)) fn.mockReset();
  storage.getUserById.mockImplementation(async (id: number) => [ADMIN, WORKER, ANNA].find((u) => u.id === id));
  storage.getTasks.mockResolvedValue([TASK, PREVIOUS]);
  storage.getAllUsers.mockResolvedValue([ADMIN, WORKER, ANNA]);
  storage.getCompanyById.mockResolvedValue({ id: COMPANY, timezone: "Europe/Moscow" });
  storage.getTask.mockImplementation(async (id: number) => [TASK, PREVIOUS].find((t) => t.id === id));
  storage.updateTask.mockImplementation(async (id: number, patch: Partial<Task>) => ({ ...TASK, id, ...patch }));

  rows = [
    fingerprintRow({ id: 1, taskId: 101, photoUrl: "/uploads/old.jpg", userId: 8 }),
    fingerprintRow({
      id: 2,
      taskId: 100,
      photoUrl: "/uploads/new.jpg",
      userId: 7,
      createdAt: Math.floor(Date.now() / 1000),
      matchKind: "result",
      matchTaskId: 101,
      matchUserId: 8,
      matchPhotoUrl: "/uploads/old.jpg",
      matchCreatedAt: NOV12,
      matchDistance: 1,
    }),
    fingerprintRow({ id: 3, taskId: 100, photoUrl: "/uploads/second.jpg", userId: 7 }),
  ];
  const drop = (pred: (r: FingerprintRow) => boolean) => { rows = rows.filter((r) => !pred(r)); };
  store = {
    insert: vi.fn(),
    candidates: vi.fn(async () => rows),
    flagged: vi.fn(async (companyId: number, since: number) =>
      rows.filter((r) => r.companyId === companyId && r.createdAt >= since && r.kind === "result" && r.matchKind)),
    ofTask: vi.fn(async (taskId: number) => rows.filter((r) => r.taskId === taskId)),
    removeTask: vi.fn(async (taskId: number) => drop((r) => r.taskId === taskId)),
    removeUrls: vi.fn(async (taskId: number, urls: string[]) => drop((r) => r.taskId === taskId && urls.includes(r.photoUrl))),
    prune: vi.fn(async () => 0),
  };
  configurePhotoMatch({
    store,
    readPhoto: vi.fn(async () => null),
    fingerprint: vi.fn(async () => null),
    getTask: async (id: number) => storage.getTask(id),
    publish: vi.fn(),
    now: () => Math.floor(Date.now() / 1000),
  });
});

afterEach(async () => {
  await photoMatchIdle();
  configurePhotoMatch(null);
  if (savedFlag === undefined) delete process.env.PHOTO_MATCH_DISABLED;
  else process.env.PHOTO_MATCH_DISABLED = savedFlag;
});

describe("GET /api/photo-matches", () => {
  it("без входа — 401", async () => {
    const app = await buildApp();
    const r = await request(app).get("/api/photo-matches");
    expect(r.status).toBe(401);
  });

  it("админ видит пометку с подписью и обоими фото", async () => {
    const app = await buildApp(ADMIN.id);
    const r = await request(app).get("/api/photo-matches");
    expect(r.status).toBe(200);
    expect(r.body.matches).toEqual([
      expect.objectContaining({
        taskId: 100,
        photoUrl: "/uploads/new.jpg",
        kind: "result",
        text: "Похоже на фото от 12.11 · «Выложить витрину» · Анна Петрова",
        previous: expect.objectContaining({ photoUrl: "/uploads/old.jpg", taskId: 101, userName: "Анна Петрова" }),
      }),
    ]);
  });

  it("исполнитель пометку не получает", async () => {
    const app = await buildApp(WORKER.id);
    const r = await request(app).get("/api/photo-matches");
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ matches: [] });
    // Анна (не руководитель) тоже ничего не принимает.
    const r2 = await request(await buildApp(ANNA.id)).get("/api/photo-matches");
    expect(r2.body).toEqual({ matches: [] });
  });

  it("нет таблицы — пустой список, другая ошибка — 500 JSON", async () => {
    const app = await buildApp(ADMIN.id);
    (store.flagged as ReturnType<typeof vi.fn>).mockRejectedValueOnce(Object.assign(new Error("no table"), { errno: 1146 }));
    const r = await request(app).get("/api/photo-matches");
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ matches: [] });

    (store.flagged as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error("boom"));
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const r2 = await request(app).get("/api/photo-matches");
    spy.mockRestore();
    expect(r2.status).toBe(500);
    expect(r2.headers["content-type"]).toMatch(/json/);
    expect(r2.body.message).toBe("Не удалось загрузить пометки фото");
  });

  it("выключено (PHOTO_MATCH_DISABLED=1) — пустой список", async () => {
    process.env.PHOTO_MATCH_DISABLED = "1";
    const r = await request(await buildApp(ADMIN.id)).get("/api/photo-matches");
    expect(r.body).toEqual({ matches: [] });
    expect(store.flagged).not.toHaveBeenCalled();
  });
});

describe("подчистка отпечатков", () => {
  it("удалили одно фото задачи — забыт только его отпечаток", async () => {
    const app = await buildApp(WORKER.id);
    const r = await request(app).delete("/api/tasks/100/photo").query({ url: "/uploads/new.jpg" });
    expect(r.status).toBe(200);
    await photoMatchIdle();
    expect(store.removeUrls).toHaveBeenCalledWith(100, ["/uploads/new.jpg"]);
    expect(rows.map((x) => x.photoUrl).sort()).toEqual(["/uploads/old.jpg", "/uploads/second.jpg"]);
  });

  it("удалили все фото задачи — забыты все", async () => {
    const app = await buildApp(WORKER.id);
    const r = await request(app).delete("/api/tasks/100/photo");
    expect(r.status).toBe(200);
    await photoMatchIdle();
    expect(rows.map((x) => x.taskId)).toEqual([101]);
  });

  it("удалили задачу (общий services/task-delete.ts) — её отпечатки тоже", async () => {
    await removeTask(TASK, ADMIN.id);
    await photoMatchIdle();
    expect(storage.deleteTask).toHaveBeenCalledWith(100);
    expect(store.removeTask).toHaveBeenCalledWith(100);
    expect(rows.map((x) => x.taskId)).toEqual([101]);
  });
});
