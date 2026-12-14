/**
 * Записи журнала за период — одна выборка для «Отчётов» (журнал дня, сводка,
 * CSV, server/history-routes.ts) и «Итогов недели»
 * (server/services/weekly-report.ts): числа в письме и в кабинете совпадают,
 * потому что это один и тот же код.
 *
 * Прошлые дни — из task_history (её пишет ночной сброс) и разовые задачи,
 * выполненные в эти дни (сброс их не архивирует); сегодняшний — из живых
 * задач.
 */
import { shiftDay } from "@shared/day";
import type { Task } from "@shared/schema";
import type { HistoryItem } from "@shared/history";
import { fromHistoryRow, oneOffItems, sortItems, todayItems } from "@shared/history-report";
import { storage } from "./storage";
import { listHistory } from "./task-history-store";

export type ReportPeriodScope = { companyId: number; tz: string; today: string };

/**
 * workerIds: null — все сотрудники компании. tasks — уже прочитанные задачи
 * компании, чтобы не читать их второй раз.
 */
export async function collectReportItems(
  scope: ReportPeriodScope,
  from: string,
  to: string,
  workerIds: number[] | null,
  tasks?: readonly Task[],
): Promise<HistoryItem[]> {
  const items: HistoryItem[] = [];
  const all = tasks ?? (await storage.getTasks(scope.companyId));
  if (from < scope.today) {
    const lastPast = to < scope.today ? to : shiftDay(scope.today, -1);
    const rows = await listHistory({ companyId: scope.companyId, from, to: lastPast, workerIds });
    for (const row of rows) items.push(fromHistoryRow(row, scope.tz));
    // Разовые задачи сброс не архивирует — они в tasks по дате выполнения.
    items.push(...oneOffItems(all, scope.tz, from, lastPast, workerIds));
  }
  if (to >= scope.today) {
    items.push(...todayItems(all, scope.tz, scope.today, workerIds));
  }
  return sortItems(items);
}
