/**
 * Защита от повторных фото в уведомлении «ждёт проверки»: приписка
 * «⚠️ фото похоже на присланное 12.11» в push (server/push/events.ts) и
 * отдельное сообщение бота в Telegram (server/photo-match/alert.ts).
 * Исполнитель приписку не получает.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Task, User } from "../shared/schema";
import type { FingerprintRow } from "../server/photo-match/store";

const h = vi.hoisted(() => ({
  users: [] as unknown[],
  soonOrMorning: vi.fn(async (..._args: unknown[]) => "soon"),
  quiet: { value: false },
  sendMessage: vi.fn(async (_params: Record<string, unknown>) => ({})),
}));

vi.mock("../server/storage", () => ({
  storage: {
    getAllUsers: async () => h.users,
    getCompanyById: async () => ({ id: 42, timezone: "Europe/Moscow" }),
    listCompanyRoles: async () => [],
    getCompanyRole: async () => undefined,
  },
}));
vi.mock("../server/db", () => ({ db: {} }));
vi.mock("../server/push/quiet", () => ({
  soonOrMorning: h.soonOrMorning,
  nowOrMorning: vi.fn(),
  isQuietFor: async () => h.quiet.value,
}));
vi.mock("../server/telegram", () => ({ getTelegramRuntime: () => ({ client: { sendMessage: h.sendMessage } }) }));

const { onTaskSubmitted } = await import("../server/push/events");
const { awaitingReviewMessage, clipItem, listBody } = await import("../server/push");
const { configurePhotoMatch, photoMatchIdle } = await import("../server/photo-match");
const { alertReviewersInTelegram, telegramAlertHtml } = await import("../server/photo-match/alert");

const NOV12 = Math.floor(Date.UTC(2026, 10, 12, 7, 0) / 1000);
const NOTE = "⚠️ фото похоже на присланное 12.11";

const person = (id: number, extra: Partial<User> = {}) =>
  ({ id, name: `Человек ${id}`, phone: `+7999000000${id}`, isAdmin: false, companyId: 42, managedWorkerIds: null, notifyPrefs: null, tgChatId: null, tgStartedAt: null, ...extra }) as User;

const ADMIN = person(1, { name: "Ирина", isAdmin: true, tgChatId: 111 as never, tgStartedAt: 1 as never });
const ADMIN_NO_TG = person(2, { name: "Олег", isAdmin: true });
const WORKER = person(7, { name: "Илья Кузнецов", tgChatId: 777 as never, tgStartedAt: 1 as never });

const TASK = {
  id: 100,
  title: "Протереть витрину",
  workerId: 7,
  companyId: 42,
  photoUrl: "/uploads/new.jpg",
  photoUrls: ["/uploads/new.jpg"],
  checklist: null,
  verifierWorkerId: null,
  verificationStatus: "submitted",
} as unknown as Task;

const flaggedRow: FingerprintRow = {
  id: 1,
  companyId: 42,
  taskId: 100,
  itemId: null,
  userId: 7,
  photoUrl: "/uploads/new.jpg",
  kind: "result",
  hash: "0".repeat(64),
  createdAt: NOV12 + 86400 * 3,
  matchKind: "result",
  matchTaskId: 101,
  matchUserId: 8,
  matchPhotoUrl: "/uploads/old.jpg",
  matchCreatedAt: NOV12,
  matchDistance: 1,
};

let taskRows: FingerprintRow[] = [];
const savedFlag = process.env.PHOTO_MATCH_DISABLED;

beforeEach(() => {
  delete process.env.PHOTO_MATCH_DISABLED;
  h.users = [ADMIN, ADMIN_NO_TG, WORKER];
  h.soonOrMorning.mockClear();
  h.sendMessage.mockReset();
  h.sendMessage.mockResolvedValue({});
  h.quiet.value = false;
  taskRows = [flaggedRow];
  configurePhotoMatch({
    store: {
      insert: vi.fn(),
      candidates: vi.fn(async () => []),
      flagged: vi.fn(async () => []),
      ofTask: vi.fn(async (taskId: number) => taskRows.filter((r) => r.taskId === taskId)),
      removeTask: vi.fn(),
      removeUrls: vi.fn(),
      prune: vi.fn(async () => 0),
    },
    readPhoto: vi.fn(async () => null),
    fingerprint: vi.fn(async () => null),
    getTask: vi.fn(async () => TASK),
    publish: vi.fn(),
    now: () => NOV12,
  });
});

afterEach(async () => {
  await photoMatchIdle();
  configurePhotoMatch(null);
  if (savedFlag === undefined) delete process.env.PHOTO_MATCH_DISABLED;
  else process.env.PHOTO_MATCH_DISABLED = savedFlag;
});

const itemsByUser = () => new Map(h.soonOrMorning.mock.calls.map((c) => [c[2] as number, c[3] as string]));

describe("«ждёт проверки» с похожим фото", () => {
  it("проверяющим — приписка в push и сообщение бота; исполнителю — ничего", async () => {
    await onTaskSubmitted(TASK, WORKER.id);
    const items = itemsByUser();
    expect(items.get(1)).toBe(`Протереть витрину — Илья Кузнецов · ${NOTE}`);
    expect(items.get(2)).toBe(`Протереть витрину — Илья Кузнецов · ${NOTE}`);
    expect(items.has(7)).toBe(false);
    expect(h.soonOrMorning.mock.calls[0][0]).toBe("review");

    // Бот пишет только тому, у кого привязан Telegram, и не исполнителю.
    expect(h.sendMessage).toHaveBeenCalledTimes(1);
    expect(h.sendMessage).toHaveBeenCalledWith({
      chat_id: 111,
      parse_mode: "HTML",
      text: `🕓 <b>Ждёт проверки</b>\nПротереть витрину — Илья Кузнецов\n${NOTE}`,
      disable_notification: false,
      reply_markup: { inline_keyboard: [[{ text: "Открыть проверку", url: expect.stringMatching(/\/admin\/verification$/) }]] },
    });
  });

  it("ночью бот пишет без звука", async () => {
    h.quiet.value = true;
    await onTaskSubmitted(TASK, WORKER.id);
    expect(h.sendMessage.mock.calls[0][0]).toMatchObject({ disable_notification: true });
  });

  it("совпадение с фото-примером", async () => {
    taskRows = [{ ...flaggedRow, matchKind: "example", matchTaskId: 100 }];
    await onTaskSubmitted(TASK, WORKER.id);
    expect(itemsByUser().get(1)).toBe("Протереть витрину — Илья Кузнецов · ⚠️ фото совпадает с фото-примером");
  });

  it("фото как фото — обычное уведомление, бот молчит", async () => {
    taskRows = [{ ...flaggedRow, matchKind: null }];
    await onTaskSubmitted(TASK, WORKER.id);
    expect(itemsByUser().get(1)).toBe("Протереть витрину — Илья Кузнецов");
    expect(h.sendMessage).not.toHaveBeenCalled();
  });

  it("админ сдаёт свою задачу — другой админ видит приписку, сам он — нет", async () => {
    const own = { ...TASK, workerId: 1 } as Task;
    await onTaskSubmitted(own, null);
    const items = itemsByUser();
    expect(items.get(1)).toBe("Протереть витрину — Ирина");
    expect(items.get(2)).toBe(`Протереть витрину — Ирина · ${NOTE}`);
    expect(h.sendMessage).not.toHaveBeenCalled();
  });

  it("бот заблокирован — push всё равно ушёл, ошибки нет", async () => {
    h.sendMessage.mockRejectedValue(new Error("Forbidden: bot was blocked by the user"));
    await expect(onTaskSubmitted(TASK, WORKER.id)).resolves.toBeUndefined();
    expect(itemsByUser().get(1)).toContain(NOTE);
  });
});

describe("приписка не теряется при обрезке", () => {
  const long = `${"Очень длинное название задачи про витрину и холодильник ".repeat(3)}— Илья Кузнецов · ${NOTE}`;
  it("clipItem режет название, а не предупреждение", () => {
    const clipped = clipItem(long, 60);
    expect(clipped.length).toBeLessThanOrEqual(60);
    expect(clipped.endsWith(NOTE)).toBe(true);
    expect(clipItem("Коротко · без приписки", 60)).toBe("Коротко · без приписки");
  });
  it("push: одна задача и список", () => {
    expect(awaitingReviewMessage([long]).body.endsWith(NOTE)).toBe(true);
    expect(listBody([long, "Пол — Анна"]).includes(NOTE)).toBe(true);
  });
});

describe("alertReviewersInTelegram", () => {
  it("HTML экранируется, непривязанные пропускаются, ошибка одному не мешает другим", async () => {
    expect(telegramAlertHtml("<b>Витрина</b> & пол", NOTE)).toBe(`🕓 <b>Ждёт проверки</b>\n&lt;b&gt;Витрина&lt;/b&gt; &amp; пол\n${NOTE}`);
    const send = vi.fn().mockRejectedValueOnce(new Error("blocked")).mockResolvedValue({});
    const sent = await alertReviewersInTelegram(
      [
        { id: 1, tgChatId: 10 as never, tgStartedAt: 1 as never },
        { id: 2, tgChatId: null, tgStartedAt: null },
        { id: 3, tgChatId: 30 as never, tgStartedAt: 1 as never },
      ],
      "Витрина",
      NOTE,
      { send, quiet: false, url: "https://example.test/admin/verification" },
    );
    expect(sent).toBe(1);
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls.map((c) => c[0])).toEqual([10, 30]);
  });
});
