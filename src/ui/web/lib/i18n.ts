import i18next, { type BackendModule, type ResourceKey } from "i18next";
import { initReactI18next } from "react-i18next";
import en from "@/locales/en.json";

/**
 * Dashboard i18n. `en` is the source catalog and the fallback for a missing key
 * and for an unknown language, so nothing ever renders a raw key.
 *
 * The catalogs are bundled, not fetched from an API: adding a language is one
 * JSON file plus one line in this registry, and no request can ask the server
 * for a catalog path any more.
 */
// Roadmap 5.14. Ordered the way the picker lists them: the source language
// first, then alphabetically by code.
const SUPPORTED = [
  "en", "de", "es", "fr", "it", "ja", "ko", "nl", "pl", "pt", "ru", "tr", "uk", "zh",
] as const;
export type SupportedLocale = (typeof SUPPORTED)[number];

export const supportedLocales = SUPPORTED;

/**
 * Roadmap 8.4. Only `en` is in the entry chunk — it is the fallback, so it has
 * to be there before anything renders. Each other catalog is its own chunk,
 * fetched the first time its language is asked for: an operator reading
 * Italian downloads Italian and English, not all fourteen.
 */
const CATALOGS: Record<Exclude<SupportedLocale, "en">, () => Promise<{ default: ResourceKey }>> = {
  de: () => import("@/locales/de.json"),
  es: () => import("@/locales/es.json"),
  fr: () => import("@/locales/fr.json"),
  it: () => import("@/locales/it.json"),
  ja: () => import("@/locales/ja.json"),
  ko: () => import("@/locales/ko.json"),
  nl: () => import("@/locales/nl.json"),
  pl: () => import("@/locales/pl.json"),
  pt: () => import("@/locales/pt.json"),
  ru: () => import("@/locales/ru.json"),
  tr: () => import("@/locales/tr.json"),
  uk: () => import("@/locales/uk.json"),
  zh: () => import("@/locales/zh.json"),
};

/**
 * A backend rather than a load in `switchLocale`, so every way into a language
 * — `changeLanguage` called directly included — waits for its catalog instead
 * of quietly painting English.
 */
const bundledCatalogs: BackendModule = {
  type: "backend",
  init() {},
  read(language, _namespace, callback) {
    const load = CATALOGS[language as keyof typeof CATALOGS];
    if (load === undefined) {
      callback(null, {});
      return;
    }
    load().then(
      (catalog) => callback(null, catalog.default),
      (error: unknown) => callback(error instanceof Error ? error : new Error(String(error)), false),
    );
  },
};

const LOCALE_KEY = "isitdown.uiLocale";

/** The operator's own choice in this browser, or `undefined` if they have none. */
const stored = (): string | undefined => {
  try {
    return localStorage.getItem(LOCALE_KEY) ?? undefined;
  } catch {
    /* a blocked localStorage only costs the remembered choice */
    return undefined;
  }
};

/**
 * Settles once the starting language's catalog is in. The entry awaits it
 * before the first render, so a remembered Italian paints Italian from the
 * first frame rather than English and then a remount.
 */
export const i18nReady = i18next
  .use(bundledCatalogs)
  .use(initReactI18next)
  .init({
    resources: { en: { translation: en } },
    // `en` is bundled and the rest come from the backend above.
    partialBundledLanguages: true,
    lng: resolve(stored()),
    fallbackLng: "en",
    // "overview.title.down" is one key, not a path; a ":" inside a value is text.
    keySeparator: false,
    nsSeparator: false,
    interpolation: {
      prefix: "{",
      suffix: "}",
      // React escapes on render; escaping here would double-encode "A & B".
      escapeValue: false,
    },
    returnNull: false,
  })
  .then(() => undefined);

/**
 * What a language calls itself — "Deutsch", not "German" — so a reader who does
 * not read the current language can still find their own in the list. That is
 * the whole point of an endonym here: somebody looking at an Italian dashboard
 * for the German option is looking for "Deutsch".
 *
 * `Intl.DisplayNames` is asked in the target locale for its own name, and the
 * code is the fallback: a browser without the data returns nothing useful, and
 * "DE" beats an empty row.
 */
export function localeName(locale: string): string {
  try {
    const name = new Intl.DisplayNames([locale], { type: "language" }).of(locale);
    if (name === undefined || name.toLowerCase() === locale.toLowerCase()) return locale.toUpperCase();
    // Capitalised: French and Italian lowercase their own language names, and a
    // list of options reads better with each one capitalised.
    return name.charAt(0).toLocaleUpperCase(locale) + name.slice(1);
  } catch {
    return locale.toUpperCase();
  }
}

/**
 * Lower-cases translated text the way the active language does. Turkish has two
 * letters i: a plain `toLowerCase()` turns "İ" into an "i" with a second dot
 * over it, and "I" into the wrong letter altogether.
 */
export function lowerCase(text: string): string {
  return text.toLocaleLowerCase(i18next.language);
}

function resolve(lang: string | undefined): SupportedLocale {
  return SUPPORTED.includes(lang as SupportedLocale) ? (lang as SupportedLocale) : "en";
}

/** Applies language, falling back to `en`, remembers choice. */
export async function switchLocale(lang: string): Promise<SupportedLocale> {
  const next = resolve(lang);
  await i18next.changeLanguage(next);
  document.documentElement.setAttribute("lang", next);
  try {
    localStorage.setItem(LOCALE_KEY, next);
  } catch {
    /* only the pre-paint lang hint is lost */
  }
  return next;
}

/**
 * Applies the locale the server remembers, so a fresh browser starts where the
 * operator left off (design spec §7.4) — but never over a choice this browser
 * already carries. Returns the locale it applied, or `undefined` if it left the
 * local choice alone.
 *
 * The check reads localStorage at call time rather than at module load, which
 * is what makes an operator who switched language *while* the preferences
 * request was still in flight keep their click: `switchLocale` is the only
 * thing that writes this key, so anything there is a real choice.
 */
export async function adoptLocale(lang: string): Promise<SupportedLocale | undefined> {
  if (stored() !== undefined) return undefined;
  return switchLocale(lang);
}

export default i18next;
