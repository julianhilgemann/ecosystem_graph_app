/**
 * DOM for the drawer (node details, link health), the list view and the
 * tooltip. Every string from graph.json goes in as text, never as HTML: the
 * crawler copies link texts and descriptions from other people's pages too.
 */
import { glyph, KINDS, STATUS, TYPES } from "./theme.js";

/** `h("a", { href, onclick }, "text", childNode)`. `html` is reserved for the constant SVG glyphs. */
export function h(tag, props, ...children) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(props ?? {})) {
        if (v == null || v === false) continue;
        if (k === "class") el.className = v;
        else if (k === "html") el.innerHTML = v;
        else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
        else el.setAttribute(k, v === true ? "" : v);
    }
    for (const c of children.flat(Infinity)) {
        if (c == null || c === false || c === "") continue;
        el.append(c instanceof Node ? c : document.createTextNode(String(c)));
    }
    return el;
}

const icon = (type) => h("span", { class: "glyph", html: glyph(type) });

const rtf = new Intl.RelativeTimeFormat("en", { numeric: "auto" });
export function ago(iso) {
    const seconds = (Date.parse(iso) - Date.now()) / 1000;
    const units = [["year", 31536000], ["month", 2592000], ["week", 604800], ["day", 86400], ["hour", 3600], ["minute", 60]];
    for (const [unit, size] of units) if (Math.abs(seconds) >= size) return rtf.format(Math.round(seconds / size), unit);
    return "just now";
}

export const when = (iso) => new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeStyle: "short" }).format(new Date(iso));

export function statusChip(status) {
    const s = STATUS[status];
    return h("span", { class: `chip status status-${status}` }, h("span", { "aria-hidden": "true" }, s.icon), s.label);
}

const isWeb = (url) => /^https?:\/\//i.test(url);

/** The page on GitHub (README line) or the live page where a link sits. */
export function whereHref(node, from) {
    if (!node) return null;
    const m = from.match(/^(.+?\.md|\.gitmodules)(?::(\d+))?$/i);
    if (m && node.meta?.repoUrl) {
        const path = m[1].split("/").map(encodeURIComponent).join("/");
        return `${node.meta.repoUrl}/blob/${node.meta.branch}/${path}${m[2] ? `#L${m[2]}` : ""}`;
    }
    if (node.type === "site" && from.startsWith("/")) return new URL(from, node.url).href;
    return null;
}

function whereList(node, froms, limit = 3) {
    const shown = froms.slice(0, limit).map((from) => {
        const href = whereHref(node, from);
        return href ? h("a", { href, target: "_blank", rel: "noopener" }, from) : h("span", {}, from);
    });
    const rest = froms.length - shown.length;
    return h("span", { class: "where" }, shown.flatMap((el, i) => (i ? [", ", el] : [el])), rest > 0 ? ` +${rest} more` : "");
}

function nodeButton(node, ctx) {
    return h("button", { class: "node-btn", type: "button", onclick: () => ctx.select(node.id) }, icon(node.type), h("span", {}, node.label));
}

function section(title, count, rows, empty) {
    return h(
        "section",
        { class: "group" },
        h("h3", {}, title, h("span", { class: "count" }, String(count))),
        rows.length ? h("ul", { class: "rows" }, rows) : h("p", { class: "muted" }, empty ?? "None"),
    );
}

function linkRow(link, otherId, ctx) {
    const other = ctx.byId.get(otherId);
    const source = ctx.byId.get(link.source);
    const froms = [...new Set(link.refs.flatMap((r) => r.from))];
    return h(
        "li",
        { class: "row" },
        h("div", { class: "row-head" }, nodeButton(other, ctx), link.status !== "ok" && statusChip(link.status)),
        h("div", { class: "row-sub" }, h("span", { class: "tags" }, link.kinds.map((k) => h("span", { class: "tag", title: KINDS[k] }, k))), froms.length ? whereList(source, froms) : null),
    );
}

export function findingRow(f, ctx, showSource = true) {
    const source = ctx.byId.get(f.source);
    return h(
        "li",
        { class: `row finding finding-${f.status}` },
        h("div", { class: "row-head" }, statusChip(f.status), showSource && nodeButton(source, ctx)),
        h("div", { class: "row-sub" }, "in ", whereList(source, f.from)),
        isWeb(f.url) ? h("a", { class: "url", href: f.url, target: "_blank", rel: "noopener" }, f.url) : h("code", { class: "url" }, f.url),
        f.detail && h("p", { class: "detail" }, f.detail),
        f.fix && h("p", { class: "fix" }, "Use ", h("a", { href: f.fix, target: "_blank", rel: "noopener" }, f.fix)),
    );
}

const NOTES = {
    orphan: "Nothing links here",
    "no-readme": "No README",
    "site-down": "Site down",
};

function noteRow(note, ctx, showNode = true) {
    return h(
        "li",
        { class: "row note" },
        h("div", { class: "row-head" }, h("span", { class: "chip note-chip" }, NOTES[note.type]), showNode && nodeButton(ctx.byId.get(note.node), ctx)),
        h("p", { class: "detail" }, note.detail),
    );
}

function ctaLabel(node) {
    if (node.type === "repo") return "Open on GitHub";
    if (node.type === "profile") return "Open the GitHub profile";
    if (node.type === "site") return "Open the site";
    if (node.platform === "email") return "Send an email";
    return "Open";
}

function facts(node, ctx) {
    const m = node.meta ?? {};
    const rows = [];
    const add = (term, ...value) => rows.push(h("div", {}, h("dt", {}, term), h("dd", {}, value)));
    if (node.type === "repo") {
        if (m.language) add("Language", m.language);
        if (m.pushed) add("Last push", ago(m.pushed));
        if (m.stars) add("Stars", String(m.stars));
        if (m.topics) add("Topics", m.topics.join(", "));
        if (m.archived) add("State", "Archived");
        add("READMEs read", String(m.docs?.length ?? 0));
    }
    if (node.type === "site") {
        if (m.status) add("Status", m.status === "up" ? "✓ Up" : "✕ Down");
        if (m.pages) add("Pages crawled", String(m.pages.length));
        const repo = m.repo && ctx.byId.get(`repo:${m.repo}`);
        if (repo) add("Built from", nodeButton(repo, ctx));
    }
    if (node.type === "profile" && m.publicRepos != null) add("Public repos", String(m.publicRepos));
    if (node.type === "social" && node.platform) add("Platform", node.platform);
    return rows.length ? h("dl", { class: "facts" }, rows) : null;
}

export function details(node, ctx) {
    const t = TYPES[node.type];
    const out = ctx.graph.links.filter((l) => l.source === node.id);
    const into = ctx.graph.links.filter((l) => l.target === node.id);
    const problems = ctx.graph.findings.filter((f) => f.source === node.id);
    const notes = ctx.graph.notes.filter((n) => n.node === node.id);
    return [
        h("p", { class: "eyebrow" }, icon(node.type), t.label),
        h("h2", { id: "drawer-title" }, node.label),
        node.description && h("p", { class: "desc" }, node.description),
        node.url && node.type !== "missing" && h("a", { class: "cta", href: node.url, target: "_blank", rel: "noopener" }, ctaLabel(node), h("span", { "aria-hidden": "true" }, " ↗")),
        facts(node, ctx),
        notes.length ? h("ul", { class: "rows notes" }, notes.map((n) => noteRow(n, ctx, false))) : null,
        problems.length ? section("Link problems in this node", problems.length, problems.map((f) => findingRow(f, ctx, false))) : null,
        section("Links to", out.length, out.map((l) => linkRow(l, l.target, ctx)), "No outgoing links"),
        section("Linked from", into.length, into.map((l) => linkRow(l, l.source, ctx)), "Nothing links here"),
        h("p", { class: "node-id" }, "id ", h("code", {}, node.id)),
    ];
}

export function health(ctx) {
    const { findings, notes, generatedAt } = ctx.graph;
    const problems = findings.filter((f) => f.status !== "unverified");
    const places = new Set(problems.map((f) => f.source)).size;
    const groups = [
        ["broken", "Broken", "These fail for every visitor."],
        ["redirect", "Works only through a redirect", "The old name of a renamed repo keeps redirecting only until a new repo takes that name. Point the link at the new name."],
        ["unverified", "Could not verify", "The site refused the check (bot protection or rate limits). Worth a look by hand."],
    ];
    return [
        h("p", { class: "eyebrow" }, "Link health"),
        h("h2", { id: "drawer-title" }, problems.length ? `${problems.length} link ${problems.length === 1 ? "problem" : "problems"} in ${places} ${places === 1 ? "place" : "places"}` : "Every link works"),
        h("p", { class: "desc" }, `Crawled ${when(generatedAt)}. Fix a link where it lives (the "in" line points there) and the next daily crawl clears it.`),
        groups.map(([status, title, blurb]) => {
            const list = findings.filter((f) => f.status === status);
            return list.length ? h("section", { class: "group" }, h("h3", {}, title, h("span", { class: "count" }, String(list.length))), h("p", { class: "muted" }, blurb), h("ul", { class: "rows" }, list.map((f) => findingRow(f, ctx)))) : null;
        }),
        Object.entries(NOTES).map(([type, title]) => {
            const list = notes.filter((n) => n.type === type);
            return list.length ? section(title, list.length, list.map((n) => noteRow(n, ctx))) : null;
        }),
    ];
}

/** The list view: every node the filters let through, as a table. */
export function table(nodes, ctx) {
    const order = Object.keys(TYPES);
    const sorted = [...nodes].sort((a, b) => order.indexOf(a.type) - order.indexOf(b.type) || b.inbound - a.inbound || a.label.localeCompare(b.label));
    return h(
        "table",
        {},
        h("caption", {}, `${sorted.length} nodes. Select one for its links.`),
        h("thead", {}, h("tr", {}, h("th", { scope: "col" }, "Name"), h("th", { scope: "col" }, "Type"), h("th", { scope: "col", class: "num" }, "Linked from"), h("th", { scope: "col", class: "num" }, "Links to"), h("th", { scope: "col", class: "num" }, "Problems"))),
        h(
            "tbody",
            {},
            sorted.map((n) =>
                h(
                    "tr",
                    { class: ctx.selected === n.id ? "is-selected" : null },
                    h("th", { scope: "row" }, nodeButton(n, ctx)),
                    h("td", {}, TYPES[n.type].label),
                    h("td", { class: "num" }, String(n.inbound)),
                    h("td", { class: "num" }, String(n.outbound)),
                    h("td", { class: "num" }, n.issues ? h("span", { class: "issue-count" }, String(n.issues)) : "–"),
                ),
            ),
        ),
    );
}

export function nodeTip(n) {
    return [
        h("strong", {}, n.label),
        h("span", { class: "tip-type" }, icon(n.type), TYPES[n.type].label),
        h("span", { class: "tip-meta" }, `${n.inbound} in · ${n.outbound} out${n.issues ? ` · ${n.issues} ${n.issues === 1 ? "problem" : "problems"}` : ""}`),
    ];
}

export function linkTip(l, byId) {
    const s = byId.get(typeof l.source === "object" ? l.source.id : l.source);
    const t = byId.get(typeof l.target === "object" ? l.target.id : l.target);
    return [
        h("strong", {}, `${s.label} → ${t.label}`),
        h("span", { class: "tip-meta" }, l.kinds.map((k) => KINDS[k]).join(", ")),
        l.status !== "ok" && statusChip(l.status),
    ];
}

/** Search ranking: label prefix, then label substring, then id and description. */
export function search(nodes, query) {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    const score = (n) => {
        const label = n.label.toLowerCase();
        if (label.startsWith(q)) return 0;
        if (label.includes(q)) return 1;
        if (n.id.toLowerCase().includes(q)) return 2;
        if ((n.description ?? "").toLowerCase().includes(q)) return 3;
        return 9;
    };
    return nodes
        .map((n) => [score(n), n])
        .filter(([s]) => s < 9)
        .sort((a, b) => a[0] - b[0] || b[1].inbound - a[1].inbound)
        .slice(0, 8)
        .map(([, n]) => n);
}
