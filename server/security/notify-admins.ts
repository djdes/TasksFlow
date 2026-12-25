/**
 * События безопасности — администраторам компании: Telegram и push сразу
 * (без тихих часов), без Telegram — ещё письмом. Никогда не бросает: сбой
 * доставки не мешает самому действию.
 */
import { logger } from "../logger";
import { sendNoticeMail } from "../mailer";
import { notifyPinEvent } from "../pin-auth";
import { sendToUsers } from "../push";
import { storage } from "../storage";

const EMAIL_FOOTER = "Письмо отправлено администратору компании в TasksFlow: оно касается безопасности аккаунтов.";

export async function notifyCompanyAdmins(
  companyId: number | null | undefined,
  note: { title: string; text: string },
): Promise<void> {
  // Без компании getAllUsers вернул бы всех подряд.
  if (!companyId) return;
  try {
    const admins = (await storage.getAllUsers(companyId)).filter((u) => u.isAdmin);
    if (admins.length === 0) return;
    await Promise.all(
      admins.map(async (admin) => {
        await notifyPinEvent(admin, `${note.title}. ${note.text}`);
        if (!(admin.tgChatId && admin.tgStartedAt) && admin.email) {
          await sendNoticeMail(admin.email, {
            subject: `TasksFlow: ${note.title}`,
            heading: note.title,
            paragraphs: [note.text],
            footer: EMAIL_FOOTER,
          });
        }
      }),
    );
    await sendToUsers(admins.map((a) => a.id), { title: note.title, body: note.text, url: "/admin/users", tag: "security" });
  } catch (err) {
    logger.warn(
      { companyId, err: err instanceof Error ? err.message : String(err) },
      "[security] не удалось предупредить администраторов",
    );
  }
}
