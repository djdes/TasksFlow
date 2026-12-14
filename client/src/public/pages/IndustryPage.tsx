import { ArrowRight, BookCheck, Camera, Check, Clock, Play, X } from "lucide-react";
import { Nav } from "../components/Nav";
import { Footer } from "../components/Footer";
import { Breadcrumbs } from "../components/Breadcrumbs";
import { ArticleCard } from "../components/ArticleCard";
import { AuthForm } from "../landing/auth";
import { Rich } from "../landing/Rich";
import { SectionHead } from "../landing/SectionHead";
import { INDUSTRY_ICONS, IndustryCards } from "../landing/IndustryCards";
import { INDUSTRIES_LEAD, INDUSTRIES_PATH, INDUSTRIES_TITLE, INDUSTRY_BY_SLUG } from "../industries";
import { goToStart } from "../landing/start";
import { NotFoundPage } from "./NotFound";
import { PLAN_FEATURES, PLANS } from "@shared/plans";
import type { IndustryPageData } from "../types";

/** Три шага — те же, что в «Как это работает» на главной, коротко. */
const STEPS = [
  { title: "Поставьте задачи", text: "Что сделать, кому и к какому сроку. Регулярные задачи повторяются сами." },
  { title: "Сотрудники выполняют", text: "Сервис напоминает, что и когда сделать. Выполнение подтверждается фото." },
  { title: "Контролируйте результат", text: "Видите фактическое выполнение. Принимаете работу или возвращаете на доработку." },
];

/** Финальный блок с формой входа — как на главной; id="start" для кнопок страницы. */
function StartBlock() {
  return (
    <section className="max-w-6xl mx-auto px-4 pb-24">
      <div data-reveal className="cta-ink">
        <div className="cta-ink-bg" aria-hidden="true" />
        <div className="relative grid lg:grid-cols-[1.1fr_.9fr] gap-10 items-center">
          <div className="text-center lg:text-left">
            <h2 className="cta-title">Подключите компанию сегодня</h2>
            <p className="cta-lead">Регистрация — по телефону или email. Бесплатно для команды до {PLANS.start.maxUsers} человек.</p>
            <ul className="cta-points">
              {PLAN_FEATURES.start.map((f) => <li key={f}><Check className="w-4 h-4" strokeWidth={3} />{f}</li>)}
            </ul>
          </div>
          <div id="start" className="cta-form" data-cookie-avoid>
            <AuthForm layout="stacked" />
          </div>
        </div>
      </div>
    </section>
  );
}

/** /otrasli/<slug>: задачи и результат для одной отрасли. */
export function IndustryPage({ slug, data }: { slug: string; data: IndustryPageData | null }) {
  const it = INDUSTRY_BY_SLUG.get(slug);
  if (!it) return <NotFoundPage />;
  const related = data?.related ?? [];
  const Icon = INDUSTRY_ICONS[it.icon];
  return (
    <div className="landing min-h-screen bg-background text-foreground overflow-x-hidden">
      <Nav />
      <main>
        <section className="ind-hero">
          <div className="max-w-6xl mx-auto px-4 pt-6 sm:pt-8 pb-16 sm:pb-20">
            <Breadcrumbs items={[{ name: "Главная", href: "/" }, { name: "Отрасли", href: INDUSTRIES_PATH }, { name: it.name }]} />
            <div className="ind-hero-grid">
              <div>
                <span data-reveal className="hero-chip ind-chip">
                  <Icon className="w-4 h-4 text-primary" aria-hidden="true" /> {it.name}
                </span>
                <h1 data-reveal className="ind-title">{it.h1}</h1>
                <p data-reveal className="ind-lead"><Rich text={it.lead} /></p>
                <div data-reveal className="ind-actions">
                  <a href="#start" onClick={goToStart} className="ind-btn is-primary press">Начать бесплатно</a>
                  <a href="/demo" className="ind-btn press">Открыть демо</a>
                  <a href="/#overview" className="ind-link">
                    <Play className="w-4 h-4" aria-hidden="true" /> Видео-обзор
                  </a>
                </div>
              </div>
              <aside data-reveal className="ind-pains" aria-labelledby="ind-pains-title">
                <h2 id="ind-pains-title" className="ind-pains-title">Знакомые ситуации</h2>
                <ul>
                  {it.pains.map((p) => (
                    <li key={p}><span aria-hidden="true"><X className="w-3.5 h-3.5" strokeWidth={3} /></span>{p}</li>
                  ))}
                </ul>
              </aside>
            </div>
          </div>
        </section>

        <section className="lp-tint">
          <div className="max-w-6xl mx-auto px-4 py-20 sm:py-24">
            <SectionHead eyebrow="Как это выглядит" title="Типовые задачи" lead="Ставятся один раз — дальше сервис сам напоминает исполнителю и ждёт подтверждения." />
            <ul className="ind-tasks">
              {it.tasks.map((t, i) => (
                <li key={t.title} data-reveal style={{ transitionDelay: `${i * 50}ms` }} className="ind-task">
                  <h3 className="ind-task-title">{t.title}</h3>
                  <p className="ind-task-row"><Clock className="w-4 h-4" aria-hidden="true" /> {t.when}</p>
                  <p className="ind-task-row"><Camera className="w-4 h-4" aria-hidden="true" /> {t.proof}</p>
                  {t.journal && (
                    <p className="ind-task-row is-journal"><BookCheck className="w-4 h-4" aria-hidden="true" /> Запись в журнал WeSetup</p>
                  )}
                </li>
              ))}
            </ul>
          </div>
        </section>

        <section className="max-w-6xl mx-auto px-4 py-20 sm:py-24">
          <SectionHead eyebrow="Результат" title="Что получает руководитель" />
          <ul className="ind-benefits">
            {it.benefits.map((b, i) => (
              <li key={b.title} data-reveal style={{ transitionDelay: `${i * 60}ms` }} className="ind-benefit">
                <span className="ind-benefit-mark" aria-hidden="true"><Check className="w-4 h-4" strokeWidth={3} /></span>
                <h3 className="ind-benefit-title">{b.title}</h3>
                <p className="ind-benefit-text"><Rich text={b.text} /></p>
              </li>
            ))}
          </ul>
        </section>

        <section className="lp-tint">
          <div className="max-w-6xl mx-auto px-4 py-20 sm:py-24">
            <SectionHead eyebrow="Как это работает" title="Три шага" lead={"Запуск — за один день."} />
            <ol className="ind-steps">
              {STEPS.map((s, i) => (
                <li key={s.title} data-reveal style={{ transitionDelay: `${i * 70}ms` }} className="ind-step">
                  <span className="ind-step-num" aria-hidden="true">{i + 1}</span>
                  <h3 className="ind-step-title">{s.title}</h3>
                  <p className="ind-step-text">{s.text}</p>
                </li>
              ))}
            </ol>
          </div>
        </section>

        <section className="max-w-3xl mx-auto px-4 py-20 sm:py-24">
          <SectionHead eyebrow="Вопросы" title="Частые вопросы" />
          <div className="faq">
            {it.faq.map((f, i) => (
              <details key={f.q} data-reveal style={{ transitionDelay: `${i * 50}ms` }} className="faq-item">
                <summary>
                  {f.q}
                  <span className="faq-icon" aria-hidden="true" />
                </summary>
                <p>{f.a}</p>
              </details>
            ))}
          </div>
        </section>

        {related.length > 0 && (
          <section className="lp-tint">
            <div className="max-w-6xl mx-auto px-4 py-20">
              <div data-reveal className="flex items-end justify-between gap-4 mb-10">
                <div className="lp-head is-left !mb-0">
                  <span className="lp-eyebrow">Блог</span>
                  <h2 className="lp-title">Статьи по теме</h2>
                </div>
                <a href="/blog/category/otrasli" className="hidden sm:inline-flex items-center gap-1 text-sm font-semibold text-primary hover:underline">
                  Все отраслевые кейсы <ArrowRight className="w-4 h-4" aria-hidden="true" />
                </a>
              </div>
              <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-5">
                {related.map((p, i) => <ArticleCard key={p.slug} post={p} delay={i * 80} />)}
              </div>
            </div>
          </section>
        )}

        <section className="max-w-6xl mx-auto px-4 py-20">
          <SectionHead eyebrow="Отрасли" title="Другие отрасли" />
          <IndustryCards except={it.slug} />
        </section>

        <StartBlock />
      </main>
      <Footer />
    </div>
  );
}

/** /otrasli: все отрасли карточками. */
export function IndustriesIndex() {
  return (
    <div className="landing min-h-screen bg-background text-foreground overflow-x-hidden">
      <Nav />
      <main>
        <section className="max-w-6xl mx-auto px-4 pt-6 sm:pt-8 pb-20">
          <Breadcrumbs items={[{ name: "Главная", href: "/" }, { name: "Отрасли" }]} />
          <header className="ind-index-head">
            <span className="lp-eyebrow">Отрасли</span>
            <h1 className="ind-title">{INDUSTRIES_TITLE}</h1>
            <p className="ind-lead">{INDUSTRIES_LEAD}</p>
          </header>
          <IndustryCards headingLevel={2} />
        </section>
        <StartBlock />
      </main>
      <Footer />
    </div>
  );
}
