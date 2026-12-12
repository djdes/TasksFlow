/**
 * Цели блока «Обзор» для Метрики и GA (`trackGoal` в analytics.ts — только
 * с согласием посетителя). В Метрике каждая заводится как «JavaScript-событие»
 * с этим идентификатором: Цели → Добавить цель → JavaScript-событие.
 */
export const PROMO_GOALS = {
  /** Видео запустили (один раз за загрузку страницы). */
  play: "promo_video_play",
  /** Видео досмотрели до конца. */
  end: "promo_video_end",
  /** «Начать бесплатно» на экране после видео. */
  cta: "promo_video_cta",
  /** Открыли листовку PDF. */
  leaflet: "promo_leaflet",
  /** Переключились на экраны сотрудника. */
  worker: "promo_role_worker",
} as const;
