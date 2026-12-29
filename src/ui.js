/**
 * DOM for the drawer (node details, link health), the list view and the
 * tooltip. Every string from graph.json goes in as text, never as HTML: the
 * crawler copies link texts and descriptions from other people's pages too.
 */
import { glyph, KINDS, lineIcon, STATUS, TYPES } from "./theme.js";

/** `h("a", { href, onclick }, "text", childNode)`. `html` is reserved for the constant SVG glyphs and icons. */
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
const line = (name, size) => h("span", { class: "icon", html: lineIcon(name, size) });

/** The design system's `.meta`: a quiet line of facts with a toned dot between them. */
export function meta(...facts) {
    const shown = facts.filter(Boolean);
    return h("p", { class: "meta" }, shown.flatMap((fact, i) => [i > 0 && h("span", { class: "meta-sep", "aria-hidden": "true" }), h("span", {}, fact)]));
}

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
    return h("span", { class: `badge tone-${s.tone}` }, line(s.icon, 12), s.label);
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

/** A repo name may break after its underscores and hyphens, not in the middle of a word. */
const breakable = (label) => label.split(/(?<=[_-])/).flatMap((part, i) => (i ? [h("wbr"), part] : [part]));

function nodeButton(node, ctx) {
    return h("button", { class: "node-btn", type: "button", onclick: () => ctx.select(node.id) }, icon(node.type), h("span", {}, breakable(node.label)));
}

function section(title, count, rows, empty) {
    return h(
        "section",
        { class: "group" },
        h("h3", {}, title, h("span", { class: "count" }, String(count))),
        rows.length ? h("ul", { class: "rows" }, rows) : h("p", { class: "muted" }, empty ?? "None"),
    );
}

/** What a link does, where that is more than linking. */
const VERBS = { embed: "Image", deploy: "Deploy", homepage: "Website field", submodule: "Submodule", channel: "Published here" };

function linkRow(link, otherId, ctx) {
    const other = ctx.byId.get(otherId);
    const source = ctx.byId.get(link.source);
    const verbs = link.kinds.map((k) => VERBS[k]).filter(Boolean).join(", ");
    // A deploy or a website field names its own place; for the rest, the pages and README lines say more.
    const froms = [...new Set(link.refs.filter((r) => !["deploy", "homepage", "channel"].includes(r.kind)).flatMap((r) => r.from))];
    return h(
        "li",
        { class: "row" },
        h("div", { class: "row-head" }, nodeButton(other, ctx), link.status !== "ok" && statusChip(link.status)),
        h("div", { class: "row-sub" }, verbs, verbs && froms.length ? " · " : "", froms.length ? [source.type === "site" ? "On " : "In ", whereList(source, froms)] : null),
    );
}

/** In the health panel the group's heading names the status and the row its node; in a node's panel it is the other way round. */
export function findingRow(f, ctx, showSource = true) {
    const source = ctx.byId.get(f.source);
    return h(
        "li",
        { class: "row finding" },
        h("div", { class: "row-head" }, showSource ? nodeButton(source, ctx) : statusChip(f.status)),
        h("div", { class: "row-sub" }, source.type === "site" ? "On " : "In ", whereList(source, f.from)),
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
        h("div", { class: "row-head" }, h("span", { class: "badge tone-neutral" }, NOTES[note.type]), showNode && nodeButton(ctx.byId.get(note.node), ctx)),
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
        if (m.pushed) add("Last push", ago(m.pushed));
        if (m.stars) add("Stars", String(m.stars));
        if (m.topics) add("Topics", m.topics.join(", "));
        add("READMEs read", String(m.docs?.length ?? 0));
    }
    if (node.type === "site") {
        if (m.pages) add("Pages crawled", String(m.pages.length));
        const repo = m.repo && ctx.byId.get(`repo:${m.repo}`);
        if (repo) add("Built from", nodeButton(repo, ctx));
    }
    if (node.type === "profile" && m.publicRepos != null) add("Public repos", String(m.publicRepos));
    return rows.length ? h("dl", { class: "facts" }, rows) : null;
}

export function details(node, ctx) {
    const m = node.meta ?? {};
    const kind = h("span", { class: "kind" }, icon(node.type), TYPES[node.type].label);
    const out = ctx.graph.links.filter((l) => l.source === node.id);
    const into = ctx.graph.links.filter((l) => l.target === node.id);
    const problems = ctx.graph.findings.filter((f) => f.source === node.id);
    const notes = ctx.graph.notes.filter((n) => n.node === node.id);
    return [
        h("h2", { id: "drawer-title" }, node.label),
        meta(kind, m.language, m.archived && "Archived", node.type === "site" && m.status && (m.status === "up" ? "Up" : statusChip("broken"))),
        node.description && h("p", { class: "desc" }, node.description),
        node.url && node.type !== "missing" && h("a", { class: "btn btn-primary btn-sm", href: node.url, target: "_blank", rel: "noopener" }, ctaLabel(node), line("out", 14)),
        facts(node, ctx),
        notes.length ? h("section", { class: "group" }, h("ul", { class: "rows" }, notes.map((n) => noteRow(n, ctx, false)))) : null,
        problems.length ? section(problems.some((f) => f.status !== "unverified") ? "Link problems" : "Links to check by hand", problems.length, problems.map((f) => findingRow(f, ctx, false))) : null,
        section("Links to", out.length, out.map((l) => linkRow(l, l.target, ctx)), "No outgoing links"),
        section("Linked from", into.length, into.map((l) => linkRow(l, l.source, ctx)), "Nothing links here"),
        h("p", { class: "node-id" }, "Node id ", h("code", {}, node.id)),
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
        h("h2", { id: "drawer-title" }, problems.length ? `${problems.length} link ${problems.length === 1 ? "problem" : "problems"} in ${places} ${places === 1 ? "place" : "places"}` : "No broken links"),
        meta("Link health", `crawled ${when(generatedAt)}`),
        h("p", { class: "desc" }, "Fix a link where it lives (the page or README line under it) and the next daily crawl clears it."),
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
        h("caption", {}, `${sorted.length} entries. Select one for its links.`),
        h("thead", {}, h("tr", {}, h("th", { scope: "col" }, "Name"), h("th", { scope: "col" }, "Type"), h("th", { scope: "col", class: "num" }, "Linked from"), h("th", { scope: "col", class: "num" }, "Links to"), h("th", { scope: "col", class: "num" }, "To check"))),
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
                    h("td", { class: "num" }, n.issues ? h("span", { class: ctx.graph.findings.some((f) => f.source === n.id && f.status === "broken") ? "issue-count" : null }, String(n.issues)) : "–"),
                ),
            ),
        ),
    );
}

export function nodeTip(n) {
    return [
        h("strong", {}, n.label),
        meta(h("span", { class: "kind" }, icon(n.type), TYPES[n.type].label), `${n.inbound} in`, `${n.outbound} out`, n.issues && `${n.issues} to check`),
    ];
}

export function linkTip(l, byId) {
    const s = byId.get(typeof l.source === "object" ? l.source.id : l.source);
    const t = byId.get(typeof l.target === "object" ? l.target.id : l.target);
    return [
        h("strong", {}, `${s.label} → ${t.label}`),
        meta(l.kinds.map((k) => KINDS[k]).join(", ")),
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
