/**
 * Защита сервиса от копирования: когда в сессии обычного пользователя
 * кабинета видны признаки программы обхода (clone-score.ts), просим
 * подтвердить личность кодом из письма (или Telegram). Одно поведение
 * (много разделов, быстро, мало нажатий) не блокирует — только сообщаем
 * владельцу. Касается только cookie-сессий: API-ключи, вебхуки, бот, root и
 * «войти как» не затрагиваются.
 *
 * ANTI_CLONE_MODE = off | observe (только журнал) | enforce; по умолчанию
 * enforce в production и off в остальных случаях.
 * ANTI_CLONE_ALLOW_USER_IDS — аккаунты, которых проверка не касается.
 *
 * Состояние — в памяти процесса (PM2 — один процесс). Любая своя ошибка —
 * запрос проходит дальше, и без канала доставки кода человека не запираем.
 */
import { createHash, randomInt, timingSafeEqual } from "node:crypto";
import type { Express, NextFunction, Request, Response } from "express";
import rateLimit from "express-rate-limit";

import type { User } from "@shared/schema";
import { extractBearerKey } from "../api-key-crypto";
import { logger } from "../logger";
import { sendNoticeMail } from "../mailer";
import { sendOwnerAlert } from "../owner-alert";
import { storage } from "../storage";
import { getTelegramRuntime } from "../telegram";
import { maskEmail } from "./mask";
import { isAutomationUa, isBrowserRequest, parseSignals, scoreHits, sectionOf, THRESHOLD, WINDOW_MS, type Hit } from "./clone-score";

type Mode = "off" | "observe" | "enforce";
type Delivery = { channel: "email" | "telegram"; hint: string };

const HOUR = 60 * 60_000;
const CHALLENGE_TTL = HOUR;
const CLEARED_TTL = 12 * HOUR;
/** Root, некуда слать код или режим observe — не перепроверяем чаще. */
const SKIP_TTL = 5 * 60_000;
const THROTTLE_MS = 1500;
const CODE_TTL = 10 * 60_000;
const RESEND_MS = 60_000;
const SENDS_PER_HOUR = 5;
const MAX_ATTEMPTS = 5;
const MAX_ACCOUNTS = 20_000;
const MAX_HITS = 600;

type Account = {
  hits: Hit[];
  challenge: (Delivery & { until: number }) | null;
  code: { hash: Buffer; expiresAt: number; attempts: number } | null;
  sends: number[];
  clearedUntil: number;
  skipUntil: number;
  throttledAt: number;
  alertedAt: number;
  softAlertedAt: number;
};

const accounts = new Map<number, Account>();

/** Для тестов. */
export function resetCloneGuard(): void {
  accounts.clear();
}

/** Признаки программы: только с ними просим код. Одно поведение — только сообщаем. */
const HARD_REASONS = new Set(["trap", "automation_ua", "webdriver", "script_crawl"]);

export function antiCloneMode(): Mode {
  const mode = process.env.ANTI_CLONE_MODE?.trim().toLowerCase();
  if (mode === "off" || mode === "observe" || mode === "enforce") return mode;
  return process.env.NODE_ENV === "production" ? "enforce" : "off";
}

function allowListed(userId: number): boolean {
  return (process.env.ANTI_CLONE_ALLOW_USER_IDS ?? "").split(",").some((id) => Number(id.trim()) === userId);
}

/** Свежий доступ — в конец карты: при переполнении вылетают давно молчавшие. */
function accountOf(userId: number): Account {
  let account = accounts.get(userId);
  if (account) accounts.delete(userId);
  else account = { hits: [], challenge: null, code: null, sends: [], clearedUntil: 0, skipUntil: 0, throttledAt: 0, alertedAt: 0, softAlertedAt: 0 };
  accounts.set(userId, account);
  if (accounts.size > MAX_ACCOUNTS) accounts.delete(accounts.keys().next().value!);
  return account;
}

/** Вошедший в кабинет по cookie: не ключ API и не «войти как». */
function sessionUserId(req: Request): number | null {
  const session = req.session as { userId?: number; impersonatorId?: number } | undefined;
  if (!session?.userId || session.impersonatorId || extractBearerKey(req)) return null;
  return session.userId;
}

/** Вход, выход и «кто я», свои адреса проверки и фоновые потоки — всегда проходят. */
function isExempt(method: string, path: string): boolean {
  return (
    path.startsWith("/api/security/") ||
    path.startsWith("/api/auth/") ||
    path === "/api/events" ||
    path === "/api/health" ||
    path === "/api/client-errors" ||
    // Отвязка push при выходе.
    (method === "DELETE" && path === "/api/push/subscriptions")
  );
}

function record(account: Account, req: Request, now: number, extra: Partial<Hit> = {}): void {
  const signals = parseSignals(req.headers["x-ui-signals"]);
  account.hits.push({
    at: now,
    section: sectionOf(req.path),
    bot: isAutomationUa(req.headers["user-agent"]),
    webdriver: signals?.webdriver ?? false,
    human: signals ? signals.human : null,
    trap: false,
    browser: isBrowserRequest(req.headers),
    ...extra,
  });
  account.hits = account.hits.filter((h) => h.at > now - WINDOW_MS).slice(-MAX_HITS);
}

function logInfo(req: Request, userId: number, reasons: string[]) {
  return { userId, reasons, path: req.path, ip: req.ip, ua: String(req.headers["user-agent"] ?? "").slice(0, 200) };
}

/** Владельцу сервиса — не чаще раза в сутки по аккаунту, без персональных данных. */
function alertOwner(userId: number, account: Account, text: string): void {
  const now = Date.now();
  if (now - account.alertedAt < 24 * HOUR) return;
  account.alertedAt = now;
  void sendOwnerAlert(`TasksFlow, защита от копирования: ${text} (аккаунт #${userId})`);
}

/**
 * Обход без признаков автоматизации: пишем в журнал и сообщаем владельцу
 * сервиса. О его собственном обходе не сообщаем; не узнали, кто это, — сообщаем.
 */
async function reportSoftCrawl(userId: number, reasons: string[], info: ReturnType<typeof logInfo>): Promise<void> {
  logger.warn(info, "[anti-clone] обход без признаков автоматизации, не блокируем");
  try {
    if ((await storage.getUserById(userId))?.isRoot) return;
  } catch (err) {
    logger.warn({ userId, err }, "[anti-clone] не удалось проверить, чей это обход");
  }
  await sendOwnerAlert(`TasksFlow, защита от копирования: быстрый обход кабинета (${reasons.join(", ")}), не заблокирован (аккаунт #${userId})`);
}

function block(res: Response, challenge: Delivery) {
  res.status(403).json({
    code: "human_check_required",
    message: "Подтвердите, что это вы",
    channel: challenge.channel,
    hint: challenge.hint,
  });
}

function channelsOf(user: User): Delivery[] {
  const channels: Delivery[] = [];
  if (user.email) channels.push({ channel: "email", hint: maskEmail(user.email) });
  if (user.tgChatId && user.tgStartedAt) channels.push({ channel: "telegram", hint: "Telegram" });
  return channels;
}

/** Код — на почту, иначе в Telegram. null — доставить не удалось. */
async function deliver(user: User, code: string): Promise<Delivery | null> {
  for (const target of channelsOf(user)) {
    try {
      if (target.channel === "email") {
        await sendNoticeMail(user.email!, {
          subject: "TasksFlow: код подтверждения",
          heading: "Подтвердите, что это вы",
          paragraphs: [
            `Код подтверждения: ${code}`,
            "Он действует 10 минут. Мы заметили необычную активность в вашем аккаунте.",
            "Если это были не вы, смените пароль или PIN.",
          ],
          footer: "Письмо отправлено, чтобы защитить ваш аккаунт TasksFlow.",
        });
      } else {
        const runtime = getTelegramRuntime();
        if (!runtime) continue;
        await runtime.client.sendMessage({
          chat_id: user.tgChatId!,
          text: `TasksFlow: код подтверждения ${code}. Действует 10 минут. Если это были не вы, смените пароль или PIN.`,
        });
      }
      return target;
    } catch (err) {
      logger.warn({ userId: user.id, channel: target.channel, err: err instanceof Error ? err.message : String(err) }, "[anti-clone] код не отправился");
    }
  }
  return null;
}

async function startChallenge(mode: Mode, userId: number, account: Account, reasons: string[], req: Request, res: Response, next: NextFunction) {
  const user = await storage.getUserById(userId);
  const now = Date.now();
  if (account.challenge && account.challenge.until > now) {
    return mode === "enforce" ? block(res, account.challenge) : next();
  }
  // Удалённого отправит на вход requireAuth; владельца сервиса не проверяем.
  if (!user || user.isRoot) {
    account.skipUntil = now + SKIP_TTL;
    return next();
  }
  const delivery = channelsOf(user)[0];
  if (!delivery) {
    logger.warn(logInfo(req, userId, reasons), "[anti-clone] подозрительно, но код слать некуда — не блокируем");
    alertOwner(userId, account, `подозрительная активность, кода слать некуда (${reasons.join(", ")})`);
    account.skipUntil = now + SKIP_TTL;
    return next();
  }
  logger.warn(logInfo(req, userId, reasons), mode === "enforce" ? "[anti-clone] запрошено подтверждение" : "[anti-clone] подозрительно (observe)");
  alertOwner(userId, account, `подозрительная активность (${reasons.join(", ")})`);
  if (mode !== "enforce") {
    account.skipUntil = now + SKIP_TTL;
    return next();
  }
  account.challenge = { ...delivery, until: now + CHALLENGE_TTL };
  account.code = null;
  block(res, account.challenge);
}

export function cloneGuard(req: Request, res: Response, next: NextFunction): void {
  try {
    const mode = antiCloneMode();
    const path = req.path.toLowerCase();
    if (mode === "off" || !path.startsWith("/api/") || isExempt(req.method, path)) return next();
    const userId = sessionUserId(req);
    if (userId === null || allowListed(userId)) return next();

    const account = accountOf(userId);
    const now = Date.now();
    if (account.challenge && account.challenge.until <= now) {
      account.challenge = null;
      account.hits = [];
    }
    record(account, req, now);
    if (account.skipUntil > now) return next();
    if (account.challenge) return mode === "enforce" ? block(res, account.challenge) : next();

    const cleared = account.clearedUntil > now;
    const { total, reasons } = scoreHits(account.hits, now, cleared);
    if (total < THRESHOLD) return next();

    // Много разделов, быстро и почти без нажатий бывает и у человека (или в
    // старой вкладке без счётчика): сообщаем владельцу, но не блокируем.
    if (!reasons.some((r) => HARD_REASONS.has(r))) {
      if (now - account.softAlertedAt >= 24 * HOUR) {
        account.softAlertedAt = now;
        // Сообщение уходит в фоне — запрос не ждёт.
        void reportSoftCrawl(userId, reasons, logInfo(req, userId, reasons));
      }
      return next();
    }

    if (cleared) {
      // Личность уже подтверждена, а автоматизация продолжается — замедляем.
      logger.debug(logInfo(req, userId, reasons), "[anti-clone] замедляем");
      alertOwner(userId, account, `автоматизация после подтверждения (${reasons.join(", ")})`);
      if (mode === "enforce" && now - account.throttledAt < THROTTLE_MS) {
        res.setHeader("Retry-After", "2");
        res.status(429).json({ message: "Слишком много запросов, подождите немного" });
        return;
      }
      account.throttledAt = now;
      return next();
    }

    startChallenge(mode, userId, account, reasons, req, res, next).catch((err) => {
      logger.error({ err }, "[anti-clone] сбой проверки, пропускаем запрос");
      if (!res.headersSent) next();
    });
  } catch (err) {
    logger.error({ err }, "[anti-clone] сбой проверки, пропускаем запрос");
    next();
  }
}

const sha256 = (code: string) => createHash("sha256").update(code).digest();

export function registerCloneGuardRoutes(app: Express): void {
  // Приманка: ссылку видит только программа, обходящая все ссылки кабинета.
  app.get("/api/security/full-export", (req, res) => {
    try {
      const userId = sessionUserId(req);
      // Cookie уходит и по ссылке с чужого сайта или из письма (SameSite=Lax):
      // считаем только переход изнутри кабинета и запрос без этого заголовка.
      const site = req.headers["sec-fetch-site"];
      const inside = !site || site === "same-origin";
      if (inside && antiCloneMode() !== "off" && userId !== null && !allowListed(userId)) {
        record(accountOf(userId), req, Date.now(), { trap: true });
        logger.warn(logInfo(req, userId, ["trap"]), "[anti-clone] переход по ссылке-приманке");
      }
    } catch (err) {
      logger.error({ err }, "[anti-clone] сбой приманки");
    }
    res.status(404).json({ message: "Не найдено" });
  });

  const limiter = rateLimit({
    windowMs: 15 * 60_000,
    max: 30,
    standardHeaders: true,
    legacyHeaders: false,
    message: { message: "Слишком много попыток, подождите 15 минут" },
    validate: false as any,
  });

  /** Действующая проверка этого входа; без входа — 401. */
  const current = (req: Request, res: Response): { userId: number; account: Account; now: number } | null => {
    const userId = sessionUserId(req);
    if (userId === null) {
      res.status(401).json({ message: "Не авторизован" });
      return null;
    }
    const now = Date.now();
    const account = accountOf(userId);
    if (!account.challenge || account.challenge.until <= now) {
      res.json(req.method === "GET" || req.path.endsWith("/send") ? { required: false } : { ok: true });
      return null;
    }
    return { userId, account, now };
  };

  app.get("/api/security/check", limiter, (req, res) => {
    const ctx = current(req, res);
    if (!ctx) return;
    const { channel, hint } = ctx.account.challenge!;
    res.json({ required: true, channel, hint });
  });

  app.post("/api/security/check/send", limiter, async (req, res, next) => {
    try {
      const ctx = current(req, res);
      if (!ctx) return;
      const { userId, account, now } = ctx;
      account.sends = account.sends.filter((at) => at > now - HOUR);
      const last = account.sends[account.sends.length - 1];
      if (last && now - last < RESEND_MS) {
        const retryAfter = Math.ceil((last + RESEND_MS - now) / 1000);
        return res.status(429).json({ message: `Код уже отправлен. Повторить можно через ${retryAfter} с`, retryAfter });
      }
      if (account.sends.length >= SENDS_PER_HOUR) {
        return res.status(429).json({ message: "Слишком много писем с кодом. Попробуйте через час." });
      }
      account.sends.push(now);
      const user = await storage.getUserById(userId);
      const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
      const sent = user ? await deliver(user, code) : null;
      if (!sent) {
        // Доставить нечем — не запираем человека.
        account.challenge = null;
        account.code = null;
        account.hits = [];
        account.skipUntil = now + HOUR;
        logger.warn(logInfo(req, userId, ["delivery_failed"]), "[anti-clone] код не доставлен — пропускаем");
        alertOwner(userId, account, "код подтверждения не доставлен, доступ не ограничен");
        return res.json({ required: false });
      }
      account.code = { hash: sha256(code), expiresAt: now + CODE_TTL, attempts: 0 };
      account.challenge = { ...sent, until: Math.max(account.challenge?.until ?? 0, now + CODE_TTL) };
      res.json({ required: true, sent: true, channel: sent.channel, hint: sent.hint });
    } catch (err) {
      next(err);
    }
  });

  app.post("/api/security/check/verify", limiter, (req, res) => {
    const ctx = current(req, res);
    if (!ctx) return;
    const { userId, account, now } = ctx;
    const code = String((req.body as { code?: unknown } | undefined)?.code ?? "").trim();
    const stored = account.code;
    if (!stored || stored.expiresAt <= now) {
      account.code = null;
      return res.status(400).json({ message: "Код устарел — отправьте новый" });
    }
    stored.attempts += 1;
    if (!/^\d{6}$/.test(code) || !timingSafeEqual(sha256(code), stored.hash)) {
      const attemptsLeft = Math.max(0, MAX_ATTEMPTS - stored.attempts);
      if (attemptsLeft === 0) account.code = null;
      return res.status(400).json({
        message: attemptsLeft > 0 ? `Неверный код. Осталось попыток: ${attemptsLeft}` : "Неверный код. Отправьте новый",
        attemptsLeft,
      });
    }
    account.challenge = null;
    account.code = null;
    account.hits = [];
    account.clearedUntil = now + CLEARED_TTL;
    logger.info(logInfo(req, userId, []), "[anti-clone] личность подтверждена");
    res.json({ ok: true });
  });
}
