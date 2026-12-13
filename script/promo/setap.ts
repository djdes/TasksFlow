/**
 * WeSetup в ролике и листовке называется «СЕТАП» — как его логотип «сетап»
 * (ударение на «а», в озвучке — «сет+ап»), рядом — сайт wesetup.ru. Тексты
 * лендинга и /llms.txt (overview-content.ts) не меняются: там — WeSetup.
 */
export const SETAP = "СЕТАП";
export const SETAP_SITE = "wesetup.ru";

/** Текст «Обзора» для листовки: WeSetup → «СЕТАП (wesetup.ru)», **жирное** сохраняется. */
export function setap(text: string): string {
  return text
    .replace(/\*\*WeSetup\*\*/g, `**${SETAP}** (${SETAP_SITE})`)
    .replace(/WeSetup/g, `${SETAP} (${SETAP_SITE})`);
}
