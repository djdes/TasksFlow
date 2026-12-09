/**
 * Вопросы и ответы главной. Отдельным файлом без React: их показывает лендинг
 * (pages/LandingPage.tsx) и отдаёт /llms.txt (server/llms-txt.ts) — текст один.
 * Ответ про цену (priceAnswer) зависит от цен и акции: его добавляют лендинг и
 * разметка FAQPage главной (public/seo.ts) — одним текстом. Ответ про контакты
 * лендинг добавляет сам: почта известна только в браузере.
 */
import { PLANS } from "@shared/plans";
import { formatRub, monthlyRate, type PlanPrice, type PricePromotion } from "@shared/billing";

export const LANDING_FAQ: ReadonlyArray<{ q: string; a: string }> = [
  { q: "Нужно ли что-то устанавливать?", a: "Нет. TasksFlow открывается в браузере и на телефоне. Регистрация — за секунду: введите телефон или email." },
  { q: "А сотрудникам сложно разобраться?", a: "Нет. Сотрудник видит простой список задач на день, отмечает «готово» и прикладывает фото. Учить никого не нужно." },
  { q: "Как сотрудники входят?", a: "По телефону без пароля или по QR-коду от руководителя — в один тап." },
  { q: "Подходит для выездных бригад?", a: "Да, для этого и создано: фото-отчёты с объекта, задачи на день, контроль без звонков." },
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
