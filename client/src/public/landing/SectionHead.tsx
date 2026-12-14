import type { ReactNode } from "react";

/** Заголовок секции публичных страниц: надзаголовок, заголовок и подводка. */
export function SectionHead({ eyebrow, title, lead, align = "center" }: { eyebrow: string; title: ReactNode; lead?: ReactNode; align?: "center" | "left" }) {
  return (
    <div data-reveal className={`lp-head ${align === "left" ? "is-left" : ""}`}>
      <span className="lp-eyebrow">{eyebrow}</span>
      <h2 className="lp-title">{title}</h2>
      {lead && <p className="lp-lead">{lead}</p>}
    </div>
  );
}
