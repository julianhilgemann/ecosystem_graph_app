/**
 * The 2D view: a flat canvas graph drawn like a diagram. Hairline links,
 * outlined or solid shapes, and labels that find a free side of their node.
 * Nothing moves while nothing happens: the canvas sleeps until the pointer,
 * the layout or a highlight wakes it. Same interface as scene3d.js.
 */
import { forceCollide, forceX, forceY } from "d3-force-3d";
import ForceGraph from "force-graph";
import { isIssue, neighbourhood } from "./graph-data.js";
import { collides, color, degree, easeOut, fill, FONT, isStructure, labelRank, leash, leastCovering, matters, radius, rgba, shortLabel, STATUS, TYPES } from "./theme.js";

/** How visible a node or link stays while something else is highlighted. */
const DIM = 0.12;
const REVEAL = 700;

function shapePath(ctx, shape, x, y, r) {
    ctx.beginPath();
    if (shape === "diamond") {
        const d = r * 1.28;
        ctx.moveTo(x, y - d);
        ctx.lineTo(x + d, y);
        ctx.lineTo(x, y + d);
        ctx.lineTo(x - d, y);
        ctx.closePath();
    } else if (shape === "square") {
        ctx.roundRect(x - r * 0.88, y - r * 0.88, r * 1.76, r * 1.76, r * 0.28);
    } else {
        ctx.arc(x, y, r, 0, 2 * Math.PI);
    }
}

/** Distance from a node's centre to the outside of what is drawn for it. */
const reach = (n) => radius(n) * (n.type === "profile" ? 1.75 : n.type === "site" ? 1.28 : 1.05);

export function createScene(container, { onHover, onSelect, onLinkHover, insets, reducedMotion }) {
    let lit = null; // { nodes: Set<id>, links: Set<link> } while something is highlighted
    let selected = null;
    let born = 0; // when the first layout was painted, for the reveal
    let span = 1; // distance of the outermost node from the hub
    let last = 0;
    const graph = new ForceGraph(container);

    /* ── Easing ── each node and link carries `__on`, 0 (dimmed) to 1, that
       follows the highlight, so a hover fades instead of flickering. */

    const wake = () => graph.autoPauseRedraw(false);
    const nodeOn = (n) => (!lit || lit.nodes.has(n.id) ? 1 : 0);
    const linkOn = (l) => (!lit || lit.links.has(l) ? 1 : 0);

    function step() {
        const now = performance.now();
        const blend = reducedMotion ? 1 : 1 - Math.exp(-Math.min(64, now - last) / 70);
        last = now;
        let moving = born && now - born < REVEAL * 2;
        const { nodes, links } = graph.graphData();
        const follow = (item, target) => {
            const from = item.__on ?? target;
            item.__on = Math.abs(target - from) < 0.01 ? target : from + (target - from) * blend;
            if (item.__on !== target) moving = true;
        };
        for (const n of nodes) follow(n, nodeOn(n));
        for (const l of links) follow(l, linkOn(l));
        if (!moving) graph.autoPauseRedraw(true);
    }

    /** On load the graph grows outward from the profile. */
    function arrived(distance) {
        if (reducedMotion || !born) return 1;
        return easeOut((performance.now() - born - (distance / span) * REVEAL * 0.8) / REVEAL);
    }
    const fromHub = (n) => Math.hypot(n.x, n.y);
    const visibility = (item) => DIM + (1 - DIM) * (item.__on ?? 1);

    /* ── Nodes ── */

    function draw(n, ctx, k) {
        const t = TYPES[n.type];
        const shown = arrived(fromHub(n));
        const r = radius(n) * (0.4 + 0.6 * shown);
        const active = lit && n.id === (lit.id ?? selected);
        ctx.save();
        // Clear the links from under and around the shape, then draw it: a dimmed node stays opaque to them.
        ctx.globalAlpha = shown;
        ctx.fillStyle = color.background;
        shapePath(ctx, t.shape, n.x, n.y, r + 2 / Math.max(k, 0.6));
        ctx.globalCompositeOperation = "destination-out";
        ctx.fill();
        ctx.globalCompositeOperation = "source-over";
        ctx.globalAlpha = shown * visibility(n);
        ctx.fillStyle = active ? t.color : fill(n.type);
        ctx.strokeStyle = t.color;
        ctx.lineWidth = Math.max(1.1, 1.5 / k);
        if (t.shape === "cross") {
            const d = r * 0.6;
            ctx.beginPath();
            ctx.moveTo(n.x - d, n.y - d);
            ctx.lineTo(n.x + d, n.y + d);
            ctx.moveTo(n.x + d, n.y - d);
            ctx.lineTo(n.x - d, n.y + d);
            ctx.stroke();
        } else {
            shapePath(ctx, t.shape, n.x, n.y, r);
            ctx.fill();
            if (!t.solid) ctx.stroke();
        }
        if (t.shape === "hub") {
            ctx.globalAlpha *= 0.55;
            ctx.lineWidth = 1 / k;
            shapePath(ctx, "circle", n.x, n.y, r * 1.7);
            ctx.stroke();
        }
        ctx.restore();
    }

    /* ── Labels ──
       Placed after the nodes, in rank order. Each one tries below, above,
       right and left of its node and takes the first side where it covers
       neither a node nor another label; with none free it waits for a closer
       zoom, as does a label that would run off the screen or under the page's
       controls. A thin edge in the page colour cuts it out of the links. */
    function drawLabels(ctx, k) {
        step();
        const nodes = graph.graphData().nodes.filter((n) => Number.isFinite(n.x));
        const discs = nodes.map((n) => {
            const r = reach(n) + 1 / k;
            return [n.x - r, n.y - r, n.x + r, n.y + r];
        });
        const placed = [...discs];
        const cover = insets();
        if (cover.title) {
            const a = graph.screen2GraphCoords(cover.title[0], cover.title[1]);
            const b = graph.screen2GraphCoords(cover.title[2], cover.title[3]);
            placed.push([a.x, a.y, b.x, b.y]);
        }
        const from = graph.screen2GraphCoords(6, cover.top - 20);
        const to = graph.screen2GraphCoords(container.clientWidth - 6, container.clientHeight - cover.bottom + 32);
        const inside = (b) => b[0] >= from.x && b[1] >= from.y && b[2] <= to.x && b[3] <= to.y;
        const order = nodes.map((n, i) => [n, i]).sort(([a], [b]) => labelRank(a, lit) - labelRank(b, lit));
        ctx.save();
        ctx.lineJoin = "round";
        ctx.strokeStyle = color.background;
        for (const [n, i] of order) {
            const on = nodeOn(n);
            const hub = n.type === "profile";
            const always = hub || (lit && on);
            if (!always && (k < (n.type === "external" ? 1.8 : n.type === "site" ? 0.3 : 0.55) || (lit && !on))) continue;
            const px = hub ? 14 : 12;
            ctx.font = `${hub ? 600 : 500} ${px}px ${FONT}`;
            const text = shortLabel(n.label);
            const w = ctx.measureText(text).width / k;
            const h = (px + 2) / k;
            const gap = reach(n) + 5 / k;
            const sides = [
                [n.x - w / 2, n.y + gap],
                [n.x - w / 2, n.y - gap - h],
                [n.x + gap, n.y - h / 2],
                [n.x - gap - w, n.y - h / 2],
            ];
            placed[i] = [Infinity, 0, Infinity, 0]; // its own node is no obstacle
            const pad = 2 / k;
            const boxes = sides.map(([x, y]) => [x - pad, y, x + w + pad, y + h]);
            let side = boxes.findIndex((box) => inside(box) && !collides(box, placed));
            // A node that matters would rather cover one that does not than go unnamed.
            if (side < 0 && matters(n, lit)) {
                const firm = placed.filter((_, j) => j >= discs.length || matters(nodes[j], lit));
                side = leastCovering(boxes, placed.slice(0, discs.length), (box) => inside(box) && !collides(box, firm)) ?? -1;
            }
            const spot = sides[side];
            placed[i] = discs[i];
            if (!spot) continue;
            const [x, y] = spot;
            placed.push([x - pad, y, x + w + pad, y + h]);
            ctx.globalAlpha = arrived(fromHub(n)) * (0.25 + 0.75 * (n.__on ?? 1));
            // Set at its real size and scaled back: system fonts space tiny sizes wider.
            ctx.save();
            ctx.translate(x, y + h / 2);
            ctx.scale(1 / k, 1 / k);
            ctx.textBaseline = "middle";
            ctx.lineWidth = 4;
            ctx.strokeText(text, 0, 0);
            ctx.fillStyle = hub || (lit && on) ? color.ink.strong : n.type === "site" ? color.ink.DEFAULT : color.ink.muted;
            ctx.fillText(text, 0, 0);
            ctx.restore();
        }
        ctx.restore();
    }

    /* ── Links ── */

    function linkColor(l) {
        const shown = arrived(Math.max(fromHub(l.source), fromHub(l.target)));
        const on = l.__on ?? 1;
        const focus = lit ? on : 0;
        if (isIssue(l)) return rgba(STATUS[l.status].color, shown * (0.1 + 0.85 * on));
        if (isStructure(l)) return rgba(color.info.DEFAULT, shown * (0.07 + 0.48 * on + 0.4 * focus));
        return rgba(color.contrast, shown * (0.03 + 0.13 * on + 0.4 * focus));
    }

    graph
        .onRenderFramePost(drawLabels)
        .nodeLabel(() => "")
        .linkLabel(() => "")
        .nodeCanvasObject(draw)
        .nodeCanvasObjectMode(() => "replace")
        // Hit areas are at least 24px across, whatever the zoom.
        .nodePointerAreaPaint((n, c, ctx, k) => {
            ctx.fillStyle = c;
            ctx.beginPath();
            ctx.arc(n.x, n.y, Math.max(radius(n) + 3, 12 / k), 0, 2 * Math.PI);
            ctx.fill();
        })
        .linkColor(linkColor)
        .linkWidth((l) => (isIssue(l) ? 1.75 : lit?.links.has(l) ? 1.5 : 1))
        .linkLineDash((l) => (isIssue(l) ? [5, 4] : null))
        .linkCurvature((l) => l.curvature)
        // Particles show which way a link points, so they run only on the links in question.
        .linkDirectionalParticleSpeed(0.006)
        .linkDirectionalParticleWidth(3)
        .linkDirectionalParticleColor((l) => (isIssue(l) ? STATUS[l.status].color : TYPES[l.source.type].color))
        .autoPauseRedraw(false)
        .warmupTicks(320)
        .cooldownTicks(0)
        .onNodeHover((n) => {
            container.style.cursor = n ? "pointer" : "";
            onHover(n);
        })
        .onLinkHover((l) => onLinkHover(l))
        .onNodeClick((n) => onSelect(n.id))
        .onBackgroundClick(() => onSelect(null));

    /* ── Layout ──
       Gravity leans against the shape of the screen, so the graph spreads wide
       on a desktop and tall on a phone. */
    const lean = Math.min(1.7, Math.max(0.6, container.clientWidth / Math.max(1, container.clientHeight)));
    const hold = (base) => (n) => base * leash(n);
    graph.d3Force("charge").strength((n) => -230 - 14 * degree(n)).distanceMax(420);
    graph.d3Force("link").distance((l) => (l.kinds.includes("deploy") ? 34 : 62));
    graph
        .d3Force("x", forceX(0).strength(hold(0.075 / lean)))
        .d3Force("y", forceY(0).strength(hold(0.075 * lean)))
        .d3Force("collide", forceCollide((n) => reach(n) + 9));

    function fit(ms = 700) {
        const nodes = graph.graphData().nodes.filter((n) => Number.isFinite(n.x));
        if (!nodes.length) return;
        const W = container.clientWidth;
        const H = container.clientHeight;
        const room = insets();
        const h = Math.max(80, H - room.top - room.bottom);
        const xs = nodes.flatMap((n) => [n.x - reach(n), n.x + reach(n)]);
        const ys = nodes.flatMap((n) => [n.y - reach(n), n.y + reach(n)]);
        const box = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
        const frame = (left) => {
            const w = Math.max(80, W - left - room.right);
            const k = Math.min(w / (box[2] - box[0]), h / (box[3] - box[1]), 2.4);
            return { k, x: (box[0] + box[2]) / 2 - (left + w / 2 - W / 2) / k, y: (box[1] + box[3]) / 2 - (room.top + h / 2 - H / 2) / k };
        };
        // Give way to the page title only as far as it takes to keep every node clear of it.
        const covered = ({ k, x, y }) =>
            room.title && nodes.some((n) => (n.x - reach(n) - x) * k + W / 2 < room.title[2] && (n.y - reach(n) - y) * k + H / 2 < room.title[3] + 12);
        let left = room.left;
        while (left < W * 0.4 && covered(frame(left))) left += 20;
        const { k, x, y } = frame(left);
        const duration = reducedMotion ? 0 : ms;
        graph.centerAt(x, y, duration);
        graph.zoom(k, duration);
    }

    let width = container.clientWidth;
    const resize = new ResizeObserver(() => {
        graph.width(container.clientWidth).height(container.clientHeight);
        // Opening the panel narrows the stage; a rotated phone or a new window size deserves a new fit.
        if (born && !selected && width !== container.clientWidth) fit(500);
        width = container.clientWidth;
    });
    resize.observe(container);

    let settled = false;
    graph.onEngineStop(() => {
        if (settled) return;
        settled = true;
        const first = !born;
        if (first) {
            const { nodes } = graph.graphData();
            span = Math.max(1, ...nodes.map(fromHub));
            // From here on the layout moves in view: a filter lets the nodes glide to their new places.
            graph.warmupTicks(0).cooldownTicks(140);
        }
        if (!selected) fit(first ? 0 : 700);
        if (first) {
            born = performance.now();
            wake();
            container.dataset.settled = "";
        }
    });

    return {
        setData(data) {
            settled = false;
            wake();
            graph.graphData(data);
        },
        highlight(id) {
            lit = id ? { id, ...neighbourhood(graph.graphData().links, id) } : null;
            graph
                .linkDirectionalParticles((l) => (!reducedMotion && lit?.links.has(l) ? 2 : 0))
                // Without motion, arrowheads say the same.
                .linkDirectionalArrowLength((l) => (reducedMotion && lit?.links.has(l) ? 5 : 0))
                .linkDirectionalArrowRelPos(0.6);
            wake();
        },
        focus(id, attempt = 0) {
            selected = id;
            const n = id && graph.graphData().nodes.find((x) => x.id === id);
            if (!n) return;
            if (!born || !Number.isFinite(n.x)) return void (attempt < 20 && setTimeout(() => selected === id && this.focus(id, attempt + 1), 150));
            // Close enough to read, far enough out to see what the node links to.
            const room = insets();
            const near = neighbourhood(graph.graphData().links, id).nodes;
            const others = graph.graphData().nodes.filter((x) => near.has(x.id));
            const w = (container.clientWidth - room.left - room.right) / 2;
            const h = (container.clientHeight - room.top - room.bottom) / 2;
            const across = Math.max(1, ...others.map((o) => Math.abs(o.x - n.x) + reach(o)));
            const down = Math.max(1, ...others.map((o) => Math.abs(o.y - n.y) + reach(o)));
            const k = Math.min(2.2, Math.max(1, Math.min(w / across, h / down)));
            graph.centerAt(n.x, n.y - (room.top - room.bottom) / 2 / k, reducedMotion ? 0 : 700);
            graph.zoom(k, reducedMotion ? 0 : 700);
        },
        fit() {
            selected = null;
            fit();
        },
        destroy() {
            resize.disconnect();
            graph._destructor();
            delete container.dataset.settled;
            container.replaceChildren();
        },
    };
}
