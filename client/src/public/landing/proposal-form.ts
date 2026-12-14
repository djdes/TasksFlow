/**
 * Форма «Коммерческое предложение» (proposal-modal.tsx): чистые функции без
 * браузера — проверка той же схемой, что на сервере (shared/proposal.ts), и
 * имя скачанного файла из Content-Disposition. Тесты — tests/proposal.test.ts.
 */
import { proposalInputSchema, type ProposalInput } from "@shared/proposal";

export type ProposalForm = { company: string; employees: string; locations: string; inn: string };
export type ProposalField = keyof ProposalForm;

/** Точек по умолчанию — одна. */
export const EMPTY_PROPOSAL_FORM: ProposalForm = { company: "", employees: "", locations: "1", inn: "" };

const FIELDS: readonly string[] = ["company", "employees", "locations", "inn"] satisfies ProposalField[];
export const isProposalField = (v: unknown): v is ProposalField => typeof v === "string" && FIELDS.includes(v);

/** В числовых полях и ИНН — только цифры, не длиннее max. */
export const digitsOnly = (value: string, max: number) => value.replace(/\D+/g, "").slice(0, max);

export type ProposalCheck = { ok: true; data: ProposalInput } | { ok: false; field: ProposalField | null; message: string };

/** Проверка до отправки: первая ошибка и её поле — как ответит сервер. */
export function checkProposalForm(form: ProposalForm): ProposalCheck {
  const parsed = proposalInputSchema.safeParse(form);
  if (parsed.success) return { ok: true, data: parsed.data };
  const issue = parsed.error.issues[0];
  const field = issue?.path[0];
  return { ok: false, field: isProposalField(field) ? field : null, message: issue?.message ?? "Проверьте поля формы" };
}

/**
 * Имя файла из Content-Disposition: filename* (RFC 5987, с кириллицей)
 * важнее запасного ASCII filename. Заголовка нет — null.
 */
export function filenameFromDisposition(header: string | null | undefined): string | null {
  if (!header) return null;
  const star = /filename\*\s*=\s*[^']*'[^']*'([^;]+)/i.exec(header);
  if (star) {
    try {
      const name = decodeURIComponent(star[1].trim());
      if (name) return name;
    } catch {
      /* битая кодировка — берём запасное имя */
    }
  }
  const plain = /filename\s*=\s*(?:"([^"]*)"|([^;]+))/i.exec(header);
  const name = (plain?.[1] ?? plain?.[2] ?? "").trim();
  return name || null;
}
