// The locale numbers and money are written in. The app language is fixed at
// build time (NEXT_PUBLIC_APP_LOCALE); formatting with the runtime default
// instead showed "R$2,500" in a Portuguese build and could differ between
// server and browser (hydration mismatch). Unset keeps the runtime default.
const BY_APP_LOCALE: Record<string, string> = {
  pt: "pt-BR",
  en: "en-US",
  it: "it-IT",
  es: "es",
  ko: "ko-KR",
};

export const APP_FORMAT_LOCALE: string | undefined =
  BY_APP_LOCALE[process.env.NEXT_PUBLIC_APP_LOCALE ?? ""];

/**
 * The same for dates, except in English: day and month swap places from one
 * English-speaking country to the next, so there the browser decides.
 */
export const APP_DATE_LOCALE: string | undefined =
  process.env.NEXT_PUBLIC_APP_LOCALE === "en" ? undefined : APP_FORMAT_LOCALE;
