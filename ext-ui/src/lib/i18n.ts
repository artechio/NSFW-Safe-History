// Interface translations. The English text is the key (as with gettext), so the source stays
// readable and a missing translation simply shows English. Catalogs live in src/locales/;
// `npm run i18n:check` (in the repository root) lists missing or broken entries.
import es from "@/locales/es.json"
import pl from "@/locales/pl.json"
import tr from "@/locales/tr.json"
import zhCN from "@/locales/zh_CN.json"

type PluralForms = Partial<Record<Intl.LDMLPluralRule, string>>
type Catalog = Record<string, string | PluralForms>

export type Locale = "en" | "es" | "pl" | "tr" | "zh_CN"

const CATALOGS: Record<Exclude<Locale, "en">, Catalog> = {
  es: es as Catalog,
  pl: pl as Catalog,
  tr: tr as Catalog,
  zh_CN: zhCN as Catalog,
}

// The browser's language, mapped to a shipped translation. Every Spanish variant uses "es";
// any Chinese uses Simplified Chinese; anything else gets English.
export function pickLocale(language: string): Locale {
  const lang = String(language || "").toLowerCase()
  if (lang.startsWith("zh")) return "zh_CN"
  if (lang.startsWith("es")) return "es"
  if (lang.startsWith("pl")) return "pl"
  if (lang.startsWith("tr")) return "tr"
  return "en"
}

function browserLanguage() {
  try {
    return chrome.i18n?.getUILanguage?.() || navigator.language
  } catch {
    return typeof navigator !== "undefined" ? navigator.language : "en"
  }
}

export const locale: Locale = pickLocale(browserLanguage())
const catalog: Catalog = locale === "en" ? {} : CATALOGS[locale]
const pluralRules = new Intl.PluralRules(locale.replace("_", "-"))
// BCP 47 tag of the shown language, for dates and numbers that should match the text.
export const languageTag = locale === "en" ? undefined : locale.replace("_", "-")

function fill(text: string, vars?: Record<string, string | number>) {
  if (!vars) return text
  return text.replace(/\{(\w+)\}/g, (match, name) => (name in vars ? String(vars[name]) : match))
}

// t("Remove {count} visits", { count }) — {name} placeholders are filled from vars.
export function t(text: string, vars?: Record<string, string | number>): string {
  const translated = catalog[text]
  return fill(typeof translated === "string" && translated ? translated : text, vars)
}

// Plurals: tn(count, "{count} tab", "{count} tabs"). The catalog key is "one|other", with a
// form per plural category of the language (Polish has one/few/many, Chinese only other).
export function tn(
  count: number,
  one: string,
  other: string,
  vars?: Record<string, string | number>,
): string {
  const all = { count: new Intl.NumberFormat(languageTag).format(count), ...vars }
  const entry = catalog[`${one}|${other}`]
  if (entry && typeof entry === "object") {
    const form = entry[pluralRules.select(count)] || entry.other
    if (form) return fill(form, all)
  }
  return fill(count === 1 ? one : other, all)
}

// Marks text that comes from the service worker (error messages), so the catalog check knows
// about it; t() then translates it when shown.
export function marker(text: string) {
  return text
}

export function applyDocumentLanguage() {
  document.documentElement.lang = languageTag || "en"
}
