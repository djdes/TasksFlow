/**
 * Когда что уходит в push. Вызывается из мест, где меняется задача;
 * отправка фоновая — запрос, который её вызвал, не ждёт и не падает.
 *
 *   сотруднику:   новая задача (склеиваются за 15 с), задачу вернули,
 *                 задачу с премией приняли;
 *   проверяющему: задача ждёт проверки (склеиваются за 15 с) — назначенному
 *                 проверяющему, а если его нет — админам и тем, кому роль
 *                 даёт «Принимает задачи» (shared/roles.ts).
 *
 * Личные настройки (users.notify_prefs, shared/notify.ts) решают, что
 * человек получает; письмо о новой задаче уходит на его email.
 * Ночью (тихие часы компании) push не будит, а ждёт утра — ./quiet.ts.
 * Нажатие на уведомление о конкретной задаче открывает её (?task=ID).
 * Утренние, вечерние напоминания, итоги дня и время задачи — services/reminders.ts.
 */
import type { Task, User } from "@shared/schema";
import { canReviewTask } from "@shared/roles";
import { parseNotifyPrefs, type NotifyPrefKey } from "@shared/notify";
import { storage } from "../storage";
import { logger } from "../logger";
import { accessMap } from "../access";
import { getPublicTasksflowBaseUrl } from "../public-urls";
import { clipItem, notifySoon } from "./index";
import { nowOrMorning, soonOrMorning } from "./quiet";
import { photoMatchNoteFor } from "../photo-match";
import { alertReviewersInTelegram, telegramAlertDeps } from "../photo-match/alert";

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** Кабинет откроет эту задачу (Dashboard читает ?task=ID). */
export const taskUrl = (taskId: number) => `/dashboard?task=${taskId}`;

const wants = (user: Pick<User, "notifyPrefs"> | undefined, key: NotifyPrefKey) =>
  !!user && parseNotifyPrefs(user.notifyPrefs)[key];

/** Сам себе задачу поставил — не уведомляем. */
export async function onTaskCreated(task: Task, actorUserId: number | null) {
  if (!task.workerId || task.workerId === actorUserId) return;
  const worker = await storage.getUserById(task.workerId);
  if (!worker) return;
  if (wants(worker, "newTask")) {
    await soonOrMorning("new-task", task, task.workerId, task.title);
  }
  if (wants(worker, "emailNewTask") && worker.email) {
    const to = worker.email;
    notifySoon("new-task-email", task.workerId, task.title, (titles) => newTasksEmail(titles), (_ids, message) => {
      void sendTaskEmail(to, message.title, message.body).catch((err) => {
        logger.warn({ err: err instanceof Error ? err.message : String(err) }, "[mail] письмо о новой задаче не ушло");
      });
    });
  }
}

/** Склеенное письмо о новых задачах: тема и список. */
export function newTasksEmail(titles: string[]) {
  return titles.length === 1
    ? { title: `Новая задача: ${clip(titles[0], 80)}`, body: titles[0], url: "/dashboard" }
    : { title: `Новых задач: ${titles.length}`, body: titles.join("\n"), url: "/dashboard" };
}

async function sendTaskEmail(to: string, subject: string, body: string) {
  const { sendNoticeMail } = await import("../mailer");
  const lines = body.split("\n").slice(0, 20);
  await sendNoticeMail(to, {
    subject,
    heading: lines.length > 1 ? "Вам поставили задачи" : "Вам поставили задачу",
    paragraphs: lines.map((t) => `• ${t}`),
    button: { url: `${getPublicTasksflowBaseUrl()}/dashboard`, label: "Открыть задачи →" },
    footer: "Письмо пришло, потому что в TasksFlow включены письма о новых задачах. Выключить — «Мой аккаунт» → «Уведомления».",
  });
}

export async function onTaskRejected(task: Task, reason: string | null | undefined) {
  if (!task.workerId) return;
  const worker = await storage.getUserById(task.workerId);
  if (!wants(worker, "verdict")) return;
  await nowOrMorning(
    task.companyId,
    [task.workerId],
    {
      title: "Задачу вернули на доработку",
      body: clip(reason ? `${task.title}: ${reason}` : task.title, 160),
      url: taskUrl(task.id),
      tag: `task-${task.id}`,
    },
    task.id,
  );
}

/** Принятие без денег — не повод беспокоить; с премией — приятная новость. */
export async function onTaskApproved(task: Task) {
  if (!task.workerId || !task.price || task.price <= 0) return;
  const worker = await storage.getUserById(task.workerId);
  if (!wants(worker, "verdict")) return;
  await nowOrMorning(
    task.companyId,
    [task.workerId],
    {
      title: "Задача принята",
      body: clip(`${task.title} · +${task.price.toLocaleString("ru-RU")} ₽`, 160),
      url: "/reports",
      tag: `task-${task.id}`,
    },
    task.id,
  );
}

/**
 * Кто примет задачу: назначенный проверяющий, а если его нет — админы и
 * те, кому роль позволяет принять работу этого человека.
 */
export async function reviewersFor(task: Task, users: User[]): Promise<User[]> {
  if (task.verifierWorkerId) {
    const verifier = users.find((u) => u.id === task.verifierWorkerId);
    return verifier ? [verifier] : [];
  }
  if (!task.companyId) return [];
  const access = await accessMap(task.companyId, users);
  return users.filter((u) => {
    const a = access.get(u.id);
    return !!a && canReviewTask(a, task);
  });
}

/**
 * «Ждёт проверки» проверяющим. Если фото похоже на присланное раньше или на
 * фото-пример (server/photo-match), к строке дописывается «⚠️ фото похоже на
 * присланное 12.11», а бот пишет об этом в Telegram. Исполнитель приписку
 * не получает: он не среди проверяющих своей работы.
 */
export async function onTaskSubmitted(task: Task, submitterId: number | null) {
  if (!task.companyId) return;
  const users = await storage.getAllUsers(task.companyId);
  const recipients = (await reviewersFor(task, users)).filter((u) => u.id !== submitterId && wants(u, "review"));
  if (recipients.length === 0) return;
  const worker = task.workerId ? users.find((u) => u.id === task.workerId) : undefined;
  const who = worker?.name?.trim() || worker?.phone || null;
  const base = who ? `${task.title} — ${who}` : task.title;
  const note = await submittedPhotoNote(task);
  // 255 — столько хранит ночная очередь (push_deferred.item): режем название, не приписку.
  const flagged = note ? clipItem(`${base} · ${note}`, 255) : base;
  // Исполнитель (админ проверяет и себя) приписку не получает никогда.
  const warned = note ? recipients.filter((u) => u.id !== task.workerId) : [];
  for (const user of recipients) {
    await soonOrMorning("review", task, user.id, user.id === task.workerId ? base : flagged);
  }
  if (note && warned.length > 0) {
    const deps = await telegramAlertDeps(task.companyId).catch(() => null);
    if (deps) await alertReviewersInTelegram(warned, base, note, deps);
  }
}

/** Приписка о похожем фото; любая ошибка — уведомление уходит без неё. */
async function submittedPhotoNote(task: Task): Promise<string | null> {
  try {
    const company = task.companyId ? await storage.getCompanyById(task.companyId) : undefined;
    return await photoMatchNoteFor(task, company?.timezone);
  } catch {
    return null;
  }
}

/** Обёртка для вызова из обработчиков: ошибка push не должна ломать ответ. */
export function safely(run: () => unknown) {
  try {
    const result = run();
    if (result && typeof (result as Promise<unknown>).catch === "function") {
      (result as Promise<unknown>).catch(() => {});
    }
  } catch {
    // push — побочный эффект
  }
}
