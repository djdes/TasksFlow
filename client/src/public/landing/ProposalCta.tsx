import { lazy, Suspense, useState } from "react";
import { FileText } from "lucide-react";
import type { PlanPrice, PricePromotion } from "@shared/billing";
import { trackGoal } from "../analytics";
import { PROPOSAL_GOALS } from "./proposal-goals";

// Форма грузится по требованию, как окно входа в Nav: SSR её не рендерит, а
// модуль подтягивается при наведении или фокусе на кнопку и при первом клике.
const ProposalModal = lazy(() => import("./proposal-modal"));
const preloadProposalModal = () => {
  void import("./proposal-modal");
};

/**
 * «Коммерческое предложение» под карточками тарифов: вторичная кнопка
 * открывает форму, сервер отдаёт PDF (server/routes/proposal.ts).
 */
export function ProposalCta({ prices, promotion }: { prices: readonly PlanPrice[]; promotion: PricePromotion | null }) {
  const [open, setOpen] = useState(false);
  // Однажды открытое окно остаётся смонтированным: закрытие доигрывает
  // анимацию, а введённое в форму сохраняется до перезагрузки страницы.
  const [mounted, setMounted] = useState(false);
  const openForm = () => {
    setMounted(true);
    setOpen(true);
    trackGoal(PROPOSAL_GOALS.open);
  };
  return (
    <div data-reveal className="kp-cta">
      <p className="kp-cta-text">
        <b>Нужно согласовать с директором или бухгалтерией?</b> Скачайте коммерческое предложение в PDF — с тарифом и ценой под
        вашу команду.
      </p>
      <button
        type="button"
        className="kp-cta-btn press"
        onClick={openForm}
        onPointerEnter={preloadProposalModal}
        onFocus={preloadProposalModal}
        aria-haspopup="dialog"
      >
        <FileText className="w-[18px] h-[18px]" aria-hidden="true" />
        Коммерческое предложение
      </button>
      {mounted && (
        <Suspense fallback={null}>
          <ProposalModal open={open} onClose={() => setOpen(false)} prices={prices} promotion={promotion} />
        </Suspense>
      )}
    </div>
  );
}
