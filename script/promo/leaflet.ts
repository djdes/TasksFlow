// Листовка TasksFlow: две страницы A4 — что это, зачем, для кого, экраны
// руководителя и сотрудника, как это работает, возможности, базовые цены
// и контакты. HTML → PDF в Chromium.
//
//   npm run build && node script/promo/capture.mjs   (снимки интерфейса)
//   npx tsx script/promo/leaflet.ts
//
// Цены и состав тарифов — из shared/plans.ts и DEFAULT_PRICES
// (shared/billing.ts), как на лендинге без цен из базы. Поменялись цены —
// перегенерировать листовку.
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
import {
  BarChart3,
  Bell,
  Camera,
  Check,
  Coins,
  ListChecks,
  Plug,
  Repeat,
  ShieldCheck,
  Smartphone,
  Users,
} from "lucide-react";
import QRCode from "qrcode";
import { chromium, type Page } from "playwright";
import { PLAN_FEATURES, PLAN_IDS, PLANS, type PlanId } from "../../shared/plans";
import { DEFAULT_PRICES, formatRub, monthlyRate } from "../../shared/billing";
import {
  OVERVIEW_ROLES as ROLES,
  OVERVIEW_WHAT,
  OVERVIEW_WHO as WHO,
  OVERVIEW_WHO_LEAD,
  OVERVIEW_WHO_NOTE,
  OVERVIEW_WHY as WHY,
} from "../../client/src/public/landing/overview-content";
// @ts-expect-error — общий помощник промо-скриптов на чистом JS
import { launchChromium, root } from "./preview.mjs";

const SHOTS = path.join(root, "output/promo/shots");
const PUBLIC = path.join(root, "client/public/promo");
const SITE = "tasksflow.ru";
const EMAIL = "support@tasksflow.ru";
const QR_URL = "https://tasksflow.ru/?utm_source=leaflet&utm_medium=print";

const file = (p: string) => pathToFileURL(p).href;
// В PDF снимки идут в JPEG: PNG Chromium вшивает без сжатия с потерями, и
// листовка весила 1,7 МБ. Готовит их toJpeg() перед сборкой страницы.
const JPG = path.join(root, "output/promo/leaflet-img");
const LEAFLET_SHOTS = { "admin-tasks": 1440, "admin-new-filled": 1440, "admin-verify": 1440, "worker-task-photo": 780 } as const;
const shot = (name: keyof typeof LEAFLET_SHOTS) => file(path.join(JPG, `${name}.jpg`));
const font = (family: string, weight: number) =>
  ["cyrillic", "latin"]
    .map(
      (subset) =>
        `@font-face{font-family:"${family}";font-weight:${weight};src:url("${file(path.join(root, `node_modules/@fontsource/${family.toLowerCase()}/files/${family.toLowerCase()}-${subset}-${weight}-normal.woff2`))}") format("woff2")${subset === "latin" ? ";unicode-range:U+0000-00FF" : ""}}`,
    )
    .join("\n");
const icon = (C: ComponentType<{ size?: number; strokeWidth?: number }>, size = 18) => renderToStaticMarkup(createElement(C, { size, strokeWidth: 2.2 }));
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");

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

/** Кусок снимка: crop — прямоугольник в CSS px окна, w — ширина рамки. */
function crop(name: keyof typeof LEAFLET_SHOTS, viewport: { width: number; height: number }, c: { x: number; y: number; w: number; h: number }, w: number) {
  const k = w / c.w;
  return `<div class="crop" style="width:${w}px;height:${Math.round(c.h * k)}px"><img src="${shot(name)}" style="width:${viewport.width * k}px;height:${viewport.height * k}px;left:${-c.x * k}px;top:${-c.y * k}px" alt=""></div>`;
}

const FEATURES: Array<[ComponentType<{ size?: number; strokeWidth?: number }>, string, string]> = [
  [Camera, "Фотоотчёты", "с датой и временем на снимке"],
  [ListChecks, "Чек-листы", "пункт — фото или отметка"],
  [Repeat, "Регулярные задачи", "каждый день или по дням недели"],
  [ShieldCheck, "Проверка", "«Принять» или «Вернуть» с причиной"],
  [Coins, "Премии за задачи", "начисляются сами, баланс у сотрудника"],
  [Bell, "Уведомления", "Telegram и push: утро, вечер, своё время"],
  [BarChart3, "История и отчёты", "по дням и людям, выгрузка CSV"],
  [Users, "Роли и права", "кто ставит задачи, кто проверяет"],
  [Smartphone, "Приложение", "Android и iPhone, вход по PIN или QR"],
  [Plug, "Интеграции", "API-ключи и связка с WeSetup"],
];

async function html(): Promise<string> {
  const qr = await QRCode.toString(QR_URL, { type: "svg", margin: 0, color: { dark: "#10142cff", light: "#ffffffff" } });
  const check = icon(Check, 14);
  const desktop = { width: 1440, height: 900 };
  const phone = { width: 390, height: 844 };
  const plans = prices();
  return `<!DOCTYPE html><html lang="ru"><head><meta charset="utf-8"><title>TasksFlow — листовка</title><style>
${font("Onest", 700)}
${font("Onest", 800)}
${font("Manrope", 500)}
${font("Manrope", 600)}
${font("Manrope", 700)}
@page { size: A4; margin: 0; }
* { box-sizing: border-box; margin: 0; padding: 0; }
html { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
body { font-family: "Manrope", sans-serif; color: #10142c; font-size: 12.5px; line-height: 1.42; background: #d9dbe6; }
.page { width: 210mm; height: 297mm; padding: 11mm 13mm 9mm; position: relative; overflow: hidden; background: #fff; page-break-after: always; display: flex; flex-direction: column; }
.page:last-child { page-break-after: auto; }
.page > * { flex-shrink: 0; }
@media screen { .page { margin: 0 auto 16px; } }
h1, h2, h3, .display { font-family: "Onest", sans-serif; letter-spacing: -0.02em; }
.top { display: flex; align-items: center; justify-content: space-between; margin-bottom: 5mm; }
.logo { display: inline-flex; align-items: center; gap: 9px; font-family: "Onest"; font-weight: 800; font-size: 21px; letter-spacing: -0.02em; }
.logo .flow { color: #5566f6; }
.logo svg { width: 30px; height: 30px; }
.top .url { font-weight: 700; color: #5566f6; font-size: 13px; }
.top .tag { color: #6b7090; font-weight: 600; font-size: 12px; }
.hero { border-radius: 20px; padding: 7.5mm 9mm 7mm; color: #fff; background: radial-gradient(420px 260px at 85% 0%, rgba(139,92,246,.55), transparent 70%), linear-gradient(140deg, #4b5bef 0%, #3a3fc0 55%, #1f2370 100%); position: relative; overflow: hidden; }
.hero .eyebrow { font-weight: 700; font-size: 11.5px; letter-spacing: .06em; text-transform: uppercase; opacity: .8; }
.hero h1 { font-size: 30px; line-height: 1.1; margin: 2.5mm 0 3mm; font-weight: 800; }
.hero p { font-size: 13.5px; line-height: 1.5; max-width: 160mm; opacity: .92; }
.chips { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 4.5mm; }
.chip { display: inline-flex; align-items: center; gap: 5px; padding: 5px 11px; border-radius: 999px; font-weight: 700; font-size: 11.5px; }
.hero .chip { background: rgba(255,255,255,.16); border: 1px solid rgba(255,255,255,.25); }
.hero .chip svg { color: #6ee7b7; }
.grid2 { display: grid; grid-template-columns: 1fr 1fr; gap: 8mm; }
h2 { font-size: 18px; font-weight: 800; margin-bottom: 2.5mm; }
h2 .k { color: #5566f6; }
.why li { list-style: none; display: grid; grid-template-columns: 22px 1fr; gap: 8px; margin-bottom: 2mm; }
.why .ok { width: 20px; height: 20px; border-radius: 50%; background: #dcfce7; color: #15803d; display: grid; place-items: center; margin-top: 1px; }
.why b { display: block; font-size: 13px; }
.why span { color: #4b5070; }
.who .chip { background: #eef0ff; color: #3640b8; padding: 4px 10px; font-size: 11.2px; }
.who p { color: #4b5070; margin-top: 2.5mm; }
.section { margin-top: 5.5mm; }
.ui { display: grid; grid-template-columns: 1.45fr 1fr; gap: 7mm; align-items: end; }
.laptop .lid { border-radius: 10px; padding: 5px; background: #1d2238; box-shadow: 0 12px 30px -14px rgba(20,24,60,.55); }
.laptop .lid img { display: block; width: 100%; border-radius: 5px; }
.laptop .base { height: 7px; margin: 0 -4%; border-radius: 0 0 10px 10px; background: linear-gradient(#3a4060, #1d2238); }
.phone { width: 32mm; margin: 0 auto; border-radius: 20px; padding: 4px; background: #1d2238; box-shadow: 0 12px 30px -14px rgba(20,24,60,.55); }
.phone img { display: block; width: 100%; border-radius: 16px; }
.role { margin-top: 3.5mm; }
.role h3 { font-size: 15px; font-weight: 800; display: flex; align-items: center; gap: 7px; }
.role h3 .dot { width: 9px; height: 9px; border-radius: 50%; background: #5566f6; }
.role .sub { color: #6b7090; font-size: 11.5px; margin: 1px 0 2mm 16px; }
.role ul { list-style: none; margin-left: 16px; }
.role li { position: relative; padding-left: 14px; margin-bottom: 1.2mm; }
.role li::before { content: ""; position: absolute; left: 0; top: 6px; width: 6px; height: 6px; border-radius: 2px; background: #34d399; }
.foot { margin-top: auto; padding-top: 3mm; display: flex; justify-content: space-between; color: #6b7090; font-size: 11px; font-weight: 600; border-top: 1px solid #e6e8f0; }
.steps { display: grid; grid-template-columns: repeat(3, 1fr); gap: 5mm; }
.step .shot { height: 33mm; border-radius: 12px; overflow: hidden; background: #eef0f6; display: grid; place-items: center; border: 1px solid #e3e6ef; }
.crop { position: relative; overflow: hidden; border-radius: 8px; box-shadow: 0 8px 22px -12px rgba(20,24,60,.5); }
.crop img { position: absolute; max-width: none; }
.step .n { display: inline-grid; place-items: center; width: 22px; height: 22px; border-radius: 50%; background: #5566f6; color: #fff; font-family: "Onest"; font-weight: 800; font-size: 12px; margin: 2.5mm 0 1mm; }
.step h3 { font-size: 13.5px; font-weight: 800; line-height: 1.25; }
.step p { color: #4b5070; margin-top: 1mm; font-size: 11.8px; }
.feat { display: grid; grid-template-columns: 1fr 1fr; gap: 1.8mm 7mm; }
.feat div { display: grid; grid-template-columns: 28px 1fr; gap: 9px; align-items: center; }
.feat .ic { width: 28px; height: 28px; border-radius: 9px; background: #eef0ff; color: #4b5bef; display: grid; place-items: center; }
.feat b { display: block; font-size: 12.8px; }
.feat span { color: #5b6080; font-size: 11.5px; line-height: 1.3; }
.plans { display: grid; grid-template-columns: repeat(3, 1fr); gap: 4mm; }
.plan { border-radius: 14px; border: 1.5px solid #e3e6ef; padding: 4mm 4.5mm 3mm; position: relative; }
.plan.hot { border-color: #5566f6; background: linear-gradient(180deg, #f3f4ff, #fff 60%); }
.plan .badge { position: absolute; top: -9px; right: 12px; background: #5566f6; color: #fff; font-weight: 700; font-size: 10.5px; padding: 2px 9px; border-radius: 999px; }
.plan h3 { font-size: 14px; font-weight: 800; }
.plan .price { font-family: "Onest"; font-weight: 800; font-size: 24px; letter-spacing: -0.02em; margin-top: 1mm; line-height: 1.1; }
.plan .note { color: #6b7090; font-size: 11.5px; font-weight: 600; margin-bottom: 2mm; }
.plan ul { list-style: none; }
.plan li { display: grid; grid-template-columns: 16px 1fr; gap: 5px; margin-bottom: 0.6mm; font-size: 11.8px; }
.plan li svg { color: #15803d; margin-top: 2px; }
.pay { margin-top: 2.5mm; color: #6b7090; font-size: 11px; }
.cta { margin-top: 5mm; border-radius: 18px; padding: 5mm 7mm; color: #fff; background: radial-gradient(360px 200px at 90% 10%, rgba(139,92,246,.5), transparent 70%), linear-gradient(140deg, #1f2370, #10143f); display: grid; grid-template-columns: 1fr auto; gap: 7mm; align-items: center; }
.cta h2 { color: #fff; font-size: 18px; margin-bottom: 1.5mm; }
.cta .url { font-family: "Onest"; font-weight: 800; font-size: 27px; letter-spacing: -0.02em; color: #fff; }
.cta .row { opacity: .85; margin-top: 1mm; font-size: 12.5px; }
.cta .row b { opacity: 1; }
.qr { background: #fff; border-radius: 12px; padding: 8px; width: 29mm; text-align: center; color: #10142c; font-size: 10px; font-weight: 700; }
.qr svg { display: block; width: 100%; height: auto; margin-bottom: 4px; }
</style></head><body>

<section class="page">
  <div class="top">
    <span class="logo">${LOGO}<span>Tasks<span class="flow">Flow</span></span></span>
    <span class="tag">Задачи · фотоотчёты · премии</span>
    <span class="url">${SITE}</span>
  </div>
  <div class="hero">
    <div class="eyebrow">Что такое TasksFlow</div>
    <h1>Ставьте задачи. Получайте фото.<br>Контролируйте смену.</h1>
    <p>${OVERVIEW_WHAT}</p>
    <div class="chips">${["Бесплатно до 5 человек", "Запуск за один день", "Без обучения"].map((c) => `<span class="chip">${check}${c}</span>`).join("")}</div>
  </div>

  <div class="grid2 section">
    <div class="why"><h2>Зачем это <span class="k">нужно</span></h2><ul>
      ${WHY.map(([t, d]) => `<li><span class="ok">${check}</span><div><b>${t}</b><span>${d}</span></div></li>`).join("")}
    </ul></div>
    <div class="who"><h2>Для <span class="k">кого</span></h2>
      <p style="margin:0 0 2.5mm">${OVERVIEW_WHO_LEAD}</p>
      <div class="chips" style="margin-top:0">${WHO.map((w) => `<span class="chip">${w}</span>`).join("")}</div>
      <p>${OVERVIEW_WHO_NOTE}</p>
    </div>
  </div>

  <div class="section">
    <h2>Два экрана: <span class="k">руководитель</span> и <span class="k">сотрудник</span></h2>
    <div class="ui">
      <div>
        <div class="laptop"><div class="lid"><img src="${shot("admin-tasks")}" alt=""></div><div class="base"></div></div>
        <div class="role"><h3><span class="dot"></span>${ROLES.admin.title}</h3><div class="sub">${ROLES.admin.where}</div><ul>${ROLES.admin.points.map((p) => `<li>${esc(p)}</li>`).join("")}</ul></div>
      </div>
      <div>
        <div class="phone"><img src="${shot("worker-task-photo")}" alt=""></div>
        <div class="role"><h3><span class="dot" style="background:#34d399"></span>${ROLES.worker.title}</h3><div class="sub">${ROLES.worker.where}</div><ul>${ROLES.worker.points.map((p) => `<li>${esc(p)}</li>`).join("")}</ul></div>
      </div>
    </div>
  </div>
  <div class="foot"><span>${SITE} · ${EMAIL}</span><span>1 / 2</span></div>
</section>

<section class="page">
  <div class="top">
    <span class="logo">${LOGO}<span>Tasks<span class="flow">Flow</span></span></span>
    <span class="url">${SITE}</span>
  </div>
  <h2>Как это <span class="k">работает</span></h2>
  <div class="steps">
    <div class="step"><div class="shot">${crop("admin-new-filled", desktop, { x: 296, y: 110, w: 780, h: 580 }, 180)}</div><span class="n">1</span><h3>Руководитель ставит задачу</h3><p>Что сделать, кому и к какому сроку. Можно добавить фото-пример, чек-лист и премию.</p></div>
    <div class="step"><div class="shot">${crop("worker-task-photo", phone, { x: 0, y: 270, w: 390, h: 574 }, 94)}</div><span class="n">2</span><h3>Сотрудник делает и присылает фото</h3><p>Открывает задачу в телефоне, снимает результат и нажимает «Готово».</p></div>
    <div class="step"><div class="shot">${crop("admin-verify", desktop, { x: 296, y: 150, w: 770, h: 560 }, 180)}</div><span class="n">3</span><h3>Руководитель принимает работу</h3><p>Сравнивает фото с эталоном. «Принять» — премия начислена, «Вернуть» — с причиной.</p></div>
  </div>

  <div class="section">
    <h2>Возможности</h2>
    <div class="feat">${FEATURES.map(([I, t, d]) => `<div><span class="ic">${icon(I, 17)}</span><span><b>${t}</b><span>${d}</span></span></div>`).join("")}</div>
  </div>

  <div class="section">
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

const LOGO = `<svg viewBox="0 0 32 32" aria-hidden="true"><rect width="32" height="32" rx="9" fill="#5566f6"/><path d="M8 12V9.5A1.5 1.5 0 0 1 9.5 8H12M20 8h2.5A1.5 1.5 0 0 1 24 9.5V12M24 20v2.5a1.5 1.5 0 0 1-1.5 1.5H20M12 24H9.5A1.5 1.5 0 0 1 8 22.5V20" fill="none" stroke="#fff" stroke-opacity=".55" stroke-width="2" stroke-linecap="round"/><path d="m11.5 16.5 3 3 6-7" fill="none" stroke="#fff" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

/** PNG-снимки (2x) → JPEG нужной ширины: снимки ПК в 1x хватает на ~400 dpi в печати. */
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
    console.log(`client/public/promo/tasksflow-leaflet.pdf: ${Math.round(pdf.length / 1024)} КБ, ${pages} стр.`);
  } finally {
    await browser.close();
  }
}

await main();
