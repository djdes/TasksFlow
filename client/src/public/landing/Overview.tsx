import { useState, type KeyboardEvent } from "react";
import { Check, Download, Monitor, Smartphone } from "lucide-react";
import { PromoVideo } from "./PromoVideo";
import { OVERVIEW_ROLES, OVERVIEW_WHO, OVERVIEW_WHO_LEAD, OVERVIEW_WHO_NOTE, OVERVIEW_WHY } from "./overview-content";
import { PROMO_LEAFLET } from "../promo-leaflet.generated";
import { PROMO_SHOTS } from "../promo-shots.generated";
import { trackGoal } from "../analytics";
import { PROMO_GOALS } from "./promo-goals";
import { Rich } from "./Rich";

type ShotName = "admin-tasks" | "admin-verify" | "worker-tasks" | "worker-task";
type Role = keyof typeof OVERVIEW_ROLES;

const SHOT_ALT: Record<ShotName, string> = {
  "admin-tasks": "Кабинет руководителя: задачи на сегодня, прогресс дня и сотрудники",
  "admin-verify": "Проверка работы: фото-эталон рядом с фото сотрудника, кнопки «Принять» и «Вернуть»",
  "worker-tasks": "Телефон сотрудника: список задач на сегодня",
  "worker-task": "Телефон сотрудника: задача с фото-примером и кнопкой «Готово»",
};

const ROLE_SHOTS: Record<Role, readonly [ShotName, ShotName]> = {
  admin: ["admin-tasks", "admin-verify"],
  worker: ["worker-tasks", "worker-task"],
};

const ROLE_ICON = { admin: Monitor, worker: Smartphone } as const;
const ROLES = Object.keys(OVERVIEW_ROLES) as Role[];

/**
 * Снимок демо-кабинета в светлой и тёмной теме — виден тот, что под тему
 * сайта; второй скрыт (display: none) и с loading="lazy" не качается.
 * srcSet + sizes: телефон берёт малый вариант (960 / 480 px), ПК — полный.
 */
function Shot({ name, box, sizes }: { name: ShotName; box: { width: number; height: number }; sizes: string }) {
  const light = PROMO_SHOTS[name];
  const dark = PROMO_SHOTS[`${name}-dark`];
  return (
    <>
      <img className="ov-shot-img is-light" src={light.src} srcSet={light.srcSet} sizes={sizes} alt={SHOT_ALT[name]} {...box} loading="lazy" decoding="async" />
      <img className="ov-shot-img is-dark" src={dark.src} srcSet={dark.srcSet} sizes={sizes} alt={SHOT_ALT[name]} {...box} loading="lazy" decoding="async" />
    </>
  );
}

const DESKTOP = { width: 1440, height: 900 };
const PHONE = { width: 780, height: 1688 };
/** Ширина рамки на странице — по .ov-panel-stage в public.css. */
const SIZES = {
  browser: "(min-width: 1024px) 600px, 88vw",
  browserSecond: "(min-width: 1024px) 390px, 55vw",
  phone: "(min-width: 640px) 260px, 40vw",
} as const;

function Browser({ name, className = "", sizes = SIZES.browser }: { name: ShotName; className?: string; sizes?: string }) {
  return (
    <div className={`ov-browser ${className}`}>
      <div className="ov-browser-bar" aria-hidden="true">
        <i /><i /><i />
        <span>tasksflow.ru</span>
      </div>
      <Shot name={name} box={DESKTOP} sizes={sizes} />
    </div>
  );
}

function Phone({ name, className = "" }: { name: ShotName; className?: string }) {
  return (
    <div className={`ov-phone ${className}`}>
      <Shot name={name} box={PHONE} sizes={SIZES.phone} />
    </div>
  );
}

/**
 * Интерфейс руководителя и сотрудника: две вкладки, у каждой — два
 * настоящих экрана демо-кабинета и что человек там делает. Обе панели
 * есть в SSR-разметке (неактивная — hidden), картинки грузятся лениво.
 */
function RoleScreens() {
  const [role, setRoleState] = useState<Role>("admin");
  const setRole = (r: Role) => {
    if (r === "worker" && role !== "worker") trackGoal(PROMO_GOALS.worker);
    setRoleState(r);
  };
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight" && e.key !== "Home" && e.key !== "End") return;
    e.preventDefault();
    const i = ROLES.indexOf(role);
    const next = e.key === "Home" ? 0 : e.key === "End" ? ROLES.length - 1 : (i + (e.key === "ArrowRight" ? 1 : -1) + ROLES.length) % ROLES.length;
    setRole(ROLES[next]);
    document.getElementById(`ov-tab-${ROLES[next]}`)?.focus();
  };

  return (
    <div className="ov-ui" data-reveal>
      <div className="ov-ui-head">
        <h3 className="ov-ui-title">Руководитель — на компьютере, сотрудники — с телефона</h3>
        <div className="ov-tabs" role="tablist" aria-label="Чей экран показать" onKeyDown={onKey}>
          {ROLES.map((r) => {
            const Icon = ROLE_ICON[r];
            return (
              <button
                key={r}
                id={`ov-tab-${r}`}
                type="button"
                role="tab"
                className="ov-tab"
                aria-selected={role === r}
                aria-controls={`ov-panel-${r}`}
                tabIndex={role === r ? 0 : -1}
                onClick={() => setRole(r)}
              >
                <Icon className="w-4 h-4" aria-hidden="true" />
                {OVERVIEW_ROLES[r].title}
              </button>
            );
          })}
        </div>
      </div>

      {ROLES.map((r) => {
        const info = OVERVIEW_ROLES[r];
        const [main, second] = ROLE_SHOTS[r];
        return (
          <div key={r} id={`ov-panel-${r}`} role="tabpanel" aria-labelledby={`ov-tab-${r}`} hidden={role !== r} className={`ov-panel is-${r}`}>
            <div className="ov-panel-copy">
              <p className="ov-panel-where">{info.where}</p>
              <ul className="ov-points">
                {info.points.map((p) => (
                  <li key={p}>
                    <Check className="w-4 h-4" strokeWidth={3} aria-hidden="true" />
                    <span><Rich text={p} /></span>
                  </li>
                ))}
              </ul>
              <a href="/demo" className="hero-demo-link">Открыть демо-кабинет — без регистрации</a>
            </div>
            <div className="ov-panel-stage">
              {r === "admin" ? (
                <>
                  <Browser name={main} />
                  <Browser name={second} className="is-second" sizes={SIZES.browserSecond} />
                </>
              ) : (
                <>
                  <Phone name={main} />
                  <Phone name={second} className="is-second" />
                </>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}

/** Листовка на 2 страницы: превью страниц и ссылка на PDF. */
function Leaflet() {
  const mb = (PROMO_LEAFLET.sizeKb / 1024).toFixed(1).replace(".", ",");
  return (
    <a className="ov-leaflet" href={PROMO_LEAFLET.pdf} target="_blank" rel="noopener" onClick={() => trackGoal(PROMO_GOALS.leaflet)}>
      <span className="ov-leaflet-pages" aria-hidden="true">
        {PROMO_LEAFLET.pages.map((src) => (
          <img key={src} src={src} alt="" {...PROMO_LEAFLET.pageSize} loading="lazy" decoding="async" />
        ))}
      </span>
      <span className="ov-leaflet-copy">
        <span className="ov-leaflet-title">Листовка — PDF, 2 страницы</span>
        <span className="ov-leaflet-text">Как это работает, экраны и тарифы. Можно распечатать или переслать коллегам.</span>
        <span className="ov-leaflet-cta">
          <Download className="w-4 h-4" aria-hidden="true" /> Скачать · {mb} МБ
        </span>
      </span>
    </a>
  );
}

/** Блок «Обзор»: видео, зачем и для кого, листовка и интерфейс по ролям. */
export function Overview() {
  return (
    <>
      <div className="ov-top">
        <div data-reveal className="ov-media">
          <PromoVideo />
          <Leaflet />
        </div>
        <div className="ov-side">
          <div data-reveal className="ov-card">
            <h3 className="ov-card-title">Что это даёт</h3>
            <ul className="ov-why">
              {OVERVIEW_WHY.map(([title, text]) => (
                <li key={title}>
                  <span className="ov-why-ok" aria-hidden="true"><Check className="w-3.5 h-3.5" strokeWidth={3.2} /></span>
                  <span><b className="ov-why-title">{title}</b><Rich text={text} /></span>
                </li>
              ))}
            </ul>
          </div>
          <div data-reveal style={{ transitionDelay: "80ms" }} className="ov-card">
            <h3 className="ov-card-title">Для кого</h3>
            <p className="ov-who-lead"><Rich text={OVERVIEW_WHO_LEAD} /></p>
            <ul className="ov-who">
              {OVERVIEW_WHO.map((w) => <li key={w}>{w}</li>)}
            </ul>
            <p className="ov-who-note"><Rich text={OVERVIEW_WHO_NOTE} /></p>
          </div>
        </div>
      </div>
      <RoleScreens />
    </>
  );
}
