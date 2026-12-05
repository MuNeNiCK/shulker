import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import solid from "@solidjs/vite-plugin";
import { type Plugin, defineConfig } from "vite";

import { headTags } from "./src/pages.ts";

// What search engines and link previews read before any JavaScript: the head of / (index.html), and of /tutorial and
// /how (tutorial.html, how.html: the same page with their own head; Cloudflare Pages serves them at those paths).
const SEO = /<!-- seo -->[\s\S]*?<!-- \/seo -->/;
const block = (page: Parameters<typeof headTags>[0]) => `<!-- seo -->\n    ${headTags(page)}\n    <!-- /seo -->`;
function seo(): Plugin {
  let out = "dist";
  return {
    name: "shulker-seo",
    configResolved: (config) => void (out = resolve(config.root, config.build.outDir)),
    transformIndexHtml: (html) => html.replace(SEO, block("home")),
    closeBundle() {
      const html = readFileSync(`${out}/index.html`, "utf8");
      for (const page of ["tutorial", "how"] as const) writeFileSync(`${out}/${page}.html`, html.replace(SEO, block(page)));
    },
  };
}

// The machines' threads share memory, which needs a cross-origin isolated page (Cloudflare Pages: public/_headers).
const isolation = {
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Embedder-Policy": "require-corp",
};

export default defineConfig(({ command }) => ({
  plugins: [solid(), seo()],
  // (in development the dev server also serves the built disk image: public-dev/image, a link to image/out; the site
  // serves it from R2, functions/image)
  publicDir: command === "serve" ? "public-dev" : "public",
  server: { headers: isolation },
  preview: { headers: isolation },
  // (the SDK's workers stay beside it)
  optimizeDeps: { exclude: ["@tidemarksh/sdk"] },
  worker: { format: "es" },
  build: { target: "es2023", outDir: "dist", emptyOutDir: true },
}));
