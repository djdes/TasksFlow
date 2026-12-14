/**
 * Ручной бэкфилл отпечатков (script/backfill-photo-fingerprints.ts, в деплой
 * не входит): фото, присланные до появления защиты, становятся базой для
 * сравнения. Пометок задним числом не ставит — только строки без match_*.
 *
 * Что берём: фото-примеры всех задач; фото-результаты, которые сейчас у
 * задачи (свои и пунктов чек-листа); фото из истории дней (task_history) —
 * только у задач, которые ещё есть. Время строки — выполнение задачи или дня
 * истории, без него — время файла. Строку, которая уже есть (задача, адрес,
 * вид), второй раз не пишем: повторный запуск безопасен.
 */
import { readFile, stat } from "node:fs/promises";
import type { ChecklistItem, Task } from "@shared/schema";
import { resolveUploadAbs } from "../uploads-paths";
import { decodeImage } from "./decode";
import { fingerprintOf, type Fingerprint } from "./hash";
import { exampleUrlsOf } from "./index";
import type { FingerprintRow, NewFingerprintRow } from "./store";

const MAX_FILE_BYTES = 20 * 1024 * 1024;

export type BackfillTask = Pick<
  Task,
  | "id"
  | "companyId"
  | "workerId"
  | "claimedByWorkerId"
  | "photoUrl"
  | "photoUrls"
  | "checklist"
  | "examplePhotoUrl"
  | "examplePhotoUrls"
  | "createdAt"
  | "completedAt"
>;

/** Строка task_history как в базе: photo_urls и checklist — JSON-текст. */
export type BackfillHistoryRow = {
  taskId: number;
  workerId: number | null;
  /** Сделал коллега (журнальная задача) — фото его. */
  claimedByWorkerId: number | null;
  completedAt: number | null;
  createdAt: number;
  photoUrls: string | null;
  checklist: string | null;
};

/** Что отпечатать; at = null — время возьмём у файла. */
export type BackfillJob = Omit<NewFingerprintRow, "hash" | "createdAt"> & { kind: "result" | "example"; at: number | null };

function jsonArray(text: string | null): unknown[] {
  if (!text) return [];
  try {
    const v = JSON.parse(text);
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

const isUrl = (u: unknown): u is string => typeof u === "string" && u.length > 0 && u.length <= 500;

export function planBackfill(src: {
  tasks: readonly BackfillTask[];
  history: readonly BackfillHistoryRow[];
  existing: ReadonlyArray<Pick<FingerprintRow, "taskId" | "photoUrl" | "kind">>;
  /** Фото-результаты старше — не нужны: сравниваем только с 90 днями. */
  since: number;
}): BackfillJob[] {
  const key = (taskId: number, url: string, kind: string) => `${taskId}\n${kind}\n${url}`;
  const seen = new Set(src.existing.map((r) => key(r.taskId, r.photoUrl, r.kind)));
  const jobs: BackfillJob[] = [];
  const add = (job: BackfillJob) => {
    if (!isUrl(job.photoUrl)) return;
    if (job.kind === "result" && job.at !== null && job.at < src.since) return;
    const k = key(job.taskId, job.photoUrl, job.kind);
    if (seen.has(k)) return;
    seen.add(k);
    jobs.push(job);
  };
  const results = (task: BackfillTask, userId: number | null, at: number | null, photos: unknown[], checklist: unknown[]) => {
    const companyId = task.companyId!;
    for (const url of photos) if (isUrl(url)) add({ companyId, taskId: task.id, itemId: null, userId, photoUrl: url, kind: "result", at });
    for (const item of checklist as Array<Partial<ChecklistItem> | null>) {
      const itemId = typeof item?.id === "string" ? item.id.slice(0, 64) : null;
      if (!itemId) continue;
      for (const url of item?.photoUrls ?? []) if (isUrl(url)) add({ companyId, taskId: task.id, itemId, userId, photoUrl: url, kind: "result", at });
    }
  };

  const byId = new Map<number, BackfillTask>();
  for (const task of src.tasks) {
    if (!task.companyId) continue;
    byId.set(task.id, task);
    for (const url of exampleUrlsOf(task)) {
      add({ companyId: task.companyId, taskId: task.id, itemId: null, userId: null, photoUrl: url, kind: "example", at: task.createdAt || null });
    }
    const sender = task.claimedByWorkerId ?? task.workerId ?? null;
    results(task, sender, task.completedAt ?? null, [...(task.photoUrls ?? []), task.photoUrl], task.checklist ?? []);
  }
  for (const h of src.history) {
    const task = byId.get(h.taskId);
    if (!task) continue; // задачу удалили — её фото не нужны, как и при удалении сейчас
    const sender = h.claimedByWorkerId ?? h.workerId ?? null;
    results(task, sender, h.completedAt || h.createdAt || null, jsonArray(h.photoUrls), jsonArray(h.checklist));
  }
  return jobs;
}

export type BackfillFile = { data: Buffer; mtime: number };

/** Файл фото по адресу /uploads/… и время его записи; null — нет или слишком большой. */
export async function readUploadWithTime(photoUrl: string): Promise<BackfillFile | null> {
  const abs = resolveUploadAbs(photoUrl);
  if (!abs) return null;
  try {
    const info = await stat(abs);
    if (!info.isFile() || info.size > MAX_FILE_BYTES) return null;
    return { data: await readFile(abs), mtime: Math.floor(info.mtimeMs / 1000) };
  } catch {
    return null;
  }
}

export async function fingerprintFile(data: Buffer): Promise<Fingerprint | null> {
  const img = await decodeImage(data);
  return img ? fingerprintOf(img) : null;
}

export type BackfillDeps = {
  read: (photoUrl: string) => Promise<BackfillFile | null>;
  fingerprint: (data: Buffer) => Promise<Fingerprint | null>;
  insert: (row: NewFingerprintRow) => Promise<void>;
  now: number;
  since: number;
  /** Посчитать всё, но не писать в базу. */
  dryRun?: boolean;
  progress?: (done: number, total: number) => void;
};

export type BackfillStats = {
  planned: number;
  inserted: number;
  /** Файла нет на диске (или больше 20 МБ). */
  missing: number;
  /** Не раскодировать (WebP, HEIC) или почти однотонный кадр. */
  skipped: number;
  /** Фото-результат по времени файла старше окна. */
  old: number;
};

/** По одному файлу: раскодирование тяжёлое. Один адрес у нескольких задач читаем один раз. */
export async function runBackfill(jobs: readonly BackfillJob[], d: BackfillDeps): Promise<BackfillStats> {
  const stats: BackfillStats = { planned: jobs.length, inserted: 0, missing: 0, skipped: 0, old: 0 };
  const cache = new Map<string, { hash: string; mtime: number } | "missing" | "skipped">();
  let done = 0;
  for (const job of jobs) {
    let fp = cache.get(job.photoUrl);
    if (fp === undefined) {
      const file = await d.read(job.photoUrl);
      const print = file ? await d.fingerprint(file.data) : null;
      fp = !file ? "missing" : print ? { hash: print.hash, mtime: file.mtime } : "skipped";
      cache.set(job.photoUrl, fp);
    }
    done++;
    if (fp === "missing" || fp === "skipped") {
      stats[fp]++;
    } else {
      const fileAt = fp.mtime > 0 && fp.mtime <= d.now ? fp.mtime : d.now;
      const createdAt = job.at ?? fileAt;
      if (job.kind === "result" && createdAt < d.since) {
        stats.old++;
      } else {
        const row: NewFingerprintRow = {
          companyId: job.companyId,
          taskId: job.taskId,
          itemId: job.itemId ?? null,
          userId: job.userId ?? null,
          photoUrl: job.photoUrl,
          kind: job.kind,
          hash: fp.hash,
          createdAt,
        };
        if (!d.dryRun) await d.insert(row);
        stats.inserted++;
      }
    }
    if (done % 100 === 0 || done === jobs.length) d.progress?.(done, jobs.length);
  }
  return stats;
}
