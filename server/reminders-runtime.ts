import { and, asc, eq, isNull, sql } from "drizzle-orm";
import { companies, locations } from "@shared/schema";
import { db } from "./db";
import { storage } from "./storage";
import { logger } from "./logger";
import type { ReminderSender, ReminderStore } from "./services/reminders";
import type { WeeklySender, WeeklyStore } from "./services/weekly-report";
import { collectReportItems } from "./report-items";
import type { TelegramRuntime } from "./telegram";
import { renderTasksView, sendTaskListMessage } from "./telegram/my-tasks";
import type { PushMessage } from "@shared/push";
import { sendToUsers } from "./push";
import { pushStore } from "./push/store";

function affected(result: unknown): number {
  const header = Array.isArray(result) ? result[0] : result;
  return header && typeof header === "object" && "affectedRows" in header
    ? Number((header as { affectedRows: number }).affectedRows)
    : 0;
}

export const reminderStore: ReminderStore = {
  async listCompanies() {
    return db
      .select({
        id: companies.id,
        timezone: companies.timezone,
        notifySettings: companies.notifySettings,
        notifyState: companies.notifyState,
      })
      .from(companies);
  },
  async claimNotify(companyId, prev, next) {
    // <=> — сравнение с учётом NULL (первое напоминание у компании).
    const result = await db
      .update(companies)
      .set({ notifyState: next })
      .where(sql`${companies.id} = ${companyId} AND ${companies.notifyState} <=> ${prev}`);
    return affected(result) === 1;
  },
  getUsers: (companyId) => storage.getAllUsers(companyId),
  getTasks: (companyId) => storage.getTasks(companyId),
  getRoles: (companyId) => storage.listCompanyRoles(companyId),
  listTaskReminders: () => storage.getTasksWithReminders(),
  claimTaskReminder: (taskId, day) => storage.claimTaskReminder(taskId, day),
};

/** Telegram (если бот запущен) и push (если включён) — одной рассылкой. */
export function reminderSender(runtime: TelegramRuntime | null, pushOn: boolean): ReminderSender {
  return {
    ...(runtime ? telegramSender(runtime) : {}),
    ...(pushOn
      ? {
          async pushRecipients(userIds: number[]) {
            const subs = await pushStore.listForUsers(userIds);
            return new Set(subs.map((s) => s.userId));
          },
          async push(userId: number, message: PushMessage) {
            return (await sendToUsers([userId], message)).sent > 0;
          },
        }
      : {}),
  };
}

export function telegramSender(runtime: TelegramRuntime): ReminderSender {
  return {
    sendTaskList: (chatId, tasks, header) => sendTaskListMessage(runtime, chatId, renderTasksView(tasks, header)),
    async sendText(chatId, html, button) {
      await runtime.client.sendMessage({
        chat_id: chatId,
        parse_mode: "HTML",
        text: html,
        reply_markup: button ? { inline_keyboard: [[{ text: button.text, url: button.url }]] } : undefined,
      });
    },
  };
}

/**
 * «Итоги недели» (services/weekly-report.ts): компании с днём последнего
 * сброса, записи журнала — тем же кодом, что «Отчёты», точки и возвраты на
 * доработку из audit_log.
 */
export const weeklyStore: WeeklyStore = {
  async listCompanies() {
    return db
      .select({
        id: companies.id,
        timezone: companies.timezone,
        notifySettings: companies.notifySettings,
        notifyState: companies.notifyState,
        lastResetDay: companies.lastResetDay,
      })
      .from(companies);
  },
  claimNotify: reminderStore.claimNotify,
  getUsers: reminderStore.getUsers,
  getTasks: reminderStore.getTasks,
  getRoles: reminderStore.getRoles,
  getReportItems: (company, from, to, tasks) =>
    collectReportItems({ companyId: company.id, tz: company.tz, today: company.today }, from, to, null, tasks),
  async getLocations(companyId) {
    return db
      .select({ id: locations.id, name: locations.name })
      .from(locations)
      .where(and(eq(locations.companyId, companyId), isNull(locations.archivedAt)))
      .orderBy(asc(locations.name));
  },
  async listReturns(companyId, fromSec, toSec) {
    const { listTaskReturns } = await import("./audit-log");
    return listTaskReturns(companyId, fromSec, toSec);
  },
};

/** Telegram и push — как у напоминаний; письмо уходит, даже если их нет. */
export function weeklySender(runtime: TelegramRuntime | null, pushOn: boolean): WeeklySender {
  return {
    ...reminderSender(runtime, pushOn),
    async email(to, mail) {
      const { sendReportMail } = await import("./mailer");
      try {
        await sendReportMail(to, mail);
      } catch (err) {
        logger.warn({ err: err instanceof Error ? err.message : String(err) }, "[weekly] письмо с итогами недели не ушло");
        throw err;
      }
    },
  };
}
