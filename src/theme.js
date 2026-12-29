/**
 * What every node type, link and link status looks like, in both views and in
 * the DOM legend. Every colour comes from the design-system submodule.
 *
 * The design system has two accents. Blue is system and structure: the repos,
 * and the links by which one is built from or deployed by another. Orange is
 * what matters: the profile everything hangs off, and the sites that are live.
 * Everything else is ink. Solid shapes are live, outlined ones are not, so a
 * type never rests on colour alone. Blue against orange holds under every
 * colour-vision deficiency (worst case ΔE 25, target 8).
 *
 * Status colours are reserved for link health and always travel with a dashed
 * line or an icon and a label.
 */
import { color, font, mixHex, rgba, viz } from "../design-system/tokens.mjs";

export { color, mixHex, rgba };
export const FONT = font.sans.join(", ");

export const STATUS = {
    ok: { label: "Works", icon: "check", color: color.ink.faint },
    unverified: { label: "Unverified", icon: "question", tone: "neutral", color: color.ink.muted },
    redirect: { label: "Redirect", icon: "redirect", tone: "warn", color: color.warn },
    broken: { label: "Broken", icon: "cross", tone: "broken", color: viz.foundation },
};

export const TYPES = {
    profile: { label: "GitHub profile", plural: "Profile", color: color.primary.DEFAULT, solid: true, shape: "hub", size: 8 },
    repo: { label: "Repo", plural: "Repos", color: color.info.DEFAULT, solid: false, shape: "circle", size: 4 },
    site: { label: "Live site", plural: "Sites", color: color.primary.DEFAULT, solid: true, shape: "diamond", size: 4.2 },
    social: { label: "Channel", plural: "Channels", color: color.ink.muted, solid: false, shape: "square", size: 3.8 },
    external: { label: "External site", plural: "External", color: color.ink.faint, solid: true, shape: "dot", size: 1.8 },
    missing: { label: "Missing", plural: "Missing", color: STATUS.broken.color, solid: false, shape: "cross", size: 4 },
};

/** An outlined shape is filled with a breath of its own colour, opaque so no link shows through. */
export const fill = (type) => (TYPES[type].solid ? TYPES[type].color : mixHex(color.background, TYPES[type].color, 0.16));

export const KINDS = {
    link: "links to",
    embed: "embeds an image from",
    deploy: "deploys to",
    homepage: "lists as its website",
    submodule: "includes as a submodule",
    channel: "is published on",
    manual: "links to",
};

/** Links that say how something is built, rather than that it is mentioned. */
const STRUCTURE = new Set(["deploy", "submodule", "homepage"]);
export const isStructure = (l) => l.kinds.some((k) => STRUCTURE.has(k));

/** Node radius: the type's base size, grown with the square root of its degree. */
export const degree = (n) => n.inbound + n.outbound;
export const radius = (n) => TYPES[n.type].size * (1 + 0.17 * Math.sqrt(degree(n)));

/** The nodes that insist on a label, and that no label may cover: the highlighted ones, else the profile and the sites. */
export const matters = (n, lit) => (lit ? lit.nodes.has(n.id) : n.type === "profile" || n.type === "site");

const LABEL_ORDER = { profile: 0, site: 1, missing: 1, social: 3, repo: 2, external: 4 };

/**
 * How much harder gravity holds a node than usual. One without a link would
 * drift off and shrink everything else to fit; one at the end of a chain
 * trails out for the same reason.
 */
export const leash = (n) => (degree(n) === 0 ? 3.2 : degree(n) <= 2 ? 1.7 : 1);

/** Which label wins a collision: the highlighted ones, then the profile, sites, repos and channels by degree. */
export const labelRank = (n, lit) => (lit && lit.nodes.has(n.id) ? 0 : 10) + LABEL_ORDER[n.type] - Math.min(degree(n), 9) / 10;

/** Boxes are [left, top, right, bottom]. */
export const collides = (box, placed) => placed.some((b) => b[0] < box[2] && b[2] > box[0] && b[1] < box[3] && b[3] > box[1]);

/** The side of a node whose label box covers the least, among those `allowed` lets through; undefined with none. */
export function leastCovering(boxes, discs, allowed) {
    const covers = (box) => discs.filter((d) => collides(box, [d])).length;
    return boxes
        .map((box, side) => ({ box, side }))
        .filter(({ box }) => allowed(box))
        .sort((a, b) => covers(a.box) - covers(b.box) || a.side - b.side)[0]?.side;
}

/** Labels on the canvas stop at 30 characters; the tooltip and the panel show the whole name. */
export const shortLabel = (label) => (label.length > 30 ? `${label.slice(0, 28).trimEnd()}…` : label);

/** The legend glyph for a type, as an SVG string built only from constants. */
export function glyph(type, size = 14) {
    const t = TYPES[type];
    const h = size / 2;
    const paint = `fill="${fill(type)}" stroke="${t.color}" stroke-width="1.5" stroke-linejoin="round"`;
    const shapes = {
        hub: `<circle cx="${h}" cy="${h}" r="${h * 0.5}" fill="${t.color}"/><circle cx="${h}" cy="${h}" r="${h * 0.86}" fill="none" stroke="${t.color}" stroke-width="1" opacity="0.6"/>`,
        circle: `<circle cx="${h}" cy="${h}" r="${h * 0.66}" ${paint}/>`,
        diamond: `<path d="M${h} ${h * 0.16}L${size - h * 0.16} ${h}L${h} ${size - h * 0.16}L${h * 0.16} ${h}Z" fill="${t.color}"/>`,
        square: `<rect x="${h * 0.4}" y="${h * 0.4}" width="${size - h * 0.8}" height="${size - h * 0.8}" rx="1.5" ${paint}/>`,
        dot: `<circle cx="${h}" cy="${h}" r="${h * 0.36}" fill="${t.color}"/>`,
        cross: `<path d="M${h * 0.5} ${h * 0.5}L${size - h * 0.5} ${size - h * 0.5}M${size - h * 0.5} ${h * 0.5}L${h * 0.5} ${size - h * 0.5}" stroke="${t.color}" stroke-width="1.8" stroke-linecap="round"/>`,
    };
    return `<svg width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" aria-hidden="true">${shapes[t.shape]}</svg>`;
}

const ICONS = {
    check: "M4.5 10.5l3.5 3.5 7.5-8",
    cross: "M5.5 5.5l9 9M14.5 5.5l-9 9",
    question: "M7.4 7.6a2.7 2.7 0 1 1 3.9 2.4c-.8.4-1.3 1-1.3 1.9M10 14.8v.1",
    redirect: "M5 5v4a3 3 0 0 0 3 3h7.5M12 8.5l3.5 3.5-3.5 3.5",
    out: "M7 13l6.5-6.5M8 6.5h5.5V12",
};

/** A line icon, drawn in the text's own colour. */
export const lineIcon = (name, size = 16) =>
    `<svg width="${size}" height="${size}" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${ICONS[name]}"/></svg>`;

/** Fast out, soft landing: the design system's `ease.out`, near enough, for canvas motion. */
export const easeOut = (t) => 1 - (1 - Math.min(1, Math.max(0, t))) ** 4;
