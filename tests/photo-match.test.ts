/**
 * Защита от повторных фото: поиск совпадения, фоновая очередь, права и
 * подчистка (server/photo-match/index.ts). Хранилище — в памяти
 * (configurePhotoMatch), отпечатки — настоящие, по снимкам-образцам из
 * tests/fixtures/photo-match (их разбор — tests/photo-match-hash.test.ts).
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Task } from "../shared/schema";
import { resolveAccess, type AccessRole } from "../shared/roles";
import { parsePhotoMatches, photoMatchNote, photoMatchText, shortDate } from "../shared/photo-match";
import { decodeImage } from "../server/photo-match/decode";
import { fingerprintOf, HASH_HEX_LENGTH } from "../server/photo-match/hash";
import type { FingerprintRow, FingerprintStore } from "../server/photo-match/store";
import {
  WINDOW_SEC,
  attachedPhotoUrls,
  bestMatch,
  buildPhotoMatches,
  configurePhotoMatch,
  flaggedPhotos,
  forgetPhotoFingerprints,
  forgetTaskFingerprints,
  noteFromRows,
  photoMatchIdle,
  photoMatchNoteFor,
  prunePhotoFingerprints,
  queueResultFingerprint,
  slotPhotoUrls,
  syncExampleFingerprints,
  whenFingerprinted,
} from "../server/photo-match";

const COMPANY = 42;
const TZ = "Europe/Moscow";
// 12.11.2026 10:00 МСК
const NOV12 = Math.floor(Date.UTC(2026, 10, 12, 7, 0) / 1000);
const NOW = NOV12 + 3 * 24 * 3600;

function task(partial: Partial<Task> & { id: number }): Task {
  return {
    title: `Задача ${partial.id}`,
    workerId: 7,
    requiresPhoto: true,
    photoUrl: null,
    photoUrls: null,
    examplePhotoUrl: null,
    examplePhotoUrls: null,
    checklist: null,
    isCompleted: false,
    companyId: COMPANY,
    verifierWorkerId: null,
    verificationStatus: "submitted",
    ...partial,
  } as Task;
}

function row(partial: Partial<FingerprintRow> & { id: number; taskId: number; photoUrl: string }): FingerprintRow {
  return {
    companyId: COMPANY,
    itemId: null,
    userId: null,
    kind: "result",
    hash: "0".repeat(HASH_HEX_LENGTH),
    createdAt: NOV12,
    matchKind: null,
    matchTaskId: null,
    matchUserId: null,
    matchPhotoUrl: null,
    matchCreatedAt: null,
    matchDistance: null,
    ...partial,
  };
}

/** Строка 64 hex, у которой первые n бит (вне угла с подписью) — единицы. */
function hashWithBits(n: number): string {
  const digits = Array.from({ length: HASH_HEX_LENGTH }, (_, i) => {
    const bits = Math.max(0, Math.min(4, n - i * 4));
    return (0xf << (4 - bits)) & 0xf;
  });
  return digits.map((d) => d.toString(16)).join("");
}

// ---------------------------------------------------------------------------

describe("bestMatch: с чем сравнивать и что выбрать", () => {
  const self = { taskId: 1, itemId: null, photoUrl: "/uploads/new.jpg", slotUrls: ["/uploads/new.jpg", "/uploads/second.jpg"] };
  const h0 = hashWithBits(0);

  it("тот же файл и другие фото той же ячейки сейчас — не повтор", () => {
    const candidates = [
      row({ id: 1, taskId: 1, photoUrl: "/uploads/new.jpg" }),
      row({ id: 2, taskId: 1, photoUrl: "/uploads/second.jpg" }),
    ];
    expect(bestMatch(h0, candidates, self)).toBeNull();
  });

  it("вчерашнее фото той же регулярной задачи (уже не у неё) — повтор", () => {
    const yesterday = row({ id: 3, taskId: 1, photoUrl: "/uploads/yesterday.jpg", createdAt: NOV12 - 86400 });
    expect(bestMatch(h0, [yesterday], self)?.row.id).toBe(3);
  });

  it("то же фото в другом пункте чек-листа — повтор", () => {
    const other = row({ id: 4, taskId: 1, itemId: "item-2", photoUrl: "/uploads/second.jpg" });
    expect(bestMatch(h0, [other], { ...self, itemId: "item-1", slotUrls: ["/uploads/new.jpg"] })?.row.id).toBe(4);
  });

  it("дальше порога — нет; ближе — ближайшее; при равенстве пример, потом та же задача, потом свежее", () => {
    const far = row({ id: 5, taskId: 9, photoUrl: "/uploads/far.jpg", hash: hashWithBits(7) });
    expect(bestMatch(h0, [far], self)).toBeNull();

    const near = row({ id: 6, taskId: 9, photoUrl: "/uploads/near.jpg", hash: hashWithBits(2) });
    const nearer = row({ id: 7, taskId: 9, photoUrl: "/uploads/nearer.jpg", hash: hashWithBits(1) });
    expect(bestMatch(h0, [far, near, nearer], self)).toMatchObject({ row: { id: 7 }, distance: 1 });

    const older = row({ id: 8, taskId: 9, photoUrl: "/uploads/old.jpg", createdAt: NOV12 - 100 });
    const newer = row({ id: 9, taskId: 9, photoUrl: "/uploads/newer.jpg", createdAt: NOV12 });
    expect(bestMatch(h0, [older, newer], self)?.row.id).toBe(9);
    const sameTask = row({ id: 10, taskId: 1, photoUrl: "/uploads/old-own.jpg", createdAt: NOV12 - 500 });
    expect(bestMatch(h0, [older, newer, sameTask], self)?.row.id).toBe(10);
    const example = row({ id: 11, taskId: 9, photoUrl: "/uploads/ex.jpg", kind: "example", createdAt: NOV12 - 900 });
    expect(bestMatch(h0, [older, newer, sameTask, example], self)?.row.id).toBe(11);
  });
});

describe("какие фото сейчас у задачи", () => {
  const t = task({
    id: 1,
    photoUrl: "/uploads/legacy.jpg",
    photoUrls: ["/uploads/a.jpg"],
    checklist: [
      { id: "i1", title: "Пол", done: true, photoUrls: ["/uploads/i1.jpg"] },
      { id: "i2", title: "Стол", done: false },
    ] as Task["checklist"],
  });
  it("все фото задачи и пунктов", () => {
    expect(Array.from(attachedPhotoUrls(t)).sort()).toEqual(["/uploads/a.jpg", "/uploads/i1.jpg", "/uploads/legacy.jpg"]);
  });
  it("фото одной ячейки", () => {
    expect(slotPhotoUrls(t, null)).toEqual(["/uploads/a.jpg", "/uploads/legacy.jpg"]);
    expect(slotPhotoUrls(t, "i1")).toEqual(["/uploads/i1.jpg"]);
    expect(slotPhotoUrls(t, "i2")).toEqual([]);
  });
});

// ---------------------------------------------------------------------------

describe("buildPhotoMatches: пометку видит только тот, кто принимает задачу", () => {
  const ADMIN = resolveAccess({ id: 1, isAdmin: true, companyId: COMPANY }, null);
  const WORKER = resolveAccess({ id: 7, isAdmin: false, companyId: COMPANY }, null);
  const REVIEW_ROLE: AccessRole = {
    id: 3,
    companyId: COMPANY,
    name: "Старший смены",
    permissions: { manageTasks: false, manageUsers: false, verifyTasks: true, viewReports: false, requiresApproval: false },
  };
  const REVIEWER = resolveAccess({ id: 2, isAdmin: false, companyId: COMPANY, roleId: 3 }, REVIEW_ROLE);
  // Руководитель из WeSetup: принимает только Илью (7), Анна (8) — не его.
  const MANAGER = resolveAccess({ id: 5, isAdmin: false, companyId: COMPANY, managedWorkerIds: "[7]" }, null);

  const users = [
    { id: 7, name: "Илья Кузнецов", phone: "+79990000007" },
    { id: 8, name: "Анна Петрова", phone: "+79990000008" },
  ];
  const current = task({ id: 10, title: "Протереть витрину", workerId: 7, photoUrls: ["/uploads/new.jpg"] });
  const previous = task({ id: 11, title: "Выложить витрину", workerId: 8, photoUrls: ["/uploads/old.jpg"], isCompleted: true, verificationStatus: "approved" });
  const flagged = [
    row({
      id: 100,
      taskId: 10,
      photoUrl: "/uploads/new.jpg",
      userId: 7,
      createdAt: NOW,
      matchKind: "result",
      matchTaskId: 11,
      matchUserId: 8,
      matchPhotoUrl: "/uploads/old.jpg",
      matchCreatedAt: NOV12,
      matchDistance: 2,
    }),
  ];
  const build = (access: typeof ADMIN, tasks = [current, previous], rows = flagged) =>
    buildPhotoMatches({ flagged: rows, tasks, access, users, timeZone: TZ });

  it("админ: подпись с датой, задачей и человеком, оба фото", () => {
    const [m, ...rest] = build(ADMIN);
    expect(rest).toHaveLength(0);
    expect(m).toMatchObject({
      taskId: 10,
      itemId: null,
      photoUrl: "/uploads/new.jpg",
      kind: "result",
      distance: 2,
      previous: { photoUrl: "/uploads/old.jpg", taskId: 11, taskTitle: "Выложить витрину", userName: "Анна Петрова", sameTask: false },
    });
    expect(m.text).toBe("Похоже на фото от 12.11 · «Выложить витрину» · Анна Петрова");
  });

  it("роль «Принимает задачи» — видит", () => {
    expect(build(REVIEWER)).toHaveLength(1);
  });

  it("исполнитель не видит пометку на своей задаче", () => {
    expect(build(WORKER)).toEqual([]);
    // Даже админ, если это его работа.
    const adminsOwn = task({ ...current, workerId: 1 });
    expect(build(ADMIN, [adminsOwn, previous])).toEqual([]);
  });

  it("руководитель видит пометку своего человека, но не чужую задачу и не чужого человека", () => {
    const [m] = build(MANAGER);
    expect(m.previous).toMatchObject({ photoUrl: null, taskId: null, taskTitle: null, userName: null });
    expect(m.text).toBe("Похоже на фото от 12.11");
    // Задачу Анны (8) он не принимает — её пометок не видит.
    const annasRow = row({ ...flagged[0], id: 101, taskId: 11, photoUrl: "/uploads/old.jpg", matchTaskId: 10, matchPhotoUrl: "/uploads/new.jpg" });
    expect(build(MANAGER, [current, previous], [annasRow])).toEqual([]);
  });

  it("фото уже убрали из задачи — пометки нет", () => {
    expect(build(ADMIN, [task({ ...current, photoUrls: ["/uploads/retaken.jpg"] }), previous])).toEqual([]);
  });

  it("совпало с фото-примером", () => {
    const exampleRow = row({ ...flagged[0], matchKind: "example", matchTaskId: 10, matchUserId: 1, matchPhotoUrl: "/uploads/example.jpg" });
    const [m] = build(ADMIN, [current, previous], [exampleRow]);
    expect(m.kind).toBe("example");
    expect(m.text).toBe("Совпадает с фото-примером");
    expect(m.previous).toMatchObject({ photoUrl: "/uploads/example.jpg", sameTask: true, userName: null });
    const otherTask = row({ ...exampleRow, matchTaskId: 11 });
    expect(build(ADMIN, [current, previous], [otherTask])[0].text).toBe("Совпадает с фото-примером · «Выложить витрину»");
  });

  it("строка без совпадения и чужой вид не попадают; повтор строки — один раз", () => {
    const plain = row({ id: 102, taskId: 10, photoUrl: "/uploads/new.jpg" });
    const example = row({ ...flagged[0], id: 103, kind: "example" });
    expect(build(ADMIN, [current, previous], [plain, example])).toEqual([]);
    expect(build(ADMIN, [current, previous], [flagged[0], { ...flagged[0], id: 104 }])).toHaveLength(1);
  });
});

describe("подписи (shared/photo-match.ts)", () => {
  it("дата в поясе компании", () => {
    // 11.11 23:30 UTC — в Москве уже 12.11.
    expect(shortDate(Math.floor(Date.UTC(2026, 10, 11, 23, 30) / 1000), TZ)).toBe("12.11");
  });
  it("приписка к уведомлению", () => {
    expect(photoMatchNote({ kind: "result", previous: { at: NOV12 } }, TZ)).toBe("⚠️ фото похоже на присланное 12.11");
    expect(photoMatchNote({ kind: "example", previous: { at: NOV12 } }, TZ)).toBe("⚠️ фото совпадает с фото-примером");
  });
  it("ответ сервера разбирается осторожно: мусор — пустой список", () => {
    expect(parsePhotoMatches([])).toEqual([]);
    expect(parsePhotoMatches(null)).toEqual([]);
    expect(parsePhotoMatches({ matches: [{ taskId: "x" }, { taskId: 1, photoUrl: "/u.jpg", kind: "result" }] })).toEqual([]);
    const [m] = parsePhotoMatches({
      matches: [{ taskId: 1, photoUrl: "/u.jpg", kind: "result", at: NOW, distance: 1, previous: { at: NOV12, taskTitle: "Витрина", userName: null, photoUrl: null } }],
    });
    expect(m).toMatchObject({ taskId: 1, itemId: null, kind: "result", previous: { taskTitle: "Витрина", sameTask: false } });
    expect(m.text).toBe(photoMatchText({ kind: "result", previous: m.previous }));
  });
});

// ---------------------------------------------------------------------------
// Фоновая очередь: настоящие отпечатки, хранилище в памяти.

const FX = path.join(__dirname, "fixtures/photo-match");
const FILES: Record<string, string> = {
  "/uploads/showcase-a.jpg": "showcase-a.jpg",
  "/uploads/showcase-a-q60.jpg": "showcase-a-q60.jpg",
  "/uploads/showcase-a-restamp.jpg": "showcase-a-restamp.jpg",
  "/uploads/showcase-b.jpg": "showcase-b.jpg",
  "/uploads/fridge-a.jpg": "fridge-a.jpg",
  "/uploads/fridge-a-half.jpg": "fridge-a-half.jpg",
  "/uploads/fridge-b.jpg": "fridge-b.jpg",
  "/uploads/showcase.webp": "showcase-a.webp",
};

function memoryStore() {
  const rows: FingerprintRow[] = [];
  let nextId = 1;
  const drop = (pred: (r: FingerprintRow) => boolean) => {
    let n = 0;
    for (let i = rows.length - 1; i >= 0; i--) if (pred(rows[i])) { rows.splice(i, 1); n++; }
    return n;
  };
  const store: FingerprintStore = {
    insert: vi.fn(async (r) => {
      rows.push(row({ ...(r as Partial<FingerprintRow>), id: nextId++, taskId: r.taskId, photoUrl: r.photoUrl }));
    }),
    candidates: vi.fn(async (companyId, since, limit) =>
      rows.filter((r) => r.companyId === companyId && (r.kind === "example" || r.createdAt >= since)).sort((a, b) => b.id - a.id).slice(0, limit)),
    flagged: vi.fn(async (companyId, since) =>
      rows.filter((r) => r.companyId === companyId && r.createdAt >= since && r.kind === "result" && r.matchKind != null)),
    ofTask: vi.fn(async (taskId) => rows.filter((r) => r.taskId === taskId)),
    removeTask: vi.fn(async (taskId) => { drop((r) => r.taskId === taskId); }),
    removeUrls: vi.fn(async (taskId, urls) => { drop((r) => r.taskId === taskId && urls.includes(r.photoUrl)); }),
    prune: vi.fn(async (before) => drop((r) => r.kind === "result" && r.createdAt < before)),
  };
  return { rows, store };
}

describe("фоновая очередь отпечатков", () => {
  let rows: FingerprintRow[];
  let store: FingerprintStore;
  const tasks = new Map<number, Task>();
  const readPhoto = vi.fn(async (url: string) => (FILES[url] ? readFileSync(path.join(FX, FILES[url])) : null));
  const publish = vi.fn();
  let clock = NOV12;
  const savedFlag = process.env.PHOTO_MATCH_DISABLED;

  beforeEach(() => {
    delete process.env.PHOTO_MATCH_DISABLED;
    ({ rows, store } = memoryStore());
    tasks.clear();
    readPhoto.mockClear();
    publish.mockClear();
    clock = NOV12;
    configurePhotoMatch({
      store,
      readPhoto,
      fingerprint: async (buf) => {
        const img = await decodeImage(buf);
        return img ? fingerprintOf(img) : null;
      },
      getTask: async (id) => tasks.get(id),
      publish,
      now: () => clock,
    });
  });
  afterEach(async () => {
    await photoMatchIdle();
    configurePhotoMatch(null);
    if (savedFlag === undefined) delete process.env.PHOTO_MATCH_DISABLED;
    else process.env.PHOTO_MATCH_DISABLED = savedFlag;
  });

  /** Прикрепить фото к задаче и поставить отпечаток в очередь, как task-photo.ts. */
  function attach(taskId: number, photoUrl: string, workerId: number, itemId: string | null = null) {
    const prev = tasks.get(taskId) ?? task({ id: taskId, workerId, title: `Задача ${taskId}` });
    const next = itemId
      ? task({ ...prev, checklist: [...(prev.checklist ?? []), { id: itemId, title: itemId, done: true, photoUrls: [photoUrl] }] as Task["checklist"] })
      : task({ ...prev, photoUrls: [...(prev.photoUrls ?? []), photoUrl] });
    tasks.set(taskId, next);
    queueResultFingerprint({ companyId: COMPANY, taskId, itemId, userId: workerId, photoUrl });
  }

  it("повтор чужого фото через три дня — пометка со снимком совпадения", async () => {
    attach(1, "/uploads/showcase-a.jpg", 8);
    await photoMatchIdle();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: "result", taskId: 1, userId: 8, matchKind: null });
    expect(publish).not.toHaveBeenCalled();

    clock = NOW;
    attach(2, "/uploads/showcase-a-q60.jpg", 7);
    await photoMatchIdle();
    const flagged = rows.find((r) => r.taskId === 2)!;
    expect(flagged).toMatchObject({
      companyId: COMPANY,
      userId: 7,
      kind: "result",
      createdAt: NOW,
      matchKind: "result",
      matchTaskId: 1,
      matchUserId: 8,
      matchPhotoUrl: "/uploads/showcase-a.jpg",
      matchCreatedAt: NOV12,
    });
    expect(flagged.matchDistance).toBeLessThanOrEqual(6);
    expect(publish).toHaveBeenCalledWith(COMPANY, 2);

    const note = await photoMatchNoteFor(tasks.get(2)!, TZ);
    expect(note).toBe("⚠️ фото похоже на присланное 12.11");
    expect(await flaggedPhotos(COMPANY, NOW)).toHaveLength(1);
  });

  it("новый снимок той же витрины в другой день — без пометки", async () => {
    attach(1, "/uploads/showcase-a.jpg", 8);
    clock = NOW;
    attach(2, "/uploads/showcase-b.jpg", 7);
    attach(3, "/uploads/fridge-b.jpg", 7);
    await photoMatchIdle();
    expect(rows).toHaveLength(3);
    expect(rows.every((r) => r.matchKind === null)).toBe(true);
    expect(publish).not.toHaveBeenCalled();
    expect(await photoMatchNoteFor(tasks.get(2)!, TZ)).toBeNull();
  });

  it("фото-пример руководителя: отпечаток вида example и совпадение с ним", async () => {
    tasks.set(5, task({ id: 5, workerId: 7, examplePhotoUrls: ["/uploads/fridge-a.jpg"] }));
    syncExampleFingerprints(5, 1);
    await photoMatchIdle();
    expect(rows).toEqual([expect.objectContaining({ kind: "example", taskId: 5, userId: 1, photoUrl: "/uploads/fridge-a.jpg" })]);

    attach(5, "/uploads/fridge-a-half.jpg", 7);
    await photoMatchIdle();
    expect(rows.find((r) => r.kind === "result")).toMatchObject({ matchKind: "example", matchTaskId: 5, matchPhotoUrl: "/uploads/fridge-a.jpg" });
    expect(await photoMatchNoteFor(tasks.get(5)!, TZ)).toBe("⚠️ фото совпадает с фото-примером");
  });

  it("пример сменили — старый отпечаток убран, новый добавлен", async () => {
    tasks.set(5, task({ id: 5, examplePhotoUrls: ["/uploads/fridge-a.jpg"] }));
    syncExampleFingerprints(5);
    await photoMatchIdle();
    tasks.set(5, task({ id: 5, examplePhotoUrls: ["/uploads/showcase-a.jpg"] }));
    syncExampleFingerprints(5);
    await photoMatchIdle();
    expect(rows.map((r) => r.photoUrl)).toEqual(["/uploads/showcase-a.jpg"]);
    // Пример убрали совсем.
    tasks.set(5, task({ id: 5 }));
    syncExampleFingerprints(5);
    await photoMatchIdle();
    expect(rows).toEqual([]);
  });

  it("два одинаковых кадра в одной ячейке задачи — не повтор, в разных пунктах — повтор", async () => {
    attach(1, "/uploads/showcase-a.jpg", 7);
    attach(1, "/uploads/showcase-a-restamp.jpg", 7);
    await photoMatchIdle();
    expect(rows.every((r) => r.matchKind === null)).toBe(true);

    attach(2, "/uploads/fridge-a.jpg", 7, "shelf-1");
    attach(2, "/uploads/fridge-a-half.jpg", 7, "shelf-2");
    await photoMatchIdle();
    expect(rows.find((r) => r.itemId === "shelf-2")).toMatchObject({ matchKind: "result", matchTaskId: 2, matchPhotoUrl: "/uploads/fridge-a.jpg" });
  });

  it("WebP, пропавший файл и фото, убранное до отпечатка, — тихо без строки", async () => {
    attach(1, "/uploads/showcase.webp", 7);
    attach(2, "/uploads/missing.jpg", 7);
    tasks.set(3, task({ id: 3, photoUrls: [] }));
    queueResultFingerprint({ companyId: COMPANY, taskId: 3, itemId: null, userId: 7, photoUrl: "/uploads/showcase-a.jpg" });
    queueResultFingerprint({ companyId: null, taskId: 4, itemId: null, userId: 7, photoUrl: "/uploads/showcase-a.jpg" });
    await photoMatchIdle();
    expect(rows).toEqual([]);
    expect(readPhoto).toHaveBeenCalledTimes(3);
  });

  it("удаление задачи и фото подчищает отпечатки", async () => {
    attach(1, "/uploads/showcase-a.jpg", 7);
    attach(1, "/uploads/fridge-a.jpg", 7);
    attach(2, "/uploads/showcase-b.jpg", 7);
    await photoMatchIdle();
    expect(rows).toHaveLength(3);

    forgetPhotoFingerprints(1, ["/uploads/fridge-a.jpg", null, ""]);
    await photoMatchIdle();
    expect(rows.map((r) => r.photoUrl).sort()).toEqual(["/uploads/showcase-a.jpg", "/uploads/showcase-b.jpg"]);

    forgetTaskFingerprints(1);
    await photoMatchIdle();
    expect(rows.map((r) => r.taskId)).toEqual([2]);
    expect(store.removeTask).toHaveBeenCalledWith(1);
  });

  it("«ждёт проверки» дожидается отпечатка своей задачи", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    readPhoto.mockImplementationOnce(async (url: string) => {
      await gate;
      return readFileSync(path.join(FX, FILES[url]));
    });
    attach(1, "/uploads/showcase-a.jpg", 7);
    let done = false;
    const waiting = whenFingerprinted(1).then(() => { done = true; });
    await new Promise((r) => setTimeout(r, 20));
    expect(done).toBe(false);
    release();
    await waiting;
    expect(rows).toHaveLength(1);
    // Ждёт не дольше таймаута.
    const slow = new Promise<void>((resolve) => { release = resolve; });
    readPhoto.mockImplementationOnce(async () => { await slow; return null; });
    attach(2, "/uploads/showcase-b.jpg", 7);
    const started = Date.now();
    await whenFingerprinted(2, 30);
    expect(Date.now() - started).toBeLessThan(1000);
    release();
  });

  it("нет таблицы — фото не раскодируются, пока пауза", async () => {
    (store.insert as ReturnType<typeof vi.fn>).mockRejectedValueOnce(Object.assign(new Error("Table doesn't exist"), { code: "ER_NO_SUCH_TABLE" }));
    attach(1, "/uploads/showcase-a.jpg", 7);
    await photoMatchIdle();
    expect(readPhoto).toHaveBeenCalledTimes(1);
    attach(2, "/uploads/showcase-b.jpg", 7);
    await photoMatchIdle();
    expect(readPhoto).toHaveBeenCalledTimes(1);
    expect(rows).toEqual([]);
  });

  it("PHOTO_MATCH_DISABLED=1 — ничего не считается и не показывается", async () => {
    process.env.PHOTO_MATCH_DISABLED = "1";
    attach(1, "/uploads/showcase-a.jpg", 7);
    syncExampleFingerprints(1);
    await photoMatchIdle();
    expect(readPhoto).not.toHaveBeenCalled();
    expect(await flaggedPhotos(COMPANY)).toEqual([]);
    expect(await photoMatchNoteFor(tasks.get(1)!, TZ)).toBeNull();
  });

  it("раз в сутки старые фото-результаты удаляются, фото-примеры — нет", async () => {
    tasks.set(5, task({ id: 5, examplePhotoUrls: ["/uploads/fridge-a.jpg"] }));
    syncExampleFingerprints(5);
    attach(1, "/uploads/showcase-a.jpg", 7);
    await photoMatchIdle();
    expect(await prunePhotoFingerprints(NOV12 + WINDOW_SEC + 1)).toBe(1);
    expect(rows.map((r) => r.kind)).toEqual(["example"]);
  });
});

describe("noteFromRows: приписка по строкам задачи", () => {
  const t = task({ id: 1, photoUrls: ["/uploads/a.jpg", "/uploads/b.jpg"] });
  it("пример важнее, иначе ближайшее; убранное фото не в счёт", () => {
    const near = row({ id: 1, taskId: 1, photoUrl: "/uploads/a.jpg", matchKind: "result", matchDistance: 1, matchCreatedAt: NOV12 });
    const far = row({ id: 2, taskId: 1, photoUrl: "/uploads/b.jpg", matchKind: "result", matchDistance: 5, matchCreatedAt: NOV12 - 86400 });
    expect(noteFromRows([far, near], t, TZ)).toBe("⚠️ фото похоже на присланное 12.11");
    const example = row({ id: 3, taskId: 1, photoUrl: "/uploads/b.jpg", matchKind: "example", matchDistance: 6 });
    expect(noteFromRows([near, example], t, TZ)).toBe("⚠️ фото совпадает с фото-примером");
    const gone = row({ id: 4, taskId: 1, photoUrl: "/uploads/gone.jpg", matchKind: "result", matchDistance: 0 });
    expect(noteFromRows([gone], t, TZ)).toBeNull();
  });
});
