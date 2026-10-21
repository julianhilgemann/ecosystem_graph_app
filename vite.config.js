import { defineConfig } from "vite";

// Relative base: the site is served from /ecosystem_graph_app/ on GitHub Pages.
export default defineConfig({
    base: "./",
    build: { target: "es2022", chunkSizeWarningLimit: 1500 },
});
