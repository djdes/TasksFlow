import { randomBytes } from "node:crypto";
import { pickPromotion, type PlanPrice, type PricePromotion } from "@shared/billing";
import { PROPOSAL_QR_URL, PROPOSAL_VALID_DAYS, proposalQuote, stripControls, type ProposalInput, type ProposalQuote } from "@shared/proposal";
import { lookupPartyCard, type PartyCard } from "../billing/dadata";

/**
 * Коммерческое предложение с лендинга: «черновик» из формы, цен и акции —
 * всё, что нужно PDF (server/proposal/pdf.ts). Цены и акция — тем же путём,
 * что у страницы оплаты (billingStore.getPrices, pickPromotion по
 * activePromotions), сумма — priceBreakdown (shared/proposal.ts).
 * Данные формы нигде не сохраняются и не пишутся в лог.
 */

const DAY = 24 * 60 * 60;

export type ProposalClient = {
  inn: string;
  /** Полное название и адрес по ИНН (DaData); null — ключа нет или не нашли: в КП только ИНН. */
  card: PartyCard | null;
};

export type ProposalDraft = {
  /** «КП-20261214-7F3A»: дата по Москве и случайный хвост — данные не хранятся, номер — для ссылки в переписке. */
  number: string;
  issuedAt: number;
  validUntil: number;
  /** Название, как его ввели (cleanCompanyName). */
  company: string;
  client: ProposalClient | null;
  quote: ProposalQuote;
  site: string;
  email: string;
  qrUrl: string;
  /** «НДС не облагается» — та же строка, что в счетах (server/billing/legal.ts). */
  vatNote: string;
  /** Исполнитель — если реквизиты заданы (LEGAL_OPERATOR_NAME и _INN). */
  seller: { name: string; inn: string } | null;
};

export type ProposalDeps = {
  /** Цены тарифов — как у страницы оплаты (billingStore.getPrices). */
  prices: () => Promise<PlanPrice[]>;
  /** Включённые акции; действующую выбирает pickPromotion. */
  promotions: () => Promise<PricePromotion[]>;
  /** Ключ DaData; null — по ИНН ничего не ищем. */
  dadataKey: () => string | null;
  fetch?: typeof fetch;
  now?: () => number;
  /** Хвост номера (4 знака); в тестах — фиксированный. */
  suffix?: () => string;
  contactEmail: () => string;
  seller: () => { name: string; inn: string } | null;
  vatNote: () => string;
};

/** Сайт в тексте PDF — тот же, куда ведёт QR. */
export const PROPOSAL_SITE = new URL(PROPOSAL_QR_URL).host;

const moscowParts = (sec: number) => {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Moscow", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(
    new Date(sec * 1000),
  );
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return `${get("year")}${get("month")}${get("day")}`;
};

export function proposalNumber(issuedAt: number, suffix: string): string {
  return `КП-${moscowParts(issuedAt)}-${suffix}`;
}

const randomSuffix = () => randomBytes(2).toString("hex").toUpperCase();

export async function buildProposalDraft(input: ProposalInput, deps: ProposalDeps): Promise<ProposalDraft> {
  const now = (deps.now ?? (() => Math.floor(Date.now() / 1000)))();
  const key = input.inn ? deps.dadataKey() : null;
  const [prices, promotions, card] = await Promise.all([
    deps.prices(),
    deps.promotions(),
    input.inn && key ? lookupPartyCard(key, input.inn, deps.fetch) : Promise.resolve(null),
  ]);
  const quote = proposalQuote({
    employees: input.employees,
    locations: input.locations,
    prices,
    promotion: pickPromotion(promotions, now),
  });
  return {
    number: proposalNumber(now, (deps.suffix ?? randomSuffix)()),
    issuedAt: now,
    validUntil: now + PROPOSAL_VALID_DAYS * DAY,
    company: input.company,
    client: input.inn ? { inn: input.inn, card } : null,
    quote,
    site: PROPOSAL_SITE,
    email: deps.contactEmail(),
    qrUrl: PROPOSAL_QR_URL,
    vatNote: deps.vatNote(),
    seller: deps.seller(),
  };
}

/** Имя файла: ASCII — для заголовка, кириллица — в filename* (RFC 5987). */
export function proposalFilename(draft: Pick<ProposalDraft, "number" | "company">): { ascii: string; utf8: string } {
  const tail = draft.number.replace(/^КП-/, "");
  // Без символов, запрещённых в именах файлов Windows и macOS.
  const clean = stripControls(draft.company)
    .replace(/[\\/:*?"<>|]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  // По символам, а не по UTF-16: эмодзи не разрезается пополам.
  const name = Array.from(clean).slice(0, 60).join("").trim();
  return {
    ascii: `TasksFlow-KP-${tail.replace(/[^0-9A-Za-z-]/g, "")}.pdf`,
    utf8: `КП TasksFlow — ${name || tail}.pdf`,
  };
}

/** filename* по RFC 5987: encodeURIComponent оставляет ' ( ) *, а в attr-char их нет. */
export function rfc5987(value: string): string {
  return encodeURIComponent(value).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

export function contentDisposition(name: { ascii: string; utf8: string }): string {
  return `attachment; filename="${name.ascii}"; filename*=UTF-8''${rfc5987(name.utf8)}`;
}
