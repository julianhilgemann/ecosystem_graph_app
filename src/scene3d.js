/**
 * The 3D view: the 2D diagram with depth. The same outlined and solid shapes,
 * hairline links, and fog in the page colour, so what is further away recedes
 * into the page and its dot grid. An outline is a second, slightly larger hull
 * seen from the inside, which stays crisp from any angle and costs nothing on
 * a phone. Labels are HTML (CSS2DRenderer). Same interface as scene2d.js:
 * setData, highlight, focus, fit, destroy.
 */
import ForceGraph3D from "3d-force-graph";
import { forceCollide, forceX, forceY, forceZ } from "d3-force-3d";
import * as THREE from "three";
import { CSS2DObject, CSS2DRenderer } from "three/addons/renderers/CSS2DRenderer.js";
import { isIssue, neighbourhood } from "./graph-data.js";
import { collides, color, degree, easeOut, fill, isStructure, labelRank, leash, leastCovering, matters, radius, rgba, shortLabel, STATUS, TYPES } from "./theme.js";

const IDLE_BEFORE_ROTATE = 12000;
const REVEAL = 900;
/** The camera looks slightly down on the graph, which is flattened to suit a wide screen. */
const TILT = 0.3;
/** The steps of a full turn that the framing checks, as [sin, cos]. */
const TURN = Array.from({ length: 24 }, (_, i) => [Math.sin((i * Math.PI) / 12), Math.cos((i * Math.PI) / 12)]);
/** How visible a node stays while something else is highlighted. */
const DIM = 0.1;
/** 3D links run longer than 2D ones, so shapes are drawn larger to keep the same presence. */
const size = (n) => radius(n) * 1.35;
const reach = (n) => size(n) * (n.type === "profile" ? 1.8 : 1.3);

function geometry(shape, r) {
    switch (shape) {
        case "diamond":
            return new THREE.OctahedronGeometry(r * 1.35);
        case "square":
            return new THREE.BoxGeometry(r * 1.5, r * 1.5, r * 1.5);
        case "cross":
            return new THREE.TetrahedronGeometry(r * 1.4);
        default:
            return new THREE.SphereGeometry(r, 32, 20);
    }
}

export function createScene(container, { onHover, onSelect, onLinkHover, insets, reducedMotion }) {
    let lit = null; // { nodes: Set<id>, links: Set<link> } while something is highlighted
    let selected = null;
    let lastInteraction = reducedMotion ? Infinity : -Infinity;
    let born = 0; // when the first layout was painted, for the reveal
    let span = 1;

    const graph = new ForceGraph3D(container, { controlType: "orbit", extraRenderers: [new CSS2DRenderer()] });

    /* ── Nodes ── */

    function makeNode(n) {
        const t = TYPES[n.type];
        const r = size(n);
        const group = new THREE.Group();
        const paints = []; // every material, for dimming
        // Transparent from the start: these are sorted back to front, so a dimmed node lets what is behind it through.
        const paint = (Material, hex, props) => {
            const material = new Material({ color: hex, transparent: true, ...props });
            paints.push(material);
            return material;
        };

        // Flat colour for outlined shapes; the solid diamonds keep their facets.
        const faceted = t.shape === "diamond";
        const body = faceted ? paint(THREE.MeshLambertMaterial, fill(n.type), { flatShading: true }) : paint(THREE.MeshBasicMaterial, fill(n.type));
        const mesh = new THREE.Mesh(geometry(t.shape, r), body);
        group.add(mesh);
        if (!t.solid) {
            const hull = new THREE.Mesh(geometry(t.shape, r + 0.9), paint(THREE.MeshBasicMaterial, t.color, { side: THREE.BackSide }));
            mesh.add(hull);
        }

        let ring = null;
        if (t.shape === "hub") {
            ring = new THREE.Mesh(new THREE.TorusGeometry(r * 1.7, 0.45, 8, 128), paint(THREE.MeshBasicMaterial, t.color));
            group.add(ring);
        }

        // The renderer pins `el` to the node's centre; the text inside it shifts to a free side.
        const el = document.createElement("div");
        const text = document.createElement("span");
        text.className = `label3d label-${n.type} crowded`;
        text.textContent = shortLabel(n.label);
        el.append(text);
        group.add(new CSS2DObject(el));

        n.__parts = { group, mesh, ring, paints, el, text, side: 0, hiddenAt: 0, on: 1, spin: faceted || t.shape === "square" };
        return group;
    }

    /* ── Links ── */

    const linkOn = (l) => !lit || lit.links.has(l);

    function linkColor(l) {
        const on = linkOn(l);
        if (isIssue(l)) return rgba(STATUS[l.status].color, on ? 0.95 : 0.1);
        if (isStructure(l)) return rgba(color.info.DEFAULT, lit ? (on ? 0.95 : 0.06) : 0.6);
        return rgba(color.contrast, lit ? (on ? 0.6 : 0.03) : 0.2);
    }

    graph
        .backgroundColor("rgba(0,0,0,0)") // the page's dot grid shows through
        .showNavInfo(false)
        .nodeLabel(() => "")
        .linkLabel(() => "")
        .nodeThreeObject(makeNode)
        .nodeThreeObjectExtend(false)
        .linkOpacity(1)
        .linkColor(linkColor)
        .linkWidth((l) => (isIssue(l) ? 1 : 0)) // 0 draws a true hairline
        .linkCurvature((l) => l.curvature)
        // Particles show which way a link points, so they run only on the links in question.
        .linkDirectionalParticleSpeed(0.006)
        .linkDirectionalParticleWidth(2.4)
        .linkDirectionalParticleColor((l) => (isIssue(l) ? STATUS[l.status].color : TYPES[l.source.type].color))
        .warmupTicks(260)
        .cooldownTicks(0)
        .onNodeHover((n) => {
            container.style.cursor = n ? "pointer" : "";
            onHover(n);
        })
        .onLinkHover((l) => onLinkHover(l))
        .onNodeClick((n) => onSelect(n.id))
        .onBackgroundClick(() => onSelect(null));

    /* ── Layout ──
       Gravity is stronger from above and below, which flattens the cloud into
       a disc: it fills a wide screen and keeps doing so while it turns. */
    const wide = container.clientWidth > container.clientHeight;
    const hold = (base) => (n) => base * leash(n);
    graph.d3Force("charge").strength((n) => -260 - 18 * degree(n)).distanceMax(560);
    graph.d3Force("link").distance((l) => (l.kinds.includes("deploy") ? 44 : 88));
    graph
        .d3Force("x", forceX(0).strength(hold(0.05)))
        .d3Force("y", forceY(0).strength(hold(wide ? 0.16 : 0.05)))
        .d3Force("z", forceZ(0).strength(hold(0.05)))
        .d3Force("collide", forceCollide((n) => reach(n) + 6));

    const fog = new THREE.Fog(color.background, 1, 1e5);
    graph.scene().fog = fog;

    const controls = graph.controls();
    controls.autoRotateSpeed = 0.35;
    controls.addEventListener("start", () => {
        lastInteraction = performance.now();
        controls.autoRotate = false;
    });

    /* ── Camera ── */

    const flight = (ms) => (reducedMotion ? 0 : ms);

    /**
     * Frames every node clear of the page's controls, for this view and for a
     * full turn around the vertical axis. A node that swings towards the camera
     * moves outwards on the screen, so the framing projects them all, at every
     * step of the turn, and takes the closest camera that still holds them.
     */
    function fit(ms = 900) {
        const nodes = graph.graphData().nodes.filter((n) => Number.isFinite(n.x));
        if (!nodes.length) return;
        const centre = new THREE.Box3().setFromPoints(nodes.map((n) => new THREE.Vector3(n.x, n.y, n.z))).getCenter(new THREE.Vector3());
        const points = nodes.flatMap((n) => {
            const x = n.x - centre.x;
            const z = n.z - centre.z;
            return TURN.map(([sin, cos]) => ({ side: Math.abs(x * cos - z * sin), near: x * sin + z * cos, y: n.y - centre.y, r: reach(n) }));
        });

        // The free space, measured from the middle of the stage in half stage heights.
        const inset = insets();
        const w = container.clientWidth;
        const h = container.clientHeight;
        const ceiling = Math.max(0.2, 1 - (2 * inset.top) / h);
        const floor = Math.max(0.2, 1 - (2 * inset.bottom) / h);
        const wall = Math.max(0.2 * w, w - inset.left - inset.right) / h;
        const slope = Math.tan(THREE.MathUtils.degToRad(graph.camera().fov / 2));
        const [sin, cos] = [Math.sin(TILT), Math.cos(TILT)];

        /** What is left free above, below and beside the nodes, with the camera this far away and its target raised by `rise`. */
        const spare = (distance, rise) => {
            let [above, below, beside] = [Infinity, Infinity, Infinity];
            for (const p of points) {
                const y = p.y - rise;
                const scale = 1 / (slope * (distance - p.near * cos - y * sin));
                const up = y * cos - p.near * sin;
                above = Math.min(above, ceiling - (up + p.r) * scale);
                below = Math.min(below, floor + (up - p.r) * scale);
                beside = Math.min(beside, wall - (p.side + p.r) * scale);
            }
            return { above, below, beside };
        };
        const bisect = (low, high, steps, tooLow) => {
            for (let i = 0; i < steps; i++) {
                const middle = (low + high) / 2;
                if (tooLow(middle)) low = middle;
                else high = middle;
            }
            return high;
        };
        const around = Math.max(20, ...points.map((p) => Math.hypot(p.side, p.near, p.y) + p.r));
        /** The rise that leaves as much room above the nodes as below them. */
        const level = (distance) =>
            bisect(-around, around, 12, (rise) => {
                const { above, below } = spare(distance, rise);
                return above < below;
            });
        const distance = bisect(around * 1.05, around * 16, 14, (d) => Object.values(spare(d, level(d))).some((room) => room < 0));

        const target = { x: centre.x, y: centre.y + level(distance), z: centre.z };
        const from = graph.camera().position.clone().sub(controls.target).setY(0);
        if (from.length() < 1) from.set(0, 0, 1);
        from.setLength(distance * cos).setY(distance * sin);
        graph.cameraPosition({ x: target.x + from.x, y: target.y + from.y, z: target.z + from.z }, target, flight(ms));
    }

    /* ── Labels ──
       HTML labels sit on top of the canvas, so overlaps are settled here: every
       few frames each label is projected to the screen in rank order, and one
       that would cover a node, another label or the page's controls fades out.
       Once out it may come back on another side of its node (below, above,
       right, left), so a label never jumps while it is being read. Zooming in
       reveals more. Labels fade with distance, like the shapes in the fog. */
    const FADED = 320;
    const projected = new THREE.Vector3();
    function declutter() {
        const camera = graph.camera();
        const w = container.clientWidth;
        const h = container.clientHeight;
        const now = performance.now();
        const cover = insets();
        const inside = (b) => b[0] >= 6 && b[1] >= cover.top - 20 && b[2] <= w - 6 && b[3] <= h - cover.bottom + 32;
        const nodes = graph.graphData().nodes.filter((n) => n.__parts);
        const scale = h / 2 / Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
        const seen = nodes.map((n) => {
            projected.set(n.x, n.y, n.z);
            const depth = projected.distanceTo(camera.position);
            projected.project(camera);
            const x = ((projected.x + 1) / 2) * w;
            const y = ((1 - projected.y) / 2) * h;
            const r = (reach(n) * scale) / depth;
            return { n, depth, x, y, r, behind: projected.z > 1, disc: [x - r, y - r, x + r, y + r] };
        });
        const placed = seen.filter((s) => !s.behind).map((s) => s.disc);
        const discs = placed.length;
        const firmDiscs = seen.filter((s) => !s.behind && matters(s.n, lit)).map((s) => s.disc);
        if (cover.title) placed.push(cover.title);
        seen.sort((a, b) => labelRank(a.n, lit) - labelRank(b.n, lit));
        for (const s of seen) {
            const p = s.n.__parts;
            const isLit = lit?.nodes.has(s.n.id);
            if (lit ? !isLit : s.n.type === "external") {
                p.text.classList.add("crowded");
                p.hiddenAt ||= now;
                continue;
            }
            p.width ||= p.text.offsetWidth;
            p.height ||= p.text.offsetHeight;
            const others = placed.filter((b) => b !== s.disc);
            // A node that matters would rather cover one that does not than go unnamed.
            const firm = matters(s.n, lit) ? [...placed.slice(discs), ...firmDiscs.filter((b) => b !== s.disc)] : null;
            const at = (side) => {
                const dx = [0, 0, 1, -1][side] * (s.r + 7 + p.width / 2);
                const dy = [1, -1, 0, 0][side] * (s.r + 4 + p.height / 2);
                const x = s.x + dx;
                const y = s.y + dy;
                return { dx, dy, box: [x - p.width / 2 - 4, y - p.height / 2, x + p.width / 2 + 4, y + p.height / 2] };
            };
            const free = (side, obstacles = others) => {
                const { box } = at(side);
                return !s.behind && inside(box) && !collides(box, obstacles);
            };
            let hide = !free(p.side) && !(firm && free(p.side, firm));
            if (hide && now - p.hiddenAt > FADED && p.text.classList.contains("crowded")) {
                const sides = [0, 1, 2, 3];
                const nodesOnly = placed.slice(0, discs).filter((b) => b !== s.disc);
                const side = sides.find((i) => free(i)) ?? (firm ? leastCovering(sides.map((i) => at(i).box), nodesOnly, (box) => !s.behind && inside(box) && !collides(box, firm)) : undefined);
                if (side !== undefined) {
                    p.side = side;
                    hide = false;
                }
            }
            if (!hide) p.hiddenAt = 0;
            else p.hiddenAt ||= now;
            const { dx, dy, box } = at(p.side);
            p.text.style.translate = `${dx.toFixed(1)}px ${dy.toFixed(1)}px`;
            p.text.classList.toggle("crowded", hide);
            p.text.style.setProperty("--depth", isLit ? 1 : THREE.MathUtils.clamp(1.25 - (s.depth - fog.near) / (fog.far - fog.near), 0.35, 1).toFixed(2));
            if (!hide) placed.push(box);
        }
    }

    /* ── Every frame ── */

    let raf = 0;
    let frame = 0;
    let last = 0;
    const animate = (now) => {
        raf = requestAnimationFrame(animate);
        const blend = reducedMotion ? 1 : 1 - Math.exp(-Math.min(64, now - last) / 80);
        last = now;
        const away = graph.camera().position.distanceTo(controls.target);
        fog.near = away;
        fog.far = away * 1.9 + span * 0.5;
        for (const n of graph.graphData().nodes) {
            const p = n.__parts;
            if (!p) continue;
            const target = !lit || lit.nodes.has(n.id) ? 1 : DIM;
            if (p.on !== target) {
                p.on = Math.abs(target - p.on) < 0.01 ? target : p.on + (target - p.on) * blend;
                for (const material of p.paints) material.opacity = p.on;
            }
            if (born) p.group.scale.setScalar(reducedMotion ? 1 : Math.max(0.001, easeOut((performance.now() - born - (Math.hypot(n.x, n.y, n.z) / span) * REVEAL * 0.7) / REVEAL)));
            if (p.ring) p.ring.quaternion.copy(graph.camera().quaternion); // always a full circle, as in 2D
            if (p.spin && !reducedMotion) p.mesh.rotation.y += 0.004;
        }
        if (frame++ % 2 === 0) declutter();
        controls.autoRotate = !selected && !lit && now - lastInteraction > IDLE_BEFORE_ROTATE;
    };
    raf = requestAnimationFrame(animate);

    let width = container.clientWidth;
    const resize = new ResizeObserver(() => {
        graph.width(container.clientWidth).height(container.clientHeight);
        if (born && !selected && width !== container.clientWidth) fit(500);
        width = container.clientWidth;
    });
    resize.observe(container);

    let settled = false;
    graph.onEngineStop(() => {
        const placed = graph.graphData().nodes.filter((n) => Number.isFinite(n.x));
        if (settled || !placed.length) return;
        settled = true;
        const first = !born;
        if (first) {
            span = Math.max(1, ...placed.map((n) => Math.hypot(n.x, n.y, n.z)));
            // From here on the layout moves in view: a filter lets the nodes glide to their new places.
            graph.warmupTicks(0).cooldownTicks(140);
        }
        if (!selected) fit(first ? 0 : 900);
        if (first) {
            born = performance.now();
            container.dataset.settled = "";
        }
    });

    return {
        setData(data) {
            // A filtered-out node leaves the scene, but its HTML label stays in the DOM unless removed.
            const kept = new Set(data.nodes);
            for (const n of graph.graphData().nodes) if (!kept.has(n)) n.__parts?.el.remove();
            settled = false;
            graph.graphData(data);
        },
        highlight(id) {
            lit = id ? neighbourhood(graph.graphData().links, id) : null;
            for (const n of graph.graphData().nodes) n.__parts?.text.classList.toggle("lit", Boolean(lit?.nodes.has(n.id)));
            graph
                .linkColor(linkColor)
                .linkDirectionalParticles((l) => (!reducedMotion && lit?.links.has(l) ? 2 : 0))
                // Without motion, arrowheads say the same.
                .linkDirectionalArrowLength((l) => (reducedMotion && lit?.links.has(l) ? 6 : 0))
                .linkDirectionalArrowRelPos(0.6);
        },
        focus(id, attempt = 0) {
            selected = id;
            const n = id && graph.graphData().nodes.find((x) => x.id === id);
            if (!n) return;
            // Straight after setData the layout may not have placed the node yet.
            if (!born || !Number.isFinite(n.x)) return void (attempt < 20 && setTimeout(() => selected === id && this.focus(id, attempt + 1), 150));
            lastInteraction = performance.now();
            // Far enough back to see what the node links to.
            const { nodes } = neighbourhood(graph.graphData().links, id);
            const reaches = graph.graphData().nodes.filter((x) => nodes.has(x.id)).map((x) => Math.hypot(x.x - n.x, x.y - n.y, x.z - n.z));
            const distance = Math.min(620, 170 + Math.max(...reaches) * 1.5);
            const from = graph.camera().position.clone().sub(new THREE.Vector3(n.x, n.y, n.z)).setLength(distance);
            graph.cameraPosition({ x: n.x + from.x, y: n.y + from.y, z: n.z + from.z }, { x: n.x, y: n.y, z: n.z }, flight(1000));
        },
        fit() {
            selected = null;
            fit();
        },
        destroy() {
            cancelAnimationFrame(raf);
            resize.disconnect();
            graph._destructor();
            delete container.dataset.settled;
            container.replaceChildren();
        },
    };
}
