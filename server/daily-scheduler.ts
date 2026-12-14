import { dayInZone, DEFAULT_TIMEZONE } from "@shared/day";
import { logger } from "./logger";
import { publishToCompany } from "./live-events";
import { getPublicTasksflowBaseUrl } from "./public-urls";
import { runDueResets } from "./services/daily-reset";
import { runReminders } from "./services/reminders";
import { runWeeklyReports } from "./services/weekly-report";
import { reminderSender, reminderStore, weeklySender, weeklyStore } from "./reminders-runtime";
import { pushConfig, sendToUsers } from "./push";
import { deferStore, flushDeferred } from "./push/quiet";
import { photoRetentionDays, pruneHistoryPhotos, resetStore } from "./task-history-store";
import { prunePhotoFingerprints } from "./photo-match";

/**
 * Раз в минуту, по местному времени каждой компании:
 *   • сброс повторяющихся задач в полночь с переносом дня в историю;
 *   • напоминания и итоги дня в Telegram (если бот запущен) и push;
 *   • в начале недели — «Итоги недели» руководителям (Telegram, push, письмо);
 *   • утром — push, накопленные за ночь (тихие часы компании);
 *   • раз в сутки — удаление фото старше PHOTO_RETENTION_DAYS, если задан,
 *     и отпечатков фото-результатов старше 90 дней (server/photo-match);
 *   • раз в 10 минут — оплата: предупреждения и автосписания (server/billing).
 * Внешний cron для компаний больше не нужен; `npm run reset-tasks`
 * вызывает ту же логику сброса и безопасен при одновременном запуске.
 */
const TICK_MS = 60_000;
let running = false;
let lastPruneDay: string | null = null;
let lastFingerprintPruneDay: string | null = null;
// Оплата: протухшие заказы, предупреждения и автосписания — раз в 10 минут.
// Свой замок и фоном: медленная касса не должна задерживать полуночный
// сброс задач и напоминания.
const BILLING_EVERY_SEC = 10 * 60;
let lastBillingAt = 0;
let billingRunning = false;
let deferredOff = false;

export async function dailyTick(now: number = Math.floor(Date.now() / 1000)): Promise<void> {
  if (running) return;
  running = true;
  try {
    const done = await runDueResets(resetStore, now, {
      onError: (companyId, err) => logger.error({ err, companyId }, "[reset] сброс компании не прошёл, повторим"),
    });
    for (const summary of done) {
      logger.info(summary, "[reset] задачи сброшены, вчерашний день в истории");
      publishToCompany(summary.companyId, { type: "tasks" });
    }

    const { getTelegramRuntime } = await import("./telegram");
    const runtime = getTelegramRuntime();
    const push = pushConfig();
    const pushOn = push.web.enabled || push.apns.enabled;
    if (runtime || pushOn) {
      const runs = await runReminders(reminderStore, reminderSender(runtime, pushOn), now, {
        reportUrl: `${getPublicTasksflowBaseUrl()}/reports`,
        dashboardUrl: `${getPublicTasksflowBaseUrl()}/dashboard`,
        onError: (companyId, err) => logger.error({ err, companyId }, "[reminders] рассылка не прошла"),
      });
      for (const run of runs) if (run.sent > 0) logger.info(run, "[reminders] отправлено");
    }

    // Итоги недели — после утренней сводки; письмо уходит и без Telegram и
    // push. Свой try: сбой итогов не должен задержать остальное в тике.
    try {
      const weekly = await runWeeklyReports(weeklyStore, weeklySender(runtime, pushOn), now, {
        baseUrl: getPublicTasksflowBaseUrl(),
        onError: (companyId, err) => logger.error({ err, companyId }, "[weekly] итоги недели не разосланы"),
      });
      for (const run of weekly) logger.info(run, "[weekly] итоги недели");
    } catch (err) {
      logger.error({ err }, "[weekly] итоги недели не прошли");
    }

    // Ночь кончилась — накопленные за ночь уведомления (server/push/quiet.ts).
    if (pushOn && !deferredOff) {
      try {
        const runs = await flushDeferred(
          {
            store: deferStore,
            listCompanies: () => reminderStore.listCompanies(),
            getTasks: (companyId) => reminderStore.getTasks(companyId),
            push: (userId, message) => sendToUsers([userId], message),
          },
          now,
        );
        for (const run of runs) logger.info(run, "[push] утром отправлено накопленное за ночь");
      } catch (err) {
        // Нет таблицы (миграция не прошла) — не шумим в лог каждую минуту.
        const e = err as { code?: string; cause?: { code?: string } };
        if ((e?.code ?? e?.cause?.code) === "ER_NO_SUCH_TABLE") deferredOff = true;
        logger.warn({ err }, "[push] очередь до утра не разослана");
      }
    }

    if (!billingRunning && now - lastBillingAt >= BILLING_EVERY_SEC) {
      lastBillingAt = now;
      billingRunning = true;
      void (async () => {
        const { runBillingTick } = await import("./billing/service");
        const { defaultBillingDeps } = await import("./billing/deps");
        await runBillingTick(defaultBillingDeps());
      })()
        .catch((err) => logger.error({ err }, "[billing] тик автопродления не прошёл"))
        .finally(() => {
          billingRunning = false;
        });
    }

    const days = photoRetentionDays();
    const today = dayInZone(now, DEFAULT_TIMEZONE);
    if (lastFingerprintPruneDay !== today) {
      lastFingerprintPruneDay = today;
      const pruned = await prunePhotoFingerprints(now);
      if (pruned > 0) logger.info({ pruned }, "[photo-match] удалены отпечатки старше 90 дней");
    }
    if (days && lastPruneDay !== today) {
      lastPruneDay = today;
      let total = 0;
      for (let i = 0; i < 20; i++) {
        const n = await pruneHistoryPhotos(days, now);
        total += n;
        if (n < 500) break;
      }
      if (total > 0) logger.info({ total, days }, "[reset] удалены старые фото истории");
    }
  } catch (err) {
    logger.error({ err }, "[reset] тик не прошёл");
  } finally {
    running = false;
  }
}

export function startDailyScheduler(): () => void {
  if (process.env.DAILY_RESET_SCHEDULER === "off") {
    logger.warn("[reset] DAILY_RESET_SCHEDULER=off — задачи сбрасывает только cron, напоминаний нет");
    return () => {};
  }
  const first = setTimeout(() => void dailyTick(), 20_000);
  const timer = setInterval(() => void dailyTick(), TICK_MS);
  first.unref?.();
  timer.unref?.();
  return () => {
    clearTimeout(first);
    clearInterval(timer);
  };
}
