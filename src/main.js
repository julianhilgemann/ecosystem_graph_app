import { prepare, subset } from "./graph-data.js";
import { color, glyph, lineIcon, rgba, STATUS, TYPES } from "./theme.js";
import { ago, details, h, health, linkTip, meta, nodeTip, search, table, when } from "./ui.js";

const $ = (id) => document.getElementById(id);
/** The breakpoint in style.css where the bar takes two rows and the panel becomes a sheet. */
const small = () => matchMedia("(max-width: 900px)").matches;
const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;
const remembered = {
    get(key) {
        try {
            return localStorage.getItem(key);
        } catch {
            return null;
        }
    },
    set(key, value) {
        try {
            localStorage.setItem(key, value);
        } catch {
            /* private mode: the choice just isn't remembered */
        }
    },
};

const webgl = (() => {
    try {
        return Boolean(document.createElement("canvas").getContext("webgl2"));
    } catch {
        return false;
    }
})();

const state = {
    view: null,
    scene: null,
    data: null,
    types: { profile: true, repo: true, site: true, social: true, external: false, missing: true },
    issuesOnly: false,
    selected: null,
    drawer: null,
};

let graph;
try {
    const res = await fetch("graph.json", { cache: "no-cache" });
    if (!res.ok) throw new Error(`graph.json answered ${res.status}`);
    graph = await res.json();
} catch (err) {
    $("stage").classList.add("failed");
    $("stage").append(h("p", { class: "load-error" }, `Could not load the graph (${err.message}). Run npm run crawl first.`));
    throw err;
}

const byId = new Map(graph.nodes.map((n) => [n.id, n]));
const flagged = new Set(graph.notes.map((n) => n.node));
const ctx = { graph, byId, select, get selected() { return state.selected; } };

/* ── Header, legend, footer ────────────────────────────────────────────── */

const s = graph.stats;
$("stats").replaceWith(Object.assign(meta(`${s.repos} repos`, `${s.sites} sites`, `${s.socials} channels`, `${s.links} links`), { id: "stats" }));

// The crawl runs daily. A date that stops moving means GitHub has switched the
// schedule off, so an old one says so instead of passing for fresh.
const crawled = $("crawled");
const stale = Date.now() - Date.parse(graph.generatedAt) > 3 * 86400000;
crawled.textContent = stale ? `${ago(graph.generatedAt)}, then stopped` : when(graph.generatedAt);
crawled.dateTime = graph.generatedAt;
crawled.title = when(graph.generatedAt);
crawled.classList.toggle("stale", stale);

const count = (status) => graph.findings.filter((f) => f.status === status).length;
const broken = count("broken");
const problems = broken + count("redirect");
$("health-label").textContent = problems ? `${problems} link ${problems === 1 ? "problem" : "problems"}` : "No broken links";
const level = STATUS[broken ? "broken" : problems ? "redirect" : "ok"];
$("health-icon").innerHTML = lineIcon(level.icon);
$("health-btn").classList.add(`tone-${level.tone ?? "info"}`);

for (const [type, t] of Object.entries(TYPES)) {
    const total = graph.nodes.filter((n) => n.type === type).length;
    if (!total) continue;
    const toggle = h("button", { type: "button", class: "type-toggle", "aria-pressed": String(state.types[type]), "data-type": type }, h("span", { class: "glyph", html: glyph(type) }), h("span", {}, t.plural), h("span", { class: "count" }, String(total)));
    toggle.addEventListener("click", () => {
        state.types[type] = !state.types[type];
        toggle.setAttribute("aria-pressed", String(state.types[type]));
        applyFilters();
    });
    $("types").append(toggle);
}

const key = (label, stroke, dashed) => h("span", { class: `edge-key${dashed ? " is-status" : ""}` }, h("span", { class: `swatch${dashed ? " dashed" : ""}`, style: `--c:${stroke}` }), label);
$("edge-legend").append(key("Link", rgba(color.contrast, 0.4)), key("Built from", color.info.DEFAULT));
// A status enters the legend only when the graph has one to show.
for (const status of ["redirect", "broken"]) if (count(status)) $("edge-legend").append(key(STATUS[status].label, STATUS[status].color, true));
if (problems || flagged.size) {
    const toggle = h("button", { type: "button", class: "issues-toggle", "aria-pressed": "false" }, "Problems only");
    toggle.addEventListener("click", () => {
        state.issuesOnly = !state.issuesOnly;
        toggle.setAttribute("aria-pressed", String(state.issuesOnly));
        applyFilters();
    });
    $("edge-legend").append(toggle);
}

/* ── Views ─────────────────────────────────────────────────────────────── */

// The renderers keep hit-testing the last pointer position, even once the
// pointer has moved onto a panel; hover only counts while it is on the graph.
let onStage = false;
$("stage").addEventListener("pointerenter", () => (onStage = true));
$("stage").addEventListener("pointerleave", () => {
    onStage = false;
    handlers.onHover(null);
});

/** What the page's own controls cover of the stage, plus some air, and the box the title takes, in pixels. */
function insets() {
    const stage = $("stage").getBoundingClientRect();
    const side = Math.min(48, stage.width * 0.05);
    const foot = document.querySelector(".bottom").getBoundingClientRect();
    const intro = $("intro").getBoundingClientRect();
    const titled = !document.body.matches(".drawer-open, .exploring");
    const top = titled && small() ? intro.bottom : $("nav").getBoundingClientRect().bottom;
    // Labels hang below their nodes, hence the extra room at the foot.
    return { top: top + 24, right: side, bottom: (foot.height ? Math.max(0, stage.bottom - foot.top) : 0) + 40, left: side, title: titled && !small() ? [0, 0, intro.right + 16, intro.bottom + 8] : null };
}

// The title steps aside once the reader moves the graph, and returns with "Fit to screen".
const explore = (on) => document.body.classList.toggle("exploring", on);
$("stage").addEventListener("wheel", () => explore(true), { passive: true });
$("stage").addEventListener("pointermove", (e) => e.buttons && explore(true));

const handlers = {
    reducedMotion,
    insets,
    onHover(n) {
        if (!onStage) n = null;
        state.scene?.highlight(n?.id ?? state.selected);
        if (n) showTip(nodeTip(n));
        else hideTip();
    },
    onLinkHover(l) {
        if (l) showTip(linkTip(l, byId));
        else hideTip();
    },
    onSelect: (id) => select(id),
};

async function setView(view) {
    if (view === "3d" && !webgl) view = "2d";
    if (state.view === view) return;
    state.view = view;
    remembered.set("view", view);
    for (const b of document.querySelectorAll(".views [data-view]")) b.setAttribute("aria-pressed", String(b.dataset.view === view));
    state.scene?.destroy();
    state.scene = null;
    hideTip();

    const isList = view === "list";
    document.body.classList.toggle("as-list", isList);
    $("stage").hidden = isList;
    $("list").hidden = !isList;
    $("recenter").hidden = isList;
    explore(false);
    // The title scrolls with the list and stays put over the graph.
    if (isList) return renderList();
    $("stage").before($("intro"));

    const { createScene } = view === "3d" ? await import("./scene3d.js") : await import("./scene2d.js");
    if (state.view !== view) return;
    state.data = prepare(graph);
    state.scene = createScene($("stage"), handlers);
    state.scene.setData(subset(state.data, state, flagged));
    if (state.selected) {
        const id = state.selected;
        setTimeout(() => {
            state.scene?.highlight(id);
            state.scene?.focus(id);
        }, 400);
    }
}

function applyFilters() {
    if (state.view === "list") return renderList();
    state.scene?.setData(subset(state.data, state, flagged));
    state.scene?.highlight(state.selected);
}

function renderList() {
    const shown = subset({ nodes: graph.nodes, links: graph.links }, state, flagged).nodes;
    const { scrollTop } = $("list");
    $("list").replaceChildren(h("div", { class: "list-inner" }, $("intro"), table(shown, ctx)));
    $("list").scrollTop = scrollTop;
}

for (const b of document.querySelectorAll(".views [data-view]")) b.addEventListener("click", () => setView(b.dataset.view));
$("recenter").addEventListener("click", () => {
    if (state.drawer === "node") select(null);
    explore(false);
    state.scene?.fit();
});

/* ── Selection and the drawer ──────────────────────────────────────────── */

function select(id) {
    const node = id && byId.get(id);
    state.selected = node ? id : null;
    if (node && !state.types[node.type]) {
        state.types[node.type] = true;
        document.querySelector(`.type-toggle[data-type="${node.type}"]`)?.setAttribute("aria-pressed", "true");
        applyFilters();
    }
    state.scene?.highlight(state.selected);
    if (node) {
        // The panel first: it narrows the stage the camera is about to centre in.
        openDrawer("node", details(node, ctx));
        state.scene?.focus(id);
        history.replaceState(null, "", `#${encodeURI(id)}`);
    } else {
        state.scene?.focus(null);
        if (state.drawer === "node") closeDrawer();
        history.replaceState(null, "", location.pathname + location.search);
    }
    if (state.view === "list") renderList();
}

function openDrawer(kind, content) {
    state.drawer = kind;
    document.body.classList.add("drawer-open");
    $("drawer-body").replaceChildren(...content.flat(Infinity).filter(Boolean));
    $("drawer").hidden = false;
    $("drawer-body").scrollTop = 0;
    $("health-btn").setAttribute("aria-expanded", String(kind === "health"));
}

function closeDrawer() {
    if (state.drawer === "health") history.replaceState(null, "", location.pathname + location.search);
    state.drawer = null;
    document.body.classList.remove("drawer-open");
    $("drawer").hidden = true;
    $("health-btn").setAttribute("aria-expanded", "false");
}

$("drawer-close").addEventListener("click", () => (state.drawer === "node" ? select(null) : closeDrawer()));
$("health-btn").addEventListener("click", () => {
    if (state.drawer === "health") return closeDrawer();
    openDrawer("health", health(ctx));
    history.replaceState(null, "", "#health");
});

/* ── Tooltip ───────────────────────────────────────────────────────────── */

const tip = $("tooltip");
const pointer = { x: 0, y: 0, seen: false };
addEventListener("pointermove", (e) => {
    Object.assign(pointer, { x: e.clientX, y: e.clientY, seen: e.pointerType === "mouse" });
    if (!tip.hidden) placeTip();
});
document.documentElement.addEventListener("pointerleave", () => hideTip());

function placeTip() {
    const pad = 14;
    const { width, height } = tip.getBoundingClientRect();
    tip.style.left = `${Math.min(pointer.x + pad, innerWidth - width - 8)}px`;
    tip.style.top = `${Math.min(pointer.y + pad, innerHeight - height - 8)}px`;
}

function showTip(content) {
    // Touch has no hover; a tap opens the drawer instead.
    if (!pointer.seen) return;
    tip.replaceChildren(...content.filter(Boolean));
    tip.hidden = false;
    placeTip();
}

function hideTip() {
    tip.hidden = true;
}

/* ── Search ────────────────────────────────────────────────────────────── */

const input = $("search");
if (small()) input.placeholder = "Search";
const results = $("results");
let matches = [];
let active = 0;

function renderResults() {
    results.hidden = !matches.length;
    input.setAttribute("aria-expanded", String(matches.length > 0));
    results.replaceChildren(
        ...matches.map((n, i) =>
            h(
                "li",
                { role: "option", id: `result-${i}`, "aria-selected": String(i === active), onmousedown: (e) => (e.preventDefault(), choose(i)) },
                h("span", { class: "glyph", html: glyph(n.type) }),
                h("span", { class: "result-label" }, n.label),
                h("span", { class: "result-type" }, TYPES[n.type].label),
            ),
        ),
    );
    if (matches.length) input.setAttribute("aria-activedescendant", `result-${active}`);
    else input.removeAttribute("aria-activedescendant");
}

function choose(i) {
    const n = matches[i];
    if (!n) return;
    input.value = "";
    matches = [];
    renderResults();
    input.blur();
    select(n.id);
}

input.addEventListener("input", () => {
    matches = search(graph.nodes, input.value);
    active = 0;
    renderResults();
});
input.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        if (matches.length) active = (active + (e.key === "ArrowDown" ? 1 : matches.length - 1)) % matches.length;
        renderResults();
    } else if (e.key === "Enter") {
        e.preventDefault();
        choose(active);
    } else if (e.key === "Escape") {
        input.value = "";
        matches = [];
        renderResults();
        input.blur();
    }
});
input.addEventListener("blur", () => setTimeout(() => ((matches = []), renderResults()), 100));

addEventListener("keydown", (e) => {
    const typing = e.target instanceof HTMLInputElement;
    if (e.key === "/" && !typing) {
        e.preventDefault();
        input.focus();
    } else if (e.key === "Escape" && !typing && state.drawer) {
        state.drawer === "node" ? select(null) : closeDrawer();
    }
});

/* ── Start ─────────────────────────────────────────────────────────────── */

// #<node id> opens that node, #health the link-health panel; ?view=2d|3d|list picks the view.
function followHash() {
    const hash = decodeURIComponent(location.hash.slice(1));
    if (hash === "health") openDrawer("health", health(ctx));
    else if (byId.has(hash) && hash !== state.selected) select(hash);
}
addEventListener("hashchange", followHash);

const VIEWS = ["3d", "2d", "list"];
const asked = new URLSearchParams(location.search).get("view");
const initial = [asked, remembered.get("view")].find((v) => VIEWS.includes(v)) ?? (small() || reducedMotion ? "2d" : "3d");
await setView(initial);
// The layout needs a moment to place nodes before the camera can fly to one.
if (location.hash) setTimeout(followHash, 600);
