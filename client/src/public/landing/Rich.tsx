import { Fragment } from "react";
import { richParts } from "./overview-content";

/**
 * Текст с **важным** жирным — разметка из overview-content.ts. По умолчанию
 * выделение — <strong>; в заголовке, где всё и так жирное, выделяют цветом
 * (className).
 */
export function Rich({ text, className }: { text: string; className?: string }) {
  return (
    <>
      {richParts(text).map((p, i) =>
        p.bold ? (
          className ? <span key={i} className={className}>{p.text}</span> : <strong key={i}>{p.text}</strong>
        ) : (
          <Fragment key={i}>{p.text}</Fragment>
        ),
      )}
    </>
  );
}
