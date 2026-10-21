/**
 * What every node type and link status looks like, in both views and in the
 * DOM legend. Colours come from the design-system submodule.
 *
 * Repo, site and channel take three slots of the validated `viz` palette; as a
 * set they pass the all-pairs colour-vision check against the background
 * (worst protan ΔE 8.1), and every type also has its own shape. The profile is
 * the one hub and wears the brand orange; external hosts recede into the ink
 * scale. Status colours are reserved for link health and always travel with an
 * icon and a label.
 */
import { color, cssVariables, rgba, viz } from "../design-system/tokens.mjs";

export { color, rgba };

export const STATUS = {
    ok: { label: "OK", icon: "✓", color: color.ink.faint },
    unverified: { label: "Unverified", icon: "?", color: color.ink.muted },
    redirect: { label: "Redirect", icon: "↪", color: color.warn },
    broken: { label: "Broken", icon: "✕", color: "#EF4444" },
};

export const TYPES = {
    profile: { label: "GitHub profile", plural: "Profile", color: color.primary.DEFAULT, shape: "hub", size: 9 },
    repo: { label: "Repo", plural: "Repos", color: viz.dataLayer, shape: "circle", size: 4.2 },
    site: { label: "Live site", plural: "Sites", color: viz.extras, shape: "diamond", size: 4.8 },
    social: { label: "Channel", plural: "Channels", color: viz.uplift, shape: "square", size: 4.4 },
    external: { label: "External", plural: "External", color: color.ink.faint, shape: "dot", size: 2.2 },
    missing: { label: "Missing", plural: "Missing", color: STATUS.broken.color, shape: "cross", size: 4 },
};

export const KINDS = {
    link: "links to",
    embed: "embeds an image from",
    deploy: "deploys to",
    homepage: "lists as its website",
    submodule: "includes as a submodule",
    channel: "is published on",
    manual: "links to",
};

/** Node radius: the type's base size, grown with the square root of its degree. */
export const radius = (n) => TYPES[n.type].size * (1 + 0.16 * Math.sqrt(n.inbound + n.outbound));

const LABEL_ORDER = { profile: 0, site: 1, missing: 1, social: 2, repo: 3, external: 4 };

/** Which label wins a collision: the highlighted ones, then the profile, sites, channels, and repos by degree. */
export const labelRank = (n, lit) => (lit && lit.nodes.has(n.id) ? 0 : 10) + LABEL_ORDER[n.type] - Math.min(n.inbound + n.outbound, 9) / 10;

/** Boxes are [left, top, right, bottom]. */
export const collides = (box, placed) => placed.some((b) => b[0] < box[2] && b[2] > box[0] && b[1] < box[3] && b[3] > box[1]);

/** Labels on the canvas stop at 34 characters; the tooltip and the panel show the whole name. */
export const shortLabel = (label) => (label.length > 34 ? `${label.slice(0, 32).trimEnd()}…` : label);

/** The legend glyph for a type, as an SVG string built only from constants. */
export function glyph(type, size = 14) {
    const c = TYPES[type].color;
    const h = size / 2;
    const shapes = {
        hub: `<circle cx="${h}" cy="${h}" r="${h * 0.55}" fill="${c}"/><circle cx="${h}" cy="${h}" r="${h * 0.88}" fill="none" stroke="${c}" stroke-width="1.2" opacity="0.7"/>`,
        circle: `<circle cx="${h}" cy="${h}" r="${h * 0.72}" fill="${c}"/>`,
        diamond: `<path d="M${h} ${h * 0.12} L${size - h * 0.12} ${h} L${h} ${size - h * 0.12} L${h * 0.12} ${h} Z" fill="${c}"/>`,
        square: `<rect x="${h * 0.32}" y="${h * 0.32}" width="${size - h * 0.64}" height="${size - h * 0.64}" rx="1.5" fill="${c}"/>`,
        dot: `<circle cx="${h}" cy="${h}" r="${h * 0.42}" fill="${c}"/>`,
        cross: `<path d="M${h * 0.4} ${h * 0.4} L${size - h * 0.4} ${size - h * 0.4} M${size - h * 0.4} ${h * 0.4} L${h * 0.4} ${size - h * 0.4}" stroke="${c}" stroke-width="2" stroke-linecap="round"/>`,
    };
    return `<svg width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" aria-hidden="true">${shapes[TYPES[type].shape]}</svg>`;
}

/** Writes the design system's custom properties onto :root. */
export function applyTokens() {
    for (const [name, value] of Object.entries(cssVariables()[":root"])) document.documentElement.style.setProperty(name, value);
}
