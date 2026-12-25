// Вход по телефону и PIN, по email и magic-ссылке, выход; аккаунт: почта, пароль, уведомления, правка и удаление себя.
// Часть маршрутов из server/routes.ts: порядок регистрации задаёт registerRoutes.
import type { Express } from "express";
import { storage } from "../storage";
import { normalizePhone } from "../phone-normalize";
import { api } from "@shared/routes";
import { z } from "zod";
import {
  startSchema,
  loginEmailSchema,
  recoverSchema,
  updateEmailSchema,
  updatePasswordSchema,
} from "@shared/schema";
import { validateEmailForAuth, normalizeEmail, isEmailFormat } from "../email-validate";
import {
  hashPassword,
  verifyPassword,
  generateMagicToken,
} from "../crypto-password";
import { sendMail, sendNoticeMail } from "../mailer";
import { autoRegisterByEmail, MAGIC_TTL_SEC } from "../auto-register";
import {
  checkPin,
  hashPin,
  lockedResult,
  lockRemaining,
  notifyPinEvent,
  nowSec,
} from "../pin-auth";
import { newPinSchema } from "@shared/pin";
import { getPublicTasksflowBaseUrl } from "../public-urls";
import { accessWithApproval, isPrivilegedAccount } from "../access";
import { notifyPrefsInputSchema, parseNotifyPrefs } from "@shared/notify";
import { getTelegramRuntime } from "../telegram";
import { loadTelegramConfig } from "../telegram/config";
import { maskEmail } from "../security/mask";
import { notifyCompanyAdmins } from "../security/notify-admins";
import { requireAuth, canResetPinByEmail, destroySession, signOutUser } from "./common";
import type { Request } from "express";
import type { User } from "@shared/schema";

const PIN_CLAIM_TELEGRAM =
  "Для этого аккаунта PIN по одному номеру телефона не задаётся. Мы отправили ссылку для входа вам в Telegram.";
// Ответ виден без входа — сам адрес не называем.
const PIN_CLAIM_EMAIL =
  "Для этого аккаунта PIN по одному номеру телефона не задаётся. Мы отправили ссылку для входа на почту этого аккаунта. Нет доступа к почте — попросите другого администратора компании задать вам PIN. Не получается — напишите на support@tasksflow.ru.";
const PIN_CLAIM_SEND_FAILED =
  "Не удалось отправить ссылку для входа. Попробуйте ещё раз чуть позже или попросите другого администратора компании задать вам PIN. Не получается — напишите на support@tasksflow.ru.";

/** Ссылка из Telegram живёт меньше письма: её открывают сразу. */
const TG_LINK_TTL_SEC = 30 * 60;
const TG_LINK_COOLDOWN_SEC = 5 * 60;
/** Ссылку входа по одному номеру шлём не чаще раза в минуту на аккаунт. */
const LINK_RESEND_MS = 60_000;

type LinkChannel = "telegram" | "email";

/** Есть ли личный чат с ботом, куда можно написать. */
function hasTelegramChat(user: User): boolean {
  if (!user.tgChatId || !user.tgStartedAt) return false;
  if (getTelegramRuntime()) return true;
  // Бот настроен, но ещё не подключился: это временный сбой, а не отсутствие канала.
  const config = loadTelegramConfig();
  return config !== null && config.mode !== "off";
}

export function registerAuthRoutes(app: Express): void {
  const tgLinkSentAt = new Map<number, number>();

  /** Вход для аккаунта с правами без PIN: ссылка в его личный Telegram. */
  async function sendTelegramLoginLink(req: Request, user: User): Promise<boolean> {
    const runtime = getTelegramRuntime();
    if (!runtime || !user.tgChatId || !user.tgStartedAt) return false;
    const now = nowSec();
    if ((tgLinkSentAt.get(user.id) ?? 0) > now - TG_LINK_COOLDOWN_SEC) return true;
    try {
      const token = generateMagicToken();
      await storage.setMagicToken(user.id, token, now + TG_LINK_TTL_SEC);
      const url = `${getPublicTasksflowBaseUrl(req)}/api/auth/magic/${token}`;
      await runtime.client.sendMessage({
        chat_id: user.tgChatId,
        text: `Вход в TasksFlow: ${url}\nСсылка действует 30 минут и работает один раз. Если это были не вы, не открывайте её.`,
      });
      tgLinkSentAt.set(user.id, now);
      return true;
    } catch (err) {
      console.error("[auth] telegram login link failed", err instanceof Error ? err.message : err);
      return false;
    }
  }

  async function deliverLoginLink(req: Request, user: User): Promise<LinkChannel | null> {
    if (await sendTelegramLoginLink(req, user)) return "telegram";
    if (!user.email) return null;
    try {
      const token = generateMagicToken();
      await storage.setMagicToken(user.id, token, nowSec() + MAGIC_TTL_SEC);
      await sendMail({
        to: user.email,
        kind: "login-link",
        data: { email: user.email, magicUrl: `${getPublicTasksflowBaseUrl(req)}/api/auth/magic/${token}` },
      });
      return "email";
    } catch (err) {
      console.error("[auth] login-link mail failed", err instanceof Error ? err.message : err);
      return null;
    }
  }

  // Повторы и параллельные запросы в течение минуты получают итог уже идущей отправки.
  const linkSends = new Map<number, { at: number; result: Promise<LinkChannel | null> }>();

  function sendLoginLink(req: Request, user: User): Promise<LinkChannel | null> {
    const last = linkSends.get(user.id);
    if (last && Date.now() - last.at < LINK_RESEND_MS) return last.result;
    const result = deliverLoginLink(req, user).then((channel) => {
      // Неудачную отправку можно повторить сразу.
      if (!channel) linkSends.delete(user.id);
      return channel;
    });
    linkSends.set(user.id, { at: Date.now(), result });
    return result;
  }

  // Auth
  // Вход по телефону — в два шага: номер, затем PIN. Без PIN ответ
  // говорит, какой шаг дальше: { step: "pin" } — ввести PIN,
  // { step: "setup" } — PIN ещё не задан, человек придумывает его сам
  // (первый вход после появления PIN или аккаунт создала интеграция).
  // Раньше одного номера хватало, чтобы войти в любой аккаунт.
  app.post(api.auth.login.path, async (req, res) => {
    try {
      const input = api.auth.login.input.parse(req.body);
      
      // Нормализуем номер телефона
      const normalizedPhone = normalizePhone(input.phone);
      
      const user = await storage.getUserByPhone(normalizedPhone);
      if (!user) {
        return res.status(401).json({
          message: "Пользователь с таким номером не найден",
          field: "phone",
        });
      }

      if (!user.pinHash) {
        // Первый PIN по одному номеру задаёт только обычный сотрудник:
        // зная телефон администратора или руководителя, войти нельзя.
        // Отказываем, только когда есть другой путь входа: без почты и
        // Telegram аккаунт остался бы закрытым. Если отправить ссылку не
        // вышло, PIN по номеру всё равно не задаём — пусть повторят.
        if ((await isPrivilegedAccount(user)) && (user.email || hasTelegramChat(user))) {
          const channel = await sendLoginLink(req, user);
          if (!channel) {
            return res.status(503).json({ code: "login_link_failed", field: "phone", message: PIN_CLAIM_SEND_FAILED });
          }
          return res.status(403).json({
            code: "pin_claim_forbidden",
            field: "phone",
            message: channel === "telegram" ? PIN_CLAIM_TELEGRAM : PIN_CLAIM_EMAIL,
          });
        }
        if (!input.pin) return res.json({ step: "setup" });
        const parsed = newPinSchema.safeParse(input.pin);
        if (!parsed.success) {
          return res.status(400).json({ message: parsed.error.errors[0].message, field: "pin" });
        }
        const claimed = await storage.setUserPinIfEmpty(user.id, hashPin(parsed.data));
        if (!claimed) {
          // Пока человек придумывал PIN, его уже задали (руководитель или
          // параллельный вход) — пусть введёт заданный.
          return res.status(409).json({ step: "pin", field: "pin", message: "PIN уже задан. Введите его, чтобы войти." });
        }
        void notifyPinEvent(user, "PIN для входа в TasksFlow задан. Если это были не вы, сообщите руководителю.");
        void notifyCompanyAdmins(user.companyId, {
          title: "Задан первый PIN по номеру телефона",
          text: `Для сотрудника «${user.name ?? "без имени"}» (${user.phone ?? "без телефона"}) впервые задан PIN входа. Если это был не он, сбросьте PIN в разделе «Сотрудники».`,
        });
        req.session.userId = user.id;
        req.session.emailAuthAt = undefined;
        return res.json((await storage.getUserById(user.id)) ?? user);
      }

      if (!input.pin) {
        // Блокировку показываем сразу, до ввода PIN, — попытку не тратим.
        const locked = lockRemaining(user);
        if (locked > 0) {
          const blocked = lockedResult(locked, false);
          res.setHeader("Retry-After", String(locked));
          return res.status(blocked.status).json(blocked.body);
        }
        return res.json({ step: "pin" });
      }

      const check = await checkPin(user, input.pin);
      if (!check.ok) {
        if (check.body.retryAfterSec) res.setHeader("Retry-After", String(check.body.retryAfterSec));
        return res.status(check.status).json(check.body);
      }

      req.session.userId = user.id;
      req.session.emailAuthAt = undefined;
      res.json(user);
    } catch (err: any) {
      if (err instanceof z.ZodError) {
        return res.status(400).json({
          message: err.errors[0].message,
          field: err.errors[0].path.join('.'),
        });
      }
      console.error('Error logging in:', err);
      res.status(500).json({ message: 'Ошибка авторизации' });
    }
  });

  app.get(api.auth.me.path, async (req, res) => {
    try {
      if (!req.session.userId) {
        return res.json(null);
      }
      
      const user = await storage.getUserById(req.session.userId);
      if (!user) {
        await destroySession(req);
        return res.json(null);
      }
      // user уже содержит isRoot (колонка) — UI показывает root-раздел по нему.
      // access — права по роли (shared/roles.ts): кабинет строит меню и
      // кнопки по ним, а не пересчитывает роль сам.
      res.json({
        ...user,
        pinResetByEmail: canResetPinByEmail(req),
        access: await accessWithApproval(user),
        notify: parseNotifyPrefs(user.notifyPrefs),
        ...(req.session.impersonatorId ? { impersonation: { actorId: req.session.impersonatorId, readOnly: true } } : {}),
      });
    } catch (err: any) {
      console.error('Error fetching user:', err);
      res.status(500).json({ message: 'Ошибка' });
    }
  });

  app.post(api.auth.logout.path, async (req, res) => {
    req.session.destroy((err) => {
      if (err) {
        return res.status(500).json({ success: false });
      }
      res.json({ success: true });
    });
  });

  // ============ Email-авторизация (лендинг, ветка как в ordersflow) ============

  // Единая точка входа: одно поле email.
  //   новый email   → авторегистрация + СРАЗУ сессия + welcome-письмо → {exists:false}
  //   существующий  → magic-login письмо → {exists:true} (клиент покажет шаг с паролем)
  app.post("/api/auth/start", async (req, res) => {
    try {
      const { email } = startSchema.parse(req.body);
      const consent = (req.body as { consent?: unknown } | null)?.consent === true;
      const base = getPublicTasksflowBaseUrl(req);

      // Существующий аккаунт → вход. MX/типо-проверку НЕ делаем: домен уже
      // «подтверждён» тем, что аккаунт есть (иначе свой же домен без MX,
      // напр. admin@tasksflow.ru, не смог бы войти). Достаточно формата.
      const normalizedEarly = normalizeEmail(email);
      if (isEmailFormat(normalizedEarly)) {
        const existing = await storage.getUserByEmail(normalizedEarly);
        if (existing) {
          const token = generateMagicToken();
          const expiresAt = Math.floor(Date.now() / 1000) + MAGIC_TTL_SEC;
          await storage.setMagicToken(existing.id, token, expiresAt);
          await sendMail({
            to: normalizedEarly,
            kind: "login-link",
            data: { email: normalizedEarly, magicUrl: `${base}/api/auth/magic/${token}` },
          }).catch((e) => console.error("[auth/start] login-link mail failed", e));
          return res.json({ exists: true });
        }
      }

      // Новый email → строгая проверка (типо + MX), чтобы не регистрировать мусор.
      const check = await validateEmailForAuth(email);
      if (!check.ok) {
        return res.status(400).json({
          message: check.error,
          field: "email",
          suggestion: check.suggestion,
        });
      }
      const normalized = check.normalized;

      // Новый аккаунт создаём только с согласием на обработку ПД (152-ФЗ):
      // без него форма показывает компактный шаг с галочкой и шлёт ещё раз.
      if (!consent) return res.json({ step: "consent", exists: false });

      // Новый email → авторегистрация + мгновенный автологин (на почту идти не надо)
      const { user, password, magicToken } = await autoRegisterByEmail(normalized);
      await storage.setUserConsent(user.id, nowSec());
      req.session.userId = user.id;
      req.session.emailAuthAt = nowSec();
      await sendMail({
        to: normalized,
        kind: "welcome",
        data: { email: normalized, password, magicUrl: `${base}/api/auth/magic/${magicToken}` },
      }).catch((e) => console.error("[auth/start] welcome mail failed", e));
      return res.status(201).json({ exists: false, user });
    } catch (err: any) {
      if (err instanceof z.ZodError) {
        return res.status(400).json({
          message: err.errors[0].message,
          field: err.errors[0].path.join("."),
        });
      }
      console.error("Error in /api/auth/start:", err);
      res.status(500).json({ message: "Ошибка входа" });
    }
  });

  // Вход по email + пароль (шаг «sent» в модалке для существующего email).
  app.post("/api/auth/login-email", async (req, res) => {
    try {
      const { email, password } = loginEmailSchema.parse(req.body);
      const normalized = normalizeEmail(email);
      const user = await storage.getUserByEmail(normalized);
      if (!user || !verifyPassword(password, user.passwordHash)) {
        return res.status(401).json({ message: "Неверный email или пароль", field: "password" });
      }
      req.session.userId = user.id;
      req.session.emailAuthAt = nowSec();
      res.json(user);
    } catch (err: any) {
      if (err instanceof z.ZodError) {
        return res.status(400).json({
          message: err.errors[0].message,
          field: err.errors[0].path.join("."),
        });
      }
      console.error("Error in /api/auth/login-email:", err);
      res.status(500).json({ message: "Ошибка входа" });
    }
  });

  // Восстановление доступа: одноразовая ссылка на почту. Пароль не меняется,
  // пока человек сам не войдёт по ссылке и не задаст новый. Всегда 200
  // (анти-энумерация).
  app.post("/api/auth/recover", async (req, res) => {
    try {
      const { email } = recoverSchema.parse(req.body);
      const normalized = normalizeEmail(email);
      const user = await storage.getUserByEmail(normalized);
      if (user) {
        const token = generateMagicToken();
        const expiresAt = Math.floor(Date.now() / 1000) + MAGIC_TTL_SEC;
        await storage.setMagicToken(user.id, token, expiresAt);
        const base = getPublicTasksflowBaseUrl(req);
        await sendMail({
          to: normalized,
          kind: "recovery",
          data: { email: normalized, magicUrl: `${base}/api/auth/magic/${token}` },
        }).catch((e) => console.error("[auth/recover] mail failed", e));
      }
      res.json({ ok: true });
    } catch (err: any) {
      if (err instanceof z.ZodError) {
        return res.status(400).json({
          message: err.errors[0].message,
          field: err.errors[0].path.join("."),
        });
      }
      console.error("Error in /api/auth/recover:", err);
      res.status(500).json({ message: "Ошибка" });
    }
  });

  // Magic-ссылка из письма: одноразовый вход → сессия → редирект в кабинет.
  app.get("/api/auth/magic/:token", async (req, res) => {
    try {
      const token = req.params.token;
      if (!/^[a-f0-9]{32}$/.test(token)) {
        return res.redirect("/login?magic=invalid");
      }
      const user = await storage.findUserByMagicToken(token);
      if (!user) {
        return res.redirect("/login?magic=expired");
      }
      await storage.clearMagicToken(user.id);
      req.session.userId = user.id;
      req.session.emailAuthAt = nowSec();
      res.redirect("/dashboard");
    } catch (err: any) {
      console.error("Error in /api/auth/magic:", err);
      res.redirect("/login?magic=error");
    }
  });

  // ===== Аккаунт пользователя (кабинет /account): смена email и пароля =====
  app.put("/api/account/email", requireAuth, async (req, res) => {
    try {
      const { email, secret } = updateEmailSchema.parse(req.body);
      const me = await storage.getUserById(req.session.userId!);
      if (!me) return res.status(404).json({ message: "Пользователь не найден" });
      const check = await validateEmailForAuth(email);
      if (!check.ok) {
        return res.status(400).json({ message: check.error, field: "email", suggestion: check.suggestion });
      }
      if (me.email === check.normalized) return res.json(me);
      // Почта — способ входа: её меняет только тот, кто знает PIN или пароль
      // (или только что вошёл по письму, то есть восстанавливает доступ).
      if (!canResetPinByEmail(req)) {
        if (!me.pinHash && !me.passwordHash) {
          return res.status(400).json({ message: "Сначала задайте PIN в «Моём аккаунте», без него почту не сменить", field: "secret" });
        }
        if (!secret) return res.status(400).json({ message: "Введите текущий PIN или пароль", field: "secret" });
        if (me.pinHash && /^\d{4}$/.test(secret)) {
          const pin = await checkPin(me, secret);
          if (!pin.ok) {
            if (pin.body.retryAfterSec) res.setHeader("Retry-After", String(pin.body.retryAfterSec));
            // Не 401: для кабинета это «сессия истекла».
            return res.status(pin.status === 401 ? 400 : pin.status).json({ ...pin.body, field: "secret" });
          }
        } else if (!verifyPassword(secret, me.passwordHash)) {
          return res.status(400).json({ message: "Неверный PIN или пароль", field: "secret" });
        }
      }
      const existing = await storage.getUserByEmail(check.normalized);
      if (existing && existing.id !== me.id) {
        return res.status(400).json({ message: "Этот email уже используется", field: "email" });
      }
      const updated = await storage.updateUserEmail(me.id, check.normalized);
      const oldEmail = me.email;
      if (oldEmail) {
        void sendNoticeMail(oldEmail, {
          subject: "TasksFlow: почта аккаунта изменена",
          heading: "Почта для входа изменена",
          paragraphs: [
            `Новая почта аккаунта: ${maskEmail(check.normalized)}.`,
            "Если это были не вы, напишите на support@tasksflow.ru.",
          ],
          footer: "Письмо отправлено на прежнюю почту аккаунта TasksFlow.",
        }).catch((e) => console.error("[account/email] notice mail failed", e));
      }
      void notifyPinEvent(me, "Почта аккаунта TasksFlow изменена. Если это были не вы, напишите на support@tasksflow.ru.");
      res.json(updated);
    } catch (err: any) {
      if (err instanceof z.ZodError) {
        return res.status(400).json({ message: err.errors[0].message, field: err.errors[0].path.join(".") });
      }
      console.error("Error updating account email:", err);
      res.status(500).json({ message: "Ошибка" });
    }
  });

  // Личные настройки уведомлений: что присылать в push и Telegram и нужны
  // ли письма о новых задачах (на email из «Моего аккаунта»). Пункт, которого
  // старый кабинет не прислал (weekly), остаётся как был сохранён.
  app.put("/api/account/notify-prefs", requireAuth, async (req, res) => {
    try {
      const input = notifyPrefsInputSchema.parse(req.body);
      const me = await storage.getUserById(req.session.userId!);
      if (!me) return res.status(404).json({ message: "Пользователь не найден" });
      const prefs = { ...parseNotifyPrefs(me.notifyPrefs), ...input };
      const updated = await storage.setUserNotifyPrefs(req.session.userId!, JSON.stringify(prefs));
      if (!updated) return res.status(404).json({ message: "Пользователь не найден" });
      res.json({ notify: parseNotifyPrefs(updated.notifyPrefs) });
    } catch (err: any) {
      if (err instanceof z.ZodError) {
        return res.status(400).json({ message: "Неверные настройки уведомлений", field: err.errors[0].path.join(".") });
      }
      console.error("Error updating notify prefs:", err);
      res.status(500).json({ message: "Не удалось сохранить уведомления" });
    }
  });

  app.put("/api/account/password", requireAuth, async (req, res) => {
    try {
      const { currentPassword, newPassword } = updatePasswordSchema.parse(req.body);
      const user = await storage.getUserById(req.session.userId!);
      if (!user) return res.status(404).json({ message: "Пользователь не найден" });
      // Если пароль уже задан — требуем подтвердить текущий. Недавний вход по
      // письму (восстановление доступа) его заменяет, как и для PIN.
      if (user.passwordHash && !canResetPinByEmail(req)) {
        if (!currentPassword || !verifyPassword(currentPassword, user.passwordHash)) {
          return res.status(400).json({ message: "Текущий пароль неверный", field: "currentPassword" });
        }
      }
      await storage.updateUserPassword(user.id, hashPassword(newPassword));
      // Остальные входы по старому паролю закрываются, этот остаётся.
      await signOutUser(user.id, req.sessionID);
      res.json({ ok: true });
    } catch (err: any) {
      if (err instanceof z.ZodError) {
        return res.status(400).json({ message: err.errors[0].message, field: err.errors[0].path.join(".") });
      }
      console.error("Error updating account password:", err);
      res.status(500).json({ message: "Ошибка" });
    }
  });

  // Обновить имя текущего пользователя (для админа - собственное имя)
  /**
   * Self-deletion: текущий user удаляет свой аккаунт.
   * Единственный admin компании, у которого есть сотрудники, удаляется
   * только с явным { confirmOrphan: true }: без флага — 409 с кодом
   * sole_admin, чтобы UI сначала предложил назначить другого admin'а.
   * С флагом удаление проходит, как и раньше (закрытие компании —
   * сознательное решение пользователя); платформенный админ при
   * необходимости промоутит оставшегося worker'а.
   * Сессия после успеха уничтожается.
   */
  app.delete("/api/auth/me", requireAuth, async (req, res) => {
    try {
      const userId = req.session.userId!;
      const user = await storage.getUserById(userId);
      if (!user) {
        return res.status(404).json({ message: "Пользователь не найден" });
      }

      if (user.isAdmin && user.companyId) {
        const allUsers = await storage.getAllUsers(user.companyId);
        const otherAdmins = allUsers.filter(
          (u) => u.isAdmin && u.id !== userId,
        );
        const otherUsers = allUsers.filter((u) => u.id !== userId).length;
        if (otherAdmins.length === 0 && otherUsers > 0) {
          if (req.body?.confirmOrphan !== true) {
            return res.status(409).json({
              code: "sole_admin",
              otherUsers,
              message:
                "Вы единственный администратор компании. Сначала назначьте другого администратора — иначе сотрудники останутся без управления.",
            });
          }
          console.warn(
            `[delete-own-account] Company ${user.companyId} loses its sole admin (user ${userId}). ${otherUsers} worker(s) become unmanaged.`,
          );
        }
      }

      await storage.deleteUser(userId);
      req.session.destroy(() => {
        res.clearCookie("connect.sid");
        res.json({ success: true });
      });
    } catch (err: any) {
      console.error("Error deleting own account:", err);
      res.status(500).json({
        message: "Ошибка удаления аккаунта",
        error: err?.message,
      });
    }
  });

  app.put("/api/auth/me", requireAuth, async (req, res) => {
    try {
      const { name } = req.body ?? {};
      const user = await storage.getUserById(req.session.userId!);

      if (!user) {
        return res.status(404).json({ message: 'Пользователь не найден' });
      }

      // Раньше: name?.trim() крашил с TypeError если name был числом
      // или объектом — попадало в catch как непонятный 500.
      // Также длина не лимитировалась — кто-то мог пихнуть мегабайт.
      //
      // Cap=255 синхронно с MySQL VARCHAR(255) и updateUserSchema.name
      // (см. shared/schema.ts → .max(255)). Раньше был slice(0, 200) —
      // имена 201-255 проходили schema, но handler обрезал silently.
      let normalizedName: string | null = null;
      if (typeof name === "string") {
        const trimmed = name.trim();
        if (trimmed) {
          normalizedName = trimmed.slice(0, 255);
        }
      } else if (name === null) {
        normalizedName = null;
      } else if (name !== undefined) {
        return res.status(400).json({ message: "Имя должно быть строкой" });
      }

      const updated = await storage.setUserName(user.id, normalizedName);

      res.json(updated);
    } catch (err: any) {
      console.error('Error updating user:', err);
      res.status(500).json({ message: 'Ошибка обновления' });
    }
  });
}
