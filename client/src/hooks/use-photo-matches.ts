import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { PHOTO_MATCHES_PATH, parsePhotoMatches, photoMatchesByTask, type PhotoMatch } from "@shared/photo-match";

const NONE: ReadonlyMap<number, PhotoMatch[]> = new Map();

/**
 * Пометки «фото похоже на прежнее» по задачам: taskId → список.
 * Сервер отдаёт их только тем, кто может принять задачу; enabled — чтобы
 * сотрудник без права проверки не делал лишний запрос. Ошибка или старый
 * ответ — пустая карта, страница работает как без пометок. poll — «На
 * проверке»: очередь там опрашивается раз в 30 с, пометки — вместе с ней.
 */
export function usePhotoMatches(enabled: boolean, { poll = false }: { poll?: boolean } = {}): ReadonlyMap<number, PhotoMatch[]> {
  const { data } = useQuery<unknown>({
    queryKey: [PHOTO_MATCHES_PATH],
    enabled,
    staleTime: 30_000,
    refetchInterval: poll ? 30_000 : false,
    retry: false,
  });
  return useMemo(() => (enabled && data ? photoMatchesByTask(parsePhotoMatches(data)) : NONE), [data, enabled]);
}
