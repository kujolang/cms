import { renderDocument } from "./blocks.mjs";

export function documentLanguage(settings) {
  let language = "en";
  const raw = settings.site_language;
  if (typeof raw === "string" && raw.length <= 35 && /^[a-zA-Z]{2,8}(-[a-zA-Z0-9]{1,8})*$/u.test(raw)) {
    try { language = Intl.getCanonicalLocales(raw)[0]; } catch { /* Invalid legacy setting. */ }
  }
  const locale = new Intl.Locale(language).maximize();
  const automatic = ["Arab", "Hebr", "Thaa", "Nkoo", "Adlm", "Syrc", "Rohg"].includes(locale.script) ? "rtl" : "ltr";
  const direction = ["rtl", "ltr"].includes(settings.text_direction) ? settings.text_direction : automatic;
  return 'lang="' + language + '" dir="' + direction + '"';
}

export function pageBlocks(meta) {
  if (!meta?.blocks?.blocks?.length) return null;
  try {
    return renderDocument(meta.blocks);
  } catch (error) {
    if (!(error instanceof TypeError)) throw error;
    return null;
  }
}
