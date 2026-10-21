/** Graph helpers shared by both views and the panels. */

/** Force layouts swap a link's ids for the node objects; this reads either. */
export const idOf = (end) => (typeof end === "object" && end !== null ? end.id : end);
export const endpoints = (l) => [idOf(l.source), idOf(l.target)];
export const isIssue = (l) => l.status === "broken" || l.status === "redirect";

export function neighbourhood(links, id) {
    const nodes = new Set([id]);
    const hit = new Set();
    for (const l of links) {
        const [s, t] = endpoints(l);
        if (s !== id && t !== id) continue;
        hit.add(l);
        nodes.add(s);
        nodes.add(t);
    }
    return { nodes, links: hit };
}

/** Fresh, mutable copies for one renderer: the force layout writes positions onto them. */
export function prepare(raw) {
    const nodes = raw.nodes.map((n) => ({ ...n }));
    const pairs = new Set(raw.links.map((l) => `${l.source}\u0000${l.target}`));
    // Two links between the same pair bend to opposite sides instead of overlapping.
    const links = raw.links.map((l) => ({ ...l, curvature: pairs.has(`${l.target}\u0000${l.source}`) ? 0.25 : 0 }));
    const profile = nodes.find((n) => n.type === "profile");
    if (profile) Object.assign(profile, { fx: 0, fy: 0, fz: 0 });
    return { nodes, links };
}

/**
 * The part of the graph the filters let through. "Issues only" keeps the
 * broken and redirecting links, their two ends, the nodes with a note
 * (orphans, missing README, site down) and the profile as an anchor.
 */
export function subset({ nodes, links }, { types, issuesOnly }, flagged) {
    const byId = new Map(nodes.map((n) => [n.id, n]));
    const shown = (id) => types[byId.get(id)?.type];
    let keptLinks = links.filter((l) => endpoints(l).every(shown));
    if (!issuesOnly) return { nodes: nodes.filter((n) => types[n.type]), links: keptLinks };
    keptLinks = keptLinks.filter(isIssue);
    const keep = new Set(keptLinks.flatMap(endpoints));
    for (const n of nodes) if (n.type === "profile" || flagged.has(n.id)) keep.add(n.id);
    return { nodes: nodes.filter((n) => keep.has(n.id) && types[n.type]), links: keptLinks };
}
