/**
 * The 3D view: one glowing shape per node in a slow orbit through a starfield,
 * particles flowing along every link in its direction. The glow is an
 * additive halo sprite per node rather than a bloom pass: it costs nothing on
 * a phone and cannot haze the background. Labels are HTML (CSS2DRenderer), so
 * they stay crisp. Same interface as scene2d.js: setData, highlight, focus,
 * fit, destroy.
 */
import ForceGraph3D from "3d-force-graph";
import { forceX, forceY, forceZ } from "d3-force-3d";
import * as THREE from "three";
import { CSS2DObject, CSS2DRenderer } from "three/addons/renderers/CSS2DRenderer.js";
import { collides, color, labelRank, radius, rgba, shortLabel, STATUS, TYPES } from "./theme.js";
import { mixHex } from "../design-system/tokens.mjs";
import { isIssue, neighbourhood } from "./graph-data.js";

const IDLE_BEFORE_ROTATE = 20000;
/** 3D links run longer than 2D ones, so shapes are drawn larger to keep the same presence. */
const size = (n) => radius(n) * 1.5;

function geometry(shape, r) {
    switch (shape) {
        case "hub":
            return new THREE.IcosahedronGeometry(r, 1);
        case "diamond":
            return new THREE.OctahedronGeometry(r * 1.3);
        case "square":
            return new THREE.BoxGeometry(r * 1.5, r * 1.5, r * 1.5);
        case "cross":
            return new THREE.TetrahedronGeometry(r * 1.4);
        default:
            return new THREE.SphereGeometry(r, 24, 16);
    }
}

let haloTexture = null;
/** A soft white disc; each halo tints it with its node's colour. */
function halo() {
    if (haloTexture) return haloTexture;
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 128;
    const ctx = canvas.getContext("2d");
    const g = ctx.createRadialGradient(64, 64, 0, 64, 64, 64);
    g.addColorStop(0, "rgba(255,255,255,0.9)");
    g.addColorStop(0.18, "rgba(255,255,255,0.5)");
    g.addColorStop(0.45, "rgba(255,255,255,0.12)");
    g.addColorStop(1, "rgba(255,255,255,0)");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 128, 128);
    haloTexture = new THREE.CanvasTexture(canvas);
    haloTexture.colorSpace = THREE.SRGBColorSpace;
    return haloTexture;
}

function starfield() {
    const count = 1800;
    const positions = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
        const v = new THREE.Vector3().randomDirection().multiplyScalar(900 + Math.random() * 1600);
        positions.set([v.x, v.y, v.z], i * 3);
    }
    const geo = new THREE.BufferGeometry().setAttribute("position", new THREE.BufferAttribute(positions, 3));
    const mat = new THREE.PointsMaterial({ color: color.ink.faint, size: 1.3, sizeAttenuation: false, transparent: true, opacity: 0.45, depthWrite: false });
    return new THREE.Points(geo, mat);
}

export function createScene(container, { onHover, onSelect, onLinkHover, reducedMotion }) {
    let lit = null; // { nodes: Set<id>, links: Set<link> } while something is highlighted
    let selected = null;
    let lastInteraction = reducedMotion ? Infinity : -Infinity;

    const graph = new ForceGraph3D(container, { controlType: "orbit", extraRenderers: [new CSS2DRenderer()] });

    const linkOn = (l) => !lit || lit.links.has(l);
    const sourceType = (l) => (typeof l.source === "object" ? l.source.type : "repo");

    function makeNode(n) {
        const t = TYPES[n.type];
        const r = size(n);
        const group = new THREE.Group();
        const materials = [];
        const solid = n.type !== "missing";
        const mat = solid
            ? new THREE.MeshPhongMaterial({ color: t.color, emissive: t.color, emissiveIntensity: 0.38, shininess: 90, transparent: true, opacity: 0.95 })
            : new THREE.MeshBasicMaterial({ color: t.color, wireframe: true, transparent: true, opacity: 0.95 });
        mat.userData.base = mat.opacity;
        materials.push(mat);
        const mesh = new THREE.Mesh(geometry(t.shape, r), mat);
        group.add(mesh);

        const glowMat = new THREE.SpriteMaterial({ map: halo(), color: t.color, blending: THREE.AdditiveBlending, transparent: true, depthWrite: false, opacity: n.type === "external" ? 0.3 : 0.75 });
        glowMat.userData.base = glowMat.opacity;
        materials.push(glowMat);
        const glow = new THREE.Sprite(glowMat);
        glow.userData.scale = r * (n.type === "profile" ? 7 : 5.5);
        glow.scale.setScalar(glow.userData.scale);
        group.add(glow);

        let shell = null;
        if (n.type === "profile") {
            const shellMat = new THREE.LineBasicMaterial({ color: t.color, transparent: true, opacity: 0.35 });
            shellMat.userData.base = shellMat.opacity;
            materials.push(shellMat);
            shell = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.IcosahedronGeometry(r * 1.9, 1)), shellMat);
            group.add(shell);
        }

        const el = document.createElement("div");
        el.className = `label3d label-${n.type}`;
        el.textContent = shortLabel(n.label);
        const label = new CSS2DObject(el);
        label.position.set(0, -(r * (n.type === "profile" ? 1.9 : 1.3) + 2), 0);
        label.center.set(0.5, 0);
        group.add(label);

        n.__parts = { mesh, shell, glow, materials, el, label, spin: t.shape !== "circle" && t.shape !== "dot", pulse: n.type === "profile" || n.type === "missing" };
        return group;
    }

    function linkColor(l) {
        const on = linkOn(l);
        if (!isIssue(l)) return rgba(lit && on ? color.ink.muted : color.ink.faint, lit ? (on ? 0.9 : 0.05) : 0.34);
        return rgba(STATUS[l.status].color, on ? 0.95 : 0.1);
    }

    function particleColor(l) {
        const c = isIssue(l) ? STATUS[l.status].color : TYPES[sourceType(l)].color;
        return linkOn(l) ? c : mixHex(c, color.background, 0.85);
    }

    graph
        .backgroundColor(color.background)
        .showNavInfo(false)
        .nodeLabel(() => "")
        .linkLabel(() => "")
        .nodeThreeObject(makeNode)
        .nodeThreeObjectExtend(false)
        .linkOpacity(1)
        .linkColor(linkColor)
        .linkWidth((l) => (isIssue(l) ? 1.2 : 0.5))
        .linkCurvature((l) => l.curvature)
        .linkDirectionalParticles((l) => (reducedMotion ? 0 : isIssue(l) ? 4 : 2))
        .linkDirectionalParticleSpeed((l) => (l.status === "broken" ? 0.009 : 0.005))
        .linkDirectionalParticleWidth((l) => (lit && linkOn(l) ? 3.2 : 2.2))
        .linkDirectionalParticleColor(particleColor)
        .warmupTicks(80)
        .cooldownTicks(220)
        .onNodeHover((n) => {
            container.style.cursor = n ? "pointer" : "";
            onHover(n);
        })
        .onLinkHover((l) => onLinkHover(l))
        .onNodeClick((n) => onSelect(n.id))
        .onBackgroundClick(() => onSelect(null));

    graph.d3Force("charge").strength(-420);
    graph.d3Force("link").distance((l) => (l.kinds.includes("deploy") ? 40 : 110));
    // A little gravity keeps orphans and far-off hosts in frame.
    graph.d3Force("x", forceX(0).strength(0.015)).d3Force("y", forceY(0).strength(0.015)).d3Force("z", forceZ(0).strength(0.015));

    const stars = starfield();
    graph.scene().add(stars);

    const controls = graph.controls();
    controls.autoRotateSpeed = 0.45;
    controls.addEventListener("start", () => {
        lastInteraction = performance.now();
        controls.autoRotate = false;
    });

    /**
     * HTML labels sit on top of the canvas, so overlaps are settled here: every
     * few frames each label is projected to the screen in rank order, and one
     * that would cover a label already placed is hidden. Zooming in reveals more.
     */
    const projected = new THREE.Vector3();
    function declutter() {
        const camera = graph.camera();
        const w = container.clientWidth;
        const h = container.clientHeight;
        const placed = [];
        const nodes = graph.graphData().nodes.filter((n) => n.__parts);
        nodes.sort((a, b) => labelRank(a, lit) - labelRank(b, lit));
        for (const n of nodes) {
            const p = n.__parts;
            // External hosts stay unlabelled (CSS) unless highlighted, and take no room.
            if (n.type === "external" && !lit?.nodes.has(n.id)) continue;
            p.label.getWorldPosition(projected).project(camera);
            p.width ||= p.el.offsetWidth;
            p.height ||= p.el.offsetHeight;
            const x = ((projected.x + 1) / 2) * w;
            const y = ((1 - projected.y) / 2) * h;
            const box = [x - p.width / 2 - 4, y - 1, x + p.width / 2 + 4, y + p.height + 1];
            const hide = projected.z > 1 || collides(box, placed);
            p.el.classList.toggle("crowded", hide);
            if (!hide) placed.push(box);
        }
    }

    let raf = 0;
    let frame = 0;
    const animate = (time) => {
        if (frame++ % 4 === 0) declutter();
        const breath = 1 + 0.1 * Math.sin(time / 700);
        for (const n of graph.graphData().nodes) {
            const p = n.__parts;
            if (!p) continue;
            if (p.spin && !reducedMotion) p.mesh.rotation.y += 0.006;
            if (p.shell && !reducedMotion) p.shell.rotation.y -= 0.002;
            if (p.pulse && !reducedMotion) p.glow.scale.setScalar(p.glow.userData.scale * breath);
        }
        if (!reducedMotion) stars.rotation.y += 0.00008;
        controls.autoRotate = !selected && performance.now() - lastInteraction > IDLE_BEFORE_ROTATE;
        raf = requestAnimationFrame(animate);
    };
    raf = requestAnimationFrame(animate);

    const resize = new ResizeObserver(() => graph.width(container.clientWidth).height(container.clientHeight));
    resize.observe(container);

    function refreshLinks() {
        graph
            .linkColor(graph.linkColor())
            .linkDirectionalParticleColor(graph.linkDirectionalParticleColor())
            .linkDirectionalParticleWidth(graph.linkDirectionalParticleWidth());
    }

    // Fit once the warm-up ticks have placed the nodes, and again when the layout settles.
    let settled = false;
    let loaded = false;
    graph.onEngineStop(() => {
        if (settled) return;
        settled = true;
        if (!selected) graph.zoomToFit(reducedMotion ? 0 : 1200, 30);
    });

    return {
        setData(data) {
            // A filtered-out node leaves the scene, but its HTML label stays in the DOM unless removed.
            const kept = new Set(data.nodes);
            for (const n of graph.graphData().nodes) if (!kept.has(n)) n.__parts?.el.remove();
            settled = false;
            graph.graphData(data);
            if (!loaded) setTimeout(() => !selected && graph.zoomToFit(0, 30), 60);
            loaded = true;
        },
        highlight(id) {
            lit = id ? neighbourhood(graph.graphData().links, id) : null;
            for (const n of graph.graphData().nodes) {
                const p = n.__parts;
                if (!p) continue;
                const on = !lit || lit.nodes.has(n.id);
                for (const m of p.materials) m.opacity = on ? m.userData.base : 0.1;
                p.el.classList.toggle("dim", !on);
                p.el.classList.toggle("lit", Boolean(lit) && on);
            }
            refreshLinks();
        },
        focus(id, attempt = 0) {
            selected = id;
            const n = id && graph.graphData().nodes.find((x) => x.id === id);
            if (!n) return;
            // Straight after setData the layout may not have placed the node yet.
            if (!Number.isFinite(n.x)) return attempt < 20 && setTimeout(() => selected === id && this.focus(id, attempt + 1), 150);
            lastInteraction = performance.now();
            const distance = 130 + size(n) * 6;
            const length = Math.hypot(n.x, n.y, n.z);
            const position = length < 1 ? { x: 0, y: 0, z: distance } : { x: n.x * (1 + distance / length), y: n.y * (1 + distance / length), z: n.z * (1 + distance / length) };
            graph.cameraPosition(position, { x: n.x, y: n.y, z: n.z }, reducedMotion ? 0 : 1200);
        },
        fit() {
            selected = null;
            graph.zoomToFit(reducedMotion ? 0 : 900, 40);
        },
        destroy() {
            cancelAnimationFrame(raf);
            resize.disconnect();
            graph._destructor();
            container.replaceChildren();
        },
    };
}
