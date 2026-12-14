/**
 * «Итоги недели» — руководителю раз в неделю: сколько задач прошлой недели
 * (пн–вс) выполнено в срок и как это изменилось к позапрошлой, что не
 * выполнено, кто лучше всех и кому нужно внимание, как идут дела на точках.
 * Каналы — Telegram, push и письмо на users.email.
 *
 * Когда: в начале недели во время утренней сводки (в 08:00, если она
 * выключена) — в понедельник, а если понедельник выключен в днях
 * напоминаний компании, то в первый включённый день недели. Сервер лежал
 * утром — итоги придут позже в тот же день, но не ночью. Раз в неделю:
 * неделя, за которую итоги ушли, записывается в companies.notify_state
 * (ключ weekly) compare-and-swap, как у напоминаний, — рестарт, повторный
 * тик и второй процесс не задвоят.
 *
 * Кому: тем, кто в «Отчётах» видит не только себя (shared/roles.ts
 * seesTeamReports): админам и роли «Видит историю и отчёты» — по всей
 * компании, руководителю из WeSetup — по своим людям (reportScope).
 * Личный пункт «Итоги недели» (shared/notify.ts) выключает все три канала.
 *
 * Числа — те же, что в «Отчётах» → «Сводка» за эту неделю: записи собирает
 * server/report-items.ts, считает summarize() из shared/history-report.ts.
 * «Выполнено в срок» — это «Выполнение» сводки: сделано из того, что было в
 * расписании (сделано + не сделано). Сверх «Отчётов» — две строки, которых
 * там нет: просроченные разовые задачи (невыполненная разовая задача не
 * попадает в историю) и «вернули на доработку» (audit_log task.rejected).
 * Пустая неделя — ничего не отправляем.
 */
import type { Task, User } from "@shared/schema";
import { dayInZone, dayOfWeek, minutesInZone, shiftDay, startOfDayInZone, zoneOrDefault } from "@shared/day";
import {
  hhmmToMinutes,
  isQuietTime,
  isReminderDay,
  parseNotifyPrefs,
  parseNotifySettings,
  quietUntil,
  type NotifySettings,
} from "@shared/notify";
import type { HistoryItem, PersonSummary } from "@shared/history";
import { summarize } from "@shared/history-report";
import { resolveAccess, seesTeamReports, type AccessRole } from "@shared/roles";
import type { PushMessage } from "@shared/push";
import { periodLabel, previousWeek, reportsPeriodPath, weekStart } from "@shared/weekly-report";
import type { ReportEmail } from "../email-templates";
import { parseNotifyState, type NotifyState, type ReminderSender } from "./reminders";

/** «Лучшие» и «требуют внимания» — только у кого за неделю от 3 задач. */
export const MIN_TASKS = 3;
/** Граница «лучших» и «требуют внимания» — как зелёная полоса в «Отчётах». */
export const GOOD_PCT = 90;
const TOP = 3;
const MAX_LOCATIONS = 15;
const NAME_MAX = 60;

export type WeeklyState = NotifyState & { weekly?: string };
export type Week = { from: string; to: string };

/** День отправки на этой неделе: понедельник или первый день напоминаний компании. */
export function weeklySendDay(settings: Pick<NotifySettings, "days">, today: string): string {
  const monday = weekStart(today);
  for (let i = 0; i < 7; i++) {
    const day = shiftDay(monday, i);
    if (isReminderDay(settings, dayOfWeek(day))) return day;
  }
  return monday;
}

/**
 * Пора ли отправить итоги: сегодня день отправки, время утренней сводки
 * наступило, ещё не ночь, и за прошлую неделю итоги не уходили. Возвращает
 * неделю, за которую подводить итоги; null — не пора.
 */
export function weeklyDue(settings: NotifySettings, state: WeeklyState, today: string, minutes: number): Week | null {
  const week = previousWeek(today);
  if (state.weekly && state.weekly >= week.from) return null;
  if (weeklySendDay(settings, today) !== today) return null;
  // quietUntil — утренняя сводка, а если она выключена, 08:00.
  if (minutes < hhmmToMinutes(quietUntil(settings))) return null;
  if (isQuietTime(settings, minutes)) return null;
  return week;
}

// ---------------------------------------------------------------------------
// Расчёт

export type WeeklyPerson = { workerId: number; name: string; done: number; total: number; pct: number };
export type WeeklyGroup = { name: string; done: number; total: number; pct: number };

export type WeeklyReport = Week & {
  /** По своим людям (руководитель из WeSetup), а не по всей компании. */
  scoped: boolean;
  /** Сделано (с «на проверке»), как «Сделано» в «Отчётах». */
  done: number;
  /** Было в расписании: сделано + не сделано. */
  total: number;
  /** Выполнено в срок, % — «Выполнение» в «Отчётах». */
  pct: number;
  /** Не сделано в свой день — «Не сделано» в «Отчётах». */
  missed: number;
  /** Процент позапрошлой недели; null — тогда считать было нечего. */
  prevPct: number | null;
  /** Разовые задачи, чей срок прошёл до конца недели, а они не сделаны. */
  overdue: number;
  /** Сколько раз вернули на доработку; null — неизвестно. */
  returned: number | null;
  photos: number;
  bonus: number;
  best: WeeklyPerson[];
  attention: WeeklyPerson[];
  /** По точкам; пусто — точек нет или вся работа в одной. */
  locations: WeeklyGroup[];
};

/** Что из задачи нужно, чтобы понять, просрочена ли разовая. */
export type DueTask = Pick<Task, "workerId" | "isRecurring" | "isCompleted" | "dueDate" | "verificationStatus">;

export type WeeklyInput = {
  week: Week;
  /** Чьи итоги: null — вся компания, иначе эти люди (access.reportScope). */
  scope: number[] | null;
  /** Записи недели и позапрошлой — по всей компании, server/report-items.ts. */
  items: readonly HistoryItem[];
  prevItems: readonly HistoryItem[];
  users: readonly Pick<User, "id" | "name" | "phone" | "locationId">[];
  tz: string;
  tasks?: readonly DueTask[];
  locations?: readonly { id: number; name: string }[];
  returns?: readonly { workerId: number | null }[] | null;
};

const percent = (done: number, total: number) => Math.round((done / total) * 100);

/** Итоги недели одного руководителя; null — неделя пустая, отправлять нечего. */
export function buildWeeklyReport(input: WeeklyInput): WeeklyReport | null {
  const { scope, week } = input;
  const inScope = (id: number | null | undefined) => id != null && (scope === null || scope.includes(id));
  // Тот же расчёт, что у GET /api/reports/summary с workerIds = reportScope.
  const current = summarize(input.items.filter((i) => inScope(i.workerId)), input.users);
  const total = current.totals.done + current.totals.missed;
  if (total === 0) return null;
  const prev = summarize(input.prevItems.filter((i) => inScope(i.workerId)), input.users).totals;
  const prevTotal = prev.done + prev.missed;

  const people = current.people
    .filter((p) => p.done + p.missed >= MIN_TASKS)
    .map((p) => ({ workerId: p.workerId, name: p.name, done: p.done, total: p.done + p.missed, pct: percent(p.done, p.done + p.missed) }));
  const rate = (p: WeeklyPerson) => p.done / p.total;
  const best = people
    .filter((p) => p.pct >= GOOD_PCT)
    .sort((a, b) => rate(b) - rate(a) || b.total - a.total || a.name.localeCompare(b.name, "ru"))
    .slice(0, TOP);
  const attention = people
    .filter((p) => p.pct < GOOD_PCT)
    .sort((a, b) => rate(a) - rate(b) || b.total - b.done - (a.total - a.done) || a.name.localeCompare(b.name, "ru"))
    .slice(0, TOP);

  return {
    ...week,
    scoped: scope !== null,
    done: current.totals.done,
    total,
    pct: percent(current.totals.done, total),
    missed: current.totals.missed,
    prevPct: prevTotal > 0 ? percent(prev.done, prevTotal) : null,
    overdue: input.tasks ? overdueOneOffs(input.tasks, input.tz, week.to, inScope) : 0,
    returned: input.returns ? input.returns.filter((r) => scope === null || inScope(r.workerId)).length : null,
    photos: current.people.reduce((sum, p) => sum + p.photos, 0),
    bonus: current.totals.bonus,
    best,
    attention,
    locations: byLocation(current.people, input.users, input.locations ?? []),
  };
}

/**
 * Срок задачи — полночь дня в поясе того, кто его ставил (браузер, бот).
 * Середина тех же суток попадает в тот же день и в поясе компании, пока
 * пояса расходятся меньше чем на 12 часов.
 */
export function dueDayInZone(dueDate: number, tz: string): string {
  return dayInZone(dueDate + 12 * 3600, tz);
}

/** Разовые задачи со сроком не позже to, которые так и не сделаны (и не ждут проверки). */
export function overdueOneOffs(
  tasks: readonly DueTask[],
  tz: string,
  to: string,
  inScope: (workerId: number | null | undefined) => boolean,
): number {
  return tasks.filter(
    (t) =>
      !t.isRecurring &&
      t.dueDate != null &&
      !t.isCompleted &&
      t.verificationStatus !== "submitted" &&
      inScope(t.workerId) &&
      dueDayInZone(t.dueDate, tz) <= to,
  ).length;
}

/**
 * По точкам — как фильтр «Точка» в «Отчётах»: точка — свойство сотрудника.
 * Люди без точки (и с архивной) — отдельной строкой «Без точки».
 */
function byLocation(
  people: readonly PersonSummary[],
  users: WeeklyInput["users"],
  locations: readonly { id: number; name: string }[],
): WeeklyGroup[] {
  if (locations.length === 0) return [];
  const names = new Map(locations.map((l) => [l.id, l.name]));
  const userLocation = new Map(users.map((u) => [u.id, u.locationId ?? null]));
  const groups = new Map<number | null, { done: number; total: number }>();
  for (const p of people) {
    const raw = userLocation.get(p.workerId) ?? null;
    const id = raw !== null && names.has(raw) ? raw : null;
    const group = groups.get(id) ?? { done: 0, total: 0 };
    group.done += p.done;
    group.total += p.done + p.missed;
    groups.set(id, group);
  }
  const list = Array.from(groups.entries())
    .filter(([, g]) => g.total > 0)
    .map(([id, g]) => ({ id, name: id === null ? "Без точки" : names.get(id)!, done: g.done, total: g.total, pct: percent(g.done, g.total) }));
  if (list.length < 2) return [];
  return list
    .sort((a, b) => Number(a.id === null) - Number(b.id === null) || a.name.localeCompare(b.name, "ru"))
    .map(({ name, done, total, pct }) => ({ name, done, total, pct }));
}

// ---------------------------------------------------------------------------
// Тексты

const escape = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
/** Имя в Telegram: длинные укорачиваем, чтобы сообщение не упёрлось в 4096 символов. */
const tgName = (s: string) => escape(s.length > NAME_MAX ? `${s.slice(0, NAME_MAX - 1)}…` : s);
const rub = (n: number) => `${n.toLocaleString("ru-RU")} ₽`;
const capitalize = (s: string) => (s ? s[0].toUpperCase() + s.slice(1) : s);

/** «+5 п.п. к прошлой неделе», «−3 п.п. …», «как на прошлой неделе»; null — сравнивать не с чем. */
export function deltaText(report: Pick<WeeklyReport, "pct" | "prevPct">): string | null {
  if (report.prevPct === null) return null;
  const d = report.pct - report.prevPct;
  if (d === 0) return "как на прошлой неделе";
  return `${d > 0 ? "+" : "−"}${Math.abs(d)} п.п. к прошлой неделе`;
}

const personLine = (p: WeeklyPerson | WeeklyGroup) => `${p.pct}% (${p.done} из ${p.total})`;

/** Дополнительно: фото и премии — то, что сервис собрал за неделю. */
function extras(r: WeeklyReport): string[] {
  return [r.photos > 0 ? `фотоотчётов: ${r.photos}` : "", r.bonus > 0 ? `премии: ${rub(r.bonus)}` : ""].filter(Boolean);
}

/** Сообщение в Telegram (parse_mode=HTML). */
export function weeklyTelegramText(r: WeeklyReport): string {
  const delta = deltaText(r);
  const lines = [
    `📊 <b>Итоги недели · ${periodLabel(r.from, r.to)}</b>${r.scoped ? " · ваши сотрудники" : ""}`,
    "",
    `Выполнено в срок: <b>${r.pct}%</b> — ${r.done} из ${r.total}${delta ? ` (${delta})` : ""}`,
    `Не выполнено: ${r.missed}`,
  ];
  if (r.overdue > 0) lines.push(`Просрочены разовые задачи: ${r.overdue}`);
  if (r.returned) lines.push(`Вернули на доработку: ${r.returned}`);
  const more = extras(r);
  if (more.length > 0) lines.push(capitalize(more.join(" · ")));
  if (r.best.length > 0) {
    lines.push("", "<b>Лучшие</b>");
    r.best.forEach((p, i) => lines.push(`${i + 1}. ${tgName(p.name)} — ${personLine(p)}`));
  }
  if (r.attention.length > 0) {
    lines.push("", "<b>Требуют внимания</b>");
    for (const p of r.attention) lines.push(`• ${tgName(p.name)} — ${personLine(p)}`);
  }
  if (r.locations.length > 0) {
    lines.push("", "<b>По точкам</b>");
    for (const g of r.locations.slice(0, MAX_LOCATIONS)) lines.push(`• ${tgName(g.name)} — ${personLine(g)}`);
    if (r.locations.length > MAX_LOCATIONS) lines.push(`…и ещё ${r.locations.length - MAX_LOCATIONS}`);
  }
  return lines.join("\n");
}

/** Push — одной строкой; по нажатию — «Отчёты» за эту неделю. */
export function weeklyPush(r: WeeklyReport): PushMessage {
  const parts = [periodLabel(r.from, r.to), `${r.done} из ${r.total}`];
  if (r.missed > 0) parts.push(`не выполнено: ${r.missed}`);
  if (r.overdue > 0) parts.push(`просрочено разовых: ${r.overdue}`);
  if (r.missed === 0 && r.overdue === 0) parts.push("без пропусков");
  return {
    title: `Итоги недели: ${r.pct}% в срок`,
    body: parts.join(" · "),
    url: reportsPeriodPath(r.from, r.to),
    tag: "weekly",
  };
}

/** Письмо: те же цифры, что в Telegram, и кнопка в «Отчёты» за эту неделю. */
export function weeklyEmail(r: WeeklyReport, reportUrl: string): ReportEmail {
  const label = periodLabel(r.from, r.to);
  const delta = deltaText(r);
  const stats: ReportEmail["stats"] = [
    { label: "Выполнено в срок", value: `${r.pct}%`, note: `${r.done} из ${r.total}${delta ? ` · ${delta}` : ""}` },
    { label: "Не выполнено", value: String(r.missed) },
  ];
  if (r.overdue > 0) stats.push({ label: "Просрочены разовые задачи", value: String(r.overdue), note: "Срок прошёл, задача не выполнена" });
  if (r.returned) stats.push({ label: "Вернули на доработку", value: String(r.returned) });
  if (r.photos > 0) stats.push({ label: "Фотоотчётов", value: String(r.photos) });
  if (r.bonus > 0) stats.push({ label: "Премии", value: rub(r.bonus) });
  const row = (p: WeeklyPerson | WeeklyGroup) => ({ label: p.name, value: `${p.pct}% · ${p.done} из ${p.total}` });
  return {
    subject: `Итоги недели ${label}: ${r.pct}% задач в срок`,
    heading: "Итоги недели",
    lead: `${label}${r.scoped ? " · ваши сотрудники" : ""}`,
    stats,
    sections: [
      { title: "Лучшие", rows: r.best.map(row) },
      { title: "Требуют внимания", rows: r.attention.map(row) },
      { title: "По точкам", rows: r.locations.map(row) },
    ],
    button: { url: reportUrl, label: "Открыть отчёт за неделю →" },
    footer: "Письмо пришло, потому что в TasksFlow включены «Итоги недели». Выключить — «Мой аккаунт» → «Уведомления».",
  };
}

// ---------------------------------------------------------------------------
// Рассылка

export type WeeklyCompany = {
  id: number;
  timezone: string | null;
  notifySettings: string | null;
  notifyState: string | null;
  /** Ночной сброс: пока сегодняшний не прошёл, воскресенья ещё нет в истории. */
  lastResetDay: string | null;
};

export interface WeeklyStore {
  listCompanies(): Promise<WeeklyCompany[]>;
  /** compare-and-swap companies.notify_state: false — другой процесс успел раньше. */
  claimNotify(companyId: number, prev: string | null, next: string): Promise<boolean>;
  getUsers(companyId: number): Promise<User[]>;
  getTasks(companyId: number): Promise<Task[]>;
  getRoles?(companyId: number): Promise<AccessRole[]>;
  /** Записи журнала за период по всей компании — тем же кодом, что «Отчёты». */
  getReportItems(company: { id: number; tz: string; today: string }, from: string, to: string, tasks: readonly Task[]): Promise<HistoryItem[]>;
  /** Точки компании без архивных. */
  getLocations?(companyId: number): Promise<{ id: number; name: string }[]>;
  /** «Вернули на доработку» с fromSec до toSec; ошибка — неизвестно, строку не показываем. */
  listReturns?(companyId: number, fromSec: number, toSec: number): Promise<{ workerId: number | null }[]>;
}

export type WeeklySender = Pick<ReminderSender, "sendText" | "pushRecipients" | "push"> & {
  /** Письмо; нет — письма не уходят. */
  email?(to: string, mail: ReportEmail): Promise<void>;
};

export type WeeklyRun = Week & { companyId: number; slot: "weekly"; sent: number };

type RunOpts = {
  /** https://tasksflow.ru — для кнопки в Telegram и письме. */
  baseUrl: string;
  onError?: (companyId: number, err: unknown) => void;
};

const linked = (u: User) => u.tgChatId != null && u.tgStartedAt != null;

export async function runWeeklyReports(store: WeeklyStore, sender: WeeklySender, now: number, opts: RunOpts): Promise<WeeklyRun[]> {
  const runs: WeeklyRun[] = [];
  for (const company of await store.listCompanies()) {
    const tz = zoneOrDefault(company.timezone);
    const today = dayInZone(now, tz);
    const state = parseNotifyState(company.notifyState) as WeeklyState;
    const week = weeklyDue(parseNotifySettings(company.notifySettings), state, today, minutesInZone(now, tz));
    if (!week) continue;
    // Ночной сброс ещё не перенёс вчерашний день в историю — подождём его.
    if (!company.lastResetDay || company.lastResetDay < today) continue;
    if (!(await store.claimNotify(company.id, company.notifyState, JSON.stringify({ ...state, weekly: week.from })))) continue;
    try {
      const sent = await sendCompany(store, sender, { id: company.id, tz, today }, week, opts.baseUrl);
      runs.push({ companyId: company.id, slot: "weekly", ...week, sent });
    } catch (err) {
      // Неделя уже отмечена: лучше пропустить итоги, чем разослать дважды.
      opts.onError?.(company.id, err);
    }
  }
  return runs;
}

async function sendCompany(
  store: WeeklyStore,
  sender: WeeklySender,
  company: { id: number; tz: string; today: string },
  week: Week,
  baseUrl: string,
): Promise<number> {
  const [users, roles] = await Promise.all([
    store.getUsers(company.id),
    store.getRoles ? store.getRoles(company.id).catch(() => [] as AccessRole[]) : Promise.resolve([] as AccessRole[]),
  ]);
  const roleById = new Map(roles.map((r) => [r.id, r]));
  const recipients = users.flatMap((user) => {
    const access = resolveAccess(user, typeof user.roleId === "number" ? roleById.get(user.roleId) ?? null : null);
    return seesTeamReports(access) && parseNotifyPrefs(user.notifyPrefs).weekly ? [{ user, scope: access.reportScope }] : [];
  });
  if (recipients.length === 0) return 0;
  const pushable =
    sender.pushRecipients && sender.push
      ? await sender.pushRecipients(recipients.map((r) => r.user.id)).catch(() => new Set<number>())
      : new Set<number>();
  const channels = (user: User) => ({
    tg: linked(user) && !!sender.sendText,
    push: pushable.has(user.id) && !!sender.push,
    email: !!user.email && !!sender.email,
  });
  const reachable = recipients.filter(({ user }) => Object.values(channels(user)).some(Boolean));
  if (reachable.length === 0) return 0;

  const tasks = await store.getTasks(company.id);
  const [items, prevItems, locations, returns] = await Promise.all([
    store.getReportItems(company, week.from, week.to, tasks),
    store.getReportItems(company, shiftDay(week.from, -7), shiftDay(week.to, -7), tasks),
    store.getLocations ? store.getLocations(company.id).catch(() => []) : Promise.resolve([]),
    store.listReturns
      ? store
          .listReturns(company.id, startOfDayInZone(week.from, company.tz), startOfDayInZone(shiftDay(week.to, 1), company.tz))
          .catch(() => null)
      : Promise.resolve(null),
  ]);
  const reportUrl = `${baseUrl.replace(/\/+$/, "")}${reportsPeriodPath(week.from, week.to)}`;

  let sent = 0;
  for (const { user, scope } of reachable) {
    const report = buildWeeklyReport({ week, scope, items, prevItems, users, tz: company.tz, tasks, locations, returns });
    if (!report) continue; // пустая неделя
    const ch = channels(user);
    let reached = false;
    // Заблокированный бот не мешает push и письму, и наоборот.
    const via = async (run: () => Promise<unknown>) => {
      try {
        if ((await run()) !== false) reached = true;
      } catch {
        // Один недоступный канал не должен оставить без итогов остальных.
      }
    };
    if (ch.tg) await via(() => sender.sendText!(user.tgChatId!, weeklyTelegramText(report), { text: "📈 Открыть отчёт", url: reportUrl }));
    if (ch.push) await via(() => sender.push!(user.id, weeklyPush(report)));
    if (ch.email) await via(() => sender.email!(user.email!, weeklyEmail(report, reportUrl)));
    if (reached) sent++;
  }
  return sent;
}
