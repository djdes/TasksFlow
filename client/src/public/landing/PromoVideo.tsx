import { useEffect, useRef, useState } from "react";
import { Play } from "lucide-react";
import { PROMO_VIDEO } from "../promo-video.generated";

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
 * Видео-обзор на лендинге. <video preload="none"> есть в разметке сразу, но
 * ничего не качает, пока его не запустят; поверх — лёгкий постер-кнопка
 * (картинка грузится лениво). Клик зовёт play() прямо в обработчике: так
 * iPhone разрешает звук. Главы под видео перематывают и подсвечивают
 * текущую. Субтитры вшиты в кадр; дорожка VTT — для тех, кому нужен текст.
 */
export function PromoVideo() {
  const ref = useRef<HTMLVideoElement>(null);
  const [started, setStarted] = useState(false);
  const [chapter, setChapter] = useState(0);
  const { chapters, duration } = PROMO_VIDEO;

  // Постер-кнопка пропадает — фокус переходит на плеер, а не в никуда.
  useEffect(() => {
    if (started && document.activeElement === document.body) ref.current?.focus();
  }, [started]);

  const playFrom = (at: number) => {
    const v = ref.current;
    if (!v) return;
    // До загрузки метаданных браузер запоминает это как точку старта.
    v.currentTime = at;
    setChapter(chapterAt(at));
    setStarted(true);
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
          src={PROMO_VIDEO.src}
          width={PROMO_VIDEO.width}
          height={PROMO_VIDEO.height}
          preload="none"
          controls={started}
          playsInline
          tabIndex={started ? 0 : -1}
          aria-label="Видео-обзор TasksFlow"
          onPlay={() => setStarted(true)}
          onTimeUpdate={(e) => setChapter(chapterAt(e.currentTarget.currentTime))}
        >
          <track kind="captions" srcLang="ru" label="Русский" src={PROMO_VIDEO.captions} />
        </video>
        {!started && (
          <button
            type="button"
            className="ov-poster"
            onClick={() => playFrom(0)}
            aria-label={`Смотреть видео-обзор TasksFlow со звуком, ${spoken(duration)}`}
          >
            <img src={PROMO_VIDEO.poster} alt="" width={PROMO_VIDEO.width} height={PROMO_VIDEO.height} loading="lazy" decoding="async" />
            <span className="ov-poster-cta" aria-hidden="true">
              <span className="ov-play">
                <Play className="w-5 h-5" fill="currentColor" strokeWidth={0} />
              </span>
              Смотреть видео со звуком
              <span className="ov-poster-time">{clock(duration)}</span>
            </span>
          </button>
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
