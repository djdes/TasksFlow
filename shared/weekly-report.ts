/**
 * «Итоги недели» — общее для сервера и кабинета: какая неделя прошлая,
 * как её подписать и по какой ссылке «Отчёты» откроют ровно её.
 * Расчёт и рассылка — server/services/weekly-report.ts.
 */
import { dayOfWeek, isDay, shiftDay } from "./day";

/** Понедельник недели, в которую попадает день (YYYY-MM-DD). */
export function weekStart(day: string): string {
  return shiftDay(day, -((dayOfWeek(day) + 6) % 7));
}

/** Прошлая неделя, пн–вс, относительно today. */
export function previousWeek(today: string): { from: string; to: string } {
  const monday = weekStart(today);
  return { from: shiftDay(monday, -7), to: shiftDay(monday, -1) };
}

const MONTHS_GENITIVE = [
  "января", "февраля", "марта", "апреля", "мая", "июня",
  "июля", "августа", "сентября", "октября", "ноября", "декабря",
];

const MONTHS_SHORT = ["янв", "фев", "мар", "апр", "мая", "июн", "июл", "авг", "сен", "окт", "ноя", "дек"];

/**
 * «7–13 декабря», «30 ноября – 6 декабря», «29 декабря 2025 – 4 января 2026»;
 * short — «7–13 дек» для кнопки периода в «Отчётах».
 */
export function periodLabel(from: string, to: string, opts: { short?: boolean } = {}): string {
  const months = opts.short ? MONTHS_SHORT : MONTHS_GENITIVE;
  const [fy, fm, fd] = from.split("-").map(Number);
  const [ty, tm, td] = to.split("-").map(Number);
  if (from === to) return `${fd} ${months[fm - 1]}`;
  if (fy !== ty && !opts.short) return `${fd} ${months[fm - 1]} ${fy} – ${td} ${months[tm - 1]} ${ty}`;
  if (fm !== tm || fy !== ty) return `${fd} ${months[fm - 1]} – ${td} ${months[tm - 1]}`;
  return `${fd}–${td} ${months[tm - 1]}`;
}

/** «Отчёты» → «Сводка» за этот период (Reports.tsx читает from и to из адреса). */
export function reportsPeriodPath(from: string, to: string): string {
  return `/reports?tab=summary&from=${from}&to=${to}`;
}

/** Период из адреса «Отчётов»; нет или не дни — null. */
export function readPeriodParams(search: string): { from: string; to: string } | null {
  const q = new URLSearchParams(search);
  const from = q.get("from");
  const to = q.get("to");
  return isDay(from) && isDay(to) && from <= to ? { from, to } : null;
}
