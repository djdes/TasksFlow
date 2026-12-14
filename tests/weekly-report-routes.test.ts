/**
 * «Итоги недели» и «Отчёты» — одни и те же числа: одну неделю прогоняем
 * через GET /api/reports/summary и через рассылку, записи берёт тот же
 * weeklyStore.getReportItems, что работает на проде (server/report-items.ts).
 * Плюс возвраты на доработку: «Вернуть» на проверке и возврат из WeSetup
 * пишутся в audit_log (task.rejected) — по ним итоги считают «вернули».
 */
import express from "express";
import { createServer } from "node:http";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { startOfDayInZone } from "../shared/day";
import { buildWeeklyReport, runWeeklyReports, type WeeklySender, type WeeklyStore } from "../server/services/weekly-report";
import { weeklyStore } from "../server/reminders-runtime";

const { storage, listHistory, recordAudit } = vi.hoisted(() => ({
  storage: {
    getApiKeyByHash: vi.fn(),
    updateApiKeyLastUsed: vi.fn(),
    getUserById: vi.fn(),
    getCompanyById: vi.fn(),
    getTasks: vi.fn(),
    getAllUsers: vi.fn(),
    getTask: vi.fn(),
    updateTask: vi.fn(),
    rejectVerification: vi.fn(),
  },
  listHistory: vi.fn(),
  recordAudit: vi.fn(async () => {}),
}));

vi.mock("../server/storage", () => ({
  storage,
  DatabaseStorage: { parseManagedWorkerIds: (raw: string | null) => (raw ? JSON.parse(raw) : null) },
}));
vi.mock("../server/task-history-store", () => ({ listHistory, resetStore: {} }));
vi.mock("../server/audit-log", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../server/audit-log")>()),
  recordAudit,
}));
vi.mock("../server/mail", () => ({ sendTaskCompletedEmail: vi.fn() }));
vi.mock("../server/webhook-queue", () => ({ attemptOrEnqueue: vi.fn().mockResolvedValue(undefined) }));

let sessionStore: Record<string, unknown>;

async function buildApp() {
  const { registerRoutes } = await import("../server/routes");
  const app = express();
  app.use(express.json());
  app.use((req: any, _res, next) => {
    req.session = sessionStore;
    next();
  });
  await registerRoutes(createServer(app), app);
  return app;
}

const TZ = "Europe/Moscow";
const utc = (y: number, m: number, d: number, h = 0, mi = 0) => Date.UTC(y, m - 1, d, h, mi) / 1000;
// «Сейчас» — понедельник 14.12.2026, 09:00 по Москве.
const NOW = utc(2026, 12, 14, 6);
const WEEK = { from: "2026-12-07", to: "2026-12-13" };

const company = { id: 1, name: "Кафе", email: null, createdAt: 1, timezone: TZ, lastResetDay: "2026-12-14", notifySettings: null, notifyState: null };
const person = (extra: Record<string, unknown>) => ({
  phone: "+79990000000", isAdmin: false, companyId: 1, managedWorkerIds: null, roleId: null, locationId: null,
  tgChatId: null, tgStartedAt: null, email: null, notifyPrefs: null, createdAt: 1, ...extra,
});
const admin = person({ id: 1, name: "Ирина", isAdmin: true, tgChatId: 1001, tgStartedAt: 1 });
const anna = person({ id: 10, name: "Анна" });
const boris = person({ id: 11, name: "Борис" });
const chef = person({ id: 12, name: "Шеф", managedWorkerIds: "[10]", tgChatId: 1012, tgStartedAt: 1 });
const vera = person({ id: 14, name: "Вера" });
const people = [admin, anna, boris, chef, vera];

let rowId = 0;
const row = (workerId: number, day: string, status: string, extra: Record<string, unknown> = {}) => ({
  id: ++rowId, taskId: 1000 + rowId, companyId: 1, workerId, day, status, title: `Задача ${rowId}`, category: null,
  price: 0, completedAt: status === "done" || status === "claimed" ? utc(2026, 12, Number(day.slice(8)), 7) : null,
  photoUrls: null, checklist: null, claimedByWorkerId: null, verificationStatus: null, verifiedByUserId: null,
  verifiedAt: null, createdAt: 1, ...extra,
});
// task_history так, как её пишет ночной сброс.
const rows = [
  row(10, "2026-12-07", "done", { price: 100, photoUrls: '["/uploads/a.jpg"]' }),
  row(10, "2026-12-08", "done"),
  row(10, "2026-12-09", "missed"),
  row(10, "2026-12-10", "done"),
  row(10, "2026-12-11", "claimed", { claimedByWorkerId: 11 }),
  row(11, "2026-12-07", "missed"),
  row(11, "2026-12-08", "missed"),
  row(11, "2026-12-09", "done"),
  row(14, "2026-12-12", "done"),
  // Позапрошлая неделя.
  row(10, "2026-12-01", "done"),
  row(10, "2026-12-02", "missed"),
  row(10, "2026-12-03", "missed"),
  row(11, "2026-12-03", "done"),
];

const task = (extra: Record<string, unknown>) => ({
  id: 1, title: "Разовая", workerId: 10, isCompleted: false, isRecurring: false, completedAt: null, createdAt: 1,
  dueDate: null, photoUrl: null, photoUrls: [], checklist: [], weekDays: null, monthDay: null, price: 0, category: null,
  claimedByWorkerId: null, verificationStatus: null, verifierWorkerId: null, companyId: 1, ...extra,
});
// Разовые задачи сброс не архивирует — они в tasks.
const tasks = [
  task({ id: 70, workerId: 10, isCompleted: true, completedAt: utc(2026, 12, 12, 7), price: 50 }), // сделана в субботу
  task({ id: 71, workerId: 11, verificationStatus: "submitted", dueDate: startOfDayInZone("2026-12-10", TZ) }), // ждёт проверки
  task({ id: 72, workerId: 14, dueDate: startOfDayInZone("2026-12-11", TZ) }), // просрочена
  task({ id: 73, workerId: 11, isCompleted: true, completedAt: utc(2026, 12, 14, 5) }), // сегодня — не прошлая неделя
  task({ id: 74, workerId: 10, isRecurring: true, verificationStatus: "rejected" }), // вернули сегодня
];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW * 1000);
  Object.values(storage).forEach((m) => m.mockReset());
  listHistory.mockReset();
  recordAudit.mockClear();
  sessionStore = {};
  storage.getCompanyById.mockResolvedValue(company);
  storage.getAllUsers.mockResolvedValue(people);
  storage.getUserById.mockImplementation(async (id: number) => people.find((p) => p.id === id));
  storage.getTasks.mockResolvedValue(tasks);
  // Как SQL в task-history-store: компания, дни, люди.
  listHistory.mockImplementation(async (q: { from: string; to: string; workerIds: number[] | null }) =>
    rows.filter((r) => r.day >= q.from && r.day <= q.to && (q.workerIds === null || q.workerIds.includes(r.workerId))),
  );
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/** Как «Выполнение» в Reports.tsx. */
const reportsRate = (t: { done: number; missed: number }) => Math.round((t.done / (t.done + t.missed)) * 100);

async function summary(userId: number, from = WEEK.from, to = WEEK.to) {
  const app = await buildApp();
  sessionStore.userId = userId;
  const r = await request(app).get(`/api/reports/summary?from=${from}&to=${to}`);
  expect(r.status).toBe(200);
  return r.body as { totals: { done: number; missed: number; bonus: number }; people: { workerId: number; done: number; missed: number }[] };
}

async function weeklyFor(scope: number[] | null) {
  const scopeCompany = { id: 1, tz: TZ, today: "2026-12-14" };
  const [items, prevItems] = await Promise.all([
    weeklyStore.getReportItems(scopeCompany, WEEK.from, WEEK.to, tasks as any),
    weeklyStore.getReportItems(scopeCompany, "2026-11-30", "2026-12-06", tasks as any),
  ]);
  return buildWeeklyReport({ week: WEEK, scope, items, prevItems, users: people as any, tz: TZ, tasks: tasks as any })!;
}

describe("«Итоги недели» = «Отчёты» за ту же неделю", () => {
  it("админ: сделано, не сделано, процент, премии и люди совпадают", async () => {
    const s = await summary(admin.id);
    const r = await weeklyFor(null);
    expect(s.totals).toMatchObject({ done: 6, missed: 3, bonus: 150 });
    expect(r).toMatchObject({ done: s.totals.done, missed: s.totals.missed, total: s.totals.done + s.totals.missed, bonus: s.totals.bonus });
    expect(r.pct).toBe(reportsRate(s.totals));
    expect(r.pct).toBe(67);

    // Позапрошлая неделя — тоже как в «Отчётах».
    const prev = await summary(admin.id, "2026-11-30", "2026-12-06");
    expect(r.prevPct).toBe(reportsRate(prev.totals));

    // Люди: тот же счёт, что в таблице «По сотрудникам».
    for (const p of [...r.best, ...r.attention]) {
      const inReports = s.people.find((x) => x.workerId === p.workerId)!;
      expect([p.done, p.total]).toEqual([inReports.done, inReports.done + inReports.missed]);
    }
    expect(r.attention.map((p) => p.name)).toEqual(["Борис", "Анна"]);
    // Просроченная разовая — сверх «Отчётов»: её там нет ни в одном дне.
    expect(r.overdue).toBe(1);
  });

  it("руководитель из WeSetup: свои люди — как его «Отчёты»", async () => {
    const s = await summary(chef.id);
    const r = await weeklyFor([10, 12]);
    expect(r).toMatchObject({ scoped: true, done: s.totals.done, missed: s.totals.missed });
    expect(r.pct).toBe(reportsRate(s.totals));
    expect(r.overdue).toBe(0); // просрочила Вера — не его человек
  });

  it("рассылка с настоящей выборкой: в тексте — числа «Отчётов», ссылка открывает ту же неделю", async () => {
    const s = await summary(admin.id);
    let state: string | null = null;
    const store: WeeklyStore = {
      listCompanies: async () => [{ ...company, notifyState: state }],
      claimNotify: async (_id, prev, next) => (state === prev ? ((state = next), true) : false),
      getUsers: async () => people as any,
      getTasks: async () => tasks as any,
      getReportItems: weeklyStore.getReportItems,
    };
    const sendText = vi.fn(async () => {});
    const sender: WeeklySender = { sendText };
    const runs = await runWeeklyReports(store, sender, utc(2026, 12, 14, 5, 30), { baseUrl: "https://tasksflow.ru" });
    expect(runs).toEqual([{ companyId: 1, slot: "weekly", ...WEEK, sent: 2 }]);
    const [toAdmin, toChef] = sendText.mock.calls as unknown as [number, string, { url: string }][];
    expect(toAdmin[1]).toContain(`Выполнено в срок: <b>${reportsRate(s.totals)}%</b> — ${s.totals.done} из ${s.totals.done + s.totals.missed}`);
    expect(toChef[1]).toContain("· ваши сотрудники");

    const link = new URL(toAdmin[2].url);
    expect(link.pathname).toBe("/reports");
    const again = await summary(admin.id, link.searchParams.get("from")!, link.searchParams.get("to")!);
    expect(again.totals).toEqual(s.totals);
  });
});

describe("«Вернули на доработку» — в audit_log", () => {
  it("«Вернуть» на проверке записывает task.rejected с исполнителем", async () => {
    const app = await buildApp();
    sessionStore.userId = admin.id;
    const submitted = task({ id: 100, title: "Уборка зала", isRecurring: true, verificationStatus: "submitted", verifierWorkerId: 12 });
    storage.getTask.mockResolvedValue(submitted);
    storage.rejectVerification.mockResolvedValue(true);
    const r = await request(app).post("/api/tasks/100/verify").send({ decision: "reject", reason: "Нет фото витрины" });
    expect(r.status).toBe(200);
    expect(recordAudit).toHaveBeenCalledWith({
      companyId: 1,
      actorWorkerId: 1,
      taskId: 100,
      action: "task.rejected",
      payload: { workerId: 10, title: "Уборка зала", reason: "Нет фото витрины", source: "review" },
    });
  });

  it("возврат из WeSetup (mark-returned) — тоже", async () => {
    const app = await buildApp();
    sessionStore.userId = admin.id;
    const done = task({ id: 101, title: "Журнал температур", workerId: 11, isRecurring: true, isCompleted: true });
    storage.getTask.mockResolvedValue(done);
    storage.updateTask.mockResolvedValue(done);
    const r = await request(app).post("/api/tasks/101/mark-returned").send({ reason: "Не та форма" });
    expect(r.status).toBe(200);
    expect(recordAudit).toHaveBeenCalledWith(
      expect.objectContaining({ taskId: 101, action: "task.rejected", payload: expect.objectContaining({ workerId: 11, source: "wesetup" }) }),
    );
  });

  it("не вернули (задача уже не на проверке) — записи нет", async () => {
    const app = await buildApp();
    sessionStore.userId = admin.id;
    storage.getTask.mockResolvedValue(task({ id: 102, verificationStatus: "approved" }));
    const r = await request(app).post("/api/tasks/102/verify").send({ decision: "reject", reason: "Поздно" });
    expect(r.status).toBe(409);
    expect(recordAudit).not.toHaveBeenCalledWith(expect.objectContaining({ action: "task.rejected" }));
  });
});
