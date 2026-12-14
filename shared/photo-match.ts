/**
 * Защита от повторных фото: что видит руководитель.
 *
 * Сервер (server/photo-match) отпечатывает каждое фото-результат (задачи и
 * пункта чек-листа, из кабинета и Telegram) и каждое фото-пример. Новое
 * фото, похожее на присланное в компании за 90 дней или на фото-пример,
 * помечается. Пометку получает только тот, кто может принять задачу
 * (canReviewTask): исполнитель её не видит ни в кабинете, ни в API.
 */
import { dayInZone, zoneOrDefault } from "./day";

export const PHOTO_MATCHES_PATH = "/api/photo-matches";
/** С фото-результатами за столько дней сравнивается новое фото; с фото-примерами — без срока. */
export const PHOTO_MATCH_WINDOW_DAYS = 90;

/** С чем совпало: с прежним фото-результатом или с фото-примером руководителя. */
export type PhotoMatchKind = "result" | "example";

export type PhotoMatchPrevious = {
  /** null — ту задачу смотрящему не видно: только дата. */
  photoUrl: string | null;
  /** Когда прислали прежнее фото или поставили пример (unix sec). */
  at: number;
  taskId: number | null;
  taskTitle: string | null;
  userName: string | null;
  /** Та же задача (у регулярной — вчерашнее фото или её же пример). */
  sameTask: boolean;
};

export type PhotoMatch = {
  taskId: number;
  /** Пункт чек-листа нового фото; null — фото самой задачи. */
  itemId: string | null;
  photoUrl: string;
  at: number;
  kind: PhotoMatchKind;
  /** Сколько бит отпечатка из 240 различаются (0 — тот же кадр). */
  distance: number;
  previous: PhotoMatchPrevious;
  /** Готовая подпись: «Похоже на фото от 12.11 · «Выложить витрину» · Анна Петрова». */
  text: string;
};

export type PhotoMatchesResponse = { matches: PhotoMatch[] };

/** «12.11» в поясе компании. */
export function shortDate(at: number, timeZone?: string | null): string {
  const day = dayInZone(at, zoneOrDefault(timeZone));
  return `${day.slice(8, 10)}.${day.slice(5, 7)}`;
}

type TextInput = { kind: PhotoMatchKind; previous: Pick<PhotoMatchPrevious, "at" | "taskTitle" | "userName" | "sameTask"> };

/**
 * Подпись в окне задачи и на «На проверке»:
 *   «Похоже на фото от 12.11 · «Выложить витрину» · Анна Петрова»
 *   «Совпадает с фото-примером» (своим) / «… · «Выложить витрину»» (другой задачи).
 */
export function photoMatchText(m: TextInput, timeZone?: string | null): string {
  if (m.kind === "example") {
    return m.previous.sameTask || !m.previous.taskTitle
      ? "Совпадает с фото-примером"
      : `Совпадает с фото-примером · «${m.previous.taskTitle}»`;
  }
  const parts = [`Похоже на фото от ${shortDate(m.previous.at, timeZone)}`];
  if (m.previous.taskTitle) parts.push(`«${m.previous.taskTitle}»`);
  if (m.previous.userName) parts.push(m.previous.userName);
  return parts.join(" · ");
}

/** Приписка к уведомлению «ждёт проверки»: «⚠️ фото похоже на присланное 12.11». */
export function photoMatchNote(m: Pick<TextInput, "kind"> & { previous: Pick<PhotoMatchPrevious, "at"> }, timeZone?: string | null): string {
  return m.kind === "example"
    ? "⚠️ фото совпадает с фото-примером"
    : `⚠️ фото похоже на присланное ${shortDate(m.previous.at, timeZone)}`;
}

/** Разделитель приписки в строке уведомления: по нему push не обрезает её. */
export const PHOTO_NOTE_SEPARATOR = " · ⚠️";

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === "string" && v ? v : null);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

/**
 * Ответ GET /api/photo-matches → список пометок. Чужой или старый ответ
 * (пустой список из демо, ошибка) — пустой список, а не падение страницы.
 */
export function parsePhotoMatches(body: unknown): PhotoMatch[] {
  const list = isObj(body) && Array.isArray(body.matches) ? body.matches : [];
  const out: PhotoMatch[] = [];
  for (const raw of list) {
    if (!isObj(raw) || !isObj(raw.previous)) continue;
    const taskId = num(raw.taskId);
    const photoUrl = str(raw.photoUrl);
    const kind = raw.kind === "example" ? "example" : raw.kind === "result" ? "result" : null;
    if (taskId === null || !photoUrl || !kind) continue;
    const p = raw.previous;
    const previous: PhotoMatchPrevious = {
      photoUrl: str(p.photoUrl),
      at: num(p.at) ?? 0,
      taskId: num(p.taskId),
      taskTitle: str(p.taskTitle),
      userName: str(p.userName),
      sameTask: p.sameTask === true,
    };
    out.push({
      taskId,
      itemId: str(raw.itemId),
      photoUrl,
      at: num(raw.at) ?? 0,
      kind,
      distance: num(raw.distance) ?? 0,
      previous,
      text: str(raw.text) ?? photoMatchText({ kind, previous }),
    });
  }
  return out;
}

/** Пометки по задачам: taskId → список (в порядке ответа). */
export function photoMatchesByTask(matches: readonly PhotoMatch[]): Map<number, PhotoMatch[]> {
  const map = new Map<number, PhotoMatch[]>();
  for (const m of matches) map.set(m.taskId, [...(map.get(m.taskId) ?? []), m]);
  return map;
}
