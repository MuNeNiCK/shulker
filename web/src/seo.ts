// The head as the page moves and its language changes: its title, description, canonical address, language
// alternates and link previews, from pages.ts (search engines read the page as it renders).

import { lang } from "./i18n.ts";
import { PAGES, SITE, pageOf } from "./pages.ts";

/** The head's element `selector`, made with `make` if it is not there yet. */
function element(selector: string, make: () => HTMLElement): HTMLElement {
  return document.head.querySelector<HTMLElement>(selector) ?? document.head.appendChild(make());
}

function meta(attribute: "name" | "property", key: string, content: string): void {
  element(`meta[${attribute}="${key}"]`, () => {
    const m = document.createElement("meta");
    m.setAttribute(attribute, key);
    return m;
  }).setAttribute("content", content);
}

function link(rel: string, href: string, hreflang?: string): void {
  element(hreflang ? `link[rel="${rel}"][hreflang="${hreflang}"]` : `link[rel="${rel}"]`, () => {
    const l = document.createElement("link");
    l.rel = rel;
    if (hreflang) l.hreflang = hreflang;
    return l;
  }).setAttribute("href", href);
}

/** Describe the page at the current address, in the page's language. */
export function describePage(): void {
  const { page, canonical, index } = pageOf(location.pathname);
  const l = lang();
  const m = PAGES[page][l];
  const base = SITE + canonical;
  // (each address its own: with the language in it, that language's)
  const asked = new URLSearchParams(location.search).get("lang");
  const self = asked === "en" || asked === "ja" ? `${base}?lang=${asked}` : base;
  document.title = m.title;
  meta("name", "description", m.description);
  meta("name", "robots", index ? "index, follow" : "noindex");
  link("canonical", self);
  link("alternate", `${base}?lang=en`, "en");
  link("alternate", `${base}?lang=ja`, "ja");
  link("alternate", base, "x-default");
  meta("property", "og:url", self);
  meta("property", "og:title", m.title);
  meta("property", "og:description", m.description);
  meta("property", "og:locale", l === "ja" ? "ja_JP" : "en_US");
  meta("property", "og:locale:alternate", l === "ja" ? "en_US" : "ja_JP");
  meta("name", "twitter:title", m.title);
  meta("name", "twitter:description", m.description);
}
