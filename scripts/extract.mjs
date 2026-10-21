/**
 * Link extraction. Both functions return what a visitor can actually click or
 * see: `{ url, text, kind: "link" | "image", line }`. Code, comments and
 * <link>/<script> tags never render as links, so they are skipped.
 */

/** Replaces a match with spaces of the same length, so offsets and line numbers survive. */
const blank = (s) => s.replace(/[^\n]/g, " ");

const decodeEntities = (s) =>
    s
        .replace(/&amp;/g, "&")
        .replace(/&quot;/g, '"')
        .replace(/&#0?39;|&apos;/g, "'")
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)));

const plainText = (html) => decodeEntities(html.replace(/<[^>]*>/g, " ")).replace(/\s+/g, " ").trim().slice(0, 80);

function lineAt(text) {
    const starts = [0];
    for (let i = 0; i < text.length; i++) if (text[i] === "\n") starts.push(i + 1);
    return (offset) => {
        let lo = 0;
        let hi = starts.length - 1;
        while (lo < hi) {
            const mid = (lo + hi + 1) >> 1;
            if (starts[mid] <= offset) lo = mid;
            else hi = mid - 1;
        }
        return lo + 1;
    };
}

export function markdownLinks(md) {
    const line = lineAt(md);
    let text = md
        .replace(/^ {0,3}(`{3,}|~{3,})[^\n]*\n[\s\S]*?^ {0,3}\1[^\n]*$/gm, blank)
        .replace(/<!--[\s\S]*?-->/g, blank)
        .replace(/`[^`\n]+`/g, blank);
    const found = [];
    const take = (re, kind, pick) => {
        text = text.replace(re, (...m) => {
            const offset = m[m.length - 2];
            const { url, label } = pick(m);
            if (url) found.push({ url: decodeEntities(url.trim()), text: label, kind, line: line(offset) });
            return blank(m[0]);
        });
    };
    const target = (raw) => raw.replace(/^<|>$/g, "");
    // Images first, so a linked badge `[![alt](img)](url)` leaves a plain link behind.
    take(/!\[((?:[^[\]]|\[[^[\]]*\])*)\]\(\s*(<[^>]*>|[^\s)]+)(?:\s+(?:"[^"]*"|'[^']*'|\([^)]*\)))?\s*\)/g, "image", (m) => ({ url: target(m[2]), label: m[1] }));
    take(/<img\b[^>]*?\ssrc\s*=\s*(["'])(.*?)\1[^>]*>/gi, "image", (m) => ({ url: m[2], label: (m[0].match(/\salt\s*=\s*(["'])(.*?)\1/i) || [])[2] || "" }));
    take(/\[((?:[^[\]]|\[[^[\]]*\])*)\]\(\s*(<[^>]*>|[^\s)]+)(?:\s+(?:"[^"]*"|'[^']*'|\([^)]*\)))?\s*\)/g, "link", (m) => ({ url: target(m[2]), label: plainText(m[1]) }));
    take(/<a\b[^>]*?\shref\s*=\s*(["'])(.*?)\1[^>]*>([\s\S]*?)<\/a>/gi, "link", (m) => ({ url: m[2], label: plainText(m[3]) }));
    take(/^ {0,3}\[([^\]]+)\]:\s*(<[^>]*>|\S+)/gm, "link", (m) => ({ url: target(m[2]), label: m[1] }));
    take(/<(https?:\/\/[^>\s]+)>/g, "link", (m) => ({ url: m[1], label: "" }));
    take(/https?:\/\/[^\s<>()[\]"'`]+/g, "link", (m) => ({ url: m[0].replace(/[.,;:!?*_~]+$/, ""), label: "" }));
    return found;
}

/** Anchors, the meta-refresh target (Astro's static redirects) and the <title> of one HTML page. */
export function htmlPage(html) {
    const line = lineAt(html);
    const text = html.replace(/<!--[\s\S]*?-->/g, blank).replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, blank);
    const links = [];
    for (const m of text.matchAll(/<a\b[^>]*?\shref\s*=\s*(["'])(.*?)\1[^>]*>([\s\S]*?)<\/a>/gi)) {
        links.push({ url: decodeEntities(m[2].trim()), text: plainText(m[3]) || plainText((m[0].match(/aria-label\s*=\s*(["'])(.*?)\1/i) || [])[2] || ""), kind: "link", line: line(m.index) });
    }
    const refresh = text.match(/<meta[^>]+http-equiv\s*=\s*["']refresh["'][^>]*content\s*=\s*["'][^"']*url=([^"']+)["']/i);
    const title = text.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    return { links, refresh: refresh ? decodeEntities(refresh[1].trim()) : null, title: title ? plainText(title[1]) : "" };
}
