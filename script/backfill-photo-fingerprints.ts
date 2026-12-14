import "dotenv/config";
import { and, eq, gte, isNotNull, or, sql } from "drizzle-orm";
import { photoFingerprints, taskHistory } from "../shared/schema";
import { db } from "../server/db";
import { storage } from "../server/storage";
import { WINDOW_SEC } from "../server/photo-match";
import { fingerprintStore } from "../server/photo-match/store";
import { fingerprintFile, planBackfill, readUploadWithTime, runBackfill } from "../server/photo-match/backfill";

/**
 * Отпечатки фото, присланных до защиты от повторных фото (server/photo-match).
 * Только ручной запуск, в деплой не входит; таблица — npm run
 * create-photo-fingerprints-table.
 *
 *   npm run backfill-photo-fingerprints -- [--days=90] [--company=ID] [--dry-run]
 *
 * --days     фото-результаты за сколько дней (1–90, по умолчанию 90);
 *            фото-примеры — у всех задач;
 * --company  одна компания;
 * --dry-run  всё посчитать, в базу не писать.
 *
 * Пометок задним числом не ставит. Файлы читает по одному (раскодирование
 * тяжёлое) — на большой базе лучше ночью. Повторный запуск безопасен: что уже
 * отпечатано, пропускается.
 */
function arg(name: string): string | undefined {
  return process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
}

async function main() {
  const days = Number(arg("days") ?? WINDOW_SEC / 86_400);
  const companyArg = arg("company");
  const companyId = companyArg === undefined ? undefined : Number(companyArg);
  const dryRun = process.argv.includes("--dry-run");
  if (!Number.isInteger(days) || days < 1 || days * 86_400 > WINDOW_SEC) {
    console.error(`--days: целое от 1 до ${WINDOW_SEC / 86_400}`);
    process.exitCode = 1;
    return;
  }
  if (companyId !== undefined && !(Number.isInteger(companyId) && companyId > 0)) {
    console.error("--company: id компании, например --company=12");
    process.exitCode = 1;
    return;
  }

  const now = Math.floor(Date.now() / 1000);
  const since = now - days * 86_400;
  const tasks = await storage.getTasks(companyId);
  const history = await db
    .select({
      taskId: taskHistory.taskId,
      workerId: taskHistory.workerId,
      claimedByWorkerId: taskHistory.claimedByWorkerId,
      completedAt: taskHistory.completedAt,
      createdAt: taskHistory.createdAt,
      photoUrls: taskHistory.photoUrls,
      checklist: taskHistory.checklist,
    })
    .from(taskHistory)
    .where(
      and(
        companyId === undefined ? undefined : eq(taskHistory.companyId, companyId),
        or(gte(taskHistory.completedAt, since), gte(taskHistory.createdAt, since)),
        or(isNotNull(taskHistory.photoUrls), sql`${taskHistory.checklist} LIKE '%/uploads/%'`),
      ),
    );
  const existing = await db
    .select({ taskId: photoFingerprints.taskId, photoUrl: photoFingerprints.photoUrl, kind: photoFingerprints.kind })
    .from(photoFingerprints)
    .where(companyId === undefined ? undefined : eq(photoFingerprints.companyId, companyId));

  const jobs = planBackfill({ tasks, history, existing, since });
  console.log(
    `Задач: ${tasks.length}, дней истории с фото: ${history.length}, уже отпечатано: ${existing.length}. ` +
      `К отпечатку: ${jobs.length}${dryRun ? " (пробный прогон, в базу не пишем)" : ""}`,
  );
  const started = Date.now();
  const stats = await runBackfill(jobs, {
    read: readUploadWithTime,
    fingerprint: fingerprintFile,
    insert: (row) => fingerprintStore.insert(row),
    now,
    since,
    dryRun,
    progress: (done, total) => console.log(`  ${done} из ${total}`),
  });
  const sec = Math.round((Date.now() - started) / 1000);
  console.log(
    `${dryRun ? "Записали бы" : "Записано"}: ${stats.inserted}; нет файла: ${stats.missing}; ` +
      `не раскодировать или однотонные: ${stats.skipped}; старше ${days} дн.: ${stats.old}. ${sec} с`,
  );
}

main()
  .catch((err) => {
    console.error("Ошибка:", err);
    process.exitCode = 1;
  })
  .finally(() => {
    // Пул MySQL держит event loop — выходим явно, сохранив код ошибки.
    setTimeout(() => process.exit(process.exitCode ?? 0), 100);
  });
