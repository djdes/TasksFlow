/**
 * «Итоги недели»: какая неделя и когда, расчёт на записях журнала (сделано,
 * не сделано, на проверке, сделал коллега, просроченные разовые, возвраты),
 * лучшие и «требуют внимания», точки, тексты Telegram, push и письма,
 * получатели по правам «Отчётов» и отправка раз в неделю.
 */
import { describe, expect, it, vi } from "vitest";
import type { HistoryItem, HistoryStatus } from "../shared/history";
import { DEFAULT_NOTIFY, DEFAULT_PREFS, NOTIFY_PREF_KEYS, NOTIFY_PREF_TEXT, notifyPrefsInputSchema, parseNotifyPrefs } from "../shared/notify";
import { resolveAccess, seesTeamReports, type AccessRole } from "../shared/roles";
import { shiftDay, startOfDayInZone } from "../shared/day";
import { periodLabel, previousWeek, readPeriodParams, reportsPeriodPath, weekStart } from "../shared/weekly-report";
import { renderReportEmail } from "../server/email-templates";
import {
  buildWeeklyReport,
  deltaText,
  overdueOneOffs,
  runWeeklyReports,
  weeklyDue,
  weeklyEmail,
  weeklyPush,
  weeklySendDay,
  weeklyTelegramText,
  type WeeklyCompany,
  type WeeklySender,
  type WeeklyStore,
} from "../server/services/weekly-report";

vi.mock("../server/storage", () => ({
  storage: {},
  DatabaseStorage: { parseManagedWorkerIds: (raw: string | null) => (raw ? JSON.parse(raw) : null) },
}));

const TZ = "Europe/Moscow";
const utc = (y: number, m: number, d: number, h = 0, mi = 0) => Date.UTC(y, m - 1, d, h, mi) / 1000;
/** 14.12.2026 — понедельник; время по Москве. */
const monday = (h: number, mi = 0) => utc(2026, 12, 14, h - 3, mi);
const tuesday = (h: number, mi = 0) => utc(2026, 12, 15, h - 3, mi);
const WEEK = { from: "2026-12-07", to: "2026-12-13" };

// ---------------------------------------------------------------------------
// Фикстуры: записи журнала (как их отдаёт server/report-items.ts)

let seq = 0;
function item(workerId: number, day: string, status: HistoryStatus, extra: Partial<HistoryItem> = {}): HistoryItem {
  seq++;
  return {
    key: `${seq}:${day}`, taskId: seq, workerId, day, title: `Задача ${seq}`, category: null, status,
    completedAt: null, time: null, photoUrls: [], checklist: null, price: 0, claimedByWorkerId: null,
    verificationStatus: null, ...extra,
  };
}
/** n записей, по дням с from. */
function times(n: number, workerId: number, from: string, status: HistoryStatus, extra: Partial<HistoryItem> = {}): HistoryItem[] {
  return Array.from({ length: n }, (_, i) => item(workerId, shiftDay(from, i % 7), status, extra));
}

// Прошлая неделя (7–13 декабря).
const weekItems = [
  ...times(5, 10, WEEK.from, "done", { photoUrls: ["/uploads/a.jpg"], price: 100 }), // Анна: 5 из 5, с фото и премией
  item(10, "2026-12-08", "claimed"), // сделал коллега — в счёт не идёт
  ...times(3, 11, WEEK.from, "done"), // Борис: 3 из 5
  ...times(2, 11, "2026-12-10", "missed"),
  ...times(3, 14, WEEK.from, "done"), // Вера: 4 из 4, одна на проверке
  item(14, "2026-12-12", "submitted"),
  ...times(2, 15, WEEK.from, "done"), // Глеб: 2 из 2 — мало для «лучших»
];
// Позапрошлая (30 ноября – 6 декабря): 12 из 16.
const prevItems = [
  ...times(6, 10, "2026-11-30", "done"),
  ...times(2, 11, "2026-11-30", "done"),
  ...times(2, 11, "2026-12-03", "missed"),
  ...times(4, 14, "2026-11-30", "done"),
  ...times(2, 14, "2026-12-04", "missed"),
];

function user(extra: Record<string, unknown>) {
  return {
    id: 10, name: "Анна", phone: "+79990000010", isAdmin: false, isRoot: false, companyId: 1, createdAt: 1,
    bonusBalance: 0, managedWorkerIds: null, position: null, tgChatId: null, tgStartedAt: null, email: null,
    notifyPrefs: null, roleId: null, locationId: null, ...extra,
  } as any;
}

const anna = user({ id: 10, name: "Анна", locationId: 1 });
const boris = user({ id: 11, name: "Борис <старший>", locationId: 1 });
const vera = user({ id: 14, name: "Вера", locationId: 2 });
const gleb = user({ id: 15, name: "Глеб" });
const admin = user({ id: 1, name: "Ирина", isAdmin: true, tgChatId: 1001, tgStartedAt: 1, email: "boss@firma.ru" });
// Руководитель из WeSetup: свои люди — Анна и Борис.
const chef = user({ id: 12, name: "Шеф", managedWorkerIds: "[10,11]", tgChatId: 1012, tgStartedAt: 1 });
// Своя роль «Видит отчёты» — вся компания; только почта.
const lead = user({ id: 16, name: "Старшая смены", roleId: 5, email: "lead@firma.ru" });
// Своя роль «Ставит задачи» без отчётов — итогов не получает.
const planner = user({ id: 17, name: "Планировщик", roleId: 6, tgChatId: 1017, tgStartedAt: 1, email: "plan@firma.ru" });
// Админ, выключивший «Итоги недели».
const muted = user({ id: 18, name: "Без итогов", isAdmin: true, tgChatId: 1018, tgStartedAt: 1, notifyPrefs: '{"weekly":false}' });
// Бот не открыт, почты нет: дойти не до кого.
const silent = user({ id: 19, name: "Без каналов", isAdmin: true, tgChatId: 1019, tgStartedAt: null });

const roles: AccessRole[] = [
  { id: 5, companyId: 1, name: "Старшая смены", permissions: { manageTasks: false, manageUsers: false, verifyTasks: false, viewReports: true, requiresApproval: false } },
  { id: 6, companyId: 1, name: "Планировщик", permissions: { manageTasks: true, manageUsers: false, verifyTasks: true, viewReports: false, requiresApproval: false } },
];
const users = [admin, anna, boris, chef, vera, gleb, lead, planner, muted, silent];
const locations = [
  { id: 1, name: "Кафе на Ленина" },
  { id: 2, name: "Склад" },
];

function task(extra: Record<string, unknown>) {
  return {
    id: 1, title: "Задача", workerId: 10, isCompleted: false, isRecurring: false, completedAt: null, createdAt: 1,
    dueDate: null, verificationStatus: null, companyId: 1, photoUrls: [], checklist: [], price: 0, ...extra,
  } as any;
}
/** Срок разовой задачи — полночь дня в поясе того, кто ставил. */
const due = (day: string) => startOfDayInZone(day, TZ);
const tasks = [
  task({ id: 50, workerId: 11, dueDate: due("2026-12-10") }), // Борис просрочил
  task({ id: 51, workerId: 10, dueDate: due("2026-12-09"), verificationStatus: "submitted" }), // ждёт проверки — не просрочка
  task({ id: 52, workerId: 14, dueDate: due("2026-12-15") }), // срок ещё не наступил
  task({ id: 53, workerId: 15, dueDate: due("2026-12-08"), isCompleted: true, completedAt: utc(2026, 12, 8, 9) }),
  task({ id: 54, workerId: 14, isRecurring: true, dueDate: due("2026-12-08") }), // регулярная
  task({ id: 55, workerId: null, dueDate: due("2026-12-08") }), // без исполнителя
];
const returns = [{ workerId: 11 }, { workerId: 14 }];

const input = (scope: number[] | null) => ({
  week: WEEK, scope, items: weekItems, prevItems, users, tz: TZ, tasks, locations, returns,
});

// ---------------------------------------------------------------------------

describe("неделя: какая, как подписать, ссылка в «Отчёты»", () => {
  it("прошлая неделя — с понедельника по воскресенье", () => {
    expect(weekStart("2026-12-14")).toBe("2026-12-14");
    expect(weekStart("2026-12-13")).toBe("2026-12-07");
    expect(previousWeek("2026-12-14")).toEqual(WEEK);
    expect(previousWeek("2026-12-16")).toEqual(WEEK);
    expect(previousWeek("2026-01-01")).toEqual({ from: "2025-12-22", to: "2025-12-28" });
  });

  it("подпись периода: один месяц, два месяца, через Новый год; коротко — для кнопки", () => {
    expect(periodLabel("2026-12-07", "2026-12-13")).toBe("7–13 декабря");
    expect(periodLabel("2026-11-30", "2026-12-06")).toBe("30 ноября – 6 декабря");
    expect(periodLabel("2025-12-29", "2026-01-04")).toBe("29 декабря 2025 – 4 января 2026");
    expect(periodLabel("2026-12-07", "2026-12-13", { short: true })).toBe("7–13 дек");
    expect(periodLabel("2026-11-30", "2026-12-06", { short: true })).toBe("30 ноя – 6 дек");
    expect(periodLabel("2025-12-29", "2026-01-04", { short: true })).toBe("29 дек – 4 янв");
  });

  it("ссылка открывает «Сводку» за неделю, Reports.tsx читает период обратно", () => {
    const path = reportsPeriodPath(WEEK.from, WEEK.to);
    expect(path).toBe("/reports?tab=summary&from=2026-12-07&to=2026-12-13");
    expect(readPeriodParams(path.slice(path.indexOf("?")))).toEqual(WEEK);
    expect(readPeriodParams("?from=2026-12-13&to=2026-12-07")).toBeNull();
    expect(readPeriodParams("?from=2026-13-01&to=2026-12-07")).toBeNull();
    expect(readPeriodParams("?tab=summary")).toBeNull();
    expect(readPeriodParams("")).toBeNull();
  });
});

describe("когда отправлять", () => {
  it("понедельник, время утренней сводки, ещё не отправляли", () => {
    expect(weeklySendDay(DEFAULT_NOTIFY, "2026-12-16")).toBe("2026-12-14");
    expect(weeklyDue(DEFAULT_NOTIFY, {}, "2026-12-14", 8 * 60 + 29)).toBeNull();
    expect(weeklyDue(DEFAULT_NOTIFY, {}, "2026-12-14", 8 * 60 + 30)).toEqual(WEEK);
    // Сервер лежал утром — итоги придут днём, но не ночью.
    expect(weeklyDue(DEFAULT_NOTIFY, {}, "2026-12-14", 15 * 60)).toEqual(WEEK);
    expect(weeklyDue(DEFAULT_NOTIFY, {}, "2026-12-14", 22 * 60 + 5)).toBeNull();
    // Во вторник за прошлую неделю уже не шлём.
    expect(weeklyDue(DEFAULT_NOTIFY, {}, "2026-12-15", 9 * 60)).toBeNull();
  });

  it("раз в неделю: неделя записана — повторно не пора; запись прошлой недели не мешает", () => {
    expect(weeklyDue(DEFAULT_NOTIFY, { weekly: "2026-12-07" }, "2026-12-14", 9 * 60)).toBeNull();
    expect(weeklyDue(DEFAULT_NOTIFY, { weekly: "2026-11-30", morning: "2026-12-14" }, "2026-12-14", 9 * 60)).toEqual(WEEK);
  });

  it("понедельник выключен в днях напоминаний — первый включённый день недели", () => {
    const fromTuesday = { ...DEFAULT_NOTIFY, days: [2, 3, 4, 5] };
    expect(weeklySendDay(fromTuesday, "2026-12-14")).toBe("2026-12-15");
    expect(weeklyDue(fromTuesday, {}, "2026-12-14", 9 * 60)).toBeNull();
    expect(weeklyDue(fromTuesday, {}, "2026-12-15", 8 * 60 + 30)).toEqual(WEEK);
    const weekendOnly = { ...DEFAULT_NOTIFY, days: [0, 6] };
    expect(weeklySendDay(weekendOnly, "2026-12-14")).toBe("2026-12-19");
  });

  it("утренняя сводка в своё время или выключена — тогда в 08:00", () => {
    const early = { ...DEFAULT_NOTIFY, morning: "07:15" };
    expect(weeklyDue(early, {}, "2026-12-14", 7 * 60 + 14)).toBeNull();
    expect(weeklyDue(early, {}, "2026-12-14", 7 * 60 + 15)).toEqual(WEEK);
    const noMorning = { ...DEFAULT_NOTIFY, morning: null };
    expect(weeklyDue(noMorning, {}, "2026-12-14", 7 * 60 + 59)).toBeNull();
    expect(weeklyDue(noMorning, {}, "2026-12-14", 8 * 60)).toEqual(WEEK);
  });
});

describe("расчёт", () => {
  it("вся компания: в срок 14 из 16, к позапрошлой +13 п.п., просрочки, возвраты, фото, премии", () => {
    const r = buildWeeklyReport(input(null))!;
    expect(r).toMatchObject({
      ...WEEK,
      scoped: false,
      done: 14, // «на проверке» — сделано, «сделал коллега» — не в счёт
      total: 16,
      pct: 88,
      missed: 2,
      prevPct: 75,
      overdue: 1,
      returned: 2,
      photos: 5,
      bonus: 500,
    });
    expect(deltaText(r)).toBe("+13 п.п. к прошлой неделе");
  });

  it("лучшие и «требуют внимания» — от 3 задач, граница 90%", () => {
    const r = buildWeeklyReport(input(null))!;
    expect(r.best.map((p) => [p.name, p.pct, p.done, p.total])).toEqual([
      ["Анна", 100, 5, 5],
      ["Вера", 100, 4, 4],
    ]);
    expect(r.attention.map((p) => [p.name, p.pct, p.done, p.total])).toEqual([["Борис <старший>", 60, 3, 5]]);
    // Глеб с двумя задачами — ни там, ни там.
    expect([...r.best, ...r.attention].some((p) => p.workerId === 15)).toBe(false);
  });

  it("не больше трёх в каждом списке; хуже — выше", () => {
    const crowd = [20, 21, 22, 23, 24].flatMap((id, i) => [...times(4, id, WEEK.from, "done"), ...times(i + 1, id, WEEK.from, "missed")]);
    const people = [20, 21, 22, 23, 24].map((id) => user({ id, name: `Сотрудник ${id}` }));
    const r = buildWeeklyReport({ ...input(null), items: crowd, users: people, locations: [] })!;
    expect(r.attention.map((p) => p.workerId)).toEqual([24, 23, 22]);
    expect(r.best).toEqual([]);
  });

  it("по точкам — как фильтр «Точка» в «Отчётах»; без точки — последней строкой", () => {
    const r = buildWeeklyReport(input(null))!;
    expect(r.locations).toEqual([
      { name: "Кафе на Ленина", done: 8, total: 10, pct: 80 },
      { name: "Склад", done: 4, total: 4, pct: 100 },
      { name: "Без точки", done: 2, total: 2, pct: 100 },
    ]);
    // Точек в компании нет — раздела нет.
    expect(buildWeeklyReport({ ...input(null), locations: [] })!.locations).toEqual([]);
  });

  it("руководитель из WeSetup — только свои люди: числа, просрочки, возвраты, без раздела точек", () => {
    const scope = resolveAccess(chef, null).reportScope;
    expect(scope).toEqual([10, 11, 12]);
    const r = buildWeeklyReport(input(scope))!;
    expect(r).toMatchObject({ scoped: true, done: 8, total: 10, pct: 80, missed: 2, prevPct: 80, overdue: 1, returned: 1 });
    expect(deltaText(r)).toBe("как на прошлой неделе");
    expect(r.best.map((p) => p.name)).toEqual(["Анна"]);
    expect(r.attention.map((p) => p.name)).toEqual(["Борис <старший>"]);
    // Все его люди на одной точке — сравнивать нечего.
    expect(r.locations).toEqual([]);
  });

  it("пустая неделя — null, отправлять нечего; позапрошлой нет — без сравнения", () => {
    expect(buildWeeklyReport({ ...input(null), items: [] })).toBeNull();
    // Только «сделал коллега» — тоже пусто: в «Отчётах» выполнение «—».
    expect(buildWeeklyReport({ ...input(null), items: [item(10, WEEK.from, "claimed")] })).toBeNull();
    const r = buildWeeklyReport({ ...input(null), prevItems: [] })!;
    expect(r.prevPct).toBeNull();
    expect(deltaText(r)).toBeNull();
  });

  it("просроченные разовые: срок до конца недели, не сделано и не на проверке", () => {
    // Как inScope у админа: вся компания, но задача без исполнителя — ничья.
    const all = (id: number | null | undefined) => id != null;
    expect(overdueOneOffs(tasks, TZ, WEEK.to, all)).toBe(1);
    expect(overdueOneOffs(tasks, TZ, WEEK.to, () => true)).toBe(2);
    // Срок 13-го (воскресенье) — ещё в этой неделе; 14-го — уже нет.
    expect(overdueOneOffs([task({ dueDate: due("2026-12-13") })], TZ, WEEK.to, all)).toBe(1);
    expect(overdueOneOffs([task({ dueDate: due("2026-12-14") })], TZ, WEEK.to, all)).toBe(0);
    // Срок ставили из Владивостока (полночь там — 17:00 накануне по Москве) — день тот же.
    expect(overdueOneOffs([task({ dueDate: startOfDayInZone("2026-12-14", "Asia/Vladivostok") })], TZ, WEEK.to, all)).toBe(0);
  });

  it("возвраты неизвестны (audit_log недоступен) — строки нет", () => {
    const r = buildWeeklyReport({ ...input(null), returns: null })!;
    expect(r.returned).toBeNull();
    expect(weeklyTelegramText(r)).not.toContain("доработку");
  });
});

describe("тексты", () => {
  it("Telegram: проценты, сравнение, списки и точки; имена экранированы", () => {
    const r = buildWeeklyReport(input(null))!;
    expect(weeklyTelegramText(r)).toBe(
      [
        "📊 <b>Итоги недели · 7–13 декабря</b>",
        "",
        "Выполнено в срок: <b>88%</b> — 14 из 16 (+13 п.п. к прошлой неделе)",
        "Не выполнено: 2",
        "Просрочены разовые задачи: 1",
        "Вернули на доработку: 2",
        "Фотоотчётов: 5 · премии: 500 ₽",
        "",
        "<b>Лучшие</b>",
        "1. Анна — 100% (5 из 5)",
        "2. Вера — 100% (4 из 4)",
        "",
        "<b>Требуют внимания</b>",
        "• Борис &lt;старший&gt; — 60% (3 из 5)",
        "",
        "<b>По точкам</b>",
        "• Кафе на Ленина — 80% (8 из 10)",
        "• Склад — 100% (4 из 4)",
        "• Без точки — 100% (2 из 2)",
      ].join("\n"),
    );
  });

  it("Telegram руководителю — с пометкой «ваши сотрудники»; длинное имя укорочено", () => {
    const r = buildWeeklyReport(input([10, 11, 12]))!;
    expect(weeklyTelegramText(r).split("\n")[0]).toBe("📊 <b>Итоги недели · 7–13 декабря</b> · ваши сотрудники");
    const long = { ...r, attention: [{ ...r.attention[0], name: "Я".repeat(100) }] };
    expect(weeklyTelegramText(long)).toContain(`• ${"Я".repeat(59)}… — 60% (3 из 5)`);
  });

  it("push — коротко, по нажатию «Отчёты» за эту неделю", () => {
    const r = buildWeeklyReport(input(null))!;
    expect(weeklyPush(r)).toEqual({
      title: "Итоги недели: 88% в срок",
      body: "7–13 декабря · 14 из 16 · не выполнено: 2 · просрочено разовых: 1",
      url: "/reports?tab=summary&from=2026-12-07&to=2026-12-13",
      tag: "weekly",
    });
    const clean = buildWeeklyReport({ ...input([10]), tasks: [] })!;
    expect(weeklyPush(clean).body).toBe("7–13 декабря · 5 из 5 · без пропусков");
  });

  it("письмо: тема, показатели, разделы, кнопка; HTML экранирован", () => {
    const r = buildWeeklyReport(input(null))!;
    const url = `https://tasksflow.ru${reportsPeriodPath(WEEK.from, WEEK.to)}`;
    const mail = weeklyEmail(r, url);
    expect(mail.subject).toBe("Итоги недели 7–13 декабря: 88% задач в срок");
    expect(mail.stats).toEqual([
      { label: "Выполнено в срок", value: "88%", note: "14 из 16 · +13 п.п. к прошлой неделе" },
      { label: "Не выполнено", value: "2" },
      { label: "Просрочены разовые задачи", value: "1", note: "Срок прошёл, задача не выполнена" },
      { label: "Вернули на доработку", value: "2" },
      { label: "Фотоотчётов", value: "5" },
      { label: "Премии", value: "500 ₽" },
    ]);
    const { subject, html } = renderReportEmail(mail);
    expect(subject).toBe(mail.subject);
    expect(html).toContain("Итоги недели");
    expect(html).toContain("7–13 декабря");
    expect(html).toContain("14 из 16 · +13 п.п. к прошлой неделе");
    expect(html).toContain("Требуют внимания");
    expect(html).toContain("Борис &lt;старший&gt;");
    expect(html).not.toContain("Борис <старший>");
    expect(html).toContain("60% · 3 из 5");
    expect(html).toContain("Кафе на Ленина");
    expect(html).toContain('href="https://tasksflow.ru/reports?tab=summary&amp;from=2026-12-07&amp;to=2026-12-13"');
    expect(html).toContain("«Мой аккаунт» → «Уведомления»");
  });

  it("письмо руководителю: «ваши сотрудники», пустые разделы не рисуются", () => {
    const r = buildWeeklyReport({ ...input([10, 11, 12]) })!;
    const mail = weeklyEmail(r, "https://tasksflow.ru/reports");
    expect(mail.lead).toBe("7–13 декабря · ваши сотрудники");
    const { html } = renderReportEmail(mail);
    expect(html).not.toContain("По точкам");
  });
});

describe("личная настройка «Итоги недели»", () => {
  it("по умолчанию включена, у старых записей — тоже; выключается отдельно от остальных", () => {
    expect(DEFAULT_PREFS.weekly).toBe(true);
    expect(NOTIFY_PREF_KEYS).toContain("weekly");
    expect(NOTIFY_PREF_TEXT.weekly).toMatchObject({ title: "Итоги недели", reportsOnly: true });
    expect(parseNotifyPrefs(null).weekly).toBe(true);
    expect(parseNotifyPrefs('{"digest":false}')).toMatchObject({ digest: false, weekly: true });
    expect(parseNotifyPrefs('{"weekly":false}')).toMatchObject({ weekly: false, digest: true });
  });

  it("старый кабинет присылает настройки без weekly — это не ошибка", () => {
    const { weekly: _weekly, ...old } = DEFAULT_PREFS;
    expect(notifyPrefsInputSchema.safeParse(old).success).toBe(true);
    expect(notifyPrefsInputSchema.safeParse({ ...old, weekly: "да" }).success).toBe(false);
  });

  it("пункт видят те, кто в «Отчётах» видит не только себя", () => {
    const byRole = new Map(roles.map((r) => [r.id, r]));
    const sees = (u: any) => seesTeamReports(resolveAccess(u, byRole.get(u.roleId) ?? null));
    expect(sees(admin)).toBe(true);
    expect(sees(lead)).toBe(true);
    expect(sees(chef)).toBe(true);
    expect(sees(planner)).toBe(false);
    expect(sees(anna)).toBe(false);
    // Руководитель без людей — только он сам.
    expect(sees(user({ id: 30, managedWorkerIds: "[]" }))).toBe(false);
  });
});

// ---------------------------------------------------------------------------

function setup(opts: {
  companies?: WeeklyCompany[];
  users?: any[];
  items?: HistoryItem[];
  pushable?: number[];
  sender?: Partial<WeeklySender>;
} = {}) {
  const companies = opts.companies ?? [company()];
  const state = new Map(companies.map((c) => [c.id, c.notifyState]));
  const all = [...(opts.items ?? weekItems), ...prevItems];
  const store: WeeklyStore = {
    listCompanies: vi.fn(async () => companies.map((c) => ({ ...c, notifyState: state.get(c.id) ?? null }))),
    claimNotify: vi.fn(async (id, prev, next) => {
      if ((state.get(id) ?? null) !== prev) return false;
      state.set(id, next);
      return true;
    }),
    getUsers: vi.fn(async () => opts.users ?? users),
    getTasks: vi.fn(async () => tasks),
    getRoles: vi.fn(async () => roles),
    getReportItems: vi.fn(async (_c, from: string, to: string) => all.filter((i) => i.day >= from && i.day <= to)),
    getLocations: vi.fn(async () => locations),
    listReturns: vi.fn(async () => returns),
  };
  const pushable = new Set(opts.pushable ?? [1, 12]);
  const sender: WeeklySender = {
    sendText: vi.fn(async () => {}),
    pushRecipients: vi.fn(async (ids: number[]) => new Set(ids.filter((id) => pushable.has(id)))),
    push: vi.fn(async () => true),
    email: vi.fn(async () => {}),
    ...opts.sender,
  };
  return { store, sender, state };
}

function company(extra: Partial<WeeklyCompany> = {}): WeeklyCompany {
  return { id: 1, timezone: TZ, notifySettings: null, notifyState: '{"morning":"2026-12-14"}', lastResetDay: "2026-12-14", ...extra };
}

const OPTS = { baseUrl: "https://tasksflow.ru/" };
const REPORT_URL = "https://tasksflow.ru/reports?tab=summary&from=2026-12-07&to=2026-12-13";

describe("рассылка", () => {
  it("получатели — по правам «Отчётов»; каналы — какие есть у человека", async () => {
    const { store, sender, state } = setup();
    const runs = await runWeeklyReports(store, sender, monday(8, 30), OPTS);
    expect(runs).toEqual([{ companyId: 1, slot: "weekly", ...WEEK, sent: 3 }]);

    // Telegram — админ (вся компания) и руководитель (свои люди), с кнопкой в отчёт.
    const tg = vi.mocked(sender.sendText!).mock.calls;
    expect(tg.map(([chatId]) => chatId)).toEqual([1001, 1012]);
    expect(tg[0][1]).toContain("14 из 16");
    expect(tg[1][1]).toContain("· ваши сотрудники");
    expect(tg[1][1]).toContain("8 из 10");
    expect(tg[0][2]).toEqual({ text: "📈 Открыть отчёт", url: REPORT_URL });

    // Push — у кого есть устройства.
    expect(vi.mocked(sender.push!).mock.calls.map(([id, msg]) => [id, msg.title])).toEqual([
      [1, "Итоги недели: 88% в срок"],
      [12, "Итоги недели: 80% в срок"],
    ]);

    // Письмо — админу и роли «Видит отчёты», ссылка с периодом недели.
    const mails = vi.mocked(sender.email!).mock.calls;
    expect(mails.map(([to]) => to)).toEqual(["boss@firma.ru", "lead@firma.ru"]);
    expect(mails[1][1].button).toEqual({ url: REPORT_URL, label: "Открыть отчёт за неделю →" });
    expect(mails[1][1].lead).toBe("7–13 декабря");

    // Не получают: сотрудники, роль без отчётов, выключившие пункт.
    const reached = [...tg.map(([chatId]) => chatId), ...mails.map(([to]) => to)];
    expect(reached).not.toContain(1017);
    expect(reached).not.toContain("plan@firma.ru");
    expect(reached).not.toContain(1018);

    // Неделя записана, утренняя отметка не потерялась.
    expect(JSON.parse(state.get(1)!)).toEqual({ morning: "2026-12-14", weekly: "2026-12-07" });
    expect(store.listReturns).toHaveBeenCalledWith(1, startOfDayInZone("2026-12-07", TZ), startOfDayInZone("2026-12-14", TZ));
  });

  it("раз в неделю: повторный тик, рестарт и второй процесс не задваивают", async () => {
    const { store, sender } = setup();
    await runWeeklyReports(store, sender, monday(8, 30), OPTS);
    await runWeeklyReports(store, sender, monday(8, 31), OPTS);
    await runWeeklyReports(store, sender, monday(13, 0), OPTS);
    expect(sender.sendText).toHaveBeenCalledTimes(2);
    expect(sender.email).toHaveBeenCalledTimes(2);

    // Два процесса прочитали одно и то же состояние — отправит один.
    const twin = setup();
    const [a, b] = await Promise.all([
      runWeeklyReports(twin.store, twin.sender, monday(8, 30), OPTS),
      runWeeklyReports(twin.store, twin.sender, monday(8, 30), OPTS),
    ]);
    expect(a.length + b.length).toBe(1);
    expect(twin.sender.sendText).toHaveBeenCalledTimes(2);
  });

  it("до утренней сводки, во вторник и пока ночной сброс не перенёс воскресенье — ждём", async () => {
    const early = setup();
    expect(await runWeeklyReports(early.store, early.sender, monday(8, 29), OPTS)).toEqual([]);
    const late = setup();
    expect(await runWeeklyReports(late.store, late.sender, tuesday(9, 0), OPTS)).toEqual([]);
    const beforeReset = setup({ companies: [company({ lastResetDay: "2026-12-13" })] });
    expect(await runWeeklyReports(beforeReset.store, beforeReset.sender, monday(8, 30), OPTS)).toEqual([]);
    expect(beforeReset.store.claimNotify).not.toHaveBeenCalled();
    for (const s of [early, late, beforeReset]) expect(s.sender.sendText).not.toHaveBeenCalled();
  });

  it("понедельник выключен — уходит во вторник утром", async () => {
    const notifySettings = JSON.stringify({ ...DEFAULT_NOTIFY, days: [2, 3, 4, 5, 6] });
    const { store, sender } = setup({ companies: [company({ notifySettings, notifyState: null, lastResetDay: "2026-12-15" })] });
    expect(await runWeeklyReports(store, sender, monday(9, 0), OPTS)).toEqual([]);
    const runs = await runWeeklyReports(store, sender, tuesday(8, 30), OPTS);
    expect(runs).toEqual([{ companyId: 1, slot: "weekly", ...WEEK, sent: 3 }]);
  });

  it("пустая неделя — ничего не уходит и не пересчитывается каждую минуту", async () => {
    const { store, sender, state } = setup({ items: [] });
    expect(await runWeeklyReports(store, sender, monday(8, 30), OPTS)).toEqual([{ companyId: 1, slot: "weekly", ...WEEK, sent: 0 }]);
    expect(sender.sendText).not.toHaveBeenCalled();
    expect(sender.push).not.toHaveBeenCalled();
    expect(sender.email).not.toHaveBeenCalled();
    expect(JSON.parse(state.get(1)!).weekly).toBe("2026-12-07");
    await runWeeklyReports(store, sender, monday(8, 31), OPTS);
    expect(store.getReportItems).toHaveBeenCalledTimes(2); // неделя и позапрошлая — один раз
  });

  it("у руководителя пусто, а у компании нет — итоги только тем, кому есть что сказать", async () => {
    const onlyVera = [...times(3, 14, WEEK.from, "done")];
    const { store, sender } = setup({ items: onlyVera });
    const runs = await runWeeklyReports(store, sender, monday(8, 30), OPTS);
    expect(runs[0].sent).toBe(2); // админ и роль «Видит отчёты»
    expect(vi.mocked(sender.sendText!).mock.calls.map(([chatId]) => chatId)).toEqual([1001]);
  });

  it("недоступный канал не мешает остальным; не дошло никуда — не считается", async () => {
    const { store, sender } = setup({
      sender: {
        sendText: vi.fn(async () => {
          throw new Error("bot was blocked by the user");
        }),
        push: vi.fn(async (id: number) => id === 1),
      },
    });
    const runs = await runWeeklyReports(store, sender, monday(8, 30), OPTS);
    // Админ — push и письмо, роль — письмо; руководителю не дошло ни Telegram, ни push.
    expect(runs[0].sent).toBe(2);
    expect(sender.email).toHaveBeenCalledTimes(2);
  });

  it("без Telegram и push — только письма; без каналов вовсе — неделю всё равно отмечаем", async () => {
    const mailOnly = setup({ sender: { sendText: undefined, pushRecipients: undefined, push: undefined } });
    const runs = await runWeeklyReports(mailOnly.store, mailOnly.sender, monday(8, 30), OPTS);
    expect(runs[0].sent).toBe(2);
    expect(vi.mocked(mailOnly.sender.email!).mock.calls.map(([to]) => to)).toEqual(["boss@firma.ru", "lead@firma.ru"]);

    const nobody = setup({ users: [anna, boris, silent], sender: { email: undefined } });
    expect(await runWeeklyReports(nobody.store, nobody.sender, monday(8, 30), OPTS)).toEqual([{ companyId: 1, slot: "weekly", ...WEEK, sent: 0 }]);
    expect(nobody.store.getReportItems).not.toHaveBeenCalled();
  });

  it("сбой расчёта — в onError, неделя остаётся отмеченной (лучше пропустить, чем задвоить)", async () => {
    const { store, sender, state } = setup();
    store.getReportItems = vi.fn(async () => {
      throw new Error("db down");
    });
    const onError = vi.fn();
    expect(await runWeeklyReports(store, sender, monday(8, 30), { ...OPTS, onError })).toEqual([]);
    expect(onError).toHaveBeenCalledWith(1, expect.any(Error));
    expect(JSON.parse(state.get(1)!).weekly).toBe("2026-12-07");
  });

  it("точки и возвраты недоступны — итоги уходят без этих строк", async () => {
    const { store, sender } = setup();
    store.getLocations = vi.fn(async () => {
      throw new Error("no table");
    });
    store.listReturns = vi.fn(async () => {
      throw new Error("no table");
    });
    await runWeeklyReports(store, sender, monday(8, 30), OPTS);
    const text = vi.mocked(sender.sendText!).mock.calls[0][1];
    expect(text).toContain("14 из 16");
    expect(text).not.toContain("доработку");
    expect(text).not.toContain("По точкам");
  });
});
