import solid from "@solidjs/vite-plugin";
import { defineConfig } from "vite";

// The machines' threads share memory, which needs a cross-origin isolated page (Cloudflare Pages: public/_headers).
const isolation = {
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Embedder-Policy": "require-corp",
};

export default defineConfig(({ command }) => ({
  plugins: [solid()],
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
