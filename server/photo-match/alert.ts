/**
 * Telegram: задача ждёт проверки, а фото похоже на прежнее.
 *
 * Обычного «ждёт проверки» бот не присылает — это push и утренняя сводка.
 * Подозрительное фото стоит открыть сразу, поэтому руководителю, у которого
 * привязан Telegram и включены уведомления «ждёт проверки», бот пишет
 * отдельным сообщением. Ночью (тихие часы компании) — без звука.
 */
import type { User } from "@shared/schema";
import { escapeHtml } from "../telegram/util";

export type TelegramAlertDeps = {
  send: (chatId: number, html: string, url: string, silent: boolean) => Promise<unknown>;
  quiet: boolean;
  /** Куда ведёт кнопка: «На проверке». */
  url: string;
};

const linked = (u: Pick<User, "tgChatId" | "tgStartedAt">) => u.tgChatId != null && u.tgStartedAt != null;

/** Текст сообщения: «🕓 Ждёт проверки · Выложить витрину — Анна · ⚠️ фото похоже на присланное 12.11». */
export function telegramAlertHtml(item: string, note: string): string {
  return `🕓 <b>Ждёт проверки</b>\n${escapeHtml(item)}\n${escapeHtml(note)}`;
}

/** Сколько сообщений ушло. Ошибка одному не мешает остальным. */
export async function alertReviewersInTelegram(
  recipients: ReadonlyArray<Pick<User, "id" | "tgChatId" | "tgStartedAt">>,
  item: string,
  note: string,
  deps: TelegramAlertDeps,
): Promise<number> {
  const html = telegramAlertHtml(item, note);
  let sent = 0;
  for (const user of recipients) {
    if (!linked(user)) continue;
    try {
      await deps.send(Number(user.tgChatId), html, deps.url, deps.quiet);
      sent++;
    } catch {
      // Бот заблокирован или сеть — push уже ушёл, этого достаточно.
    }
  }
  return sent;
}

/** Настоящая отправка через бота; null — бот не запущен. */
export async function telegramAlertDeps(companyId: number): Promise<TelegramAlertDeps | null> {
  const [{ getTelegramRuntime }, { isQuietFor }, { getPublicTasksflowBaseUrl }] = await Promise.all([
    import("../telegram"),
    import("../push/quiet"),
    import("../public-urls"),
  ]);
  const runtime = getTelegramRuntime();
  if (!runtime) return null;
  return {
    quiet: await isQuietFor(companyId),
    url: `${getPublicTasksflowBaseUrl()}/admin/verification`,
    send: (chatId, html, url, silent) =>
      runtime.client.sendMessage({
        chat_id: chatId,
        parse_mode: "HTML",
        text: html,
        disable_notification: silent,
        reply_markup: { inline_keyboard: [[{ text: "Открыть проверку", url }]] },
      }),
  };
}
