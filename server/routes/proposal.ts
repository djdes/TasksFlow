// Коммерческое предложение с лендинга: форма → PDF (server/proposal).
// Часть маршрутов из server/routes.ts: порядок регистрации задаёт registerRoutes.
import type { Express, NextFunction, Request, Response } from "express";
import rateLimit from "express-rate-limit";
import { PROPOSAL_PATH, proposalInputSchema } from "@shared/proposal";
import { billingStore } from "../billing/store";
import { dadataApiKey } from "../billing/dadata";
import { sellerRequisites } from "../billing/legal";
import { isValidInn } from "@shared/billing";
import { legalContactEmail } from "../public-data";
import { logger } from "../logger";
import { buildProposalDraft, contentDisposition, proposalFilename, type ProposalDeps } from "../proposal/draft";
import { renderProposalPdf } from "../proposal/pdf";

/** Боевые зависимости: цены и акции — как у страницы оплаты, ключ DaData и реквизиты — из env. */
export function defaultProposalDeps(): ProposalDeps {
  return {
    prices: () => billingStore.getPrices(),
    promotions: () => billingStore.activePromotions(),
    dadataKey: () => dadataApiKey(),
    contactEmail: () => legalContactEmail(),
    seller: () => {
      const s = sellerRequisites();
      return s.name.length >= 3 && s.inn && isValidInn(s.inn) ? { name: s.name, inn: s.inn } : null;
    },
    vatNote: () => sellerRequisites().vatNote,
  };
}

/** Окно лимита: человеку хватит сравнить несколько вариантов, перебору — нет. */
export const PROPOSAL_LIMIT = { windowMs: 10 * 60 * 1000, max: 15 };

/**
 *   POST /api/public/proposal — JSON формы → PDF (attachment). Без входа.
 *
 * Ответ — application/pdf; ошибки — JSON ({ message }) с кодом 400, 429 или
 * 503, не HTML. Данные формы не сохраняются и не пишутся в лог.
 */
export function registerProposalRoutes(
  app: Express,
  options: { deps?: ProposalDeps; limit?: { windowMs: number; max: number } } = {},
): void {
  const deps = options.deps ?? defaultProposalDeps();
  const limit = options.limit ?? PROPOSAL_LIMIT;

  app.use(
    PROPOSAL_PATH,
    rateLimit({
      windowMs: limit.windowMs,
      max: limit.max,
      standardHeaders: true,
      legacyHeaders: false,
      message: { message: "Слишком много запросов. Повторите через несколько минут." },
    }),
  );

  app.post(PROPOSAL_PATH, async (req: Request, res: Response) => {
    res.setHeader("Cache-Control", "no-store");
    const parsed = proposalInputSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      return res.status(400).json({ message: issue?.message ?? "Проверьте поля формы", field: issue?.path[0] ?? null });
    }
    let pdf: Buffer;
    let name: { ascii: string; utf8: string };
    try {
      const draft = await buildProposalDraft(parsed.data, deps);
      pdf = renderProposalPdf(draft);
      name = proposalFilename(draft);
    } catch (err) {
      // Без данных формы: только причина.
      logger.error({ err: err instanceof Error ? err.message : String(err) }, "[proposal] не удалось собрать КП");
      return res.status(503).json({ message: "Не удалось подготовить предложение. Повторите через минуту или напишите нам." });
    }
    res
      .status(200)
      .set({ "Content-Type": "application/pdf", "Content-Disposition": contentDisposition(name), "Content-Length": String(pdf.length) })
      .send(pdf);
  });

  // Битый JSON или слишком большое тело (их ловит общий парсер раньше) — тоже JSON, а не HTML.
  app.use(PROPOSAL_PATH, (err: { status?: number; type?: string }, _req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) return next(err);
    const tooLarge = err?.status === 413 || err?.type === "entity.too.large";
    res.status(tooLarge ? 413 : 400).json({ message: tooLarge ? "Слишком большой запрос" : "Проверьте поля формы" });
  });
}
