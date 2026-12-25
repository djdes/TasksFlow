import { PLANS } from "@shared/plans";

/**
 * Вопросы и ответы главной. Отдельным файлом без React: их показывает лендинг
 * (pages/LandingPage.tsx) и отдаёт /llms.txt (server/llms-txt.ts) — текст один.
 * Ответ про цену (priceAnswer) зависит от цен и акции: его добавляют лендинг и
 * разметка FAQPage главной (public/seo.ts) — одним текстом. Ответ про контакты
 * лендинг добавляет сам: почта известна только в браузере.
 * Тон деловой (B2B), как у блока «Обзор».
 */
import { formatRub, monthlyRate, type PlanPrice, type PricePromotion } from "@shared/billing";

export const LANDING_FAQ: ReadonlyArray<{ q: string; a: string }> = [
  { q: "Нужно ли что-то устанавливать?", a: "Нет. TasksFlow работает в браузере на компьютере и телефоне, для телефона есть приложение. Регистрация — по телефону или email." },
  { q: "Сложно ли сотрудникам разобраться?", a: "Нет. Сотрудник видит только свои задачи на день, отмечает выполнение и прикладывает фото. Обучение не требуется." },
  { q: "Как сотрудники входят?", a: "По номеру телефона и PIN-коду или по личному QR-коду от руководителя — без паролей." },
  { q: "Подходит ли для сети точек?", a: `Да. Руководитель видит выполнение задач по каждой точке на одном экране. Для сетей — тариф «${PLANS.business.name}»: без лимита сотрудников и несколько точек.` },
  { q: "Как работает интеграция с WeSetup?", a: "WeSetup (wesetup.ru) — сервис электронных журналов. После подключения задачи, принятые руководителем в TasksFlow, автоматически заносятся в журналы WeSetup — без ручного заполнения." },
];

/** «до 31 октября» — по Москве, одинаково на сервере и в браузере. */
export const promotionUntil = (p: PricePromotion) =>
  new Date((p.endsAt - 1) * 1000).toLocaleDateString("ru-RU", { timeZone: "Europe/Moscow", day: "numeric", month: "long" });

/** «Сколько стоит?» с настоящей ценой: «от 990 ₽ в месяц». */
export function priceAnswer(prices: readonly PlanPrice[], promotion: PricePromotion | null): string {
  const rates = (["team", "business"] as const).map((id) => monthlyRate(prices, id)).filter((r): r is number => r !== null);
  const from = rates.length ? ` — от ${formatRub(Math.round(Math.min(...rates)))} в месяц` : "";
  const sale = promotion ? ` Сейчас акция: −${promotion.percent} % на все тарифы до ${promotionUntil(promotion)}.` : "";
  return `Тариф «${PLANS.start.name}» — 0 ₽: до ${PLANS.start.maxUsers} сотрудников, без срока. Платные тарифы${from}, оплата картой или СБП прямо в кабинете, условия — в публичной оферте.${sale}`;
}

/** Вопросы главной для разметки FAQPage: те же тексты, что видит человек (без контактов). */
export function landingFaqWithPrice(prices: readonly PlanPrice[], promotion: PricePromotion | null): { q: string; a: string }[] {
  return [...LANDING_FAQ, { q: "Сколько стоит?", a: priceAnswer(prices, promotion) }];
}
