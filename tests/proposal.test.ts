/**
 * Коммерческое предложение с лендинга: тариф по людям и точкам, сумма —
 * той же priceBreakdown, что у страницы оплаты, проверка формы, PDF
 * (свой генератор, текст — глифы Identity-H, читаем через ToUnicode), имя
 * файла по RFC 5987, ошибки JSON и лимит частоты. БД не нужна: цены, акции
 * и DaData подменены.
 */
import express from "express";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { DEFAULT_PRICES, formatRub, priceBreakdown, priceFor, type PlanPrice, type PricePromotion } from "@shared/billing";
import { PLANS } from "@shared/plans";
import {
  employeesLabel,
  locationsLabel,
  perSeatLabel,
  PROPOSAL_PATH,
  proposalInputSchema,
  proposalQuote,
  quoteSummary,
  recommendPlan,
} from "@shared/proposal";
import { setap, SETAP, SETAP_SITE } from "@shared/setap";
import { setap as promoSetap } from "../script/promo/setap";
import { lookupPartyCard, mapPartyCard } from "../server/billing/dadata";
import { pdfToText } from "../server/job-description/pdf-text";
import { buildProposalDraft, contentDisposition, proposalFilename, proposalNumber, rfc5987, type ProposalDeps } from "../server/proposal/draft";
import { companyTitle, planIncludes, renderProposalPdf } from "../server/proposal/pdf";
import { registerProposalRoutes } from "../server/routes/proposal";
import { checkProposalForm, digitsOnly, EMPTY_PROPOSAL_FORM, filenameFromDisposition } from "../client/src/public/landing/proposal-form";

const NBSP = "\u00a0";
const NOW = Math.floor(Date.UTC(2026, 11, 14, 9) / 1000);
const PRICES: PlanPrice[] = [
  { plan: "team", months: 1, priceRub: 990 },
  { plan: "team", months: 3, priceRub: 2790 },
  { plan: "team", months: 12, priceRub: 9900 },
  { plan: "business", months: 1, priceRub: 2990 },
  { plan: "business", months: 12, priceRub: 29900 },
];
const PROMO: PricePromotion = { id: 7, title: "Зимняя акция", percent: 20, startsAt: NOW - 3600, endsAt: NOW + 10 * 86400 };

const party = {
  value: 'ООО "РОМАШКА"',
  data: {
    type: "LEGAL" as const,
    inn: "7707083893",
    kpp: "773601001",
    name: { short_with_opf: 'ООО "РОМАШКА"', full_with_opf: 'ОБЩЕСТВО С ОГРАНИЧЕННОЙ ОТВЕТСТВЕННОСТЬЮ "РОМАШКА"' },
    address: { value: "г Москва, ул Вавилова, д 19", unrestricted_value: "117312, г Москва, ул Вавилова, д 19" },
  },
};
const dadataOk = () => vi.fn().mockResolvedValue(new Response(JSON.stringify({ suggestions: [party] }), { status: 200 }));

function deps(over: Partial<ProposalDeps> = {}): ProposalDeps {
  return {
    prices: async () => PRICES,
    promotions: async () => [],
    dadataKey: () => null,
    now: () => NOW,
    suffix: () => "7F3A",
    contactEmail: () => "support@tasksflow.ru",
    seller: () => ({ name: "ИП Иванов Иван Иванович", inn: "500100732259" }),
    vatNote: () => "НДС не облагается",
    ...over,
  };
}

async function pdfFor(raw: Record<string, unknown>, over: Partial<ProposalDeps> = {}) {
  const draft = await buildProposalDraft(proposalInputSchema.parse(raw), deps(over));
  return { draft, pdf: renderProposalPdf(draft) };
}

/** Целостность PDF: заголовок, xref указывает на объекты, шрифты вшиты с ToUnicode. */
function checkPdf(pdf: Buffer) {
  const text = pdf.toString("latin1");
  expect(text.startsWith("%PDF-1.7")).toBe(true);
  expect(text.trimEnd().endsWith("%%EOF")).toBe(true);
  const startxref = Number(/startxref\n(\d+)/.exec(text)![1]);
  expect(text.slice(startxref, startxref + 4)).toBe("xref");
  const entries = text.slice(startxref).split("\n").filter((l) => / 00000 n $/.test(l));
  entries.forEach((line, i) => {
    const offset = Number(line.slice(0, 10));
    expect(text.slice(offset, offset + `${i + 1} 0 obj`.length)).toBe(`${i + 1} 0 obj`);
  });
  expect(text).toContain("/FontFile2");
  expect(text).toContain("/ToUnicode");
  return text;
}

const pages = (raw: string) => raw.match(/\/Type \/Page\b(?!s)/g)?.length ?? 0;
/** Текст PDF одной строкой: переносы строк и разбивка на куски не мешают поиску. */
const flat = (pdf: Buffer) => pdfToText(pdf).replace(/\s+/g, " ");

describe("КП: тариф по числу людей и точек", () => {
  it("лимиты shared/plans.ts: до 5 — «Бесплатный», до 30 — «Стандарт», дальше и с точками — «Премиум»", () => {
    expect(recommendPlan(1, 1)).toBe("start");
    expect(recommendPlan(PLANS.start.maxUsers!, 1)).toBe("start");
    expect(recommendPlan(PLANS.start.maxUsers! + 1, 1)).toBe("team");
    expect(recommendPlan(PLANS.team.maxUsers!, 1)).toBe("team");
    expect(recommendPlan(PLANS.team.maxUsers! + 1, 1)).toBe("business");
    // Несколько точек есть только в «Премиуме» — даже у маленькой команды.
    expect(recommendPlan(3, 2)).toBe("business");
    expect(recommendPlan(100_000, 1)).toBe("business");
  });

  it("сумма каждого срока — priceBreakdown, как на странице оплаты (с акцией и без)", () => {
    for (const promotion of [null, PROMO]) {
      const quote = proposalQuote({ employees: 12, locations: 1, prices: PRICES, promotion });
      expect(quote.kind).toBe("paid");
      expect(quote.plan).toBe("team");
      expect(quote.periods.map((p) => p.months)).toEqual([1, 3, 12]);
      for (const p of quote.periods) {
        const listRub = priceFor(PRICES, "team", p.months)!;
        const billing = priceBreakdown({ listRub, promotion, code: null, lifetimes: [], pointsAvailable: 0 });
        expect(p.listRub).toBe(listRub);
        expect(p.amountRub).toBe(billing.amountRub);
        expect(p.perMonthRub).toBeCloseTo(billing.amountRub / p.months, 6);
        expect(p.perSeatRub).toBeCloseTo(billing.amountRub / p.months / 12, 6);
      }
      expect(quote.promotion).toEqual(promotion ? { title: PROMO.title, percent: 20, endsAt: PROMO.endsAt } : null);
    }
    const promo = proposalQuote({ employees: 24, locations: 1, prices: PRICES, promotion: PROMO });
    expect(promo.periods.map((p) => p.amountRub)).toEqual([792, 2232, 7920]);
    // Выгода срока — против помесячной оплаты с той же акцией.
    expect(promo.periods[2].savings).toEqual({ rub: 792 * 12 - 7920, percent: expect.any(Number) });
    expect(promo.periods[0].savings).toBeNull();
  });

  it("«Бесплатный» — честно 0 ₽ и цена следующего тарифа; без онлайн-цены — по запросу", () => {
    const free = proposalQuote({ employees: 4, locations: 1, prices: PRICES, promotion: PROMO });
    expect(free).toMatchObject({ plan: "start", kind: "free", periods: [], next: { plan: "team", monthlyRub: 792 } });
    expect(quoteSummary(free)).toBe(`Тариф «Бесплатный» — 0${NBSP}₽, без срока`);
    const onRequest = proposalQuote({ employees: 80, locations: 3, prices: PRICES.filter((p) => p.plan === "team"), promotion: null });
    expect(onRequest).toMatchObject({ plan: "business", kind: "on-request", periods: [] });
    expect(quoteSummary(onRequest)).toBe("Тариф «Премиум» — стоимость по запросу");
    expect(quoteSummary(proposalQuote({ employees: 12, locations: 1, prices: DEFAULT_PRICES, promotion: null }))).toBe(
      `Тариф «Стандарт» — 990${NBSP}₽ в месяц, 82,50${NBSP}₽ на сотрудника`,
    );
  });

  it("на сотрудника: копейки до 100 ₽, дальше — целые; подписи с падежами", () => {
    expect(perSeatLabel(82.5)).toBe(`82,50${NBSP}₽`);
    expect(perSeatLabel(33)).toBe(`33${NBSP}₽`);
    expect(perSeatLabel(150.4)).toBe(`150${NBSP}₽`);
    expect(perSeatLabel(0.4)).toBe(`меньше 1${NBSP}₽`);
    expect(perSeatLabel(0)).toBe(`0${NBSP}₽`);
    // Число и слово — неразрывным пробелом, разряды — тоже (как formatRub).
    expect([1, 2, 5, 11, 21, 1200].map(employeesLabel)).toEqual(
      ["1 сотрудник", "2 сотрудника", "5 сотрудников", "11 сотрудников", "21 сотрудник", "1 200 сотрудников"].map((s) => s.replace(/ /g, NBSP)),
    );
    expect([1, 3, 18].map(locationsLabel)).toEqual(["1 точка", "3 точки", "18 точек"].map((s) => s.replace(/ /g, NBSP)));
  });
});

describe("КП: проверка формы", () => {
  it("название обязательно и не длиннее 120 символов; кавычки — «ёлочки»", () => {
    const bad = (raw: Record<string, unknown>) => {
      const r = proposalInputSchema.safeParse(raw);
      return r.success ? null : { field: r.error.issues[0].path[0], message: r.error.issues[0].message };
    };
    expect(bad({ employees: 3 })).toEqual({ field: "company", message: "Укажите название компании" });
    expect(bad({ company: "   ", employees: 3 })).toEqual({ field: "company", message: "Укажите название компании" });
    expect(bad({ company: "я".repeat(121), employees: 3 })?.message).toMatch(/120/);
    expect(proposalInputSchema.parse({ company: "я".repeat(120), employees: 3 }).company).toHaveLength(120);
    expect(proposalInputSchema.parse({ company: '  ООО   "Ромашка"\n', employees: 3 }).company).toBe("ООО «Ромашка»");
  });

  it("сотрудники — целое от 1; точек по умолчанию одна; ИНН необязателен, но с контрольной цифрой", () => {
    const parse = (raw: Record<string, unknown>) => proposalInputSchema.safeParse({ company: "Ромашка", ...raw });
    for (const employees of [undefined, "", 0, -1, 2.5, "12a", 100_001]) {
      const r = parse({ employees });
      expect(r.success, String(employees)).toBe(false);
      if (!r.success) expect(r.error.issues[0].path[0]).toBe("employees");
    }
    expect(parse({ employees: " 12 " })).toMatchObject({ success: true, data: { employees: 12, locations: 1 } });
    expect(parse({ employees: 12, locations: "" })).toMatchObject({ success: true, data: { locations: 1 } });
    expect(parse({ employees: 12, locations: 0 }).success).toBe(false);
    expect(parse({ employees: 12, inn: "7707083894" }).success).toBe(false);
    expect(parse({ employees: 12, inn: "7707 083 893" })).toMatchObject({ success: true, data: { inn: "7707083893" } });
    expect(parse({ employees: 12, inn: "" })).toMatchObject({ success: true, data: { inn: undefined } });
    expect(parse({ employees: 12, inn: null })).toMatchObject({ success: true, data: { inn: undefined } });
  });

  it("форма на лендинге: та же схема, поле с ошибкой; только цифры в числовых полях", () => {
    expect(checkProposalForm(EMPTY_PROPOSAL_FORM)).toEqual({ ok: false, field: "company", message: "Укажите название компании" });
    expect(checkProposalForm({ ...EMPTY_PROPOSAL_FORM, company: "Ромашка" })).toMatchObject({ ok: false, field: "employees" });
    expect(checkProposalForm({ ...EMPTY_PROPOSAL_FORM, company: "Ромашка", employees: "12", inn: "123" })).toMatchObject({ ok: false, field: "inn" });
    expect(checkProposalForm({ company: "Ромашка", employees: "12", locations: "", inn: "" })).toEqual({
      ok: true,
      data: { company: "Ромашка", employees: 12, locations: 1, inn: undefined },
    });
    expect(digitsOnly("12 3a4-5", 4)).toBe("1234");
  });
});

describe("КП: PDF", () => {
  it("A4 на 2 страницы, имя компании, номер и срок, цены — как в расчёте; без прозрачности", async () => {
    const { draft, pdf } = await pdfFor({ company: "Кофейня «Зерно»", employees: 12, locations: 1 }, { promotions: async () => [PROMO] });
    const raw = checkPdf(pdf);
    expect(raw).toContain("/MediaBox [0 0 595.276 841.89]");
    expect(pages(raw)).toBe(2);
    // Мягкие маски и прозрачность iPhone рисует серыми плашками.
    expect(raw).not.toMatch(/\/SMask|\/ExtGState|\/CA\s|\/ca\s/);
    // Обычное и жирное начертание DejaVu — подмножества шрифтов.
    expect(raw).toMatch(/\/BaseFont \/[A-Z]{6}\+DejaVuSans\b/);
    expect(raw).toMatch(/\/BaseFont \/[A-Z]{6}\+DejaVuSans-Bold\b/);

    const text = flat(pdf);
    expect(draft.number).toBe("КП-20261214-7F3A");
    expect(text).toContain("Коммерческое предложение");
    expect(text).toContain("для «Кофейня „Зерно“»");
    expect(text).toContain("№ КП-20261214-7F3A от 14 декабря 2026 г.");
    expect(text).toContain("Действительно 30 дней — до 13 января 2027 г.");
    expect(text).toContain("Руководителю сообщают, что всё сделано, а при проверке оказывается, что нет.");
    // WeSetup в PDF — «СЕТАП» и рядом сайт.
    expect(text).toContain(`${SETAP} (${SETAP_SITE})`);
    expect(text).not.toContain("WeSetup");
    expect(text).toContain("Что входит в тариф «Стандарт»");
    expect(text).toContain("Как начать");
    for (const p of draft.quote.periods) expect(text).toContain(formatRub(p.amountRub).replace(/\u00a0/g, " "));
    expect(text).toContain("−20 % до 24 декабря");
    expect(text).toContain("Без акции — 990 ₽ за 1 месяц");
    expect(text).toContain("НДС не облагается");
    expect(text).toContain("tasksflow.ru/demo");
    expect(text).toContain("support@tasksflow.ru");
    expect(text).toContain("Исполнитель: ИП Иванов Иван Иванович, ИНН 500100732259");
    expect(text).toContain("стр. 2 из 2");
  });

  it("QR — модули прямоугольниками одним путём, без картинок", async () => {
    const { pdf } = await pdfFor({ company: "Ромашка", employees: 12 });
    const raw = pdf.toString("latin1");
    expect(raw).not.toContain("/Subtype /Image");
  });

  it("«Бесплатный»: 0 ₽ и цена «Стандарта»; «Премиум» без онлайн-цены — по запросу", async () => {
    const free = flat((await pdfFor({ company: "Пекарня у дома", employees: 4 })).pdf);
    expect(free).toContain("«Бесплатный»");
    expect(free).toContain("Без срока 0 ₽");
    expect(free).toContain("Когда в компании станет больше 5 человек — тариф «Стандарт»: 990 ₽ в месяц.");
    const onRequest = flat(
      (await pdfFor({ company: "Склад-Логистик", employees: 80, locations: 3 }, { prices: async () => PRICES.filter((p) => p.plan === "team") })).pdf,
    );
    expect(onRequest).toContain("Стоимость тарифа «Премиум» рассчитаем под число точек и сотрудников");
    expect(onRequest).toContain("напишите на support@tasksflow.ru");
  });

  it("ИНН: с ключом DaData — полное название, КПП и адрес; без ключа — только ИНН; DaData упала — тоже ИНН", async () => {
    const fetchMock = dadataOk();
    const withKey = flat((await pdfFor({ company: "Ромашка", employees: 12, inn: "7707083893" }, { dadataKey: () => "key", fetch: fetchMock as never })).pdf);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(withKey).toContain("Заказчик: ОБЩЕСТВО С ОГРАНИЧЕННОЙ ОТВЕТСТВЕННОСТЬЮ «РОМАШКА», ИНН 7707083893, КПП 773601001, 117312, г Москва, ул Вавилова, д 19");

    const noKeyFetch = dadataOk();
    const noKey = flat((await pdfFor({ company: "Ромашка", employees: 12, inn: "7707083893" }, { fetch: noKeyFetch as never })).pdf);
    expect(noKeyFetch).not.toHaveBeenCalled();
    expect(noKey).toContain("Заказчик: ИНН 7707083893");
    expect(noKey).not.toContain("ОБЩЕСТВО");

    const down = vi.fn().mockRejectedValue(new Error("timeout"));
    const failed = flat((await pdfFor({ company: "Ромашка", employees: 12, inn: "7707083893" }, { dadataKey: () => "key", fetch: down as never })).pdf);
    expect(failed).toContain("Заказчик: ИНН 7707083893");

    // Без ИНН DaData не спрашиваем и «Заказчика» нет.
    const noInnFetch = dadataOk();
    const noInn = flat((await pdfFor({ company: "Ромашка", employees: 12 }, { dadataKey: () => "key", fetch: noInnFetch as never })).pdf);
    expect(noInnFetch).not.toHaveBeenCalled();
    expect(noInn).not.toContain("Заказчик");
  });

  it("самый длинный случай (120 символов, DaData, акция, «Премиум» с точками) — не больше 2 страниц", async () => {
    const company = `Сеть пекарен «Хлеб да соль» ${"и кофеен ".repeat(20)}`.slice(0, 120);
    const { pdf } = await pdfFor(
      { company, employees: 99_999, locations: 9_999, inn: "7707083893" },
      {
        dadataKey: () => "key",
        fetch: dadataOk() as never,
        promotions: async () => [PROMO],
        prices: async () => [...PRICES, { plan: "business", months: 3, priceRub: 8490 }, { plan: "business", months: 6, priceRub: 15990 }],
      },
    );
    const raw = checkPdf(pdf);
    expect(pages(raw)).toBe(2);
    expect(flat(pdf)).toContain("99 999 сотрудников");
  });

  it("название после «для»: с формой собственности — как есть, иначе «ёлочки» с вложенными „лапками“", () => {
    expect(companyTitle("ООО «Ромашка»")).toBe("ООО «Ромашка»");
    expect(companyTitle("ИП Иванов И. И.")).toBe("ИП Иванов И. И.");
    expect(companyTitle("Пекарня у дома")).toBe("«Пекарня у дома»");
    expect(companyTitle("«Ромашка»")).toBe("«Ромашка»");
    expect(companyTitle("Кофейня «Зерно»")).toBe("«Кофейня „Зерно“»");
  });

  it("что входит: пункты тарифа и младших, без чужого лимита людей", () => {
    const team = planIncludes("team");
    expect(team).toEqual(expect.arrayContaining(["До 30 сотрудников", "Задачи и чек-листы", "Фотоотчёты", "Напоминания сотрудникам"]));
    expect(team).not.toContain("До 5 сотрудников");
    const business = planIncludes("business");
    expect(business).toEqual(expect.arrayContaining(["Без лимита сотрудников", "Несколько точек", "Повторяющиеся задачи"]));
    expect(business.filter((f) => /^До \d+ сотрудников$/.test(f))).toEqual([]);
  });

  it("номер — дата по Москве; имя файла — кириллица в filename* (RFC 5987) и ASCII-запасное", () => {
    // 22:30 UTC 14 декабря — в Москве уже 15-е.
    expect(proposalNumber(Math.floor(Date.UTC(2026, 11, 14, 22, 30) / 1000), "A1B2")).toBe("КП-20261215-A1B2");
    const name = proposalFilename({ number: "КП-20261214-7F3A", company: 'Кафе "Ромашка": кухня/бар*  ' + "я".repeat(80) });
    expect(name.ascii).toBe("TasksFlow-KP-20261214-7F3A.pdf");
    expect(name.utf8.startsWith("КП TasksFlow — Кафе Ромашка кухня бар я")).toBe(true);
    expect(name.utf8).not.toMatch(/[\\/:*?"<>|]/);
    expect(name.utf8.length).toBeLessThanOrEqual("КП TasksFlow — .pdf".length + 60);
    // Эмодзи не режется пополам, одинокая половинка суррогатной пары выброшена: encodeURIComponent не падает.
    const emoji = proposalFilename({ number: "КП-20261214-7F3A", company: `${"я".repeat(59)}🍰 кафе \ud800` });
    expect(emoji.utf8).toBe(`КП TasksFlow — ${"я".repeat(59)}🍰.pdf`);
    expect(() => contentDisposition(emoji)).not.toThrow();
    expect(rfc5987("a'b(c)*")).toBe("a%27b%28c%29%2A");
    const header = contentDisposition({ ascii: "TasksFlow-KP-1.pdf", utf8: "КП TasksFlow — «Зерно».pdf" });
    expect(header).toBe(`attachment; filename="TasksFlow-KP-1.pdf"; filename*=UTF-8''${encodeURIComponent("КП TasksFlow — «Зерно».pdf")}`);
    // Кабинет на лендинге берёт кириллицу из filename*, без него — запасное имя.
    expect(filenameFromDisposition(header)).toBe("КП TasksFlow — «Зерно».pdf");
    expect(filenameFromDisposition('attachment; filename="TasksFlow-KP-1.pdf"')).toBe("TasksFlow-KP-1.pdf");
    expect(filenameFromDisposition("attachment; filename*=UTF-8''%E0%A4%A; filename=x.pdf")).toBe("x.pdf");
    expect(filenameFromDisposition(null)).toBeNull();
  });
});

describe("КП: DaData для предложения", () => {
  it("полное название с формой собственности, КПП организации, у ИП КПП нет", async () => {
    expect(mapPartyCard("7707083893", party)).toEqual({
      inn: "7707083893",
      name: "ОБЩЕСТВО С ОГРАНИЧЕННОЙ ОТВЕТСТВЕННОСТЬЮ «РОМАШКА»",
      kpp: "773601001",
      address: "117312, г Москва, ул Вавилова, д 19",
    });
    expect(
      mapPartyCard("500100732259", { value: "ИП Иванов Иван Иванович", data: { type: "INDIVIDUAL", kpp: "123", name: { full_with_opf: "Индивидуальный предприниматель Иванов Иван Иванович" } } }),
    ).toEqual({ inn: "500100732259", name: "Индивидуальный предприниматель Иванов Иван Иванович", kpp: null, address: null });
    expect(mapPartyCard("7707083893", { data: {} })).toBeNull();
    const fetchMock = dadataOk();
    expect(await lookupPartyCard("key", "7707083894", fetchMock as never)).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(await lookupPartyCard("key", "7707083893", fetchMock as never)).toMatchObject({ kpp: "773601001" });
    expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe("Token key");
  });

  it("СЕТАП: общий хелпер в shared, script/promo/setap.ts — реэкспорт", () => {
    expect(promoSetap).toBe(setap);
    expect(setap("С **WeSetup** и WeSetup")).toBe(`С **${SETAP}** (${SETAP_SITE}) и ${SETAP} (${SETAP_SITE})`);
  });
});

describe("POST /api/public/proposal", () => {
  function app(over: Partial<ProposalDeps> = {}, limit = { windowMs: 60_000, max: 100 }) {
    const a = express();
    a.use(express.json({ limit: "20kb" }));
    registerProposalRoutes(a, { deps: deps(over), limit });
    return a;
  }

  it("отдаёт PDF вложением: тип, имя файла по RFC 5987, имя компании внутри; без кэша", async () => {
    const res = await request(app())
      .post(PROPOSAL_PATH)
      .send({ company: "Кофейня «Зерно»", employees: "12", locations: "1", inn: "" })
      .buffer(true)
      .parse((r, cb) => {
        const chunks: Buffer[] = [];
        r.on("data", (c: Buffer) => chunks.push(c));
        r.on("end", () => cb(null, Buffer.concat(chunks)));
      });
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toBe("application/pdf");
    expect(res.headers["cache-control"]).toBe("no-store");
    const disposition = res.headers["content-disposition"];
    expect(disposition).toMatch(/^attachment; filename="TasksFlow-KP-20261214-7F3A\.pdf"; filename\*=UTF-8''/);
    expect(filenameFromDisposition(disposition)).toBe("КП TasksFlow — Кофейня «Зерно».pdf");
    const body = res.body as Buffer;
    expect(body.subarray(0, 5).toString("latin1")).toBe("%PDF-");
    expect(Number(res.headers["content-length"])).toBe(body.length);
    expect(flat(body)).toContain("для «Кофейня „Зерно“»");
  });

  it("эмодзи и битый UTF-16 в названии — всё равно PDF, а не 503", async () => {
    const res = await request(app()).post(PROPOSAL_PATH).send({ company: "Кафе \ud800 «Пирог» 🍰", employees: 3 });
    expect(res.status).toBe(200);
    expect(filenameFromDisposition(res.headers["content-disposition"])).toBe("КП TasksFlow — Кафе «Пирог» 🍰.pdf");
  });

  it("ошибки — JSON 400 с полем, не HTML: пустое название, нет людей, битый ИНН, битый JSON", async () => {
    const cases: Array<[unknown, string]> = [
      [{ employees: 5 }, "company"],
      [{ company: "Ромашка" }, "employees"],
      [{ company: "Ромашка", employees: 5, locations: "много" }, "locations"],
      [{ company: "Ромашка", employees: 5, inn: "1234567890" }, "inn"],
    ];
    for (const [body, field] of cases) {
      const res = await request(app()).post(PROPOSAL_PATH).send(body as object);
      expect(res.status).toBe(400);
      expect(res.headers["content-type"]).toMatch(/application\/json/);
      expect(res.body).toMatchObject({ field, message: expect.any(String) });
    }
    const broken = await request(app()).post(PROPOSAL_PATH).set("Content-Type", "application/json").send('{"company":');
    expect(broken.status).toBe(400);
    expect(broken.headers["content-type"]).toMatch(/application\/json/);
    expect(broken.body).toEqual({ message: "Проверьте поля формы" });
    const big = await request(app()).post(PROPOSAL_PATH).send({ company: "я".repeat(30_000), employees: 3 });
    expect(big.status).toBe(413);
    expect(big.headers["content-type"]).toMatch(/application\/json/);
  });

  it("цены не загрузились — JSON 503 без данных формы в ответе", async () => {
    const res = await request(app({ prices: async () => Promise.reject(new Error("db down")) }))
      .post(PROPOSAL_PATH)
      .send({ company: "Ромашка", employees: 12 });
    expect(res.status).toBe(503);
    expect(res.headers["content-type"]).toMatch(/application\/json/);
    expect(res.body.message).toMatch(/Не удалось подготовить предложение/);
    expect(JSON.stringify(res.body)).not.toContain("Ромашка");
  });

  it("лимит частоты: сверх окна — 429 JSON с понятным текстом", async () => {
    const limited = app({}, { windowMs: 60_000, max: 2 });
    const send = () => request(limited).post(PROPOSAL_PATH).send({ company: "Ромашка", employees: 3 });
    expect((await send()).status).toBe(200);
    expect((await send()).status).toBe(200);
    const res = await send();
    expect(res.status).toBe(429);
    expect(res.headers["content-type"]).toMatch(/application\/json/);
    expect(res.body).toEqual({ message: "Слишком много запросов. Повторите через несколько минут." });
    // Неверные данные тоже считаются: перебор не обходит лимит.
    expect((await request(limited).post(PROPOSAL_PATH).send({})).status).toBe(429);
  });
});
