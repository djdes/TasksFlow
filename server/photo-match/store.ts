/**
 * Таблица photo_fingerprints (script/create-photo-fingerprints-table.ts).
 * Интерфейс отдельно от реализации — тесты подменяют хранилище целиком.
 */
import { and, desc, eq, gte, inArray, isNotNull, lt, or } from "drizzle-orm";
import { photoFingerprints, type InsertPhotoFingerprint, type PhotoFingerprintRow } from "@shared/schema";
import { db } from "../db";

export type FingerprintRow = PhotoFingerprintRow;
export type NewFingerprintRow = InsertPhotoFingerprint;

export interface FingerprintStore {
  insert(row: NewFingerprintRow): Promise<void>;
  /** С чем сравнить новое фото: фото-примеры компании (без срока) и фото-результаты не старше since. */
  candidates(companyId: number, since: number, limit: number): Promise<FingerprintRow[]>;
  /** Помеченные фото-результаты компании не старше since. */
  flagged(companyId: number, since: number): Promise<FingerprintRow[]>;
  /** Все строки задачи. */
  ofTask(taskId: number): Promise<FingerprintRow[]>;
  removeTask(taskId: number): Promise<void>;
  removeUrls(taskId: number, urls: string[]): Promise<void>;
  /** Фото-результаты старше before. Фото-примеры живут, пока они у задачи. */
  prune(before: number): Promise<number>;
}

function affected(result: unknown): number {
  const header = Array.isArray(result) ? result[0] : result;
  return header && typeof header === "object" && "affectedRows" in header
    ? Number((header as { affectedRows: number }).affectedRows)
    : 0;
}

const t = photoFingerprints;

export const fingerprintStore: FingerprintStore = {
  async insert(row) {
    await db.insert(t).values(row);
  },
  candidates(companyId, since, limit) {
    return db
      .select()
      .from(t)
      .where(and(eq(t.companyId, companyId), or(eq(t.kind, "example"), gte(t.createdAt, since))))
      .orderBy(desc(t.id))
      .limit(limit);
  },
  flagged(companyId, since) {
    return db
      .select()
      .from(t)
      .where(and(eq(t.companyId, companyId), gte(t.createdAt, since), eq(t.kind, "result"), isNotNull(t.matchKind)))
      .orderBy(desc(t.id))
      .limit(5000);
  },
  ofTask(taskId) {
    return db.select().from(t).where(eq(t.taskId, taskId));
  },
  async removeTask(taskId) {
    await db.delete(t).where(eq(t.taskId, taskId));
  },
  async removeUrls(taskId, urls) {
    if (urls.length === 0) return;
    await db.delete(t).where(and(eq(t.taskId, taskId), inArray(t.photoUrl, urls)));
  },
  async prune(before) {
    return affected(await db.delete(t).where(and(eq(t.kind, "result"), lt(t.createdAt, before))));
  },
};

/** Таблицы нет (миграция не прошла) — фото принимаются как раньше, без пометок. */
export function isMissingTable(err: unknown): boolean {
  const e = err as { code?: string; errno?: number; cause?: { code?: string; errno?: number } } | null;
  return e?.code === "ER_NO_SUCH_TABLE" || e?.errno === 1146 || e?.cause?.code === "ER_NO_SUCH_TABLE" || e?.cause?.errno === 1146;
}
