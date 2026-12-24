/**
 * Прикрепление уже сохранённого на диск фото к задаче или пункту чек-листа
 * и отметка пункта без фото (setChecklistItemDone).
 *
 * Извлечено из inline-хендлеров POST /api/tasks/:id/photo и
 * POST /api/tasks/:id/checklist/:itemId/photo. Приём файла (multer, лимит
 * 10 МБ, allowlist mime, cleanup orphan-файла) остаётся в роуте — сервис
 * получает уже готовый `/uploads/<filename>` и отвечает только за проверки
 * прав и запись в БД. Telegram-бот сам кладёт файл в uploads/ через getFile
 * и зовёт эти же функции.
 */

import type { Task } from "@shared/schema";
import { storage } from "../storage";
import { publishToCompany } from "../live-events";
import {
  actorUserId,
  TaskServiceError,
  userCanAccessCompany,
  type TaskActor,
} from "./task-actor";
import { accessOf } from "../access";
import { isTaskAdmin } from "@shared/roles";
import { isQuestionItem, itemNeedsPhoto, validAnswer } from "@shared/checklist";
import { queueResultFingerprint } from "../photo-match";

/** Общая часть: найти задачу, проверить компанию и права исполнителя. */
async function loadTaskForPhoto(
  taskId: number,
  actor: TaskActor,
): Promise<Task> {
  const task = await storage.getTask(taskId);
  if (!task) {
    throw new TaskServiceError(404, "Задача не найдена");
  }

  if (actor.kind === "apiKey") {
    // Multi-tenant scope-check для машинной интеграции.
    if (task.companyId !== actor.companyId) {
      throw new TaskServiceError(404, "Задача не найдена");
    }
    return task;
  }

  const meId = actorUserId(actor);
  const currentUser = await storage.getUserById(meId!);
  // Multi-tenant scope-check: задача должна принадлежать компании
  // текущего юзера (защита от cross-tenant photo upload).
  if (!currentUser || !userCanAccessCompany(currentUser, task.companyId)) {
    throw new TaskServiceError(404, "Задача не найдена");
  }

  // Проверяем права: исполнитель, админ или роль «Ставит задачи»
  const isAllowed =
    task.workerId === meId ||
    currentUser?.isAdmin ||
    (!!currentUser && isTaskAdmin(await accessOf(currentUser)));
  if (!isAllowed) {
    throw new TaskServiceError(403, "Вы не являетесь исполнителем этой задачи");
  }

  return task;
}

/** Кто прислал фото: человек из сессии или бота; у API-ключа — исполнитель задачи. */
function senderId(actor: TaskActor, task: Task): number | null {
  return actorUserId(actor) ?? task.workerId ?? null;
}

export type AttachTaskPhotoResult = {
  photoUrl: string;
  photoUrls: string[];
  task: Task;
};

/** Фото к самой задаче. Лимит — 10 штук. */
export async function attachTaskPhoto({
  taskId,
  photoUrl,
  actor,
}: {
  taskId: number;
  photoUrl: string;
  actor: TaskActor;
}): Promise<AttachTaskPhotoResult> {
  const task = await loadTaskForPhoto(taskId, actor);

  // Проверяем лимит фотографий (максимум 10)
  const currentPhotos = task.photoUrls || [];
  if (currentPhotos.length >= 10) {
    throw new TaskServiceError(400, "Достигнут лимит фотографий (максимум 10)");
  }

  // Добавляем новое фото в массив
  const newPhotoUrls = [...currentPhotos, photoUrl];
  const updatedTask = await storage.updateTask(taskId, {
    photoUrls: newPhotoUrls,
    photoUrl, // Для обратной совместимости, храним последнее фото
  });
  if (!updatedTask) {
    throw new TaskServiceError(500, "Ошибка обновления задачи");
  }

  // Отпечаток и поиск повтора — в фоне, ответ не ждёт (server/photo-match).
  queueResultFingerprint({ companyId: updatedTask.companyId, taskId, itemId: null, userId: senderId(actor, updatedTask), photoUrl });
  publishToCompany(updatedTask.companyId, { type: "tasks", taskId });
  return {
    photoUrl,
    photoUrls: updatedTask.photoUrls || [],
    task: updatedTask,
  };
}

/**
 * Фото к пункту чек-листа → пункт помечается выполненным. Пункт с фото
 * (requiresPhoto нет или true) иначе не закрыть; к пункту без фото снимок
 * тоже можно приложить. Лимит — 5 фото на пункт.
 */
export async function attachChecklistItemPhoto({
  taskId,
  itemId,
  photoUrl,
  actor,
}: {
  taskId: number;
  itemId: string;
  photoUrl: string;
  actor: TaskActor;
}): Promise<{ photoUrl: string; task: Task }> {
  const task = await loadTaskForPhoto(taskId, actor);

  const checklist = task.checklist || [];
  const idx = checklist.findIndex((it) => it.id === itemId);
  if (idx === -1) {
    throw new TaskServiceError(404, "Пункт чек-листа не найден");
  }
  if (isQuestionItem(checklist[idx])) {
    throw new TaskServiceError(400, "Это вопрос — выберите ответ из списка");
  }
  if ((checklist[idx].photoUrls?.length ?? 0) >= 5) {
    throw new TaskServiceError(400, "Достигнут лимит фото на пункт (5)");
  }

  const newChecklist = checklist.map((it, i) =>
    i === idx
      ? { ...it, done: true, photoUrls: [...(it.photoUrls || []), photoUrl] }
      : it,
  );
  const updatedTask = await storage.updateTask(taskId, {
    checklist: newChecklist,
  });
  if (!updatedTask) {
    throw new TaskServiceError(500, "Ошибка обновления задачи");
  }

  queueResultFingerprint({ companyId: updatedTask.companyId, taskId, itemId, userId: senderId(actor, updatedTask), photoUrl });
  publishToCompany(updatedTask.companyId, { type: "tasks", taskId });
  return { photoUrl, task: updatedTask };
}

/**
 * Отметить пункт чек-листа без фото (requiresPhoto: false) или снять отметку.
 * Пункт с фото так не закрыть: он отмечается загрузкой фото и снимается её
 * удалением. Выполненную и отправленную на проверку задачу не трогаем —
 * иначе пункты разошлись бы с уже принятым или проверяемым результатом.
 */
export async function setChecklistItemDone({
  taskId,
  itemId,
  done,
  actor,
}: {
  taskId: number;
  itemId: string;
  done: boolean;
  actor: TaskActor;
}): Promise<{ task: Task }> {
  const task = await loadTaskForPhoto(taskId, actor);

  const checklist = task.checklist || [];
  const idx = checklist.findIndex((it) => it.id === itemId);
  if (idx === -1) {
    throw new TaskServiceError(404, "Пункт чек-листа не найден");
  }
  if (isQuestionItem(checklist[idx])) {
    // Вопрос закрывается только ответом; «снять» — то же, что убрать ответ.
    if (done) throw new TaskServiceError(400, "Это вопрос — выберите ответ из списка");
    return setChecklistItemAnswer({ taskId, itemId, answer: null, actor });
  }
  if (itemNeedsPhoto(checklist[idx])) {
    throw new TaskServiceError(400, "К этому пункту нужно фото");
  }
  assertItemsEditable(task);
  if (Boolean(checklist[idx].done) === done) {
    return { task };
  }

  const newChecklist = checklist.map((it, i) => (i === idx ? { ...it, done } : it));
  const updatedTask = await storage.updateTask(taskId, { checklist: newChecklist });
  if (!updatedTask) {
    throw new TaskServiceError(500, "Ошибка обновления задачи");
  }

  publishToCompany(updatedTask.companyId, { type: "tasks", taskId });
  return { task: updatedTask };
}

/** Выполненную и отправленную на проверку задачу пункты не меняют. */
function assertItemsEditable(task: Task): void {
  if (task.isCompleted) {
    throw new TaskServiceError(409, "Задача уже выполнена — пункты не меняются");
  }
  if (task.verificationStatus === "submitted") {
    throw new TaskServiceError(409, "Задача на проверке — пункты не меняются, пока её не примут или не вернут");
  }
}

/**
 * Ответ на свой вопрос задачи («Кто заполняет?» → «Лариса»): засчитывается
 * только один из вариантов, и пункт становится выполненным. null — убрать
 * ответ, вопрос снова ждёт. Права и запреты — как у отметки пункта.
 */
export async function setChecklistItemAnswer({
  taskId,
  itemId,
  answer,
  actor,
}: {
  taskId: number;
  itemId: string;
  answer: string | null;
  actor: TaskActor;
}): Promise<{ task: Task }> {
  const task = await loadTaskForPhoto(taskId, actor);

  const checklist = task.checklist || [];
  const idx = checklist.findIndex((it) => it.id === itemId);
  if (idx === -1) {
    throw new TaskServiceError(404, "Пункт чек-листа не найден");
  }
  const item = checklist[idx];
  if (!isQuestionItem(item)) {
    throw new TaskServiceError(400, "У этого пункта нет вариантов ответа");
  }
  const value = answer === null ? null : validAnswer(item, answer);
  if (answer !== null && value === null) {
    throw new TaskServiceError(400, "Такого варианта ответа нет — выберите из списка");
  }
  assertItemsEditable(task);
  if ((item.answer ?? null) === value && Boolean(item.done) === (value !== null)) {
    return { task };
  }

  const newChecklist = checklist.map((it, i) => {
    if (i !== idx) return it;
    const { answer: _old, ...rest } = it;
    return value === null ? { ...rest, done: false } : { ...rest, answer: value, done: true };
  });
  const updatedTask = await storage.updateTask(taskId, { checklist: newChecklist });
  if (!updatedTask) {
    throw new TaskServiceError(500, "Ошибка обновления задачи");
  }

  publishToCompany(updatedTask.companyId, { type: "tasks", taskId });
  return { task: updatedTask };
}
