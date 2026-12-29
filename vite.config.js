import { defineConfig } from "vite";
import { channels, color, cssVariables, viz } from "./design-system/tokens.mjs";

/**
 * Writes the design system's custom properties into the page's <head> at build
 * time, so the first paint already has them and no script has to. The dark
 * theme: the design system's README assigns it to this app.
 */
function designTokens() {
    const rules = cssVariables("dark");
    // The one status the tokens do not name: a broken link takes the palette's red.
    rules[":root"]["--color-broken"] = channels(viz.foundation);
    const css = (block) =>
        Object.entries(block)
            .map(([key, value]) => (typeof value === "object" ? `${key}{${css(value)}}` : `${key}:${value};`))
            .join("");
    return {
        name: "design-tokens",
        transformIndexHtml: () => [
            { tag: "style", children: css(rules), injectTo: "head-prepend" },
            { tag: "meta", attrs: { name: "theme-color", content: color.background }, injectTo: "head" },
        ],
    };
}

// Relative base: the site is served from /ecosystem_graph_app/ on GitHub Pages.
export default defineConfig({
    base: "./",
    plugins: [designTokens()],
    build: { target: "es2022", chunkSizeWarningLimit: 1600 },
});
