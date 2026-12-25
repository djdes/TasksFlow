import { useCallback, useEffect, useState } from "react";
import type { PushConfig } from "@shared/push";
import { detectPlatform, nativeBridge } from "./pwa";

/**
 * Push на этом устройстве.
 *   браузер / PWA / Android-приложение — Web Push через service worker;
 *   iOS-приложение — APNs через мост WebViewController (push.register);
 *   Safari на iPhone без установки — только после «На экран Домой».
 */
export type PushSupport = "web" | "native-ios" | "ios-needs-install" | "ios-update" | "unsupported";
export type PushStatus = "loading" | "unsupported" | "needs-install" | "ios-update" | "server-off" | "denied" | "off" | "on";

/** Что умеет это устройство — для выбора подсказки и строки «для поддержки». */
export type DeviceInfo = {
  ios: boolean;
  /** «18.1» из User-Agent; null — не iPhone или не распознали. */
  iosVersion: string | null;
  /** Открыто с иконки на экране «Домой» (без адресной строки). */
  standalone: boolean;
  /** Есть Notification, PushManager и service worker. */
  webPush: boolean;
  /** Не Safari на iPhone: Chrome, Firefox, Яндекс… */
  otherIosBrowser: boolean;
};

export function readDeviceInfo(): DeviceInfo {
  const ua = navigator.userAgent;
  const ios = detectPlatform(ua, navigator.maxTouchPoints || 0) === "ios";
  const m = /OS (\d+)[_.](\d+)/.exec(ua);
  return {
    ios,
    iosVersion: ios && m ? `${m[1]}.${m[2]}` : null,
    standalone:
      (typeof window.matchMedia === "function" && window.matchMedia("(display-mode: standalone)").matches) ||
      (navigator as Navigator & { standalone?: boolean }).standalone === true,
    webPush: "serviceWorker" in navigator && "PushManager" in window && "Notification" in window,
    otherIosBrowser: ios && /CriOS|FxiOS|EdgiOS|YaBrowser|OPiOS/.test(ua),
  };
}

/**
 * Чистая классификация (тесты — tests/push-support.test.ts):
 *   есть Web Push → web;
 *   iPhone с иконки, но Web Push нет → старая iOS (нужна 16.4+) — раньше тут
 *   ошибочно говорили «добавьте на экран Домой», хотя человек уже открыл с иконки;
 *   iPhone во вкладке браузера → ios-needs-install.
 */
export function classifyPushSupport(d: Pick<DeviceInfo, "ios" | "standalone" | "webPush">): Exclude<PushSupport, "native-ios"> {
  if (d.webPush) return "web";
  if (d.ios) return d.standalone ? "ios-update" : "ios-needs-install";
  return "unsupported";
}

type JsonInit = { method: "POST" | "DELETE"; body?: unknown };

async function json<T>(url: string, init?: JsonInit): Promise<T> {
  const res = await fetch(url, {
    method: init?.method ?? "GET",
    credentials: "include",
    headers: init?.body !== undefined ? { "Content-Type": "application/json" } : undefined,
    body: init?.body !== undefined ? JSON.stringify(init.body) : undefined,
  });
  const data = (await res.json().catch(() => ({}))) as T & { message?: string };
  if (!res.ok) throw new Error(data?.message || "Сервер не ответил");
  return data;
}

export function pushSupport(): PushSupport {
  if (typeof window === "undefined") return "unsupported";
  if (nativeBridge()) return "native-ios";
  // Safari на iPhone даёт Web Push только установленному на экран «Домой» сайту (iOS 16.4+).
  return classifyPushSupport(readDeviceInfo());
}

function base64UrlToBytes(value: string): Uint8Array {
  const padded = (value + "=".repeat((4 - (value.length % 4)) % 4)).replace(/-/g, "+").replace(/_/g, "/");
  return Uint8Array.from(atob(padded), (c) => c.charCodeAt(0));
}

async function swRegistration(): Promise<ServiceWorkerRegistration | null> {
  if (!("serviceWorker" in navigator)) return null;
  const existing = await navigator.serviceWorker.getRegistration();
  if (existing) return existing;
  // На dev-сервере SW не регистрируется автоматически — регистрируем по запросу.
  return navigator.serviceWorker.register("/sw.js").catch(() => null);
}

type NativePushStatus = { permission: "granted" | "denied" | "default"; token: string; environment: string };

async function readStatus(config: PushConfig): Promise<PushStatus> {
  const support = pushSupport();
  if (support === "unsupported") return "unsupported";
  if (support === "ios-needs-install") return "needs-install";
  if (support === "ios-update") return "ios-update";
  if (support === "native-ios") {
    if (!config.apns.enabled) return "server-off";
    const status = (await nativeBridge()!.call("push.status")) as NativePushStatus;
    if (status.permission === "denied") return "denied";
    return status.permission === "granted" && status.token && localStorage.getItem(NATIVE_FLAG) === status.token ? "on" : "off";
  }
  if (!config.web.enabled || !config.web.publicKey) return "server-off";
  if (Notification.permission === "denied") return "denied";
  const reg = await swRegistration();
  const sub = await reg?.pushManager.getSubscription();
  return sub && Notification.permission === "granted" ? "on" : "off";
}

// Токен iOS, который этот вход уже отдал серверу.
const NATIVE_FLAG = "tf_push_native_token";

async function registerNativeToken(): Promise<void> {
  const result = (await nativeBridge()!.call("push.register")) as { token: string; environment: string };
  await json("/api/push/subscriptions", { method: "POST", body: { kind: "apns", token: result.token, environment: result.environment } });
  localStorage.setItem(NATIVE_FLAG, result.token);
}

export async function enablePush(): Promise<void> {
  const config = await json<PushConfig>("/api/push/config");
  const support = pushSupport();
  if (support === "native-ios") {
    if (!config.apns.enabled) throw new Error("Уведомления для iPhone на сервере пока не включены");
    await registerNativeToken();
    return;
  }
  if (support !== "web") throw new Error("Этот браузер не умеет получать уведомления");
  if (!config.web.publicKey) throw new Error("Уведомления на сервере пока не включены");
  const permission = await Notification.requestPermission();
  if (permission !== "granted") throw new Error("Уведомления запрещены в настройках браузера");
  const reg = await swRegistration();
  if (!reg) throw new Error("Не удалось подготовить уведомления — обновите страницу");
  await navigator.serviceWorker.ready;
  const key = base64UrlToBytes(config.web.publicKey);
  let sub = await reg.pushManager.getSubscription();
  // Подписка под старый ключ сервера (сменили VAPID) — пересоздаём.
  const current = sub?.options?.applicationServerKey;
  if (sub && current && new Uint8Array(current).join() !== key.join()) {
    await sub.unsubscribe().catch(() => {});
    sub = null;
  }
  if (!sub) {
    sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key as BufferSource });
  }
  await json("/api/push/subscriptions", { method: "POST", body: { kind: "web", subscription: sub.toJSON() } });
}

const SYNC_KEY = "tf_push_synced";
const SYNC_EVERY_MS = 6 * 3600 * 1000;

function syncedRecently(userId: number): boolean {
  try {
    const last = JSON.parse(localStorage.getItem(SYNC_KEY) || "null") as { userId: number; at: number } | null;
    return !!last && last.userId === userId && Date.now() - last.at < SYNC_EVERY_MS;
  } catch {
    return false; // битое значение — синхронизируем
  }
}

function markSynced(userId: number): void {
  try {
    localStorage.setItem(SYNC_KEY, JSON.stringify({ userId, at: Date.now() }));
  } catch {
    /* приватный режим — синхронизируем при следующем входе */
  }
}

/** Сессии не стало (или устройство отключают): в следующий раз отправим подписку заново, не дожидаясь срока. */
export function forgetPushSync(): void {
  try {
    localStorage.removeItem(SYNC_KEY);
  } catch {
    /* нет хранилища — не страшно */
  }
}

/**
 * Тихо напомнить серверу подписку этого устройства — при каждом входе в
 * кабинет, не чаще раза в 6 часов. Уведомления в телефоне разрешены, а
 * сервер подписку потерял (устройство на время отписалось, общий планшет
 * перешёл к другому, ошибки доставки) — человек считает, что «всё
 * включено», а ничего не приходит. Разрешение уже дано — нового вопроса
 * браузер не задаёт; не дано — ничего не делаем. В iOS-приложении — так же
 * с токеном APNs, если уведомления на этом iPhone включали.
 */
export async function syncPushSubscription(userId: number): Promise<void> {
  const support = pushSupport();
  if (support === "native-ios") {
    if (!localStorage.getItem(NATIVE_FLAG) || syncedRecently(userId)) return;
    const config = await json<PushConfig>("/api/push/config");
    if (!config.apns.enabled) return;
    // Без выданного разрешения push.register показал бы системный вопрос.
    const status = (await nativeBridge()!.call("push.status")) as NativePushStatus;
    if (status.permission !== "granted") return;
    await registerNativeToken();
    markSynced(userId);
    return;
  }
  if (support !== "web" || typeof Notification === "undefined" || Notification.permission !== "granted") return;
  if (syncedRecently(userId)) return;
  const config = await json<PushConfig>("/api/push/config");
  if (!config.web.enabled || !config.web.publicKey) return;
  const reg = await swRegistration();
  if (!reg) return;
  await navigator.serviceWorker.ready;
  const key = base64UrlToBytes(config.web.publicKey);
  let sub = await reg.pushManager.getSubscription();
  const current = sub?.options?.applicationServerKey;
  if (sub && current && new Uint8Array(current).join() !== key.join()) {
    await sub.unsubscribe().catch(() => {});
    sub = null;
  }
  if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key as BufferSource });
  await json("/api/push/subscriptions", { method: "POST", body: { kind: "web", subscription: sub.toJSON() } });
  markSynced(userId);
}

/** Выключить на этом устройстве. Сервер забывает подписку, браузер — тоже. */
export async function disablePush(): Promise<void> {
  const support = pushSupport();
  if (support === "native-ios") {
    const token = localStorage.getItem(NATIVE_FLAG);
    localStorage.removeItem(NATIVE_FLAG);
    if (token) await json("/api/push/subscriptions", { method: "DELETE", body: { token } });
    return;
  }
  forgetPushSync();
  const reg = await swRegistration();
  const sub = await reg?.pushManager.getSubscription();
  if (!sub) return;
  await json("/api/push/subscriptions", { method: "DELETE", body: { endpoint: sub.endpoint } }).catch(() => {});
  await sub.unsubscribe().catch(() => {});
}

/**
 * Перед выходом из аккаунта: на общем планшете следующий человек не должен
 * получать уведомления предыдущего. Не дольше 2 секунд — выход важнее.
 */
export async function forgetThisDevice(): Promise<void> {
  const support = pushSupport();
  if (support === "unsupported" || support === "ios-needs-install" || support === "ios-update") return;
  await Promise.race([disablePush().catch(() => {}), new Promise((r) => setTimeout(r, 2000))]);
}

export async function sendTestPush(): Promise<{ sent: number }> {
  return json<{ sent: number }>("/api/push/test", { method: "POST", body: {} });
}

export function usePushState() {
  const [status, setStatus] = useState<PushStatus>("loading");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      const config = await json<PushConfig>("/api/push/config");
      setStatus(await readStatus(config));
    } catch {
      setStatus("unsupported");
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const run = useCallback(
    async (action: () => Promise<unknown>) => {
      setBusy(true);
      setError(null);
      try {
        await action();
      } catch (err) {
        setError(err instanceof Error ? err.message : "Не получилось");
      } finally {
        await refresh();
        setBusy(false);
      }
    },
    [refresh],
  );

  return {
    status,
    busy,
    error,
    enable: () => run(enablePush),
    disable: () => run(disablePush),
  };
}
