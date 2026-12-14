// Листовка TasksFlow: две страницы A4. Первая — суть сервиса (мониторинг
// производственных процессов), как это работает, журналы в СЕТАП (wesetup.ru) и для кого. Вторая — что видят
// руководитель (на компьютере) и сотрудник (с телефона), что ещё умеет
// сервис, базовые цены и контакты. HTML → PDF в Chromium.
//
//   npm run build && node script/promo/capture.mjs   (снимки интерфейса)
//   npx tsx script/promo/leaflet.ts
//
// Тексты — общие с лендингом (client/src/public/landing/overview-content.ts),
// важные слова там в **звёздочках** и здесь рисуются жирным; WeSetup в
// листовке — «СЕТАП» с сайтом рядом (setap.ts). Цены и состав
// тарифов — из shared/plans.ts и DEFAULT_PRICES (shared/billing.ts), как на
// лендинге без цен из базы. Поменялись цены — перегенерировать листовку.
//
// Никаких теней, размытия, opacity и полупрозрачных цветов: Chromium кладёт
// их в PDF мягкими масками (/SMask), а iPhone рисует такие маски серыми
// плашками поверх текста. Скрипт падает, если маска всё же попала в PDF.
//
// Пишет client/public/promo/tasksflow-leaflet.pdf, превью страниц
// client/public/promo/leaflet-{1,2}.webp и
// client/src/public/promo-leaflet.generated.ts (адреса с ?v= для лендинга).
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createElement, type ComponentType } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { BellRing, BookCheck, Camera, Check, ClipboardList, MonitorCheck } from "lucide-react";
import QRCode from "qrcode";
import { chromium, type Page } from "playwright";
import { PLAN_FEATURES, PLAN_IDS, PLANS, type PlanId } from "../../shared/plans";
import { DEFAULT_PRICES, formatRub, monthlyRate } from "../../shared/billing";
import {
  OVERVIEW_TITLE,
  OVERVIEW_ROLES as ROLES,
  OVERVIEW_TAGLINE,
  OVERVIEW_WHAT,
  OVERVIEW_WHO as WHO,
  OVERVIEW_WHO_LEAD,
  OVERVIEW_WHO_NOTE,
  richParts,
} from "../../client/src/public/landing/overview-content";
// @ts-expect-error — общий помощник промо-скриптов на чистом JS
import { launchChromium, root } from "./preview.mjs";
import { SETAP, SETAP_SITE, setap } from "./setap";

const SHOTS = path.join(root, "output/promo/shots");
const PUBLIC = path.join(root, "client/public/promo");
const SITE = "tasksflow.ru";
const EMAIL = "support@tasksflow.ru";
const QR_URL = "https://tasksflow.ru/?utm_source=leaflet&utm_medium=print";

const file = (p: string) => pathToFileURL(p).href;
// В PDF снимки идут в JPEG: PNG Chromium вшивает без сжатия с потерями, и
// листовка весила 1,7 МБ. Готовит их toJpeg() перед сборкой страницы.
// Руководитель — снимки ПК (1440 px), сотрудник — телефона (780 px = 2×).
const JPG = path.join(root, "output/promo/leaflet-img");
const LEAFLET_SHOTS = { "admin-tasks": 1440, "admin-verify": 1440, "worker-tasks": 780, "worker-task-photo": 780 } as const;
type Shot = keyof typeof LEAFLET_SHOTS;
const shot = (name: Shot) => file(path.join(JPG, `${name}.jpg`));
const font = (family: string, weight: number) =>
  ["cyrillic", "latin"]
    .map(
      (subset) =>
        `@font-face{font-family:"${family}";font-weight:${weight};src:url("${file(path.join(root, `node_modules/@fontsource/${family.toLowerCase()}/files/${family.toLowerCase()}-${subset}-${weight}-normal.woff2`))}") format("woff2")${subset === "latin" ? ";unicode-range:U+0000-00FF" : ""}}`,
    )
    .join("\n");
type Icon = ComponentType<{ size?: number; strokeWidth?: number }>;
const icon = (C: Icon, size = 18, stroke = 2.2) => renderToStaticMarkup(createElement(C, { size, strokeWidth: stroke }));
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");
/** «обычное **важное**» → HTML с <b>: лендинг и листовка выделяют одно и то же. */
const rich = (s: string) => richParts(setap(s)).map((p) => (p.bold ? `<b>${esc(p.text)}</b>` : esc(p.text))).join("");

/** «декабрь 2026 г.» — когда собрана листовка (по Москве). */
const priceDate = new Date().toLocaleDateString("ru-RU", { timeZone: "Europe/Moscow", month: "long", year: "numeric" });

type Price = { id: PlanId; name: string; price: string; note: string; features: readonly string[]; hot: boolean };
function prices(): Price[] {
  return PLAN_IDS.map((id) => {
    if (id === "start") return { id, name: PLANS[id].name, price: "0 ₽", note: "навсегда", features: PLAN_FEATURES[id], hot: false };
    const rate = monthlyRate(DEFAULT_PRICES, id);
    return {
      id,
      name: PLANS[id].name,
      price: rate !== null ? formatRub(Math.round(rate)) : "по запросу",
      note: rate !== null ? "в месяц" : "для сети точек",
      features: PLAN_FEATURES[id],
      hot: id === "team",
    };
  });
}

// Как это работает — четыре шага, деловым тоном и простыми словами.
const STEPS: Array<[Icon, string, string]> = [
  [ClipboardList, "Постановка задач", "**Один раз**: что, кому и когда. Дальше — **по расписанию**."],
  [BellRing, "Напоминания", "**Утром** — план на день, **в назначенное время** — конкретная задача."],
  [Camera, "Фотоотчёт", "Сотрудник **фотографирует результат**. На снимке — **дата и время**."],
  [MonitorCheck, "Контроль", "Видно, **кто выполнил**. Работу можно **принять** или **вернуть**."],
];

// Что ещё умеет сервис — строкой под экранами.
const MORE = [
  "Чек-листы",
  "Контрольные вопросы",
  // Премия — по желанию компании: одно упоминание здесь, на экранах её нет.
  "Премии за задачи",
  "Итоги дня в Telegram",
  "Отчёты и выгрузка CSV",
  "Роли и права",
  "Несколько точек",
  "Приложение для Android и iPhone",
  "API",
];

// Push «Доброе утро» — как его присылает server/services/reminders.ts.
const PUSH = {
  title: "Доброе утро, Анна!",
  body: "Задач на сегодня: 2. Выложить витрину и проверить ценники · Почистить кофемашину и капучинатор",
};

async function html(): Promise<string> {
  const qr = await QRCode.toString(QR_URL, { type: "svg", margin: 0, color: { dark: "#10142cff", light: "#ffffffff" } });
  const check = icon(Check, 14, 2.6);
  const plans = prices();
  // «Ежедневные задачи персонала — / под контролем»: акцент с новой строки.
  const title = rich(OVERVIEW_TITLE).replace(/— /, "—<br>");
  const laptop = (name: Shot) => `<div class="laptop"><div class="lid"><img src="${shot(name)}" alt=""></div><div class="base"></div></div>`;
  const phone = (name: Shot) => `<div class="phone"><img src="${shot(name)}" alt=""></div>`;
  const top = (tag: string) => `<div class="top">
    <span class="logo">${LOGO}<span>Tasks<span class="flow">Flow</span></span></span>
    ${tag ? `<span class="tag">${tag}</span>` : ""}
    <span class="url">${SITE}</span>
  </div>`;
  const role = (r: (typeof ROLES)[keyof typeof ROLES], device: string, kind: string) => `<div class="role ${kind}">
      <div class="dev">${device}</div>
      <h3><span class="dot"></span>${r.title}</h3>
      <div class="sub">${esc(r.where)}</div>
      <ul>${r.points.map((p) => `<li>${rich(p)}</li>`).join("")}</ul>
    </div>`;
  return `<!DOCTYPE html><html lang="ru"><head><meta charset="utf-8"><title>TasksFlow — листовка</title><style>
${font("Onest", 700)}
${font("Onest", 800)}
${font("Manrope", 500)}
${font("Manrope", 600)}
${font("Manrope", 700)}
${font("Manrope", 800)}
@page { size: A4; margin: 0; }
* { box-sizing: border-box; margin: 0; padding: 0; }
html { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
body { font-family: "Manrope", sans-serif; font-weight: 500; color: #33385a; font-size: 12.5px; line-height: 1.45; background: #d9dbe6; }
b { font-weight: 800; color: #10142c; }
.page { width: 210mm; height: 297mm; padding: 10mm 13mm 8mm; position: relative; overflow: hidden; background: #fff; page-break-after: always; display: flex; flex-direction: column; }
.page:last-child { page-break-after: auto; }
.page > * { flex-shrink: 0; }
@media screen { .page { margin: 0 auto 16px; } }
h1, h2, h3 { font-family: "Onest", sans-serif; letter-spacing: -0.02em; color: #10142c; font-weight: 800; }
h2 { font-size: 18px; line-height: 1.2; margin-bottom: 2.6mm; }
h2 .k { color: #5566f6; }
.sec { margin-top: 4.2mm; }
.dot { width: 9px; height: 9px; border-radius: 50%; background: #5566f6; flex-shrink: 0; }
.worker .dot, .dot.g { background: #10b981; }

.top { display: flex; align-items: center; justify-content: space-between; gap: 6mm; margin-bottom: 3.5mm; }
.logo { display: inline-flex; align-items: center; gap: 9px; font-family: "Onest"; font-weight: 800; font-size: 21px; letter-spacing: -0.02em; color: #10142c; }
.logo .flow { color: #5566f6; }
.logo svg { width: 30px; height: 30px; }
.top .tag { flex: 1; color: #6b7090; font-weight: 700; font-size: 12px; }
.top .url { font-weight: 800; color: #5566f6; font-size: 13.5px; }

/* Первый экран: боль и ответ на неё */
.hero { border-radius: 20px; padding: 5.5mm 8mm; color: #e3e7ff; background: linear-gradient(135deg, #5666f4 0%, #3c42c6 55%, #252a7e 100%); }
.hero .eyebrow { display: inline-block; padding: 4px 11px; border-radius: 999px; background: #eef0ff; color: #333aa8; font-weight: 800; font-size: 10.5px; letter-spacing: .07em; text-transform: uppercase; }
.hero h1 { color: #fff; font-size: 29px; line-height: 1.13; margin: 3mm 0 2.5mm; }
.hero h1 b { color: #fcd34d; font-weight: 800; }
.hero .lead { font-size: 13.5px; line-height: 1.52; max-width: 172mm; }
.hero .lead b { color: #fff; }
.chips { display: flex; flex-wrap: wrap; gap: 6px; }
.chip { display: inline-flex; align-items: center; gap: 5px; padding: 5px 11px; border-radius: 999px; font-weight: 700; font-size: 11.5px; }
.hero .chips { margin-top: 4mm; }
.hero .chip { background: #4a52d2; border: 1px solid #727df0; color: #fff; }
.hero .chip svg { color: #6ee7b7; }

/* Экраны: руководитель — ноутбук, сотрудник — телефон. Плоские рамки без теней. */
.laptop .lid { background: #1d2238; padding: 5px 5px 6px; border-radius: 12px 12px 0 0; }
.laptop .lid img { display: block; width: 100%; border-radius: 3px; }
.laptop .base { position: relative; height: 8px; margin: 0 -6mm; background: #c4c9dc; border-radius: 0 0 14px 14px; }
.laptop .base::before { content: ""; position: absolute; left: 50%; top: 0; width: 17mm; margin-left: -8.5mm; height: 3px; border-radius: 0 0 4px 4px; background: #a7adc6; }
.phone { background: #1d2238; padding: 4px; border-radius: 19px; }
.phone img { display: block; width: 100%; border-radius: 15px; }
.stage { margin-top: 4mm; border-radius: 20px; background: #f1f2fb; padding: 4.8mm 6mm 3.5mm; display: flex; justify-content: center; align-items: flex-end; gap: 16mm; }
.stage figure { display: flex; flex-direction: column; align-items: center; }
.stage .laptop { width: 96mm; }
.stage .phone { width: 29mm; }
figcaption { margin-top: 2.6mm; display: inline-flex; align-items: center; gap: 7px; font-size: 12.5px; color: #33385a; font-weight: 600; }
figcaption b { font-family: "Onest"; font-size: 13.5px; letter-spacing: -0.01em; }
.pw { position: relative; }
.push { position: absolute; top: 12mm; left: 50%; width: 58mm; margin-left: -29mm; display: grid; grid-template-columns: 22px 1fr; gap: 2.4mm; padding: 2.4mm 2.8mm 2.6mm; border-radius: 13px; background: #fff; border: 1px solid #cfd4ea; }
.push svg { width: 22px; height: 22px; }
.push .meta { display: flex; justify-content: space-between; font-size: 9px; font-weight: 800; letter-spacing: .03em; color: #6b7090; text-transform: uppercase; }
.push .t { margin-top: 1px; font-weight: 800; font-size: 11px; line-height: 1.25; color: #10142c; }
.push .b { font-size: 10px; line-height: 1.32; color: #3d425f; }

/* Как это работает */
.steps { list-style: none; display: grid; grid-template-columns: repeat(4, 1fr); gap: 5mm; }
.steps li { position: relative; }
.steps li:not(:last-child)::after { content: ""; position: absolute; top: 18px; left: 48px; right: -3mm; border-top: 2px dotted #bfc5f3; }
.steps .ic { position: relative; width: 38px; height: 38px; border-radius: 12px; background: #eef0ff; color: #4b5bef; display: grid; place-items: center; }
.steps .n { position: absolute; top: -6px; right: -7px; width: 19px; height: 19px; border-radius: 50%; border: 2px solid #fff; background: #5566f6; color: #fff; font: 800 10px/15px "Onest"; text-align: center; }
.steps h3 { font-size: 14px; line-height: 1.25; margin: 2.4mm 0 0.8mm; }
.steps p { font-size: 11.8px; line-height: 1.45; }

/* Журналы в СЕТАП (wesetup.ru) */
.band { margin-top: 4.5mm; display: grid; grid-template-columns: 44px 1fr; gap: 4.5mm; align-items: center; padding: 3.2mm 5mm; border-radius: 18px; background: #ecfdf5; }
.band .ic { width: 44px; height: 44px; border-radius: 13px; background: #10b981; color: #fff; display: grid; place-items: center; }
.band h3 { font-size: 15px; line-height: 1.25; margin-bottom: 0.6mm; }
.band p { font-size: 12.5px; color: #2f4b42; }
.band p b { color: #064e3b; }

/* Для кого */
.who .lead { margin-bottom: 2.4mm; }
.who .chip { background: #eef0ff; color: #333aa8; padding: 4px 10px; font-size: 11.3px; }
.who .note { margin-top: 2.4mm; }

.foot { margin-top: auto; padding-top: 2.5mm; display: flex; justify-content: space-between; color: #6b7090; font-size: 11px; font-weight: 600; border-top: 1px solid #e6e8f0; }

/* Страница 2: руководитель и сотрудник */
.roles { display: grid; grid-template-columns: 1.5fr 1fr; gap: 6mm; }
.role .dev { height: 72mm; border-radius: 18px; background: #f1f2fb; display: flex; align-items: center; justify-content: center; }
.role .laptop { width: 98mm; }
.role .phone { width: 31mm; }
.role h3 { margin-top: 3.4mm; display: flex; align-items: center; gap: 7px; font-size: 15.5px; line-height: 1.25; }
.role .sub { margin: 0.4mm 0 2mm 16px; color: #6b7090; font-size: 12px; font-weight: 600; }
.role ul { list-style: none; }
.role li { position: relative; padding-left: 16px; margin-bottom: 1.2mm; font-size: 12.2px; }
.role li::before { content: ""; position: absolute; left: 1px; top: 6.5px; width: 7px; height: 7px; border-radius: 2px; background: #5566f6; }
.role.worker li::before { background: #10b981; }

.more { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; padding: 2.8mm 4.5mm; border-radius: 16px; border: 1px solid #e3e6ef; }
.more b { font-family: "Onest"; font-size: 13px; margin-right: 4px; }
.more .chip { background: #f1f2fb; color: #33385a; padding: 4px 10px; font-size: 11.3px; }

/* Тарифы */
.plans { display: grid; grid-template-columns: repeat(3, 1fr); gap: 4mm; }
.plan { position: relative; border-radius: 14px; border: 1.5px solid #e3e6ef; padding: 3.8mm 4.5mm 3mm; }
.plan.hot { border-color: #5566f6; background: linear-gradient(180deg, #f3f4ff, #ffffff 65%); }
.plan .badge { position: absolute; top: -9px; right: 12px; padding: 2px 9px; border-radius: 999px; background: #5566f6; color: #fff; font-weight: 700; font-size: 10.5px; }
.plan h3 { font-size: 14px; }
.plan .price { margin-top: 1mm; font-family: "Onest"; font-weight: 800; font-size: 24px; line-height: 1.1; letter-spacing: -0.02em; color: #10142c; }
.plan .note { margin-bottom: 2mm; color: #6b7090; font-size: 11.5px; font-weight: 600; }
.plan ul { list-style: none; }
.plan li { display: grid; grid-template-columns: 16px 1fr; gap: 5px; margin-bottom: 0.6mm; font-size: 11.8px; }
.plan li svg { margin-top: 2px; color: #15803d; }
.pay { margin-top: 2.5mm; color: #6b7090; font-size: 11px; }

.cta { margin-top: 4.2mm; border-radius: 18px; padding: 4mm 6.5mm; display: grid; grid-template-columns: 1fr auto; gap: 7mm; align-items: center; color: #c9cdf0; background: linear-gradient(140deg, #2a2f86, #141849); }
.cta h2 { color: #fff; font-size: 17.5px; margin-bottom: 1.2mm; }
.cta .url { font-family: "Onest"; font-weight: 800; font-size: 26px; line-height: 1.2; letter-spacing: -0.02em; color: #fff; }
.cta .row { margin-top: 0.8mm; font-size: 12.5px; }
.cta .row b { color: #fff; }
.qr { width: 27mm; padding: 7px; border-radius: 12px; background: #fff; text-align: center; color: #10142c; font-size: 10px; font-weight: 700; }
.qr svg { display: block; width: 100%; height: auto; margin-bottom: 3px; }
</style></head><body>

<section class="page">
  ${top("")}
  <div class="hero">
    <span class="eyebrow">${esc(OVERVIEW_TAGLINE)}</span>
    <h1>${title}</h1>
    <p class="lead">${rich(OVERVIEW_WHAT)}</p>
    <div class="chips">${["Бесплатно до 5 сотрудников", "Запуск за один день", "Без обучения персонала"].map((c) => `<span class="chip">${check}${c}</span>`).join("")}</div>
  </div>

  <div class="stage">
    <figure>${laptop("admin-tasks")}<figcaption><span class="dot"></span><span><b>${ROLES.admin.title}</b> — на компьютере</span></figcaption></figure>
    <figure>
      <div class="pw">${phone("worker-tasks")}
        <div class="push">${LOGO}<div><div class="meta"><span>TasksFlow</span><span>08:30</span></div><div class="t">${esc(PUSH.title)}</div><div class="b">${esc(PUSH.body)}</div></div></div>
      </div>
      <figcaption><span class="dot g"></span><span><b>${ROLES.worker.title}</b> — с телефона</span></figcaption>
    </figure>
  </div>

  <div class="sec">
    <h2>Как это <span class="k">работает</span></h2>
    <ol class="steps">${STEPS.map(([I, t, d], i) => `<li><span class="ic">${icon(I, 19)}<span class="n">${i + 1}</span></span><h3>${t}</h3><p>${rich(d)}</p></li>`).join("")}</ol>
  </div>

  <div class="band">
    <span class="ic">${icon(BookCheck, 23)}</span>
    <div><h3>Интеграция с ${SETAP}: электронные журналы</h3><p>Подключите ${SETAP} на <b>${SETAP_SITE}</b> — принятые задачи <b>автоматически заносятся в журналы</b>.</p></div>
  </div>

  <div class="sec who">
    <h2>Для <span class="k">кого</span></h2>
    <p class="lead">${rich(OVERVIEW_WHO_LEAD)}</p>
    <div class="chips">${WHO.map((w) => `<span class="chip">${w}</span>`).join("")}</div>
    <p class="note">${rich(OVERVIEW_WHO_NOTE)}</p>
  </div>
  <div class="foot"><span>${SITE} · ${EMAIL}</span><span>1 / 2</span></div>
</section>

<section class="page">
  ${top(esc(OVERVIEW_TAGLINE))}
  <h2>Что видят <span class="k">руководитель</span> и <span class="k">сотрудник</span></h2>
  <div class="roles">
    ${role(ROLES.admin, laptop("admin-verify"), "admin")}
    ${role(ROLES.worker, phone("worker-task-photo"), "worker")}
  </div>

  <div class="sec more"><b>Ещё в TasksFlow:</b>${MORE.map((m) => `<span class="chip">${m}</span>`).join("")}</div>

  <div class="sec">
    <h2>Тарифы</h2>
    <div class="plans">${plans
      .map(
        (p) => `<div class="plan${p.hot ? " hot" : ""}">${p.hot ? '<span class="badge">Популярный</span>' : ""}<h3>${p.name}</h3><div class="price">${p.price}</div><div class="note">${p.note}</div><ul>${p.features
          .map((f) => `<li>${check}<span>${esc(f)}</span></li>`)
          .join("")}</ul></div>`,
      )
      .join("")}</div>
    <p class="pay">Оплата картой или СБП в кабинете, для юрлиц — счёт и УПД. Цены на ${priceDate}, актуальные — на ${SITE}.</p>
  </div>

  <div class="cta">
    <div>
      <h2>Попробуйте бесплатно — запуск за один день</h2>
      <div class="url">${SITE}</div>
      <div class="row">Демо-кабинет без регистрации: <b>${SITE}/demo</b></div>
      <div class="row">Вопросы и помощь с запуском: <b>${EMAIL}</b></div>
    </div>
    <div class="qr">${qr}Наведите камеру</div>
  </div>
  <div class="foot"><span>${SITE} · ${EMAIL}</span><span>2 / 2</span></div>
</section>
</body></html>`;
}

const LOGO = `<svg viewBox="0 0 32 32" aria-hidden="true"><rect width="32" height="32" rx="9" fill="#5566f6"/><path d="M8 12V9.5A1.5 1.5 0 0 1 9.5 8H12M20 8h2.5A1.5 1.5 0 0 1 24 9.5V12M24 20v2.5a1.5 1.5 0 0 1-1.5 1.5H20M12 24H9.5A1.5 1.5 0 0 1 8 22.5V20" fill="none" stroke="#aab3fa" stroke-width="2" stroke-linecap="round"/><path d="m11.5 16.5 3 3 6-7" fill="none" stroke="#fff" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

/** PNG-снимки (2x) → JPEG нужной ширины: снимкам ПК в 1x хватает ~350 dpi в печати. */
async function toJpeg(page: Page) {
  await fs.mkdir(JPG, { recursive: true });
  for (const [name, width] of Object.entries(LEAFLET_SHOTS)) {
    const png = await fs.readFile(path.join(SHOTS, `${name}.png`));
    const data = await page.evaluate(
      async ([b64, w]) => {
        const img = new Image();
        img.src = `data:image/png;base64,${b64}`;
        await img.decode();
        const canvas = document.createElement("canvas");
        canvas.width = w;
        canvas.height = Math.round((img.naturalHeight * w) / img.naturalWidth);
        const ctx = canvas.getContext("2d")!;
        ctx.imageSmoothingQuality = "high";
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        return canvas.toDataURL("image/jpeg", 0.88).split(",")[1];
      },
      [png.toString("base64"), width] as const,
    );
    await fs.writeFile(path.join(JPG, `${name}.jpg`), Buffer.from(data, "base64"));
  }
}

/**
 * Мягкие маски (/SMask) в PDF: так Chromium сохраняет тени, размытие и
 * полупрозрачность. «/SMask /None» — сброс маски, он безвреден.
 */
function softMasks(pdf: Buffer): number {
  return pdf.toString("latin1").match(/\/SMask(?!\s*\/None)/g)?.length ?? 0;
}

async function main() {
  await fs.mkdir(PUBLIC, { recursive: true });
  const out = path.join(root, "output/promo/leaflet.html");
  const browser = await launchChromium(chromium);
  try {
    const page = await browser.newPage({ viewport: { width: 900, height: 1200 }, deviceScaleFactor: 2 });
    await toJpeg(page);
    await fs.writeFile(out, await html());
    await page.goto(file(out));
    await page.evaluate(() => document.fonts.ready);
    await page.waitForFunction(() => [...document.images].every((i) => i.complete && i.naturalWidth > 0));
    const pages = await page.locator(".page").count();
    if (pages !== 2) throw new Error(`Страниц ${pages}, ждали 2`);
    // Ничего не должно вылезать за страницу.
    const overflow: number[] = await page.evaluate(() =>
      [...document.querySelectorAll(".page")].map((p) => p.scrollHeight - p.clientHeight),
    );
    if (overflow.some((d) => d > 1)) throw new Error(`Содержимое не помещается на страницу: ${overflow.join(", ")} px`);
    const pdf = await page.pdf({ format: "A4", printBackground: true, preferCSSPageSize: true });
    const masks = softMasks(pdf);
    if (masks > 0) {
      throw new Error(
        `В PDF ${masks} мягких масок (/SMask) — тени, размытие или полупрозрачность. ` +
          "iPhone рисует их серыми плашками поверх текста: уберите их из вёрстки листовки.",
      );
    }
    await fs.writeFile(path.join(PUBLIC, "tasksflow-leaflet.pdf"), pdf);
    // Превью страниц для лендинга: на странице они 52 CSS px шириной,
    // 168 px хватает и экрану с плотностью 3×, а весят по 5–8 КБ.
    const PREVIEW_W = 168;
    let previewH = 0;
    const previews: Buffer[] = [];
    for (let i = 0; i < pages; i++) {
      const png = await page.locator(".page").nth(i).screenshot({ type: "png" });
      const { data, h } = await page.evaluate(async ([b64, w]) => {
        const img = new Image();
        img.src = `data:image/png;base64,${b64}`;
        await img.decode();
        const h = Math.round((img.naturalHeight * w) / img.naturalWidth);
        const canvas = document.createElement("canvas");
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext("2d")!;
        ctx.imageSmoothingQuality = "high";
        ctx.drawImage(img, 0, 0, w, h);
        return { data: canvas.toDataURL("image/webp", 0.86).split(",")[1], h };
      }, [png.toString("base64"), PREVIEW_W] as const);
      previewH = h;
      const webp = Buffer.from(data, "base64");
      previews.push(webp);
      await fs.writeFile(path.join(PUBLIC, `leaflet-${i + 1}.webp`), webp);
      await fs.writeFile(path.join(root, `output/promo/leaflet-${i + 1}.png`), png);
    }
    // Одна версия на PDF и превью: меняется что угодно — меняются все адреса.
    const hash = createHash("sha256").update(pdf);
    for (const b of previews) hash.update(b);
    const v = hash.digest("hex").slice(0, 10);
    await fs.writeFile(
      path.join(root, "client/src/public/promo-leaflet.generated.ts"),
      `// Сгенерировано script/promo/leaflet.ts — руками не править.
// Листовка A4 на 2 страницы и превью страниц; ?v= (хэш PDF и превью) сбрасывает кэш статики.
export const PROMO_LEAFLET = {
  pdf: "/promo/tasksflow-leaflet.pdf?v=${v}",
  pages: ["/promo/leaflet-1.webp?v=${v}", "/promo/leaflet-2.webp?v=${v}"],
  pageSize: { width: ${PREVIEW_W}, height: ${previewH} },
  sizeKb: ${Math.round(pdf.length / 1024)},
} as const;
`,
    );
    console.log(`client/public/promo/tasksflow-leaflet.pdf: ${Math.round(pdf.length / 1024)} КБ, ${pages} стр., мягких масок нет`);
  } finally {
    await browser.close();
  }
}

await main();
