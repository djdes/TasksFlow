/**
 * Клиентская часть защиты от копирования (server/security/clone-guard.ts):
 * с запросами к API уходит число нажатий и движений с прошлого запроса (что
 * именно нажимали — не собираем) и признак автоматизированного браузера.
 * Когда сервер просит подтвердить, что это вы, открывается окно HumanCheck.
 */
export const HUMAN_CHECK_EVENT = "tf:human-check";

export type HumanCheckInfo = { channel?: "email" | "telegram"; hint?: string };

const EVENTS = ["pointermove", "pointerdown", "touchstart", "touchmove", "keydown", "wheel"] as const;

let count = 0;
/** Просьба, пришедшая раньше, чем окно появилось на экране. */
let pending: HumanCheckInfo | null = null;

export function takePendingHumanCheck(): HumanCheckInfo | null {
  const info = pending;
  pending = null;
  return info;
}

/** Ответ сервера «подтвердите, что это вы». */
export async function isHumanCheck(res: Response): Promise<boolean> {
  if (res.status !== 403) return false;
  const body = await res.clone().json().catch(() => null);
  return body?.code === "human_check_required";
}

async function announce(res: Response): Promise<void> {
  const body = await res.clone().json().catch(() => null);
  if (body?.code !== "human_check_required") return;
  pending = { channel: body.channel, hint: body.hint };
  window.dispatchEvent(new CustomEvent(HUMAN_CHECK_EVENT, { detail: pending }));
}

function isOwnApi(input: RequestInfo | URL): boolean {
  try {
    const url = new URL(input instanceof Request ? input.url : String(input), window.location.origin);
    return url.origin === window.location.origin && url.pathname.toLowerCase().startsWith("/api/");
  } catch {
    return false;
  }
}

/** Ставится один раз в кабинете (main.tsx), не в демо. */
export function installHumanCheck(): void {
  for (const type of EVENTS) {
    window.addEventListener(type, (event) => {
      if (event.isTrusted) count += 1;
    }, { capture: true, passive: true });
  }
  const original = window.fetch.bind(window);
  window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    if (!isOwnApi(input)) return original(input, init);
    const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
    headers.set("X-UI-Signals", `w=${navigator.webdriver ? 1 : 0};h=${count}`);
    count = 0;
    const res = await original(input, { ...init, headers });
    if (res.status === 403) void announce(res);
    return res;
  };
}
