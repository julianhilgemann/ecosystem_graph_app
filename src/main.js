import "./style.css";
import { prepare, subset } from "./graph-data.js";
import { applyTokens, glyph, STATUS, TYPES } from "./theme.js";
import { details, h, health, linkTip, nodeTip, search, table, when } from "./ui.js";

applyTokens();

const $ = (id) => document.getElementById(id);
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
    $("stage").append(h("p", { class: "load-error" }, `Could not load the graph (${err.message}). Run npm run crawl first.`));
    throw err;
}

const byId = new Map(graph.nodes.map((n) => [n.id, n]));
const flagged = new Set(graph.notes.map((n) => n.node));
const ctx = { graph, byId, select, get selected() { return state.selected; } };

/* ── Header, legend, footer ────────────────────────────────────────────── */

const s = graph.stats;
$("stats").textContent = `${s.repos} repos · ${s.sites} sites · ${s.socials} channels · ${s.links} links`;
$("crawled").textContent = when(graph.generatedAt);
$("crawled").dateTime = graph.generatedAt;

const broken = graph.findings.filter((f) => f.status === "broken").length;
const problems = graph.findings.filter((f) => f.status === "broken" || f.status === "redirect").length;
$("health-label").textContent = problems ? `${problems} link ${problems === 1 ? "problem" : "problems"}` : "All links work";
$("health-btn").dataset.level = broken ? "broken" : problems ? "redirect" : "ok";

for (const [type, t] of Object.entries(TYPES)) {
    const count = graph.nodes.filter((n) => n.type === type).length;
    if (!count) continue;
    const chip = h("button", { type: "button", class: "type-chip", "aria-pressed": String(state.types[type]), "data-type": type }, h("span", { class: "glyph", html: glyph(type) }), t.plural, h("span", { class: "count" }, String(count)));
    chip.addEventListener("click", () => {
        state.types[type] = !state.types[type];
        chip.setAttribute("aria-pressed", String(state.types[type]));
        applyFilters();
    });
    $("types").append(chip);
}
for (const status of ["ok", "redirect", "broken"]) {
    $("edge-legend").append(h("span", { class: "edge-key", style: `--c:${STATUS[status].color}` }, h("span", { class: "swatch" }), h("span", { class: "edge-icon", "aria-hidden": "true" }, STATUS[status].icon), STATUS[status].label));
}
$("issues-only").addEventListener("change", (e) => {
    state.issuesOnly = e.target.checked;
    applyFilters();
});

/* ── Views ─────────────────────────────────────────────────────────────── */

// The renderers keep hit-testing the last pointer position, even once the
// pointer has moved onto a panel; hover only counts while it is on the graph.
let onStage = false;
$("stage").addEventListener("pointerenter", () => (onStage = true));
$("stage").addEventListener("pointerleave", () => {
    onStage = false;
    handlers.onHover(null);
});

const handlers = {
    reducedMotion,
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
    for (const b of document.querySelectorAll(".views [data-view]")) b.setAttribute("aria-checked", String(b.dataset.view === view));
    state.scene?.destroy();
    state.scene = null;
    hideTip();

    const isList = view === "list";
    $("stage").hidden = isList;
    $("list").hidden = !isList;
    $("recenter").hidden = isList;
    if (isList) return renderList();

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
    $("list").replaceChildren(h("div", { class: "list-inner" }, table(shown, ctx)));
}

for (const b of document.querySelectorAll(".views [data-view]")) b.addEventListener("click", () => setView(b.dataset.view));
$("recenter").addEventListener("click", () => state.scene?.fit());

/* ── Selection and the drawer ──────────────────────────────────────────── */

function select(id) {
    const node = id && byId.get(id);
    state.selected = node ? id : null;
    if (node && !state.types[node.type]) {
        state.types[node.type] = true;
        document.querySelector(`.type-chip[data-type="${node.type}"]`)?.setAttribute("aria-pressed", "true");
        applyFilters();
    }
    state.scene?.highlight(state.selected);
    if (node) {
        state.scene?.focus(id);
        openDrawer("node", details(node, ctx));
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
const small = matchMedia("(max-width: 720px)").matches;
const initial = [asked, remembered.get("view")].find((v) => VIEWS.includes(v)) ?? (small || reducedMotion ? "2d" : "3d");
await setView(initial);
// The layout needs a moment to place nodes before the camera can fly to one.
if (location.hash) setTimeout(followHash, 600);
