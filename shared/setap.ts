/**
 * WeSetup в ролике, листовке и коммерческом предложении называется «СЕТАП» —
 * как его логотип «сетап» (ударение на «а», в озвучке — «сет+ап»), рядом —
 * сайт wesetup.ru. Тексты лендинга и /llms.txt (overview-content.ts) не
 * меняются: там — WeSetup.
 *
 * Общий модуль: им пользуются промо-скрипты (script/promo/setap.ts —
 * реэкспорт) и сервер (PDF коммерческого предложения, server/proposal).
 */
export const SETAP = "СЕТАП";
export const SETAP_SITE = "wesetup.ru";

/** Текст «Обзора» для листовки и КП: WeSetup → «СЕТАП (wesetup.ru)», **жирное** сохраняется. */
export function setap(text: string): string {
  return text
    .replace(/\*\*WeSetup\*\*/g, `**${SETAP}** (${SETAP_SITE})`)
    .replace(/WeSetup/g, `${SETAP} (${SETAP_SITE})`);
}
