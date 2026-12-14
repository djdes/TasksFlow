import QRCode from "qrcode";
import { formatRub, periodLabel } from "@shared/billing";
import { PLAN_FEATURES, PLAN_IDS, PLANS, type PlanId } from "@shared/plans";
import { basePeriod, employeesLabel, locationsLabel, perSeatLabel, type ProposalQuote } from "@shared/proposal";
import { setap } from "@shared/setap";
import { OVERVIEW_TAGLINE, OVERVIEW_WHAT, OVERVIEW_WHY, richParts } from "../../client/src/public/landing/overview-content";
import { documentBoldFont, documentFont } from "../billing/documents";
import { PdfDocument, type Color, type RichRun } from "../billing/pdf/pdf";
import type { ProposalDraft } from "./draft";

/**
 * PDF коммерческого предложения: A4, две страницы, тот же генератор и
 * шрифт DejaVu, что у счетов и УПД (server/billing/pdf). Тексты «Решения» —
 * из блока «Обзор» лендинга (overview-content.ts): **важное** — жирным,
 * WeSetup — «СЕТАП (wesetup.ru)», как в ролике и листовке (shared/setap.ts).
 *
 * Только сплошные цвета, без прозрачности и теней: iPhone рисует мягкие
 * маски PDF серыми плашками поверх текста.
 */

// Палитра лендинга (как в листовке script/promo/leaflet.ts).
const INK = "#10142c";
const TEXT = "#33385a";
const MUTED = "#6b7090";
const PRIMARY = "#5566f6";
const PRIMARY_LIGHT = "#aab3fa";
const SOFT = "#eef0ff";
const SURFACE = "#f4f5fb";
const LINE = "#e3e6ef";
const GREEN = "#15803d";
const AMBER = "#f59e0b";
const AMBER_SOFT = "#fff6e6";

const M = 15;
const TOP = 12;
const CONTENT_TOP = 30;
const BOTTOM = 281;
const PT = 25.4 / 72;

/** «14 декабря 2026 г.» по Москве. */
const longDate = (sec: number) =>
  new Date(sec * 1000).toLocaleDateString("ru-RU", { timeZone: "Europe/Moscow", day: "numeric", month: "long", year: "numeric" });
/** Последний день акции: endsAt — начало следующего дня. */
const dayMonth = (sec: number) => new Date(sec * 1000).toLocaleDateString("ru-RU", { timeZone: "Europe/Moscow", day: "numeric", month: "long" });

/** Организационно-правовая форма в начале названия: «ООО «Ромашка»», «ИП Иванов И. И.». */
const LEGAL_FORM = /^(ООО|ОАО|ЗАО|ПАО|НАО|АО|ИП|НКО|АНО|ГУП|МУП|ФГУП|ГБУ|ГАУ|ГКУ|ФГБУ|МБУ|МАУ|МКУ|ТСЖ|СНТ|КФХ|СПК|ПК)\s/i;

/**
 * Название после «для»: с формой собственности — как есть («для ООО «Ромашка»»),
 * остальное — в «ёлочках», вложенные кавычки — „лапками“: «Кофейня „Зерно“».
 */
export function companyTitle(company: string): string {
  if (LEGAL_FORM.test(company) || /^«[^«»]*»$/.test(company)) return company;
  return `«${company.replace(/«/g, "„").replace(/»/g, "“")}»`;
}

/** Что входит в тариф: его пункты, затем пункты младших тарифов (кроме лимита людей) и общее для всех. */
export function planIncludes(plan: PlanId): string[] {
  const seats = /сотрудник/i;
  const lower = PLAN_IDS.slice(0, PLAN_IDS.indexOf(plan)).reverse();
  const items = [...PLAN_FEATURES[plan], ...lower.flatMap((id) => PLAN_FEATURES[id].filter((f) => !seats.test(f)))];
  return [...items, "Напоминания сотрудникам", "Итоги дня в Telegram", "Отчёты и выгрузка CSV", "Приложение для Android и iPhone"];
}

const PROBLEM = "Руководителю сообщают, что всё сделано, а при проверке оказывается, что нет.";
const PROBLEM_POINTS = [
  "Поручения теряются в переписке и устных договорённостях.",
  "Выполнение ничем не подтверждено: «сделано» — только на словах.",
  "Регулярные задачи забывают, а нарушения выясняются при проверке.",
];

/** Как начать: три шага. Тексты — деловые и короткие, как на лендинге. */
function startSteps(site: string): Array<[string, string]> {
  return [
    ["Регистрация", `На ${site} — по телефону или email, за минуту. Карта не нужна.`],
    ["Сотрудники и задачи", "Добавьте людей и поставьте задачи один раз: что, кому и когда. Дальше — по расписанию."],
    ["Контроль", "Сотрудники получают напоминания и отчитываются фото, вы видите выполнение по каждой точке."],
  ];
}

/** Текст с **жирным** из overview-content.ts → куски для PDF. */
const rich = (text: string): RichRun[] => richParts(setap(text)).map((p) => ({ text: p.text, bold: p.bold }));

class Layout {
  y = CONTENT_TOP;
  readonly W: number;

  constructor(
    readonly doc: PdfDocument,
    private readonly draft: ProposalDraft,
  ) {
    this.W = doc.pageW - M * 2;
    this.header();
  }

  /** Шапка каждой страницы: логотип, сайт и почта. */
  header() {
    const { doc, draft } = this;
    const s = 8.5 / 32;
    const at = (x: number, y: number) => [M + x * s, TOP + y * s] as const;
    doc.roundRect(M, TOP, 8.5, 8.5, 9 * s, { fill: PRIMARY });
    // Рамка видоискателя и галочка — как у логотипа на сайте.
    const corners: Array<Array<[number, number]>> = [
      [[8, 12], [8, 8], [12, 8]],
      [[20, 8], [24, 8], [24, 12]],
      [[24, 20], [24, 24], [20, 24]],
      [[12, 24], [8, 24], [8, 20]],
    ];
    for (const c of corners) doc.polyline(c.map(([x, y]) => at(x, y)), { color: PRIMARY_LIGHT, width: 2 * s });
    doc.polyline([at(11.5, 16.5), at(14.5, 19.5), at(20.5, 12.5)], { color: "#ffffff", width: 2.6 * s });
    const wordX = M + 11;
    doc.text("Tasks", wordX, TOP + 6.3, { size: 15, bold: true, color: INK });
    doc.text("Flow", wordX + doc.textWidth("Tasks", 15, true), TOP + 6.3, { size: 15, bold: true, color: PRIMARY });
    const right = M + this.W;
    doc.text(draft.site, right, TOP + 3.6, { size: 10, bold: true, color: PRIMARY, align: "right" });
    doc.text(draft.email, right, TOP + 7.8, { size: 8.5, color: MUTED, align: "right" });
    doc.setLineWidth(0.3).setStrokeColor(LINE).line(M, TOP + 11.5, right, TOP + 11.5);
  }

  /** Новая страница, если блок высотой h не помещается. */
  ensure(h: number) {
    if (this.y + h > BOTTOM) this.newPage();
  }

  newPage() {
    this.doc.addPage();
    this.header();
    this.y = CONTENT_TOP;
  }

  /** Высота абзаца из кусков. */
  richHeight(runs: RichRun[], width: number, size: number, leading: number) {
    return this.doc.wrapRich(runs, width, size).length * size * leading * PT;
  }

  /** Абзац из кусков; y — верх абзаца, возвращает низ. */
  paragraph(runs: RichRun[], x: number, y: number, width: number, opts: { size: number; leading?: number; color?: Color; boldColor?: Color }) {
    const leading = opts.leading ?? 1.42;
    const step = opts.size * leading * PT;
    let base = y + opts.size * 0.8 * PT;
    for (const line of this.doc.wrapRich(runs, width, opts.size)) {
      this.doc.textRich(line, x, base, { size: opts.size, color: opts.color ?? TEXT, boldColor: opts.boldColor ?? INK });
      base += step;
    }
    return y + this.doc.wrapRich(runs, width, opts.size).length * step;
  }

  /** Заголовок раздела с цветным акцентом; keep — высота первого блока, чтобы заголовок не остался один. */
  heading(title: string, accent: string, keep: number) {
    this.ensure(9 + keep);
    const { doc } = this;
    const size = 13.5;
    const base = this.y + size * 0.8 * PT;
    doc.text(title, M, base, { size, bold: true, color: INK });
    if (accent) doc.text(accent, M + doc.textWidth(`${title} `, size, true), base, { size, bold: true, color: PRIMARY });
    this.y += 9;
  }

  gap(mm: number) {
    this.y += mm;
  }

  /** Галочка «есть в тарифе». */
  check(x: number, y: number, color: Color = GREEN) {
    this.doc.polyline(
      [
        [x, y + 1.6],
        [x + 1.2, y + 2.8],
        [x + 3.2, y + 0.3],
      ],
      { color, width: 0.55 },
    );
  }

  /** QR из модулей-прямоугольников: генератор не вшивает картинки. */
  qr(url: string, x: number, y: number, size: number) {
    const code = QRCode.create(url, { errorCorrectionLevel: "M" });
    const n = code.modules.size;
    const m = size / n;
    const rects: Array<[number, number, number, number]> = [];
    for (let row = 0; row < n; row++) {
      for (let col = 0; col < n; ) {
        if (!code.modules.get(row, col)) {
          col++;
          continue;
        }
        let end = col;
        while (end < n && code.modules.get(row, end)) end++;
        rects.push([x + col * m, y + row * m, (end - col) * m, m]);
        col = end;
      }
    }
    this.doc.fillRects(rects, INK);
  }
}

function titleBlock(L: Layout, draft: ProposalDraft) {
  const { doc } = L;
  doc.text(OVERVIEW_TAGLINE.toUpperCase(), M, L.y + 3, { size: 8.5, bold: true, color: PRIMARY });
  L.gap(6);
  // Длинное название — мельче: «для …» в две строки, у названия на 120 символов — в три.
  const forWhom = `для ${companyTitle(draft.company)}`;
  const size = [21, 18, 15].find((s) => doc.wrap(forWhom, L.W, s, true).length <= 2) ?? 15;
  const step = size * 1.16 * PT;
  let base = L.y + size * 0.8 * PT;
  doc.text("Коммерческое предложение", M, base, { size, bold: true, color: INK });
  for (const line of doc.wrap(forWhom, L.W, size, true)) {
    base += step;
    doc.text(line, M, base, { size, bold: true, color: PRIMARY });
  }
  L.y = base + size * 0.3 * PT + 3;
  const meta = `№ ${draft.number} от ${longDate(draft.issuedAt)} · Действительно 30 дней — до ${longDate(draft.validUntil)}`;
  L.y = doc.lines(doc.wrap(meta, L.W, 9), M, L.y + 9 * 0.8 * PT, { size: 9, color: MUTED, leading: 1.4 }) - 9 * 0.8 * PT;
  if (draft.client) {
    const { inn, card } = draft.client;
    const details = card
      ? [card.name, `ИНН ${card.inn}`, card.kpp ? `КПП ${card.kpp}` : null, card.address].filter(Boolean).join(", ")
      : `ИНН ${inn}`;
    L.gap(1.2);
    L.y = L.paragraph([{ text: "Заказчик: ", bold: true }, { text: details }], M, L.y, L.W, { size: 9, leading: 1.4 });
  }
  L.gap(5);
}

/** Сводка: тариф, команда, цена в месяц, на сотрудника. */
function summary(L: Layout, quote: ProposalQuote) {
  const { doc } = L;
  const plan = PLANS[quote.plan];
  const p = basePeriod(quote);
  const cells: Array<[label: string, value: string, sub: string]> = [
    ["Рекомендуемый тариф", `«${plan.name}»`, plan.maxUsers === null ? "без лимита людей" : `до ${plan.maxUsers} человек`],
    ["Команда", employeesLabel(quote.employees), locationsLabel(quote.locations)],
    quote.kind === "free"
      ? ["В месяц", "0 ₽", "бесплатно, без срока"]
      : !p
        ? ["В месяц", "по запросу", "рассчитаем под ваши точки"]
        : ["В месяц", formatRub(Math.round(p.perMonthRub)), p.months === 1 ? "при оплате помесячно" : `при оплате за ${periodLabel(p.months)}`],
    quote.kind === "free" ? ["На сотрудника", "0 ₽", "в месяц"] : !p ? ["На сотрудника", "—", "по запросу"] : ["На сотрудника", perSeatLabel(p.perSeatRub), "в месяц"],
  ];
  const cellW = L.W / cells.length;
  const w = cellW - 8;
  // Подпись в две строки — плашка выше.
  const subLines = Math.min(2, Math.max(...cells.map(([, , sub]) => doc.wrap(sub, w, 7.8).length)));
  const h = 22 + (subLines - 1) * 7.8 * 1.25 * PT;
  L.ensure(h);
  doc.roundRect(M, L.y, L.W, h, 4, { fill: SOFT });
  cells.forEach(([label, value, sub], i) => {
    const x = M + i * cellW + 5;
    if (i > 0) doc.setLineWidth(0.3).setStrokeColor("#d5daf7").line(M + i * cellW, L.y + 4, M + i * cellW, L.y + h - 4);
    doc.text(label, x, L.y + 6.3, { size: 8, color: MUTED });
    // Значение не шире ячейки: крупно, а если не влезло — мельче.
    const size = [13.5, 12, 10.5, 9].find((s) => doc.textWidth(value, s, true) <= w) ?? 9;
    doc.text(value, x, L.y + 12.6, { size, bold: true, color: INK });
    doc.lines(doc.wrap(sub, w, 7.8).slice(0, 2), x, L.y + 17, { size: 7.8, color: MUTED, leading: 1.25 });
  });
  L.y += h;
}

function problem(L: Layout) {
  const { doc } = L;
  const pad = 5;
  const w = L.W - pad * 2 - 2;
  const statement = doc.wrap(PROBLEM, w, 11, true);
  const pointsH = PROBLEM_POINTS.reduce((sum, t) => sum + doc.wrap(t, w - 5, 9.5).length * 9.5 * 1.4 * PT, 0);
  const h = pad * 2 + statement.length * 11 * 1.3 * PT + 2 + pointsH;
  L.heading("Задача", "", h);
  doc.roundRect(M, L.y, L.W, h, 4, { fill: AMBER_SOFT });
  doc.rect(M, L.y + 4, 1.4, h - 8, { fill: AMBER });
  const x = M + pad + 2;
  let base = L.y + pad + 11 * 0.8 * PT;
  for (const line of statement) {
    doc.text(line, x, base, { size: 11, bold: true, color: INK });
    base += 11 * 1.3 * PT;
  }
  let y = L.y + pad + statement.length * 11 * 1.3 * PT + 2;
  for (const point of PROBLEM_POINTS) {
    const lines = doc.wrap(point, w - 5, 9.5);
    doc.circle(x + 1, y + 9.5 * 0.45 * PT, 0.75, { fill: AMBER });
    y = doc.lines(lines, x + 5, y + 9.5 * 0.8 * PT, { size: 9.5, color: TEXT, leading: 1.4 }) - 9.5 * 0.8 * PT;
  }
  L.y += h;
}

function solution(L: Layout) {
  const { doc } = L;
  const what = rich(OVERVIEW_WHAT);
  L.heading("Решение", "", L.richHeight(what, L.W, 10, 1.45));
  L.y = L.paragraph(what, M, L.y, L.W, { size: 10, leading: 1.45 });
  L.gap(4);
  // Четыре карточки «что даёт» в две колонки.
  const gapX = 5;
  const cardW = (L.W - gapX) / 2;
  const pad = 4.2;
  const inner = cardW - pad * 2 - 7;
  for (let i = 0; i < OVERVIEW_WHY.length; i += 2) {
    const row = OVERVIEW_WHY.slice(i, i + 2);
    const heights = row.map(([title, text]) => {
      const titleH = doc.wrap(title, inner, 10.5, true).length * 10.5 * 1.25 * PT;
      return pad * 2 + titleH + 1.2 + L.richHeight(rich(text), inner, 9, 1.4);
    });
    const h = Math.max(...heights);
    L.ensure(h);
    row.forEach(([title, text], j) => {
      const x = M + j * (cardW + gapX);
      doc.roundRect(x, L.y, cardW, h, 3.5, { fill: SURFACE });
      doc.circle(x + pad + 2.4, L.y + pad + 2.3, 2.4, { fill: PRIMARY });
      doc.polyline(
        [
          [x + pad + 1.3, L.y + pad + 2.4],
          [x + pad + 2.1, L.y + pad + 3.2],
          [x + pad + 3.6, L.y + pad + 1.5],
        ],
        { color: "#ffffff", width: 0.5 },
      );
      const tx = x + pad + 7;
      let base = L.y + pad + 10.5 * 0.8 * PT;
      const titleLines = doc.wrap(title, inner, 10.5, true);
      for (const line of titleLines) {
        doc.text(line, tx, base, { size: 10.5, bold: true, color: INK });
        base += 10.5 * 1.25 * PT;
      }
      L.paragraph(rich(text), tx, L.y + pad + titleLines.length * 10.5 * 1.25 * PT + 1.2, inner, { size: 9, leading: 1.4 });
    });
    L.y += h + 4;
  }
  L.y -= 4;
}

function includes(L: Layout, quote: ProposalQuote) {
  const { doc } = L;
  const items = planIncludes(quote.plan);
  const colW = (L.W - 8) / 2;
  const rows = Math.ceil(items.length / 2);
  const rowH = 5.6;
  L.heading("Что входит в тариф", `«${PLANS[quote.plan].name}»`, rows * rowH);
  items.forEach((item, i) => {
    const col = i < rows ? 0 : 1;
    const row = i < rows ? i : i - rows;
    const x = M + col * (colW + 8);
    const y = L.y + row * rowH;
    L.check(x, y + 0.6);
    doc.text(item, x + 5.5, y + 3.3, { size: 9.8, color: TEXT });
  });
  L.y += rows * rowH;
}

function pricing(L: Layout, draft: ProposalDraft) {
  const { doc } = L;
  const { quote } = draft;
  const plan = PLANS[quote.plan];
  const cols = [
    { title: "Срок оплаты", w: 50, align: "left" as const },
    { title: "К оплате", w: 40, align: "right" as const },
    { title: "В месяц", w: 38, align: "right" as const },
    { title: "На сотрудника в месяц", w: L.W - 128, align: "right" as const },
  ];
  type Row = { period: string; note: string | null; amount: string; month: string; seat: string };
  const rows: Row[] =
    quote.kind === "free"
      ? [{ period: "Без срока", note: null, amount: "0 ₽", month: "0 ₽", seat: "0 ₽" }]
      : quote.periods.map((p) => ({
          period: periodLabel(p.months),
          note: p.savings ? `экономия ${formatRub(p.savings.rub)} (−${p.savings.percent} %)` : null,
          amount: formatRub(p.amountRub),
          month: formatRub(Math.round(p.perMonthRub)),
          seat: perSeatLabel(p.perSeatRub),
        }));

  const notes: RichRun[][] = [];
  const base = basePeriod(quote);
  if (quote.kind === "paid" && quote.promotion && base) {
    notes.push([
      { text: `Цены — с учётом акции «${quote.promotion.title}»: ` },
      { text: `−${quote.promotion.percent} % до ${dayMonth(quote.promotion.endsAt - 1)}`, bold: true },
      { text: `. Без акции — ${formatRub(base.listRub)} за ${periodLabel(base.months)}.` },
    ]);
  }
  if (quote.kind === "free") {
    const next = quote.next ? `: ${formatRub(quote.next.monthlyRub)} в месяц` : "";
    notes.push([{ text: `Когда в компании станет больше ${plan.maxUsers} человек — тариф «${PLANS.team.name}»${next}.` }]);
  }
  notes.push([
    { text: `Цены в рублях, ${draft.vatNote}. ` },
    { text: "Оплата картой или СБП в кабинете («Тариф и оплата»), для юрлиц и ИП — по счёту; закрывающие документы (УПД) — в кабинете." },
  ]);
  notes.push([
    {
      text:
        `Тариф подобран по числу людей в компании вместе с руководителями: «${PLANS.start.name}» — до ${PLANS.start.maxUsers}, ` +
        `«${PLANS.team.name}» — до ${PLANS.team.maxUsers}, «${PLANS.business.name}» — без лимита и с несколькими точками.`,
    },
  ]);
  notes.push([{ text: `Предложение не является офертой; условия оказания услуг — в публичной оферте: ${draft.site}/offer.` }]);

  const headH = 7;
  const rowH = (r: Row) => (r.note ? 10.5 : 8);
  const tableH = quote.kind === "on-request" ? 16 : headH + rows.reduce((s, r) => s + rowH(r), 0);
  L.heading("Стоимость тарифа", `«${plan.name}»`, tableH);

  if (quote.kind === "on-request") {
    doc.roundRect(M, L.y, L.W, tableH, 3.5, { fill: SURFACE });
    L.paragraph(
      [
        { text: `Стоимость тарифа «${plan.name}» рассчитаем под число точек и сотрудников — ` },
        { text: `напишите на ${draft.email}`, bold: true },
        { text: ", ответим в течение рабочего дня." },
      ],
      M + 5,
      L.y + 4,
      L.W - 10,
      { size: 10, leading: 1.4 },
    );
    L.y += tableH;
  } else {
    const xs = cols.reduce<number[]>((acc, c, i) => [...acc, i ? acc[i - 1] + cols[i - 1].w : M], []);
    const at = (i: number) => (cols[i].align === "right" ? xs[i] + cols[i].w - 2 : xs[i] + 2);
    doc.roundRect(M, L.y, L.W, headH, 2, { fill: SOFT });
    cols.forEach((c, i) => doc.text(c.title, at(i), L.y + 4.6, { size: 8.3, bold: true, color: MUTED, align: c.align }));
    let y = L.y + headH;
    rows.forEach((r, i) => {
      const h = rowH(r);
      const mid = y + (r.note ? 4.6 : 5.2);
      doc.text(r.period, at(0), mid, { size: 10.5, bold: true, color: INK });
      if (r.note) doc.text(r.note, at(0), mid + 4, { size: 8, bold: true, color: GREEN });
      doc.text(r.amount, at(1), mid, { size: 10.5, bold: true, color: INK, align: "right" });
      doc.text(r.month, at(2), mid, { size: 10, color: TEXT, align: "right" });
      doc.text(r.seat, at(3), mid, { size: 10, color: TEXT, align: "right" });
      y += h;
      if (i < rows.length - 1) doc.setLineWidth(0.25).setStrokeColor(LINE).line(M + 2, y, M + L.W - 2, y);
    });
    L.y = y;
  }
  L.gap(2.5);
  for (const note of notes) {
    L.ensure(L.richHeight(note, L.W - 4, 8.3, 1.38));
    doc.text("·", M, L.y + 8.3 * 0.8 * PT, { size: 8.3, bold: true, color: MUTED });
    L.y = L.paragraph(note, M + 3, L.y, L.W - 4, { size: 8.3, leading: 1.38, color: MUTED, boldColor: TEXT }) + 0.6;
  }
}

function start(L: Layout, draft: ProposalDraft) {
  const { doc } = L;
  const steps = startSteps(draft.site);
  const gapX = 6;
  const colW = (L.W - gapX * 2) / 3;
  const textW = colW - 1;
  const h = Math.max(...steps.map(([, text]) => 9 + doc.wrap(text, textW, 9).length * 9 * 1.4 * PT));
  L.heading("Как начать", "", h);
  steps.forEach(([title, text], i) => {
    const x = M + i * (colW + gapX);
    doc.circle(x + 3.2, L.y + 3.2, 3.2, { fill: PRIMARY });
    doc.text(String(i + 1), x + 3.2, L.y + 4.55, { size: 10, bold: true, color: "#ffffff", align: "center" });
    doc.text(title, x + 8.5, L.y + 4.5, { size: 10.5, bold: true, color: INK });
    doc.lines(doc.wrap(text, textW, 9), x, L.y + 9 + 9 * 0.8 * PT, { size: 9, color: TEXT, leading: 1.4 });
  });
  L.y += h;
}

function contacts(L: Layout, draft: ProposalDraft) {
  const { doc } = L;
  const h = 44;
  L.ensure(h);
  doc.roundRect(M, L.y, L.W, h, 5, { fill: SOFT });
  const x = M + 7;
  doc.text("Попробуйте бесплатно — запуск за один день", x, L.y + 11, { size: 12.5, bold: true, color: INK });
  doc.text(draft.site, x, L.y + 20.5, { size: 21, bold: true, color: PRIMARY });
  doc.textRich([{ text: "Демо-кабинет без регистрации: " }, { text: `${draft.site}/demo`, bold: true }], x, L.y + 28.5, {
    size: 9.5,
    color: TEXT,
    boldColor: INK,
  });
  doc.textRich([{ text: "Вопросы и помощь с запуском: " }, { text: draft.email, bold: true }], x, L.y + 34, {
    size: 9.5,
    color: TEXT,
    boldColor: INK,
  });
  // QR на белой подложке: вокруг кода — белое поле не меньше четырёх модулей
  // (код 33 × 33 модуля по 0,73 мм), подпись — ниже этого поля.
  const cardW = 32;
  const cardH = 37;
  const cx = M + L.W - cardW - 5;
  const cy = L.y + (h - cardH) / 2;
  doc.roundRect(cx, cy, cardW, cardH, 3, { fill: "#ffffff" });
  const size = 24;
  L.qr(draft.qrUrl, cx + (cardW - size) / 2, cy + 3.2, size);
  doc.text("Наведите камеру", cx + cardW / 2, cy + cardH - 2.6, { size: 7.2, bold: true, color: MUTED, align: "center" });
  L.y += h;
}

/** Колонтитул: исполнитель (если задан) или сайт; номер КП и страница. */
function footers(doc: PdfDocument, draft: ProposalDraft) {
  const total = doc.pageCount;
  const W = doc.pageW - M * 2;
  for (let i = 0; i < total; i++) {
    doc.setPage(i);
    const y = 290;
    doc.setLineWidth(0.3).setStrokeColor(LINE).line(M, y - 4.2, M + W, y - 4.2);
    const right = `${draft.number} · стр. ${i + 1} из ${total}`;
    doc.text(right, M + W, y, { size: 7.5, color: MUTED, align: "right" });
    let left = draft.seller ? `Исполнитель: ${draft.seller.name}, ИНН ${draft.seller.inn}` : `TasksFlow · ${draft.site} · ${draft.email}`;
    const room = W - doc.textWidth(right, 7.5) - 6;
    while (left.length > 1 && doc.textWidth(left, 7.5) > room) left = `${left.slice(0, -2).trimEnd()}…`;
    doc.text(left, M, y, { size: 7.5, color: MUTED });
  }
}

export function renderProposalPdf(draft: ProposalDraft): Buffer {
  const doc = new PdfDocument(documentFont(), {
    bold: documentBoldFont(),
    title: `Коммерческое предложение TasksFlow для ${companyTitle(draft.company)}`,
  });
  const L = new Layout(doc, draft);
  titleBlock(L, draft);
  summary(L, draft.quote);
  L.gap(8);
  problem(L);
  L.gap(8);
  solution(L);
  // Первая страница — зачем, вторая — само предложение: что входит, цена, как начать.
  if (doc.pageCount === 1) L.newPage();
  else L.gap(8);
  includes(L, draft.quote);
  L.gap(8);
  pricing(L, draft);
  L.gap(8);
  start(L, draft);
  L.gap(8);
  contacts(L, draft);
  footers(doc, draft);
  return doc.output();
}
