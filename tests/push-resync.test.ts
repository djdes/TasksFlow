/**
 * Сессии не стало (например, руководитель сменил PIN — сервер тогда удаляет и
 * подписки push): при следующем входе устройство отправляет подписку заново,
 * не дожидаясь обычных 6 часов.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { fetchSession } from "../client/src/contexts/AuthContext";
import { syncPushSubscription } from "../client/src/lib/push";

const store = new Map<string, string>();
const localStorageStub = {
  getItem: (key: string) => store.get(key) ?? null,
  setItem: (key: string, value: string) => void store.set(key, value),
  removeItem: (key: string) => void store.delete(key),
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

let me: unknown;
let meStatus: number;
const posted: any[] = [];
const fetchStub = vi.fn(async (url: string, init?: RequestInit) => {
  if (url === "/api/auth/me") return json(me, meStatus);
  if (url === "/api/push/config") return json({ web: { enabled: true, publicKey: "AAAA" }, apns: { enabled: true } });
  if (url === "/api/push/subscriptions") {
    posted.push(JSON.parse(String(init?.body)));
    return json({ ok: true });
  }
  return json({}, 404);
});

beforeEach(() => {
  store.clear();
  posted.length = 0;
  me = { id: 7, isAdmin: false };
  meStatus = 200;
  vi.stubGlobal("localStorage", localStorageStub);
  vi.stubGlobal("fetch", fetchStub);
});

afterEach(() => vi.unstubAllGlobals());

const signal = () => new AbortController().signal;

describe("вход пропал — подписка отправляется заново", () => {
  it.each([
    ["ответ без пользователя", null, 200],
    ["401", { message: "Требуется вход" }, 401],
  ] as const)("%s сбрасывает отметку о недавней отправке", async (_label, body, status) => {
    store.set("tf_push_synced", JSON.stringify({ userId: 7, at: Date.now() }));
    me = body;
    meStatus = status;
    expect(await fetchSession(signal())).toBeNull();
    expect(store.has("tf_push_synced")).toBe(false);
  });

  it("обычный ответ и сбой сервера отметку не трогают", async () => {
    store.set("tf_push_synced", "x");
    expect(await fetchSession(signal())).toEqual({ id: 7, isAdmin: false });
    meStatus = 502;
    await expect(fetchSession(signal())).rejects.toThrow();
    expect(store.get("tf_push_synced")).toBe("x");
  });
});

describe("iOS-приложение: токен APNs после нового входа", () => {
  let permission: string;
  const call = vi.fn(async (type: string) =>
    type === "push.status"
      ? { permission, token: "apns-1", environment: "production" }
      : { token: "apns-2", environment: "production" },
  );

  beforeEach(() => {
    permission = "granted";
    call.mockClear();
    vi.stubGlobal("window", { TasksFlowNative: { platform: "ios", version: "1", call } });
    store.set("tf_push_native_token", "apns-1");
  });

  it("регистрирует и отправляет токен, повторно — только после нового входа", async () => {
    await syncPushSubscription(7);
    expect(posted).toEqual([{ kind: "apns", token: "apns-2", environment: "production" }]);
    expect(store.get("tf_push_native_token")).toBe("apns-2");

    await syncPushSubscription(7);
    expect(posted).toHaveLength(1);

    me = null;
    await fetchSession(signal());
    await syncPushSubscription(7);
    expect(posted).toHaveLength(2);
  });

  it("уведомления на этом iPhone не включали — ничего не делаем", async () => {
    store.delete("tf_push_native_token");
    await syncPushSubscription(7);
    expect(call).not.toHaveBeenCalled();
    expect(posted).toEqual([]);
  });

  it.each(["default", "denied"])("разрешения нет (%s) — системный вопрос не задаём", async (value) => {
    permission = value;
    await syncPushSubscription(7);
    expect(call).not.toHaveBeenCalledWith("push.register");
    expect(posted).toEqual([]);
  });
});

describe("браузер: подписка после нового входа", () => {
  it("без ожидания 6 часов", async () => {
    const subscription = { options: {}, toJSON: () => ({ endpoint: "https://push.example/1" }) };
    const registration = { pushManager: { getSubscription: async () => subscription } };
    vi.stubGlobal("window", { PushManager: {}, Notification: {} });
    vi.stubGlobal("Notification", { permission: "granted" });
    vi.stubGlobal("navigator", {
      userAgent: "Mozilla/5.0 (Linux; Android 14) Chrome/130.0 Mobile Safari/537.36",
      maxTouchPoints: 5,
      serviceWorker: { getRegistration: async () => registration, ready: Promise.resolve() },
    });

    await syncPushSubscription(7);
    await syncPushSubscription(7);
    expect(posted).toHaveLength(1);

    me = null;
    await fetchSession(signal());
    await syncPushSubscription(7);
    expect(posted).toHaveLength(2);
    expect(posted[1]).toEqual({ kind: "web", subscription: { endpoint: "https://push.example/1" } });
  });
});
