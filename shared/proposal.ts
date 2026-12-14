/**
 * Коммерческое предложение (КП) с лендинга: форма, рекомендуемый тариф и
 * расчёт стоимости. Одна логика для формы на лендинге (строка-предпросмотр)
 * и сервера (PDF, server/proposal): сумма считается той же priceBreakdown,
 * что и страница оплаты (/admin/billing), поэтому КП и оплата не расходятся.
 * Без серверных и браузерных зависимостей.
 */
import { z } from "zod";
import { PLAN_IDS, PLANS, type PlanId } from "./plans";
import {
  formatRub,
  isValidInn,
  monthlyRate,
  monthsFor,
  periodSavings,
  priceBreakdown,
  priceFor,
  type BillingMonths,
  type PaidPlanId,
  type PlanPrice,
  type PricePromotion,
} from "./billing";

/** POST: JSON формы → PDF (application/pdf), ошибки — JSON. */
export const PROPOSAL_PATH = "/api/public/proposal";
/** Сколько дней действует предложение. */
export const PROPOSAL_VALID_DAYS = 30;
export const PROPOSAL_COMPANY_MAX = 120;
export const PROPOSAL_MAX_EMPLOYEES = 100_000;
export const PROPOSAL_MAX_LOCATIONS = 10_000;
/** Куда ведёт QR в PDF: метки, чтобы в Метрике были видны переходы из КП. */
export const PROPOSAL_QR_URL = "https://tasksflow.ru/?utm_source=kp&utm_medium=pdf";

/** Число из поля формы: число или строка из цифр; пусто — нет значения. */
const wholeNumber = (v: unknown) => {
  if (typeof v === "string") {
    const s = v.replace(/\s+/g, "");
    if (!s) return undefined;
    return /^\d+$/.test(s) ? Number(s) : Number.NaN;
  }
  return v ?? undefined;
};

const countField = (message: string, max: number) =>
  z.preprocess(wholeNumber, z.number({ required_error: message, invalid_type_error: message }).int(message).min(1, message).max(max, message));

/**
 * Управляющие символы (перевод строки, табуляция, NUL…) — пробелом, одинокие
 * половинки суррогатных пар — долой: на них падает encodeURIComponent в имени файла.
 */
export function stripControls(raw: string): string {
  let out = "";
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    if (code < 32 || code === 127) {
      out += " ";
    } else if (code >= 0xd800 && code <= 0xdbff) {
      const next = raw.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) out += raw[i] + raw[++i];
    } else if (code < 0xdc00 || code > 0xdfff) {
      out += raw[i];
    }
  }
  return out;
}

/** Название: без управляющих символов и лишних пробелов, прямые кавычки — «ёлочки». */
export function cleanCompanyName(raw: string): string {
  return stripControls(raw)
    .replace(/\s+/g, " ")
    .trim()
    .replace(/"([^"]*)"/g, "«$1»");
}

export const proposalInputSchema = z.object({
  company: z
    .string({ required_error: "Укажите название компании", invalid_type_error: "Укажите название компании" })
    .transform(cleanCompanyName)
    .pipe(
      z
        .string()
        .min(1, "Укажите название компании")
        .max(PROPOSAL_COMPANY_MAX, `Название — не длиннее ${PROPOSAL_COMPANY_MAX} символов`),
    ),
  employees: countField("Укажите число сотрудников — от 1 до 100 000", PROPOSAL_MAX_EMPLOYEES),
  // Точек по умолчанию — одна: пустое поле не ошибка.
  locations: z.preprocess((v) => wholeNumber(v) ?? 1, countField("Укажите число точек — от 1 до 10 000", PROPOSAL_MAX_LOCATIONS)),
  inn: z
    .string({ invalid_type_error: "Проверьте ИНН: 10 цифр у организации, 12 — у ИП" })
    .optional()
    .nullable()
    .transform((v) => (v ?? "").replace(/\s+/g, "") || undefined)
    .refine((v) => v === undefined || isValidInn(v), "Проверьте ИНН: 10 цифр у организации, 12 — у ИП"),
});
export type ProposalInput = z.infer<typeof proposalInputSchema>;

/**
 * Рекомендуемый тариф — по лимитам shared/plans.ts: самый младший, где
 * хватает места на всех людей компании, а если точек несколько — тот, где
 * они есть («Премиум»).
 */
export function recommendPlan(employees: number, locations: number): PlanId {
  const fits = (id: PlanId) => {
    const plan = PLANS[id];
    return (plan.maxUsers === null || employees <= plan.maxUsers) && (locations <= 1 || plan.locations);
  };
  return PLAN_IDS.find(fits) ?? "business";
}

export type ProposalPeriod = {
  months: BillingMonths;
  /** Цена срока без акции. */
  listRub: number;
  /** К оплате — priceBreakdown, как на странице оплаты: акция учтена, промокодов и баллов в КП нет. */
  amountRub: number;
  /** В пересчёте на месяц и на человека в месяц (без округления). */
  perMonthRub: number;
  perSeatRub: number;
  /** Выгода против помесячной оплаты (с акцией) — как метка срока на странице оплаты. */
  savings: { percent: number; rub: number } | null;
};

export type ProposalQuote = {
  plan: PlanId;
  employees: number;
  locations: number;
  /** free — «Бесплатный», 0 ₽; paid — есть цены; on-request — онлайн-цены нет, по запросу. */
  kind: "free" | "paid" | "on-request";
  /** Сроки оплаты по возрастанию; у free и on-request — пусто. */
  periods: ProposalPeriod[];
  promotion: { title: string; percent: number; endsAt: number } | null;
  /** Для «Бесплатного»: следующий тариф и его цена в месяц (с акцией), если она есть. */
  next: { plan: PaidPlanId; monthlyRub: number } | null;
};

/** Сумма для компании без промокодов и баллов — как её покажет страница оплаты. */
function amountFor(listRub: number, promotion: PricePromotion | null): number {
  return priceBreakdown({ listRub, promotion, code: null, lifetimes: [], pointsAvailable: 0 }).amountRub;
}

export function proposalQuote(input: {
  employees: number;
  locations: number;
  prices: readonly PlanPrice[];
  /** Действующая акция (pickPromotion) или null. */
  promotion: PricePromotion | null;
}): ProposalQuote {
  const { employees, locations, prices, promotion } = input;
  const plan = recommendPlan(employees, locations);
  const promo = promotion ? { title: promotion.title, percent: promotion.percent, endsAt: promotion.endsAt } : null;
  const base = { plan, employees, locations };
  if (plan === "start") {
    const rate = monthlyRate(prices, "team");
    return {
      ...base,
      kind: "free",
      periods: [],
      promotion: null,
      next: rate !== null ? { plan: "team", monthlyRub: amountFor(Math.round(rate), promotion) } : null,
    };
  }
  const months = monthsFor(prices, plan);
  if (!months.length) return { ...base, kind: "on-request", periods: [], promotion: null, next: null };
  const withPromotion = (rub: number) => amountFor(rub, promotion);
  const periods = months.map((m): ProposalPeriod => {
    const listRub = priceFor(prices, plan, m)!;
    const amountRub = withPromotion(listRub);
    return {
      months: m,
      listRub,
      amountRub,
      perMonthRub: amountRub / m,
      perSeatRub: amountRub / m / employees,
      savings: periodSavings(prices, plan, m, withPromotion),
    };
  });
  return { ...base, kind: "paid", periods, promotion: promo, next: null };
}

/** Самый короткий срок: его цена — «в месяц» в сводке. */
export function basePeriod(quote: ProposalQuote): ProposalPeriod | null {
  return quote.periods[0] ?? null;
}

/** «82,50 ₽», «990 ₽», «меньше 1 ₽» — цена на человека в месяц. */
export function perSeatLabel(rub: number): string {
  if (rub <= 0) return formatRub(0);
  if (rub < 1) return "меньше 1 ₽";
  if (rub >= 100 || Number.isInteger(rub)) return formatRub(Math.round(rub));
  return `${rub.toFixed(2).replace(".", ",")} ₽`;
}

const plural = (n: number, one: string, few: string, many: string) => {
  const mod10 = n % 10;
  const mod100 = n % 100;
  if (mod10 === 1 && mod100 !== 11) return one;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return few;
  return many;
};

/** «1 200» — разряды неразрывным пробелом, как в formatRub. */
const digits = (n: number) => String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, " ");

/** «12 сотрудников», «1 точка». */
export function employeesLabel(n: number): string {
  return `${digits(n)} ${plural(n, "сотрудник", "сотрудника", "сотрудников")}`;
}

export function locationsLabel(n: number): string {
  return `${digits(n)} ${plural(n, "точка", "точки", "точек")}`;
}

/** Строка-предпросмотр под формой: тариф и цена, как в PDF. */
export function quoteSummary(quote: ProposalQuote): string {
  const name = `«${PLANS[quote.plan].name}»`;
  if (quote.kind === "free") return `Тариф ${name} — 0 ₽, без срока`;
  if (quote.kind === "on-request") return `Тариф ${name} — стоимость по запросу`;
  const p = basePeriod(quote)!;
  const month = p.months === 1 ? `${formatRub(p.amountRub)} в месяц` : `${formatRub(Math.round(p.perMonthRub))} в месяц при оплате за ${p.months} мес.`;
  return `Тариф ${name} — ${month}, ${perSeatLabel(p.perSeatRub)} на сотрудника`;
}
