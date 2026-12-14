/**
 * Защита от повторных фото.
 *
 * Каждое фото-результат (задачи и пункта чек-листа — из кабинета и из
 * Telegram, services/task-photo.ts) и каждое фото-пример задачи получает
 * перцептивный отпечаток (hash.ts). Новое фото-результат сравнивается с
 * фото-примерами компании и её фото-результатами за 90 дней; похожее
 * помечается снимком совпадения в своей строке (match_*).
 *
 * Отпечаток считается после ответа, в фоновой очереди по одному: выполнение
 * задачи не ждёт и не падает. «Ждёт проверки» дожидается отпечатков своей
 * задачи (whenFingerprinted) — к уведомлению и к проверке пометка готова.
 * Формат, который не раскодировать (WebP, HEIC), и почти однотонный кадр
 * остаются без отпечатка.
 *
 * Пометку видит только тот, кто может принять задачу (GET /api/photo-matches,
 * routes/photo-matches.ts); исполнитель её не получает.
 */
import { readFile, stat } from "node:fs/promises";
import type { Task, User } from "@shared/schema";
import { canReviewTask, canSeeWorker, type UserAccess } from "@shared/roles";
import {
  PHOTO_MATCH_WINDOW_DAYS,
  photoMatchNote,
  photoMatchText,
  type PhotoMatch,
  type PhotoMatchKind,
} from "@shared/photo-match";
import { resolveUploadAbs } from "../uploads-paths";
import { logger } from "../logger";
import { decodeImage } from "./decode";
import { fingerprintOf, isSamePhoto, photoDistance, type Fingerprint } from "./hash";
import { fingerprintStore, isMissingTable, type FingerprintRow, type FingerprintStore } from "./store";

export const WINDOW_SEC = PHOTO_MATCH_WINDOW_DAYS * 24 * 3600;
/** С какими строками компании сравнивать: самые свежие, не больше. */
export const CANDIDATE_LIMIT = 20_000;
/** Больше файл не читаем: из кабинета приходит до 10 МБ, из Telegram — до 20. */
const MAX_FILE_BYTES = 20 * 1024 * 1024;
/** Очередь длиннее — новые фото пропускаем без отпечатка, а не копим память. */
const MAX_QUEUE = 500;
/** Таблицы нет — не раскодируем фото впустую, пробуем снова через 10 минут. */
const MISSING_TABLE_PAUSE_SEC = 600;

// ---------------------------------------------------------------------------
// Чистые помощники

type PhotoTask = Pick<Task, "photoUrl" | "photoUrls" | "checklist">;

/** Все фото-результаты, которые сейчас у задачи: свои и пунктов чек-листа. */
export function attachedPhotoUrls(task: PhotoTask): Set<string> {
  const urls = new Set<string>();
  for (const u of task.photoUrls ?? []) if (u) urls.add(u);
  if (task.photoUrl) urls.add(task.photoUrl);
  for (const item of task.checklist ?? []) for (const u of item.photoUrls ?? []) if (u) urls.add(u);
  return urls;
}

/** Фото той же ячейки: самой задачи (itemId = null) или одного пункта. */
export function slotPhotoUrls(task: PhotoTask, itemId: string | null): string[] {
  if (itemId === null) return [...(task.photoUrls ?? []), ...(task.photoUrl ? [task.photoUrl] : [])];
  return (task.checklist ?? []).find((it) => it.id === itemId)?.photoUrls ?? [];
}

/** Фото-примеры задачи: массив и одиночное legacy-поле. */
export function exampleUrlsOf(task: Pick<Task, "examplePhotoUrl" | "examplePhotoUrls">): string[] {
  return Array.from(new Set([...(task.examplePhotoUrls ?? []), ...(task.examplePhotoUrl ? [task.examplePhotoUrl] : [])].filter(Boolean)));
}

type Candidate = Pick<FingerprintRow, "kind" | "taskId" | "itemId" | "photoUrl" | "hash" | "createdAt"> & { id?: number };

export type MatchSelf = {
  taskId: number;
  itemId: string | null;
  photoUrl: string;
  /** Фото той же ячейки этой задачи сейчас (серия снимков — не повтор). */
  slotUrls: readonly string[];
};

/**
 * Самое похожее из прежних фото. Не сравниваем: тот же файл и другие фото
 * той же ячейки этой задачи, которые сейчас у неё (два кадра подряд — не
 * повтор). Вчерашнее фото той же регулярной задачи уже не у неё — с ним
 * сравниваем. При равенстве — фото-пример, потом та же задача, потом свежее.
 */
export function bestMatch<C extends Candidate>(hash: string, candidates: readonly C[], self: MatchSelf): { row: C; distance: number } | null {
  let best: { row: C; distance: number } | null = null;
  const rank = (r: C) => (r.kind === "example" ? 2 : 0) + (r.taskId === self.taskId ? 1 : 0);
  for (const row of candidates) {
    if (row.photoUrl === self.photoUrl) continue;
    if (row.kind === "result" && row.taskId === self.taskId && (row.itemId ?? null) === self.itemId && self.slotUrls.includes(row.photoUrl)) continue;
    const distance = photoDistance(hash, row.hash);
    if (!isSamePhoto(distance)) continue;
    if (
      !best ||
      distance < best.distance ||
      (distance === best.distance && (rank(row) > rank(best.row) || (rank(row) === rank(best.row) && row.createdAt > best.row.createdAt)))
    ) {
      best = { row, distance };
    }
  }
  return best;
}

const nameOf = (u: Pick<User, "name" | "phone">) => u.name?.trim() || u.phone || null;

/**
 * Пометки для руководителя. Только задачи, которые он может принять
 * (canReviewTask), кроме своих, и только фото, которые ещё у задачи.
 * Прежнюю задачу, которую ему не видно, не раскрываем: только дата.
 */
export function buildPhotoMatches(args: {
  flagged: readonly FingerprintRow[];
  tasks: readonly Task[];
  access: UserAccess;
  users: ReadonlyArray<Pick<User, "id" | "name" | "phone">>;
  timeZone?: string | null;
}): PhotoMatch[] {
  const byId = new Map(args.tasks.map((t) => [t.id, t]));
  const names = new Map(args.users.map((u) => [u.id, nameOf(u)]));
  const attached = new Map<number, Set<string>>();
  const seen = new Set<string>();
  const out: PhotoMatch[] = [];
  for (const row of args.flagged) {
    if (row.kind !== "result" || !row.matchKind) continue;
    const task = byId.get(row.taskId);
    // Исполнитель пометку не видит, даже админ на своей задаче.
    if (!task || task.workerId === args.access.userId || !canReviewTask(args.access, task)) continue;
    let urls = attached.get(task.id);
    if (!urls) attached.set(task.id, (urls = attachedPhotoUrls(task)));
    if (!urls.has(row.photoUrl)) continue;
    const key = `${row.taskId}\n${row.photoUrl}`;
    if (seen.has(key)) continue;
    seen.add(key);

    const kind: PhotoMatchKind = row.matchKind === "example" ? "example" : "result";
    const prev = row.matchTaskId != null ? byId.get(row.matchTaskId) : undefined;
    const visible =
      !!prev && (args.access.isAdmin || prev.id === task.id || canSeeWorker(args.access, prev.workerId) || canReviewTask(args.access, prev));
    const previous = {
      photoUrl: visible ? row.matchPhotoUrl ?? null : null,
      at: row.matchCreatedAt ?? 0,
      taskId: visible ? prev!.id : null,
      taskTitle: visible ? prev!.title : null,
      userName: visible && kind === "result" && row.matchUserId != null ? names.get(row.matchUserId) ?? null : null,
      sameTask: row.matchTaskId === task.id,
    };
    out.push({
      taskId: task.id,
      itemId: row.itemId ?? null,
      photoUrl: row.photoUrl,
      at: row.createdAt,
      kind,
      distance: row.matchDistance ?? 0,
      previous,
      text: photoMatchText({ kind, previous }, args.timeZone),
    });
  }
  return out;
}

/** Приписка к «ждёт проверки» по строкам задачи: пример важнее, потом ближайшее. */
export function noteFromRows(rows: readonly FingerprintRow[], task: PhotoTask, timeZone?: string | null): string | null {
  const urls = attachedPhotoUrls(task);
  const flagged = rows.filter((r) => r.kind === "result" && r.matchKind && urls.has(r.photoUrl));
  if (flagged.length === 0) return null;
  const best =
    flagged.find((r) => r.matchKind === "example") ??
    [...flagged].sort((a, b) => (a.matchDistance ?? 0) - (b.matchDistance ?? 0))[0];
  return photoMatchNote({ kind: best.matchKind === "example" ? "example" : "result", previous: { at: best.matchCreatedAt ?? 0 } }, timeZone);
}

// ---------------------------------------------------------------------------
// Фоновая очередь

export type PhotoMatchDeps = {
  store: FingerprintStore;
  /** Файл фото по адресу /uploads/…; null — нет или слишком большой. */
  readPhoto: (photoUrl: string) => Promise<Buffer | null>;
  fingerprint: (buf: Buffer) => Promise<Fingerprint | null>;
  getTask: (taskId: number) => Promise<Task | undefined>;
  /** Пометка появилась — кабинеты руководителей обновят списки. */
  publish: (companyId: number, taskId: number) => void;
  now: () => number;
};

async function readUploadedPhoto(photoUrl: string): Promise<Buffer | null> {
  const abs = resolveUploadAbs(photoUrl);
  if (!abs) return null;
  try {
    const info = await stat(abs);
    if (!info.isFile() || info.size > MAX_FILE_BYTES) return null;
    return await readFile(abs);
  } catch {
    return null;
  }
}

async function fingerprintBuffer(buf: Buffer): Promise<Fingerprint | null> {
  const img = await decodeImage(buf);
  return img ? fingerprintOf(img) : null;
}

let deps: PhotoMatchDeps | null = null;
async function defaultDeps(): Promise<PhotoMatchDeps> {
  const [{ storage }, { publishToCompany }] = await Promise.all([import("../storage"), import("../live-events")]);
  return {
    store: fingerprintStore,
    readPhoto: readUploadedPhoto,
    fingerprint: fingerprintBuffer,
    getTask: (id) => storage.getTask(id),
    publish: (companyId, taskId) => publishToCompany(companyId, { type: "tasks", taskId }),
    now: () => Math.floor(Date.now() / 1000),
  };
}
async function getDeps(): Promise<PhotoMatchDeps> {
  if (!deps) deps = await defaultDeps();
  return deps;
}

/** Для тестов: свои зависимости (null — снова настоящие) и сброс очереди. */
export function configurePhotoMatch(next: Partial<PhotoMatchDeps> | null) {
  deps = next ? ({ ...(deps ?? {}), ...next } as PhotoMatchDeps) : null;
  pausedUntil = 0;
}

const disabled = () => process.env.PHOTO_MATCH_DISABLED === "1";
let pausedUntil = 0;
let warned = false;

function warnOnce(err: unknown, what: string) {
  if (isMissingTable(err)) {
    pausedUntil = Math.floor(Date.now() / 1000) + MISSING_TABLE_PAUSE_SEC;
    if (!warned) {
      warned = true;
      logger.warn("[photo-match] нет таблицы photo_fingerprints (npm run create-photo-fingerprints-table) — фото без отпечатков");
    }
    return;
  }
  logger.warn({ err: err instanceof Error ? err.message : String(err) }, `[photo-match] ${what}`);
}

let chain: Promise<void> = Promise.resolve();
let queued = 0;
const byTask = new Map<number, Set<Promise<void>>>();

/** В очередь по одному: раскодирование тяжёлое, параллелить незачем. */
function enqueue(taskId: number, what: string, job: (d: PhotoMatchDeps) => Promise<void>, opts: { force?: boolean } = {}) {
  if (disabled()) return;
  if (!opts.force && queued >= MAX_QUEUE) return;
  queued++;
  const run = chain.then(async () => {
    try {
      await job(await getDeps());
    } catch (err) {
      warnOnce(err, what);
    }
  });
  const done = run.finally(() => {
    queued--;
    const set = byTask.get(taskId);
    set?.delete(done);
    if (set && set.size === 0) byTask.delete(taskId);
  });
  chain = done;
  const set = byTask.get(taskId) ?? new Set<Promise<void>>();
  set.add(done);
  byTask.set(taskId, set);
}

const paused = () => pausedUntil > Math.floor(Date.now() / 1000);

export type ResultPhotoInput = {
  companyId: number | null | undefined;
  taskId: number;
  itemId: string | null;
  userId: number | null;
  photoUrl: string;
};

/** Фото-результат прикреплено (кабинет или Telegram): отпечаток и поиск совпадения. */
export function queueResultFingerprint(input: ResultPhotoInput): void {
  const companyId = input.companyId;
  if (!companyId) return;
  enqueue(input.taskId, "отпечаток фото", async (d) => {
    if (paused()) return;
    const buf = await d.readPhoto(input.photoUrl);
    const fp = buf ? await d.fingerprint(buf) : null;
    if (!fp) return;
    // Задачу берём заново: пока считали, фото могли убрать, а задачу — удалить.
    const task = await d.getTask(input.taskId);
    if (!task || !attachedPhotoUrls(task).has(input.photoUrl)) return;
    const now = d.now();
    const candidates = await d.store.candidates(companyId, now - WINDOW_SEC, CANDIDATE_LIMIT);
    const best = bestMatch(fp.hash, candidates, {
      taskId: input.taskId,
      itemId: input.itemId,
      photoUrl: input.photoUrl,
      slotUrls: slotPhotoUrls(task, input.itemId),
    });
    await d.store.insert({
      companyId,
      taskId: input.taskId,
      itemId: input.itemId,
      userId: input.userId,
      photoUrl: input.photoUrl,
      kind: "result",
      hash: fp.hash,
      createdAt: now,
      matchKind: best ? best.row.kind : null,
      matchTaskId: best ? best.row.taskId : null,
      matchUserId: best ? best.row.userId ?? null : null,
      matchPhotoUrl: best ? best.row.photoUrl : null,
      matchCreatedAt: best ? best.row.createdAt : null,
      matchDistance: best ? best.distance : null,
    });
    if (best) d.publish(companyId, input.taskId);
  });
}

/**
 * Фото-примеры задачи поменялись (создание, правка, «Пример фото», бот):
 * отпечатать новые, забыть убранные.
 */
export function syncExampleFingerprints(taskId: number, userId: number | null = null): void {
  enqueue(taskId, "отпечаток фото-примера", async (d) => {
    if (paused()) return;
    const task = await d.getTask(taskId);
    const urls = task ? exampleUrlsOf(task) : [];
    const rows = (await d.store.ofTask(taskId)).filter((r) => r.kind === "example");
    const stale = rows.map((r) => r.photoUrl).filter((u) => !urls.includes(u));
    if (stale.length > 0) await d.store.removeUrls(taskId, stale);
    if (!task?.companyId) return;
    const have = new Set(rows.map((r) => r.photoUrl));
    for (const url of urls) {
      if (have.has(url)) continue;
      const buf = await d.readPhoto(url);
      const fp = buf ? await d.fingerprint(buf) : null;
      if (!fp) continue;
      await d.store.insert({ companyId: task.companyId, taskId, itemId: null, userId, photoUrl: url, kind: "example", hash: fp.hash, createdAt: d.now() });
    }
  });
}

/** Задачу удалили (services/task-delete.ts) — её отпечатки не нужны. */
export function forgetTaskFingerprints(taskId: number): void {
  enqueue(taskId, "чистка отпечатков задачи", (d) => d.store.removeTask(taskId), { force: true });
}

/** Фото убрали (переснять, удалить, сменить пример) — забыть их отпечатки. */
export function forgetPhotoFingerprints(taskId: number, urls: ReadonlyArray<string | null | undefined>): void {
  const list = urls.filter((u): u is string => typeof u === "string" && u.length > 0);
  if (list.length === 0) return;
  enqueue(taskId, "чистка отпечатков фото", (d) => d.store.removeUrls(taskId, list), { force: true });
}

/** Дождаться отпечатков задачи (не дольше timeoutMs): для «ждёт проверки». */
export async function whenFingerprinted(taskId: number, timeoutMs = 5_000): Promise<void> {
  const set = byTask.get(taskId);
  if (!set || set.size === 0) return;
  let timer: NodeJS.Timeout | undefined;
  await Promise.race([
    Promise.all(Array.from(set)),
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, timeoutMs);
      timer.unref?.();
    }),
  ]);
  if (timer) clearTimeout(timer);
}

/** Очередь пуста (для тестов). */
export async function photoMatchIdle(): Promise<void> {
  while (queued > 0) await chain;
}

/**
 * Приписка к «ждёт проверки» для руководителя: «⚠️ фото похоже на
 * присланное 12.11». null — фото как фото (или отпечатков нет).
 */
export async function photoMatchNoteFor(task: Task, timeZone?: string | null): Promise<string | null> {
  if (disabled() || attachedPhotoUrls(task).size === 0) return null;
  await whenFingerprinted(task.id);
  try {
    const d = await getDeps();
    return noteFromRows(await d.store.ofTask(task.id), task, timeZone);
  } catch (err) {
    warnOnce(err, "приписка к уведомлению");
    return null;
  }
}

/**
 * Помеченные фото-результаты компании за 90 дней — для GET /api/photo-matches.
 * Выключено (PHOTO_MATCH_DISABLED=1) — пометок нет нигде. Ошибку базы (и
 * отсутствие таблицы) отдаёт наверх: маршрут решает, что ответить.
 */
export async function flaggedPhotos(companyId: number, now: number = Math.floor(Date.now() / 1000)): Promise<FingerprintRow[]> {
  if (disabled()) return [];
  const d = await getDeps();
  return d.store.flagged(companyId, now - WINDOW_SEC);
}

/** Раз в сутки (daily-scheduler): фото-результаты старше 90 дней больше не нужны. */
export async function prunePhotoFingerprints(now: number = Math.floor(Date.now() / 1000)): Promise<number> {
  if (disabled()) return 0;
  try {
    const d = await getDeps();
    return await d.store.prune(now - WINDOW_SEC);
  } catch (err) {
    warnOnce(err, "чистка старых отпечатков");
    return 0;
  }
}
