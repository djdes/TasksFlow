import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { CheckCircle2, Download, FileText, Loader2 } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "../../components/ui/dialog";
import type { PlanPrice, PricePromotion } from "@shared/billing";
import { PROPOSAL_COMPANY_MAX, PROPOSAL_PATH, proposalQuote, quoteSummary } from "@shared/proposal";
import { trackGoal } from "../analytics";
import { PROPOSAL_GOALS } from "./proposal-goals";
import {
  checkProposalForm,
  digitsOnly,
  EMPTY_PROPOSAL_FORM,
  filenameFromDisposition,
  isProposalField,
  type ProposalField,
  type ProposalForm,
} from "./proposal-form";

/**
 * Окно «Коммерческое предложение»: форма → PDF с сервера (POST
 * /api/public/proposal), файл скачивается сразу. Отдельный модуль ради
 * ленивой загрузки, как окно входа: ProposalCta импортирует его при первом
 * открытии (или наведении на кнопку), SSR его не рендерит. На телефоне —
 * шторка (общий Dialog), фокус и Escape — у Radix.
 */

type Props = {
  open: boolean;
  onClose: () => void;
  /** Цены и акция лендинга — для строки-предпросмотра; PDF считает сервер. */
  prices: readonly PlanPrice[];
  promotion: PricePromotion | null;
};

type FormError = { field: ProposalField | null; message: string };

const NETWORK_ERROR = "Нет связи с сервером. Проверьте интернет и повторите.";
const SERVER_ERROR = "Не удалось подготовить предложение. Повторите через минуту.";

function saveFile(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.rel = "noopener";
  document.body.appendChild(a);
  a.click();
  a.remove();
  // Ссылку держим минуту: Safari начинает загрузку не сразу.
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

export default function ProposalModal({ open, onClose, prices, promotion }: Props) {
  const [form, setForm] = useState<ProposalForm>(EMPTY_PROPOSAL_FORM);
  const [error, setError] = useState<FormError | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<{ name: string; blob: Blob } | null>(null);
  const inputs = useRef<Partial<Record<ProposalField, HTMLInputElement | null>>>({});
  const doneTitle = useRef<HTMLHeadingElement | null>(null);

  // Снова открыли — снова форма (введённое остаётся).
  useEffect(() => {
    if (open) {
      setDone(null);
      setError(null);
    }
  }, [open]);

  useEffect(() => {
    if (done) doneTitle.current?.focus();
  }, [done]);

  const preview = useMemo(() => {
    const employees = Number(form.employees);
    if (!form.employees || !Number.isInteger(employees) || employees < 1) return null;
    const locations = Math.max(1, Number(form.locations) || 1);
    return quoteSummary(proposalQuote({ employees, locations, prices, promotion }));
  }, [form.employees, form.locations, prices, promotion]);

  const update = (field: ProposalField, value: string) => {
    setForm((prev) => ({ ...prev, [field]: value }));
    setError((prev) => (prev && (prev.field === field || prev.field === null) ? null : prev));
  };

  const fail = (next: FormError) => {
    setError(next);
    if (next.field) inputs.current[next.field]?.focus();
  };

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    const check = checkProposalForm(form);
    if (!check.ok) return fail({ field: check.field, message: check.message });
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(PROPOSAL_PATH, {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json", Accept: "application/pdf, application/json" },
        body: JSON.stringify(check.data),
      });
      const type = res.headers.get("content-type") ?? "";
      if (res.ok && type.includes("application/pdf")) {
        const blob = await res.blob();
        const name = filenameFromDisposition(res.headers.get("content-disposition")) ?? "TasksFlow-KP.pdf";
        saveFile(blob, name);
        trackGoal(PROPOSAL_GOALS.download);
        setDone({ name, blob });
        return;
      }
      const data = type.includes("application/json") ? ((await res.json().catch(() => null)) as { message?: string; field?: unknown } | null) : null;
      fail({ field: isProposalField(data?.field) ? data.field : null, message: data?.message || SERVER_ERROR });
    } catch {
      fail({ field: null, message: NETWORK_ERROR });
    } finally {
      setBusy(false);
    }
  }

  const fieldError = (field: ProposalField) =>
    error?.field === field ? (
      <p id={`kp-error-${field}`} className="kp-error" role="alert">
        {error.message}
      </p>
    ) : null;
  const a11y = (field: ProposalField, hint?: string) => ({
    "aria-invalid": error?.field === field || undefined,
    "aria-describedby": [error?.field === field ? `kp-error-${field}` : null, hint].filter(Boolean).join(" ") || undefined,
  });
  const bind = (field: ProposalField) => ({
    id: `kp-${field}`,
    name: field,
    ref: (el: HTMLInputElement | null) => {
      inputs.current[field] = el;
    },
    value: form[field],
    className: "kp-input",
  });

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) onClose(); }}>
      <DialogContent className="kp-dialog max-w-md bg-card p-6 sm:p-7">
        {done ? (
          <div className="kp-done" role="status">
            <span className="kp-done-icon" aria-hidden="true">
              <CheckCircle2 className="w-7 h-7" />
            </span>
            <DialogTitle asChild>
              <h3 ref={doneTitle} tabIndex={-1}>
                Предложение готово
              </h3>
            </DialogTitle>
            <DialogDescription className="kp-done-text">
              Файл «{done.name}» — в загрузках. Перешлите его директору или в бухгалтерию.
            </DialogDescription>
            <div className="kp-done-actions">
              <button type="button" className="kp-submit press" onClick={() => saveFile(done.blob, done.name)}>
                <Download className="w-[18px] h-[18px]" aria-hidden="true" />
                Скачать ещё раз
              </button>
              <button type="button" className="kp-secondary press" onClick={() => setDone(null)}>
                Изменить данные
              </button>
            </div>
          </div>
        ) : (
          <div>
            <DialogTitle className="text-xl font-bold text-foreground mb-1 pr-6">Коммерческое предложение</DialogTitle>
            <DialogDescription className="text-sm text-muted-foreground mb-5">
              PDF с тарифом и ценой под вашу команду — чтобы согласовать с директором или бухгалтерией.
            </DialogDescription>
            <form className="kp-form" onSubmit={submit} noValidate>
              <div className="kp-field">
                <label htmlFor="kp-company" className="kp-label">
                  Название компании
                </label>
                <input
                  {...bind("company")}
                  {...a11y("company")}
                  onChange={(e) => update("company", e.target.value)}
                  maxLength={PROPOSAL_COMPANY_MAX}
                  autoComplete="organization"
                  placeholder="ООО «Ромашка»"
                  required
                />
                {fieldError("company")}
              </div>
              <div className="kp-row">
                <div className="kp-field">
                  <label htmlFor="kp-employees" className="kp-label">
                    Сотрудников
                  </label>
                  <input
                    {...bind("employees")}
                    {...a11y("employees", "kp-employees-hint")}
                    onChange={(e) => update("employees", digitsOnly(e.target.value, 6))}
                    inputMode="numeric"
                    pattern="[0-9]*"
                    autoComplete="off"
                    placeholder="12"
                    required
                  />
                </div>
                <div className="kp-field">
                  <label htmlFor="kp-locations" className="kp-label">
                    Точек
                  </label>
                  <input
                    {...bind("locations")}
                    {...a11y("locations")}
                    onChange={(e) => update("locations", digitsOnly(e.target.value, 5))}
                    inputMode="numeric"
                    pattern="[0-9]*"
                    autoComplete="off"
                    placeholder="1"
                  />
                </div>
              </div>
              {fieldError("employees")}
              {fieldError("locations")}
              <p id="kp-employees-hint" className="kp-hint">
                Считайте всех, кто будет в сервисе, вместе с руководителями. Точки — кафе, цеха, склады.
              </p>
              <div className="kp-field">
                <label htmlFor="kp-inn" className="kp-label">
                  ИНН <small>— необязательно</small>
                </label>
                <input
                  {...bind("inn")}
                  {...a11y("inn", "kp-inn-hint")}
                  onChange={(e) => update("inn", digitsOnly(e.target.value, 12))}
                  inputMode="numeric"
                  pattern="[0-9]*"
                  autoComplete="off"
                  placeholder="10 или 12 цифр"
                />
                {fieldError("inn")}
                <p id="kp-inn-hint" className="kp-hint">
                  Реквизиты компании попадут в предложение.
                </p>
              </div>
              <p className={`kp-preview${preview ? "" : " is-empty"}`} aria-live="polite">
                <FileText className="w-[18px] h-[18px]" aria-hidden="true" />
                <span>{preview ?? "Тариф и цену подберём по числу сотрудников."}</span>
              </p>
              {error && !error.field && (
                <p className="kp-error" role="alert">
                  {error.message}
                </p>
              )}
              <button type="submit" className="kp-submit press" disabled={busy} aria-busy={busy || undefined}>
                {busy ? (
                  <>
                    <Loader2 className="w-[18px] h-[18px] animate-spin" aria-hidden="true" />
                    Готовим PDF…
                  </>
                ) : (
                  <>
                    <Download className="w-[18px] h-[18px]" aria-hidden="true" />
                    Скачать PDF
                  </>
                )}
              </button>
              <p className="kp-note">Без регистрации. Данные формы не сохраняем.</p>
            </form>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
