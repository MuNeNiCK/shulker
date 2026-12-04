import solid from "@solidjs/vite-plugin";
import { defineConfig } from "vite";

// The machines' threads share memory, which needs a cross-origin isolated page (Cloudflare Pages: public/_headers).
const isolation = {
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Embedder-Policy": "require-corp",
};

export default defineConfig({
  plugins: [solid()],
  server: { headers: isolation },
  preview: { headers: isolation },
  // (the SDK's workers stay beside it)
  optimizeDeps: { exclude: ["@tidemarksh/sdk"] },
  worker: { format: "es" },
  build: { target: "es2023", outDir: "dist", emptyOutDir: true },
});
