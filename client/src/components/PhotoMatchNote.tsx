import { useState } from "react";
import { Images } from "lucide-react";
import { PhotoViewer, type ViewerPhoto } from "@/components/PhotoViewer";
import type { PhotoMatch } from "@shared/photo-match";

/** Больше трёх пометок у одной задачи — остальные одной строкой. */
const SHOWN = 3;

type ChecklistTitle = { id: string; title: string };

type Shot = ViewerPhoto & { label: string; caption: string };

/** Новое фото и, если его видно, прежнее (или фото-пример). Адрес может совпадать. */
function shotsOf(m: PhotoMatch): Shot[] {
  const shots: Shot[] = [{ url: m.photoUrl, label: "Новое фото", caption: "Новое" }];
  if (m.previous.photoUrl) {
    shots.push(
      m.kind === "example"
        ? { url: m.previous.photoUrl, label: "Фото-пример", caption: "Пример" }
        : { url: m.previous.photoUrl, label: "Прежнее фото", caption: "Прежнее" },
    );
  }
  return shots;
}

/**
 * «Фото похоже на прежнее» — в окне задачи и на «На проверке», только тому,
 * кто принимает задачу (сервер другим пометок не отдаёт). Подпись и рядом
 * миниатюры нового и прежнего фото; касание — во весь экран.
 */
export function PhotoMatchNote({
  matches,
  checklist,
  className,
}: {
  matches: readonly PhotoMatch[] | undefined;
  /** Пункты чек-листа задачи: у фото пункта подписываем, какого. */
  checklist?: readonly ChecklistTitle[] | null;
  className?: string;
}) {
  const [viewer, setViewer] = useState<{ photos: ViewerPhoto[]; index: number } | null>(null);
  // Прежнее фото могли удалить с диска — пустую рамку не показываем.
  const [broken, setBroken] = useState<ReadonlySet<string>>(() => new Set());
  if (!matches || matches.length === 0) return null;
  const shown = matches.slice(0, SHOWN);
  const rest = matches.length - shown.length;
  return (
    <section
      className={className ? `photo-match-note ${className}` : "photo-match-note"}
      aria-label="Повторное фото"
      data-testid="photo-match-note"
    >
      {shown.map((m) => {
        const shots = shotsOf(m).filter((shot) => !broken.has(shot.url));
        const item = m.itemId ? checklist?.find((i) => i.id === m.itemId)?.title : null;
        return (
          <div key={`${m.itemId ?? ""}|${m.photoUrl}`} className="photo-match-row" data-kind={m.kind}>
            <p className="photo-match-text">
              <Images aria-hidden="true" />
              <span>
                {m.text}
                {item ? <span className="photo-match-item">Пункт «{item}»</span> : null}
              </span>
            </p>
            <div className="photo-match-shots">
              {shots.map((shot, index) => (
                <button
                  key={shot.caption}
                  type="button"
                  className="photo-match-shot"
                  onClick={() => setViewer({ photos: shots, index })}
                  aria-label={`${shot.label}: открыть на весь экран`}
                >
                  <img
                    src={shot.url}
                    alt=""
                    loading="lazy"
                    decoding="async"
                    onError={() => setBroken((prev) => new Set(prev).add(shot.url))}
                  />
                  <span>{shot.caption}</span>
                </button>
              ))}
            </div>
          </div>
        );
      })}
      {rest > 0 ? <p className="photo-match-more">Ещё похожих фото: {rest}</p> : null}
      <PhotoViewer
        photos={viewer?.photos ?? []}
        index={viewer?.index ?? 0}
        open={viewer !== null}
        onOpenChange={(open) => { if (!open) setViewer(null); }}
        onIndexChange={(index) => setViewer((prev) => (prev ? { ...prev, index } : prev))}
      />
    </section>
  );
}

/** Подсказка к значку: с чем совпало. */
export function photoMatchHint(matches: readonly PhotoMatch[]): string {
  return matches.every((m) => m.kind === "example")
    ? "Фото совпадает с фото-примером"
    : "Фото похоже на присланное раньше";
}
