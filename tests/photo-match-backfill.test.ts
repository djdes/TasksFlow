/**
 * Ручной бэкфилл отпечатков (server/photo-match/backfill.ts,
 * script/backfill-photo-fingerprints.ts): что берём из задач и истории,
 * что пропускаем, время строк и что старое фото после бэкфилла ловится.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Task } from "../shared/schema";
import {
  fingerprintFile,
  planBackfill,
  readUploadWithTime,
  runBackfill,
  type BackfillJob,
  type BackfillTask,
} from "../server/photo-match/backfill";
import { configurePhotoMatch, photoMatchIdle, queueResultFingerprint } from "../server/photo-match";
import type { FingerprintRow, FingerprintStore, NewFingerprintRow } from "../server/photo-match/store";

const DAY = 86_400;
const NOW = 1_765_000_000;
const SINCE = NOW - 90 * DAY;
const COMPANY = 5;

function task(over: Partial<BackfillTask> & { id: number }): BackfillTask {
  return {
    companyId: COMPANY,
    workerId: 7,
    claimedByWorkerId: null,
    photoUrl: null,
    photoUrls: [],
    checklist: [],
    examplePhotoUrl: null,
    examplePhotoUrls: [],
    createdAt: NOW - 200 * DAY,
    completedAt: null,
    ...over,
  } as BackfillTask;
}

const history = (over: Partial<Parameters<typeof planBackfill>[0]["history"][number]> & { taskId: number }) => ({
  workerId: 7,
  claimedByWorkerId: null,
  completedAt: null,
  createdAt: NOW - DAY,
  photoUrls: null,
  checklist: null,
  ...over,
});

const brief = (jobs: BackfillJob[]) => jobs.map((j) => [j.taskId, j.kind, j.itemId, j.userId, j.photoUrl, j.at]);

describe("planBackfill", () => {
  it("примеры, фото задачи и пунктов, история — без дублей, удалённых задач и старья", () => {
    const tasks = [
      task({
        id: 1,
        examplePhotoUrls: ["/uploads/ex.jpg"],
        examplePhotoUrl: "/uploads/ex.jpg",
        photoUrls: ["/uploads/a.jpg"],
        photoUrl: "/uploads/legacy.jpg",
        checklist: [{ id: "i1", title: "Полки", done: true, photoUrls: ["/uploads/c.jpg"] }] as Task["checklist"],
        completedAt: NOW - 100,
      }),
      task({ id: 2, companyId: null, photoUrls: ["/uploads/nocompany.jpg"] }),
      task({ id: 3, workerId: 7, claimedByWorkerId: 9, photoUrls: ["/uploads/b.jpg"] }),
    ];
    const jobs = planBackfill({
      tasks,
      history: [
        history({
          taskId: 1,
          completedAt: NOW - 3 * DAY,
          photoUrls: JSON.stringify(["/uploads/h1.jpg", "/uploads/a.jpg"]),
          checklist: JSON.stringify([{ id: "i1", photoUrls: ["/uploads/hc.jpg"] }, { photoUrls: ["/uploads/noid.jpg"] }, null]),
        }),
        history({ taskId: 1, completedAt: NOW - 120 * DAY, createdAt: NOW - 120 * DAY, photoUrls: JSON.stringify(["/uploads/ancient.jpg"]) }),
        history({ taskId: 99, photoUrls: JSON.stringify(["/uploads/deleted.jpg"]) }),
        history({ taskId: 3, photoUrls: "не JSON", checklist: "{}" }),
        history({ taskId: 3, claimedByWorkerId: 11, createdAt: NOW - 2 * DAY, photoUrls: JSON.stringify(["/uploads/claimed.jpg", 42, ""]) }),
      ],
      existing: [{ taskId: 1, photoUrl: "/uploads/legacy.jpg", kind: "result" }],
      since: SINCE,
    });
    expect(brief(jobs)).toEqual([
      // Пример — у любой задачи, сколько бы ей ни было; один раз на задачу.
      [1, "example", null, null, "/uploads/ex.jpg", NOW - 200 * DAY],
      [1, "result", null, 7, "/uploads/a.jpg", NOW - 100],
      [1, "result", "i1", 7, "/uploads/c.jpg", NOW - 100],
      // Выполнения нет — время возьмём у файла; фото коллеги — его.
      [3, "result", null, 9, "/uploads/b.jpg", null],
      [1, "result", null, 7, "/uploads/h1.jpg", NOW - 3 * DAY],
      [1, "result", "i1", 7, "/uploads/hc.jpg", NOW - 3 * DAY],
      [3, "result", null, 11, "/uploads/claimed.jpg", NOW - 2 * DAY],
    ]);
    expect(jobs.every((j) => j.companyId === COMPANY)).toBe(true);
  });

  it("повторный запуск: всё уже отпечатано — делать нечего", () => {
    const tasks = [task({ id: 1, photoUrls: ["/uploads/a.jpg"], examplePhotoUrls: ["/uploads/a.jpg"], completedAt: NOW })];
    const first = planBackfill({ tasks, history: [], existing: [], since: SINCE });
    // Один файл — и пример, и результат: две строки разного вида, как и вживую.
    expect(first.map((j) => j.kind)).toEqual(["example", "result"]);
    expect(planBackfill({ tasks, history: [], existing: first, since: SINCE })).toEqual([]);
  });
});

const FX = path.join(__dirname, "fixtures/photo-match");
const FILES: Record<string, string> = {
  "/uploads/showcase-a.jpg": "showcase-a.jpg",
  "/uploads/fridge-a.jpg": "fridge-a.jpg",
  "/uploads/fridge-b.jpg": "fridge-b.jpg",
  "/uploads/showcase.webp": "showcase-a.webp",
};

describe("runBackfill", () => {
  const job = (over: Partial<BackfillJob> & { taskId: number; photoUrl: string }): BackfillJob => ({
    companyId: COMPANY,
    itemId: null,
    userId: 7,
    kind: "result",
    at: NOW - DAY,
    ...over,
  });

  function deps(mtime = NOW - 5 * DAY) {
    const inserted: NewFingerprintRow[] = [];
    const read = vi.fn(async (url: string) => (FILES[url] ? { data: readFileSync(path.join(FX, FILES[url])), mtime } : null));
    const progress = vi.fn();
    return { inserted, read, progress, insert: vi.fn(async (row: NewFingerprintRow) => void inserted.push(row)) };
  }

  it("пишет строки без пометок, общий файл читает один раз, плохое считает", async () => {
    const d = deps();
    const stats = await runBackfill(
      [
        job({ taskId: 1, kind: "example", userId: null, photoUrl: "/uploads/showcase-a.jpg", at: NOW - 200 * DAY }),
        // «Дублировать» даёт копиям тот же фото-пример.
        job({ taskId: 2, kind: "example", userId: null, photoUrl: "/uploads/showcase-a.jpg", at: NOW - 150 * DAY }),
        job({ taskId: 3, itemId: "i1", photoUrl: "/uploads/fridge-a.jpg", at: null }),
        job({ taskId: 4, photoUrl: "/uploads/showcase.webp" }),
        job({ taskId: 5, photoUrl: "/uploads/gone.jpg" }),
      ],
      { read: d.read, fingerprint: fingerprintFile, insert: d.insert, now: NOW, since: SINCE, progress: d.progress },
    );
    expect(stats).toEqual({ planned: 5, inserted: 3, missing: 1, skipped: 1, old: 0 });
    expect(d.read).toHaveBeenCalledTimes(4);
    expect(d.progress).toHaveBeenLastCalledWith(5, 5);
    expect(d.inserted.map((r) => [r.taskId, r.kind, r.itemId, r.userId, r.createdAt])).toEqual([
      [1, "example", null, null, NOW - 200 * DAY],
      [2, "example", null, null, NOW - 150 * DAY],
      // Времени у задачи не было — время файла.
      [3, "result", "i1", 7, NOW - 5 * DAY],
    ]);
    expect(d.inserted[0].hash).toMatch(/^[0-9a-f]{64}$/);
    expect(d.inserted[0].hash).toBe(d.inserted[1].hash);
    for (const r of d.inserted) expect(r).not.toHaveProperty("matchKind");
  });

  it("фото-результат, чей файл старше окна, пропускает; пример — нет", async () => {
    const d = deps(NOW - 120 * DAY);
    const stats = await runBackfill(
      [job({ taskId: 1, photoUrl: "/uploads/fridge-a.jpg", at: null }), job({ taskId: 2, kind: "example", photoUrl: "/uploads/fridge-b.jpg", at: null })],
      { read: d.read, fingerprint: fingerprintFile, insert: d.insert, now: NOW, since: SINCE },
    );
    expect(stats).toMatchObject({ inserted: 1, old: 1 });
    expect(d.inserted.map((r) => [r.kind, r.createdAt])).toEqual([["example", NOW - 120 * DAY]]);
  });

  it("время файла из будущего не берёт", async () => {
    const d = deps(NOW + 10 * DAY);
    await runBackfill([job({ taskId: 1, photoUrl: "/uploads/fridge-a.jpg", at: null })], {
      read: d.read, fingerprint: fingerprintFile, insert: d.insert, now: NOW, since: SINCE,
    });
    expect(d.inserted[0].createdAt).toBe(NOW);
  });

  it("--dry-run: считает всё, в базу не пишет", async () => {
    const d = deps();
    const stats = await runBackfill([job({ taskId: 1, photoUrl: "/uploads/fridge-a.jpg" })], {
      read: d.read, fingerprint: fingerprintFile, insert: d.insert, now: NOW, since: SINCE, dryRun: true,
    });
    expect(stats).toMatchObject({ planned: 1, inserted: 1 });
    expect(d.insert).not.toHaveBeenCalled();
  });

  it("readUploadWithTime: нет файла или адрес не из uploads — null", async () => {
    expect(await readUploadWithTime("/uploads/__photo-match-backfill-no-such-file__.jpg")).toBeNull();
    expect(await readUploadWithTime("/uploads/..")).toBeNull();
    expect(await readUploadWithTime("")).toBeNull();
  });
});

describe("после бэкфилла", () => {
  const rows: FingerprintRow[] = [];
  const savedFlag = process.env.PHOTO_MATCH_DISABLED;
  const store: FingerprintStore = {
    insert: async (r) => void rows.push({ matchKind: null, matchTaskId: null, matchUserId: null, matchPhotoUrl: null, matchCreatedAt: null, matchDistance: null, itemId: null, userId: null, ...r, id: rows.length + 1 } as FingerprintRow),
    candidates: async (companyId, since) => rows.filter((r) => r.companyId === companyId && (r.kind === "example" || r.createdAt >= since)),
    flagged: async () => [],
    ofTask: async (taskId) => rows.filter((r) => r.taskId === taskId),
    removeTask: async () => {},
    removeUrls: async () => {},
    prune: async () => 0,
  };

  beforeEach(() => {
    delete process.env.PHOTO_MATCH_DISABLED;
    rows.length = 0;
  });
  afterEach(async () => {
    await photoMatchIdle();
    configurePhotoMatch(null);
    if (savedFlag === undefined) delete process.env.PHOTO_MATCH_DISABLED;
    else process.env.PHOTO_MATCH_DISABLED = savedFlag;
  });

  it("старое фото, присланное снова, помечается с датой прежнего", async () => {
    const old = NOW - 10 * DAY;
    await runBackfill([{ companyId: COMPANY, taskId: 1, itemId: null, userId: 8, kind: "result", photoUrl: "/uploads/showcase-a.jpg", at: old }], {
      read: async (url) => (FILES[url] ? { data: readFileSync(path.join(FX, FILES[url])), mtime: old } : null),
      fingerprint: fingerprintFile,
      insert: store.insert,
      now: NOW,
      since: SINCE,
    });
    const resent = { id: 2, companyId: COMPANY, workerId: 7, photoUrl: null, photoUrls: ["/uploads/showcase-a-q60.jpg"], checklist: [] } as unknown as Task;
    configurePhotoMatch({
      store,
      readPhoto: async (url) => readFileSync(path.join(FX, path.basename(url))),
      fingerprint: fingerprintFile,
      getTask: async (id) => (id === 2 ? resent : undefined),
      publish: () => {},
      now: () => NOW,
    });
    queueResultFingerprint({ companyId: COMPANY, taskId: 2, itemId: null, userId: 7, photoUrl: "/uploads/showcase-a-q60.jpg" });
    await photoMatchIdle();
    expect(rows.find((r) => r.taskId === 2)).toMatchObject({ matchKind: "result", matchTaskId: 1, matchUserId: 8, matchCreatedAt: old });
  });
});
