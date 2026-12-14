import { ArrowRight, Building2, ChefHat, Factory, Warehouse, type LucideIcon } from "lucide-react";
import { INDUSTRIES, industryPath, type IndustryIcon } from "../industries";

export const INDUSTRY_ICONS: Record<IndustryIcon, LucideIcon> = {
  chef: ChefHat,
  factory: Factory,
  warehouse: Warehouse,
  building: Building2,
};

/**
 * Карточки отраслей со ссылками на их страницы: главная, раздел «Отрасли»
 * и «Другие отрасли» внизу отраслевой страницы (там — без текущей).
 */
export function IndustryCards({ except, headingLevel = 3 }: { except?: string; headingLevel?: 2 | 3 }) {
  const Heading = headingLevel === 2 ? "h2" : "h3";
  const list = INDUSTRIES.filter((i) => i.slug !== except);
  return (
    <ul className={`ind-cards ${list.length === 3 ? "is-three" : ""}`}>
      {list.map((it, i) => {
        const Icon = INDUSTRY_ICONS[it.icon];
        return (
          <li key={it.slug} data-reveal style={{ transitionDelay: `${i * 60}ms` }}>
            <a href={industryPath(it.slug)} className="ind-card press">
              <span className="ind-card-icon" aria-hidden="true">
                <Icon className="w-5 h-5" />
              </span>
              <Heading className="ind-card-title">{it.name}</Heading>
              <p className="ind-card-text">{it.short}</p>
              <span className="ind-card-more">
                Подробнее <ArrowRight className="w-4 h-4" aria-hidden="true" />
              </span>
            </a>
          </li>
        );
      })}
    </ul>
  );
}
