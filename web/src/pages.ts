// What search engines and link previews are told about each page, in English and Japanese: read by the page as it
// moves (seo.ts) and by the build, which writes it into the HTML of /, /tutorial and /how (vite.config.ts). Plain data:
// no browser API here.

export const SITE = "https://shulker.munenick.me";

export type Lang = "en" | "ja";
export type Page = "home" | "tutorial" | "how" | "settings";

export interface PageMeta {
  title: string;
  description: string;
}

export const PAGES: Record<Page, Record<Lang, PageMeta>> = {
  home: {
    en: {
      title: "Shulker — Minecraft servers in your browser tab",
      description:
        "Make a Minecraft server in your browser tab and play with friends: Java Edition (Vanilla, Paper, Fabric, Forge, NeoForge and more) and Bedrock Edition. Free, nothing to install, no port forwarding; the server runs on your computer.",
    },
    ja: {
      title: "Shulker — ブラウザのタブで動くマイクラサーバー",
      description:
        "ブラウザのタブで Minecraft（マイクラ）のサーバーを建てて、友だちと遊べます。Java 版（Vanilla、Paper、Fabric、Forge、NeoForge など）と統合版（Bedrock）に対応。無料で、インストールもポート開放も要りません。サーバーはあなたのパソコンで動きます。",
    },
  },
  tutorial: {
    en: {
      title: "How to play with Shulker — Shulker",
      description:
        "Make a Minecraft server in your browser, share its address, and join from Java or Bedrock Edition. Add mods and plugins, keep your world, and fix common problems.",
    },
    ja: {
      title: "Shulker の使い方 — Shulker",
      description:
        "ブラウザでマイクラサーバーを作る方法、アドレスの共有、Java 版・統合版からの参加、Mod・プラグインの入れ方、ワールドの保存、困ったときの対処。",
    },
  },
  how: {
    en: {
      title: "How Shulker works — Shulker",
      description:
        "How Shulker runs a Minecraft server in a computer emulated in your browser tab, and how players reach it through one relay, the edge.",
    },
    ja: {
      title: "Shulker の仕組み — Shulker",
      description:
        "ブラウザのタブの中で再現したコンピューターで Minecraft サーバーを動かし、中継（edge）を通ってプレイヤーが参加する仕組み。",
    },
  },
  settings: {
    en: { title: "Settings — Shulker", description: "Shulker's settings: your key and the page's language." },
    ja: { title: "設定 — Shulker", description: "Shulker の設定：鍵とページの言語。" },
  },
};

/** The page at `path` (/servers/… is the app, as /), the path search engines are to keep for it, and whether they
 *  are to list it. */
export function pageOf(path: string): { page: Page; canonical: string; index: boolean } {
  const first = path.replace(/^\/+/, "").split("/")[0];
  if (first === "tutorial") return { page: "tutorial", canonical: "/tutorial", index: true };
  if (first === "how") return { page: "how", canonical: "/how", index: true };
  if (first === "settings") return { page: "settings", canonical: "/settings", index: false };
  return { page: "home", canonical: "/", index: true };
}

const LOCALE: Record<Lang, string> = { en: "en_US", ja: "ja_JP" };
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");

/** The head's lines for `page` in `lang`: what the build writes for a page without JavaScript (the language left
 *  out of the address: English). */
export function headTags(page: Page, lang: Lang = "en"): string {
  const { canonical } = pageOf(page === "home" ? "/" : `/${page}`);
  const m = PAGES[page][lang];
  const url = SITE + canonical;
  return [
    `<title>${esc(m.title)}</title>`,
    `<meta name="description" content="${esc(m.description)}" />`,
    `<link rel="canonical" href="${url}" />`,
    `<link rel="alternate" hreflang="en" href="${url}?lang=en" />`,
    `<link rel="alternate" hreflang="ja" href="${url}?lang=ja" />`,
    `<link rel="alternate" hreflang="x-default" href="${url}" />`,
    `<meta property="og:type" content="website" />`,
    `<meta property="og:site_name" content="Shulker" />`,
    `<meta property="og:url" content="${url}" />`,
    `<meta property="og:title" content="${esc(m.title)}" />`,
    `<meta property="og:description" content="${esc(m.description)}" />`,
    `<meta property="og:image" content="${SITE}/og.png" />`,
    `<meta property="og:image:width" content="1200" />`,
    `<meta property="og:image:height" content="630" />`,
    `<meta property="og:locale" content="${LOCALE[lang]}" />`,
    `<meta property="og:locale:alternate" content="${LOCALE[lang === "en" ? "ja" : "en"]}" />`,
    `<meta name="twitter:card" content="summary_large_image" />`,
    `<meta name="twitter:title" content="${esc(m.title)}" />`,
    `<meta name="twitter:description" content="${esc(m.description)}" />`,
    `<meta name="twitter:image" content="${SITE}/og.png" />`,
  ].join("\n    ");
}
