import { useEffect, useRef, useState } from "react";
import { ArrowRight, Play, RotateCcw } from "lucide-react";
import { PLANS } from "@shared/plans";
import { PROMO_VIDEO } from "../promo-video.generated";
import { trackGoal } from "../analytics";
import { goToStart } from "./start";
import { PROMO_GOALS } from "./promo-goals";

/** 93 → «1:33». */
export function clock(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** «1 мин 33 с» — для подписи кнопки скринридером. */
function spoken(sec: number): string {
  const s = Math.round(sec);
  return `${Math.floor(s / 60)} мин ${s % 60} с`;
}

/** Номер главы, которая идёт в момент t. */
export function chapterAt(t: number, chapters: ReadonlyArray<{ start: number }> = PROMO_VIDEO.chapters): number {
  let at = 0;
  chapters.forEach((c, i) => {
    if (t >= c.start - 0.05) at = i;
  });
  return at;
}

/**
 * Минута ролика из адреса `/?t=41`: на такие ссылки ведут «ключевые моменты»
 * в Google (Clip в JSON-LD, `promoVideoLd`). Не число или за концом ролика — null.
 */
export function startFromSearch(search: string, duration: number = PROMO_VIDEO.duration): number | null {
  const raw = new URLSearchParams(search).get("t");
  if (raw === null || !/^\d{1,4}(\.\d+)?$/.test(raw)) return null;
  const t = Number(raw);
  return t < duration ? t : null;
}

/** navigator.connection (Network Information API: Chrome, Android). */
export type NetInfo = { saveData?: boolean; effectiveType?: string };

/**
 * Какой файл играть. 720p (~в 2 раза легче) — телефонам (экран уже 768px),
 * при «Экономии трафика» и на медленной сети; 1080p — остальным.
 */
export function pickVideoSrc(viewportWidth: number, net?: NetInfo | null): string {
  const slow = Boolean(net?.saveData) || /^(slow-2g|2g|3g)$/.test(net?.effectiveType ?? "");
  return viewportWidth < 768 || slow ? PROMO_VIDEO.srcSmall : PROMO_VIDEO.src;
}

/**
 * Видео-обзор на лендинге. <video preload="none"> без src ничего не качает;
 * файл (1080p или 720p) выбирается при клике. Поверх — лёгкий постер-кнопка
 * (WebP, грузится лениво). Клик зовёт play() прямо в обработчике: так
 * iPhone разрешает звук. Главы под видео перематывают и подсвечивают
 * текущую. В конце — «Начать бесплатно», демо и «Смотреть снова».
 * Субтитры вшиты в кадр; дорожка VTT — для тех, кому нужен текст.
 */
export function PromoVideo() {
  const ref = useRef<HTMLVideoElement>(null);
  const [started, setStarted] = useState(false);
  const [ended, setEnded] = useState(false);
  const [chapter, setChapter] = useState(0);
  const counted = useRef(false);
  // Пришли по ссылке на главу (`/?t=41`): постер запускает ролик с неё.
  const [startAt, setStartAt] = useState(0);
  const { chapters, duration } = PROMO_VIDEO;

  useEffect(() => {
    const t = startFromSearch(window.location.search);
    if (t === null) return;
    setStartAt(t);
    setChapter(chapterAt(t));
    document.getElementById("overview")?.scrollIntoView({ block: "start" });
  }, []);

  // Постер-кнопка пропадает — фокус переходит на плеер, а не в никуда.
  useEffect(() => {
    if (started && document.activeElement === document.body) ref.current?.focus();
  }, [started]);

  const playFrom = (at: number) => {
    const v = ref.current;
    if (!v) return;
    if (!v.getAttribute("src")) {
      v.src = pickVideoSrc(window.innerWidth, (navigator as Navigator & { connection?: NetInfo }).connection);
    }
    // До загрузки метаданных браузер запоминает это как точку старта.
    v.currentTime = at;
    setChapter(chapterAt(at));
    setStarted(true);
    setEnded(false);
    if (!counted.current) {
      counted.current = true;
      trackGoal(PROMO_GOALS.play);
    }
    void v.play().catch(() => {
      // Автозапуск запрещён (энергосбережение и т.п.) — остаются кнопки плеера.
    });
  };

  return (
    <figure className="ov-video">
      <div className="ov-player">
        <video
          ref={ref}
          className="ov-video-el"
          width={PROMO_VIDEO.width}
          height={PROMO_VIDEO.height}
          preload="none"
          controls={started && !ended}
          playsInline
          tabIndex={started ? 0 : -1}
          aria-label="Видео-обзор TasksFlow"
          onPlay={() => {
            setStarted(true);
            setEnded(false);
          }}
          onEnded={() => {
            setEnded(true);
            trackGoal(PROMO_GOALS.end);
          }}
          onTimeUpdate={(e) => setChapter(chapterAt(e.currentTarget.currentTime))}
        >
          <track kind="captions" srcLang="ru" label="Русский" src={PROMO_VIDEO.captions} />
        </video>
        {!started && (
          <button
            type="button"
            className="ov-poster"
            onClick={() => playFrom(startAt)}
            aria-label={
              startAt > 0
                ? `Смотреть видео-обзор TasksFlow со звуком с ${clock(startAt)}`
                : `Смотреть видео-обзор TasksFlow со звуком, ${spoken(duration)}`
            }
          >
            <img src={PROMO_VIDEO.posterWebp} alt="" width={1280} height={720} loading="lazy" decoding="async" />
            <span className="ov-poster-cta" aria-hidden="true">
              <span className="ov-play">
                <Play className="w-5 h-5" fill="currentColor" strokeWidth={0} />
              </span>
              Смотреть видео со звуком
              <span className="ov-poster-time">{startAt > 0 ? `с ${clock(startAt)}` : clock(duration)}</span>
            </span>
          </button>
        )}
        {ended && (
          <div className="ov-end" role="group" aria-label="Видео закончилось">
            <p className="ov-end-title">Попробуйте в своей компании</p>
            <p className="ov-end-text">Бесплатно до {PLANS.start.maxUsers} сотрудников, запуск за день.</p>
            <div className="ov-end-actions">
              <a
                href="#start"
                className="ov-end-primary"
                onClick={(e) => {
                  trackGoal(PROMO_GOALS.cta);
                  goToStart(e);
                }}
              >
                Начать бесплатно <ArrowRight className="w-4 h-4" aria-hidden="true" />
              </a>
              <a href="/demo" className="ov-end-secondary">Открыть демо</a>
              <button type="button" className="ov-end-replay" onClick={() => playFrom(0)}>
                <RotateCcw className="w-4 h-4" aria-hidden="true" /> Смотреть снова
              </button>
            </div>
          </div>
        )}
      </div>
      <figcaption>
        <ol className="ov-chapters" aria-label="Главы видео">
          {chapters.map((c, i) => (
            <li key={c.title}>
              <button type="button" className="ov-chapter" aria-current={started && i === chapter ? "true" : undefined} onClick={() => playFrom(c.start)}>
                <span className="ov-chapter-time">{clock(c.start)}</span>
                <span className="ov-chapter-title">{c.title}</span>
              </button>
            </li>
          ))}
        </ol>
      </figcaption>
    </figure>
  );
}
