/**
 * The 2D view: a flat canvas graph in the Obsidian manner, glowing shapes,
 * labels that fade in as you zoom. Same interface as scene3d.js.
 */
import { forceX, forceY } from "d3-force-3d";
import ForceGraph from "force-graph";
import { mixHex } from "../design-system/tokens.mjs";
import { isIssue, neighbourhood } from "./graph-data.js";
import { collides, color, labelRank, radius, rgba, shortLabel, STATUS, TYPES } from "./theme.js";

const FONT = "ui-sans-serif, system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif";

function shapePath(ctx, shape, x, y, r) {
    ctx.beginPath();
    if (shape === "diamond") {
        const d = r * 1.3;
        ctx.moveTo(x, y - d);
        ctx.lineTo(x + d, y);
        ctx.lineTo(x, y + d);
        ctx.lineTo(x - d, y);
        ctx.closePath();
    } else if (shape === "square") {
        ctx.roundRect(x - r * 0.9, y - r * 0.9, r * 1.8, r * 1.8, r * 0.3);
    } else {
        ctx.arc(x, y, r, 0, 2 * Math.PI);
    }
}

export function createScene(container, { onHover, onSelect, onLinkHover, reducedMotion }) {
    let lit = null;
    const graph = new ForceGraph(container);
    const linkOn = (l) => !lit || lit.links.has(l);

    function draw(n, ctx, k) {
        const t = TYPES[n.type];
        const r = radius(n);
        const on = !lit || lit.nodes.has(n.id);
        ctx.save();
        ctx.globalAlpha = on ? 1 : 0.14;
        ctx.shadowColor = t.color;
        ctx.shadowBlur = on ? 16 : 0;
        ctx.fillStyle = t.color;
        ctx.strokeStyle = t.color;
        if (t.shape === "cross") {
            ctx.lineWidth = 1.4;
            shapePath(ctx, "circle", n.x, n.y, r);
            ctx.stroke();
            const d = r * 0.5;
            ctx.beginPath();
            ctx.moveTo(n.x - d, n.y - d);
            ctx.lineTo(n.x + d, n.y + d);
            ctx.moveTo(n.x + d, n.y - d);
            ctx.lineTo(n.x - d, n.y + d);
            ctx.stroke();
        } else {
            if (t.shape === "hub") {
                ctx.lineWidth = 0.8;
                ctx.globalAlpha *= 0.55;
                shapePath(ctx, "circle", n.x, n.y, r * 1.7);
                ctx.stroke();
                ctx.globalAlpha = on ? 1 : 0.14;
            }
            shapePath(ctx, t.shape, n.x, n.y, r);
            ctx.fill();
        }
        ctx.restore();
    }

    /**
     * Labels go on after the nodes, in rank order, and any label that would
     * overlap one already placed is skipped, so zooming in reveals more of them.
     * They fade in with zoom; the profile and whatever is highlighted always
     * carry one.
     */
    function drawLabels(ctx, k) {
        const placed = [];
        const nodes = graph.graphData().nodes.filter((n) => Number.isFinite(n.x));
        nodes.sort((a, b) => labelRank(a, lit) - labelRank(b, lit));
        ctx.save();
        ctx.textAlign = "center";
        ctx.textBaseline = "top";
        for (const n of nodes) {
            const on = !lit || lit.nodes.has(n.id);
            const always = n.type === "profile" || (lit && on);
            const fade = n.type === "external" ? (k - 2) / 0.8 : (k - 0.45) / 0.4;
            const alpha = always ? 1 : Math.max(0, Math.min(1, fade));
            if (alpha <= 0) continue;
            const px = n.type === "profile" ? 13 : 11;
            ctx.font = `${n.type === "profile" ? 600 : 500} ${px / k}px ${FONT}`;
            const text = shortLabel(n.label);
            const half = ctx.measureText(text).width / 2 + 3 / k;
            const y = n.y + radius(n) * (TYPES[n.type].shape === "hub" ? 1.8 : 1.4) + 2 / k;
            const box = [n.x - half, y, n.x + half, y + (px + 2) / k];
            if (collides(box, placed)) continue;
            placed.push(box);
            ctx.globalAlpha = alpha * (on ? 1 : 0.3);
            ctx.fillStyle = on ? color.ink.DEFAULT : color.ink.faint;
            ctx.fillText(text, n.x, y);
        }
        ctx.restore();
    }

    graph
        .onRenderFramePost(drawLabels)
        .backgroundColor(color.background)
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
        .linkColor((l) => {
            const on = linkOn(l);
            if (!isIssue(l)) return rgba(lit && on ? color.ink.muted : color.ink.faint, lit ? (on ? 0.9 : 0.06) : 0.4);
            return rgba(STATUS[l.status].color, on ? 0.95 : 0.12);
        })
        .linkWidth((l) => (isIssue(l) ? 1.6 : 0.8))
        .linkCurvature((l) => l.curvature)
        .linkDirectionalParticles((l) => (reducedMotion ? 0 : isIssue(l) ? 4 : 2))
        .linkDirectionalParticleSpeed((l) => (l.status === "broken" ? 0.009 : 0.005))
        .linkDirectionalParticleWidth((l) => (lit && linkOn(l) ? 3.4 : 2.4))
        .linkDirectionalParticleColor((l) => {
            const c = isIssue(l) ? STATUS[l.status].color : TYPES[l.source.type].color;
            return linkOn(l) ? c : mixHex(c, color.background, 0.85);
        })
        .autoPauseRedraw(false)
        .warmupTicks(80)
        .cooldownTicks(220)
        .onNodeHover((n) => {
            container.style.cursor = n ? "pointer" : "";
            onHover(n);
        })
        .onLinkHover((l) => onLinkHover(l))
        .onNodeClick((n) => onSelect(n.id))
        .onBackgroundClick(() => onSelect(null));

    graph.d3Force("charge").strength(-200);
    graph.d3Force("link").distance((l) => (l.kinds.includes("deploy") ? 28 : 70));
    graph.d3Force("x", forceX(0).strength(0.045)).d3Force("y", forceY(0).strength(0.045));

    const resize = new ResizeObserver(() => graph.width(container.clientWidth).height(container.clientHeight));
    resize.observe(container);

    // Fit once the warm-up ticks have placed the nodes, and again when the layout settles.
    let settled = false;
    let loaded = false;
    let selected = null;
    graph.onEngineStop(() => {
        if (settled) return;
        settled = true;
        if (!selected) graph.zoomToFit(reducedMotion ? 0 : 900, 110);
    });

    return {
        setData(data) {
            settled = false;
            graph.graphData(data);
            if (!loaded) setTimeout(() => !selected && graph.zoomToFit(0, 110), 60);
            loaded = true;
        },
        highlight(id) {
            lit = id ? neighbourhood(graph.graphData().links, id) : null;
        },
        focus(id, attempt = 0) {
            selected = id;
            const n = id && graph.graphData().nodes.find((x) => x.id === id);
            if (!n) return;
            if (!Number.isFinite(n.x)) return attempt < 20 && setTimeout(() => selected === id && this.focus(id, attempt + 1), 150);
            graph.centerAt(n.x, n.y, reducedMotion ? 0 : 800);
            graph.zoom(Math.max(graph.zoom(), 2.6), reducedMotion ? 0 : 800);
        },
        fit() {
            selected = null;
            graph.zoomToFit(reducedMotion ? 0 : 800, 110);
        },
        destroy() {
            resize.disconnect();
            graph._destructor();
            container.replaceChildren();
        },
    };
}
