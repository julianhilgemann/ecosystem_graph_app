#!/usr/bin/env node
/**
 * Crawls everything the owner publishes and writes public/graph.json: the
 * nodes (GitHub profile, repos, live sites, socials, external hosts), the
 * links between them, and the health of every link.
 *
 * Sources: every README.md in every repo (any depth) and its .gitmodules,
 * each repo's Pages site and About website, and the websites in
 * graph.config.json, crawled page by page. GitHub links are checked against
 * the API and the target repo's file tree (renamed repos, missing paths);
 * everything else with a GET.
 *
 *   npm run crawl                 public repos only: what CI deploys
 *   npm run crawl -- --private    private repos too, for a local look (public/graph.json is gitignored)
 *
 * Token: GITHUB_TOKEN or GH_TOKEN, else `gh auth token`.
 */
import { execSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { posix } from "node:path";
import { htmlPage, markdownLinks } from "./extract.mjs";

const root = new URL("../", import.meta.url);
const config = JSON.parse(await readFile(new URL("graph.config.json", root), "utf8"));
const OWNER = config.owner;
const owner = OWNER.toLowerCase();
const pagesHost = `${owner}.github.io`;
const PRIVATE = process.argv.includes("--private");
const UA = `Mozilla/5.0 (compatible; ecosystem-graph/1.0; +https://github.com/${OWNER}/ecosystem_graph_app)`;
const TOKEN = process.env.GITHUB_TOKEN || process.env.GH_TOKEN || cliToken();
const RANK = { ok: 0, unverified: 1, redirect: 2, broken: 3 };
const ASSET = /\.(png|jpe?g|gif|svg|webp|avif|ico|pdf|vcf|zip|xml|json|txt|css|js|mjs|mp4|webm|mp3|wav)$/i;
/** Dev-server addresses in setup instructions: nobody else can open them. */
const LOCAL_HOST = /^(localhost|127\.\d+\.\d+\.\d+|0\.0\.0\.0|\[::1\]|[^.]+\.local)$/;

function cliToken() {
    try {
        return execSync("gh auth token", { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    } catch {
        return "";
    }
}

const safeDecode = (s) => {
    try {
        return decodeURIComponent(s);
    } catch {
        return s;
    }
};

/* ── Fetching ──────────────────────────────────────────────────────────── */

async function request(url, headers = {}) {
    for (let attempt = 0; ; attempt++) {
        try {
            return await fetch(url, { headers: { "User-Agent": UA, ...headers }, redirect: "follow", signal: AbortSignal.timeout(15000) });
        } catch (err) {
            if (attempt >= 1) throw err;
        }
    }
}

async function gh(path, accept = "application/vnd.github+json") {
    const res = await request(`https://api.github.com${path}`, {
        Accept: accept,
        "X-GitHub-Api-Version": "2022-11-28",
        ...(TOKEN && { Authorization: `Bearer ${TOKEN}` }),
    });
    if ((res.status === 403 || res.status === 429) && res.headers.get("x-ratelimit-remaining") === "0") {
        throw new Error(`GitHub API rate limit reached at ${path}; set GITHUB_TOKEN`);
    }
    const body = accept.includes("raw") ? await res.text() : await res.json().catch(() => null);
    return { status: res.status, body, link: res.headers.get("link") };
}

async function ghAll(path) {
    const items = [];
    for (let page = 1; ; page++) {
        const { status, body, link } = await gh(`${path}${path.includes("?") ? "&" : "?"}per_page=100&page=${page}`);
        if (status !== 200) throw new Error(`GitHub API answered ${status} for ${path}`);
        items.push(...body);
        if (!link?.includes('rel="next"')) return items;
    }
}

/** Runs `fn` over `items`, at most `limit` at a time. */
async function pool(items, limit, fn) {
    const queue = [...items];
    await Promise.all(
        Array.from({ length: Math.min(limit, queue.length) }, async () => {
            while (queue.length) await fn(queue.shift());
        }),
    );
}

const memo = (fn) => {
    const cache = new Map();
    return (key) => {
        if (!cache.has(key)) cache.set(key, fn(key));
        return cache.get(key);
    };
};

/** One GET per URL. `html` is kept for pages that turn out to be HTML, so crawling and checking share a request. */
const get = memo(async (url) => {
    try {
        const res = await request(url, { Accept: "text/html,application/xhtml+xml,*/*;q=0.8" });
        const isHtml = (res.headers.get("content-type") || "").includes("html");
        const html = isHtml ? await res.text() : (await res.body?.cancel(), "");
        const code = res.status;
        const status = code < 300 ? "ok" : code === 404 || code === 410 || code >= 500 ? "broken" : "unverified";
        return { status, code, detail: status === "ok" ? undefined : `HTTP ${code}`, finalUrl: res.url, html };
    } catch (err) {
        return { status: "broken", code: 0, detail: networkError(err) };
    }
});

function networkError(err) {
    const code = err.cause?.code ?? "";
    if (err.name === "TimeoutError" || code === "UND_ERR_CONNECT_TIMEOUT") return "timed out";
    if (code === "ENOTFOUND") return "domain does not resolve";
    if (code === "ECONNREFUSED") return "connection refused";
    if (code === "ECONNRESET") return "connection reset";
    if (code.startsWith("ERR_SSL") || code.includes("CERT")) return `TLS handshake failed (${code})`;
    return code || err.message;
}

const getJson = memo(async (url) => {
    try {
        const res = await request(url, { Accept: "application/json" });
        return { code: res.status, body: res.ok ? await res.json() : null };
    } catch {
        return { code: 0, body: null };
    }
});

async function health(url) {
    const host = new URL(url).hostname.replace(/^www\./, "");
    if (config.uncheckedHosts.some((h) => host === h || host.endsWith(`.${h}`))) return { status: "ok", detail: "not checked: the site blocks crawlers" };
    const { status, detail } = await get(url.split("#")[0]);
    return { status, detail };
}

/* ── Graph store ───────────────────────────────────────────────────────── */

const nodes = new Map();
const refs = [];

/** Creates the node once; later calls with the same id return it untouched. */
function node(id, props) {
    if (!nodes.has(id)) nodes.set(id, { id, ...props, meta: { ...props.meta } });
    return id;
}

const external = (key) => node(`ext:${key}`, { type: "external", label: key, url: `https://${key}` });

/* ── Repos ─────────────────────────────────────────────────────────────── */

const user = (await gh(`/users/${OWNER}`)).body ?? {};
const listed = PRIVATE ? await ghAll("/user/repos?affiliation=owner&visibility=all") : await ghAll(`/users/${OWNER}/repos?type=owner`);
const repos = listed.filter((r) => !r.fork && r.owner.login.toLowerCase() === owner && (PRIVATE || !r.private));
const repoByName = new Map(repos.map((r) => [r.name.toLowerCase(), r]));

const PROFILE = node("profile", {
    type: "profile",
    label: config.profile.label,
    url: config.profile.url,
    description: [user.name, user.bio].filter(Boolean).join(" · "),
    meta: { publicRepos: user.public_repos },
});
const repoId = (r) => (r.name.toLowerCase() === owner ? PROFILE : `repo:${r.name}`);

for (const r of repos) {
    if (repoId(r) === PROFILE) {
        Object.assign(nodes.get(PROFILE).meta, { repoUrl: r.html_url, branch: r.default_branch });
        continue;
    }
    node(repoId(r), {
        type: "repo",
        label: r.name,
        url: r.html_url,
        description: r.description || "",
        meta: {
            repoUrl: r.html_url,
            branch: r.default_branch,
            language: r.language,
            stars: r.stargazers_count,
            pushed: r.pushed_at,
            created: r.created_at,
            topics: r.topics?.length ? r.topics : undefined,
            archived: r.archived || undefined,
            private: r.private || undefined,
        },
    });
}

const trees = new Map();
await pool(repos, 6, async (r) => {
    const tree = { files: new Set(), dirs: new Set(), truncated: false };
    const { status, body } = await gh(`/repos/${OWNER}/${r.name}/git/trees/${encodeURIComponent(r.default_branch)}?recursive=1`);
    if (status === 200) {
        for (const e of body.tree) (e.type === "tree" ? tree.dirs : tree.files).add(e.path);
        tree.truncated = body.truncated;
    }
    trees.set(r.name, tree);
});

/** true / false, or null when the tree is unknown (empty repo, truncated listing). */
function hasPath(repo, path) {
    const tree = trees.get(repo.name);
    if (!tree || tree.truncated || (!tree.files.size && !tree.dirs.size)) return null;
    const p = path.replace(/^\/+|\/+$/g, "");
    return p === "" || tree.files.has(p) || tree.dirs.has(p);
}

/** The repo a name points at, `{ repo, renamed }`, or null when no repo in scope answers to it. */
const findRepo = memo(async (lower) => {
    if (repoByName.has(lower)) return { repo: repoByName.get(lower), renamed: false };
    // A renamed repo still answers at its old name through a redirect, until a new repo takes that name.
    const { status, body } = await gh(`/repos/${OWNER}/${encodeURIComponent(lower)}`);
    const canonical = status === 200 && body.owner.login.toLowerCase() === owner && repoByName.get(body.name.toLowerCase());
    return canonical ? { repo: canonical, renamed: true } : null;
});

/* ── Sites ─────────────────────────────────────────────────────────────── */

const sites = [];
const siteByHost = new Map();
const siteId = (url) => {
    const u = new URL(url);
    return `site:${u.hostname.replace(/^www\./, "")}${u.pathname}`.replace(/\/$/, "");
};

function addSite(s) {
    const site = { maxPages: 20, seeds: [new URL(s.url).pathname], ...s, id: siteId(s.url) };
    sites.push(site);
    node(site.id, { type: "site", label: s.label, url: s.url, meta: { repo: s.repo } });
    return site;
}

for (const s of config.sites) {
    const site = addSite(s);
    for (const h of s.hosts) siteByHost.set(h.replace(/^www\./, ""), site);
}

/** The live site a Pages-enabled repo deploys to: a configured custom domain, else <owner>.github.io/<repo>/. */
const pagesSite = memo((r) => {
    const custom = sites.find((s) => s.repo?.toLowerCase() === r.name.toLowerCase());
    if (custom) return custom;
    const url = `https://${pagesHost}/${r.name}/`;
    return sites.find((s) => s.id === siteId(url)) ?? addSite({ label: r.name, url, repo: r.name, maxPages: config.pagesMaxPages, live: true });
});
for (const r of repos) if (r.has_pages) pagesSite(r);

/* ── Resolving a URL to a node ─────────────────────────────────────────── */

/** Swaps the repo segment at `index` of the path for its canonical name. */
function canonicalUrl(u, index, name) {
    const parts = u.pathname.split("/");
    parts[index + 1] = name;
    return `${u.origin}${parts.join("/")}${u.search}${u.hash}`;
}

async function repoTarget(name, ref, path, u, index) {
    const found = await findRepo(name.replace(/\.git$/, "").toLowerCase());
    if (!found) {
        const id = node(`missing:${owner}/${name.toLowerCase()}`, { type: "missing", label: name, url: u.href, description: "Linked, but no public repo by this name exists." });
        return { target: id, status: "broken", detail: `no public repo named ${name}` };
    }
    const { repo, renamed } = found;
    const fix = renamed ? canonicalUrl(u, index, repo.name) : undefined;
    let result = renamed ? { status: "redirect", detail: `renamed to ${repo.name}; works only through GitHub's redirect`, fix } : { status: "ok" };
    if (ref && path && (ref === repo.default_branch || ref === "HEAD") && hasPath(repo, path) === false) {
        result = { status: "broken", detail: `${path} does not exist on ${ref}`, fix };
    }
    return { target: repoId(repo), ...result };
}

const thirdPartyGithub = memo(async (path) => {
    const { status, body } = await gh(path);
    if (status === 200) return { status: "ok", canonical: body.full_name };
    return status === 404 ? { status: "broken", detail: "not found on GitHub" } : { status: "unverified", detail: `GitHub API ${status}` };
});

/** github.com paths that are GitHub's own pages, not a user: instructions like "open /settings/tokens" are not links to anything. */
const GITHUB_ACCOUNT_ROUTES = new Set(["settings", "login", "logout", "signup", "join", "new", "notifications", "codespaces", "dashboard"]);
const GITHUB_ROUTES = new Set(["users", "orgs", "features", "marketplace", "sponsors", "topics", "collections", "explore", "search", "pricing", "about", "apps", "enterprise", "security", "site", "contact", "user-attachments"]);

async function githubTarget(u) {
    const [who, name, view, ref, ...rest] = u.pathname.split("/").filter(Boolean).map(safeDecode);
    if (!who) return { target: external("github.com"), status: "ok" };
    if (GITHUB_ACCOUNT_ROUTES.has(who)) return null;
    if (who === "users" && name?.toLowerCase() === owner && view === "projects") {
        return { target: external(`github.com/users/${OWNER}/projects`), ...(await health(u.href)) };
    }
    if (GITHUB_ROUTES.has(who)) return { target: external("github.com"), ...(await health(u.href)) };
    if (who.toLowerCase() !== owner) {
        const target = external(`github.com/${who}`);
        const res = await thirdPartyGithub(name ? `/repos/${who}/${name.replace(/\.git$/, "")}` : `/users/${who}`);
        return { target, status: res.status, detail: res.detail };
    }
    if (!name || name.toLowerCase() === owner) return { target: PROFILE, status: "ok" };
    const ref_ = ["blob", "tree", "raw", "edit"].includes(view) ? ref : null;
    return repoTarget(name, ref_, rest.join("/"), u, 1);
}

async function rawTarget(u) {
    const parts = u.pathname.split("/").filter(Boolean).map(safeDecode);
    const [who, name] = parts;
    if (!who || !name) return null;
    if (who.toLowerCase() !== owner) return { target: external(`github.com/${who}`), status: "ok" };
    const refsForm = parts[2] === "refs" && parts[3] === "heads";
    const ref = refsForm ? parts[4] : parts[2];
    const path = parts.slice(refsForm ? 5 : 3).join("/");
    return repoTarget(name, ref, path, u, 1);
}

async function pagesTarget(u) {
    const [name] = u.pathname.split("/").filter(Boolean).map(safeDecode);
    const found = name && (await findRepo(name.toLowerCase()));
    let id;
    if (found?.repo.has_pages) id = pagesSite(found.repo).id;
    else {
        const url = name ? `https://${pagesHost}/${name}/` : `https://${pagesHost}/`;
        id = node(siteId(url), { type: "site", label: name || pagesHost, url, meta: {} });
    }
    return { target: id, ...(await health(u.href)) };
}

const SOCIAL = [
    { hosts: ["linkedin.com"], platform: "linkedin", name: "LinkedIn", handle: (p) => p[0] === "in" && p[1] },
    { hosts: ["x.com", "twitter.com"], platform: "x", name: "X", handle: (p) => p.length === 1 && p[0] },
    { hosts: ["instagram.com"], platform: "instagram", name: "Instagram", handle: (p) => p.length === 1 && p[0] },
    { hosts: ["medium.com"], platform: "medium", name: "Medium", handle: (p) => p[0]?.startsWith("@") && p[0] },
    { hosts: ["tiktok.com", "threads.net"], platform: null, name: null, handle: (p) => p[0]?.startsWith("@") && p[0] },
    { hosts: ["soundcloud.com"], platform: "soundcloud", name: "SoundCloud", handle: (p) => p.length === 1 && p[0] },
    { hosts: ["bsky.app"], platform: "bluesky", name: "Bluesky", handle: (p) => p[0] === "profile" && p[1] },
    { hosts: ["kaggle.com", "huggingface.co"], platform: null, name: null, handle: (p) => p.length === 1 && p[0] },
    { hosts: ["buymeacoffee.com"], platform: "buymeacoffee", name: "Buy Me a Coffee", handle: (p) => p.length === 1 && p[0] },
    { hosts: ["ko-fi.com", "patreon.com"], platform: null, name: null, handle: (p) => p.length === 1 && p[0] },
];

const youtubeChannel = (handle, url) => node(`social:youtube/${handle.toLowerCase()}`, { type: "social", platform: "youtube", label: `YouTube ${handle}`, url });

/** A video node, with a `channel` edge to the channel that published it (from YouTube's oEmbed). */
const youtubeVideo = memo(async (id) => {
    const url = `https://www.youtube.com/watch?v=${id}`;
    const { code, body } = await getJson(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(url)}`);
    const target = node(`social:youtube/v/${id}`, {
        type: "social",
        platform: "youtube",
        label: body?.title ?? `YouTube video ${id}`,
        url,
        description: body ? `Video on ${body.author_name}` : "",
    });
    if (body?.author_url) {
        const handle = new URL(body.author_url).pathname.split("/").filter(Boolean).join("/");
        const channel = youtubeChannel(handle, body.author_url);
        refs.push({ source: target, target: channel, kind: "channel", from: "YouTube", url: body.author_url, status: "ok" });
    }
    const status = body ? "ok" : code === 404 || code === 400 ? "broken" : "unverified";
    return { target, status, detail: body ? undefined : code === 404 ? "video not found" : `oEmbed ${code}` };
});

async function socialTarget(u, host) {
    const p = u.pathname.split("/").filter(Boolean).map(safeDecode);
    if (["youtube.com", "m.youtube.com", "youtu.be"].includes(host)) {
        const video = host === "youtu.be" ? p[0] : p[0] === "watch" ? u.searchParams.get("v") : ["shorts", "live"].includes(p[0]) ? p[1] : null;
        if (video) return youtubeVideo(video);
        const handle = p[0]?.startsWith("@") ? p[0] : ["channel", "c", "user"].includes(p[0]) && p[1] ? `${p[0]}/${p[1]}` : null;
        if (handle) return { target: youtubeChannel(handle, u.href), ...(await health(u.href)) };
        return null;
    }
    const platform = SOCIAL.find((s) => s.hosts.includes(host));
    const handle = platform?.handle(p);
    if (!handle) return null;
    const key = platform.platform ?? host.split(".")[0];
    const name = platform.name ?? host;
    const target = node(`social:${key}/${handle.toLowerCase()}`, { type: "social", platform: key, label: `${name} ${handle}`, url: u.href.split(/[?#]/)[0] });
    return { target, ...(await health(u.href)) };
}

/** Where a URL points: `{ target, status, detail?, fix? }`, or null for links the graph ignores. */
async function resolve(raw) {
    if (/^mailto:/i.test(raw)) {
        const address = safeDecode(raw.slice(7).split("?")[0]).toLowerCase();
        return { target: node(`social:email/${address}`, { type: "social", platform: "email", label: "Email", url: `mailto:${address}` }), status: "ok" };
    }
    let u;
    try {
        u = new URL(raw.startsWith("//") ? `https:${raw}` : raw);
    } catch {
        return { target: null, status: "broken", detail: "malformed URL" };
    }
    if (!/^https?:$/.test(u.protocol)) return null;
    const host = u.hostname.toLowerCase().replace(/^www\./, "");
    if (config.ignoreHosts.includes(host) || LOCAL_HOST.test(host)) return null;
    if (host === "github.com") return githubTarget(u);
    if (host === "raw.githubusercontent.com") return rawTarget(u);
    if (host === pagesHost) return pagesTarget(u);
    if (siteByHost.has(host)) return { target: siteByHost.get(host).id, ...(await health(u.href)) };
    return (await socialTarget(u, host)) ?? { target: external(host), ...(await health(u.href)) };
}

/* ── Following links ───────────────────────────────────────────────────── */

const isAbsolute = (url) => /^[a-z][a-z0-9+.-]*:|^\/\//i.test(url);

async function follow(source, link, from) {
    if (!link.url || link.url.startsWith("#")) return;
    const hit = await resolve(link.url);
    if (!hit) return;
    refs.push({
        source,
        target: hit.target ?? source,
        kind: link.kind === "image" ? "embed" : "link",
        from,
        url: link.url,
        text: link.text || undefined,
        status: hit.status,
        detail: hit.detail,
        fix: hit.fix,
    });
}

/** A relative link inside a repo resolves against the file tree; only the broken ones are worth keeping. */
function checkRelative(source, repo, doc, link, from) {
    const clean = safeDecode(link.url.split(/[?#]/)[0]);
    if (!clean) return;
    const path = clean.startsWith("/") ? clean : posix.join(posix.dirname(doc), clean);
    if (path.startsWith("..") || hasPath(repo, path) !== false) return;
    refs.push({ source, target: source, kind: link.kind === "image" ? "embed" : "link", from, url: link.url, text: link.text || undefined, status: "broken", detail: path.replace(/^\/+/, "") === clean.replace(/^\/+/, "") ? "No such file in this repo" : `Resolves to ${path}, which is not in this repo` });
}

const encodePath = (p) => p.split("/").map(encodeURIComponent).join("/");
const readmeRe = /(^|\/)readme\.md$/i;
const skippedDirs = /(^|\/)(node_modules|\.venv|venv|vendor|dist|build|site-packages)\//;

await pool(repos, 4, async (repo) => {
    const id = repoId(repo);
    const tree = trees.get(repo.name);
    const docs = [...tree.files]
        .filter((p) => readmeRe.test(p) && !skippedDirs.test(p))
        .sort((a, b) => a.split("/").length - b.split("/").length || a.localeCompare(b))
        .slice(0, 40);
    const n = nodes.get(id);
    n.meta.docs = docs;
    n.meta.hasReadme = docs.some((p) => /^(\.github\/|docs\/)?readme\.md$/i.test(p)) || [...tree.files].some((p) => /^readme(\.\w+)?$/i.test(p));

    for (const doc of docs) {
        const { status, body } = await gh(`/repos/${OWNER}/${repo.name}/contents/${encodePath(doc)}?ref=${encodeURIComponent(repo.default_branch)}`, "application/vnd.github.raw+json");
        if (status !== 200) continue;
        await pool(markdownLinks(body), 8, (link) => {
            const from = `${doc}:${link.line}`;
            if (link.url.startsWith("#") || isAbsolute(link.url)) return follow(id, link, from);
            return checkRelative(id, repo, doc, link, from);
        });
    }

    if (tree.files.has(".gitmodules")) {
        const { status, body } = await gh(`/repos/${OWNER}/${repo.name}/contents/.gitmodules?ref=${encodeURIComponent(repo.default_branch)}`, "application/vnd.github.raw+json");
        if (status === 200) {
            for (const m of body.matchAll(/^\s*url\s*=\s*(\S+)/gm)) {
                const url = m[1].replace(/^git@github\.com:/, "https://github.com/");
                const hit = await resolve(url);
                if (hit?.target) refs.push({ source: id, target: hit.target, kind: "submodule", from: ".gitmodules", url, status: hit.status, detail: hit.detail, fix: hit.fix });
            }
        }
    }
});

/* ── Crawling the live sites ───────────────────────────────────────────── */

async function crawl(site) {
    const base = new URL(site.url);
    const hosts = new Set((site.hosts ?? [base.hostname]).map((h) => h.replace(/^www\./, "")));
    // A project site on <owner>.github.io owns only its own path; the sites next to it are separate nodes.
    const prefix = base.hostname === pagesHost ? base.pathname : "/";
    const inSite = (u) => hosts.has(u.hostname.replace(/^www\./, "")) && u.pathname.startsWith(prefix);
    const queue = site.seeds.map((s) => ({ url: new URL(s, base).href, from: null }));
    const seen = new Set();
    const pages = [];

    while (queue.length && pages.length < site.maxPages) {
        const { url, from } = queue.shift();
        const key = url.split(/[?#]/)[0].replace(/\/$/, "");
        if (seen.has(key)) continue;
        seen.add(key);
        const res = await get(url.split("#")[0]);
        const path = new URL(url).pathname;
        pages.push({ path, code: res.code });
        if (res.status !== "ok") {
            if (from) refs.push({ source: site.id, target: site.id, kind: "link", from, url, status: res.status, detail: res.detail });
            continue;
        }
        const page = htmlPage(res.html);
        pages.at(-1).title = page.title || undefined;
        const links = page.refresh ? [{ url: page.refresh, kind: "link", text: "" }] : page.links;
        await pool(links, 8, async (link) => {
            if (/^(mailto|tel):/i.test(link.url)) return follow(site.id, link, path);
            let abs;
            try {
                abs = new URL(link.url, res.finalUrl || url);
            } catch {
                return;
            }
            if (!/^https?:$/.test(abs.protocol)) return;
            if (!inSite(abs)) return follow(site.id, { ...link, url: abs.href }, path);
            if (!ASSET.test(abs.pathname)) return void queue.push({ url: abs.href, from: path });
            const { status, detail } = await health(abs.href);
            if (status !== "ok") refs.push({ source: site.id, target: site.id, kind: "link", from: path, url: abs.href, status, detail });
        });
    }

    const n = nodes.get(site.id);
    const home = pages[0];
    n.meta.pages = pages;
    n.meta.status = home?.code && home.code < 300 ? "up" : "down";
}

for (const s of config.socials) {
    const hit = await resolve(s.url);
    if (hit?.target) Object.assign(nodes.get(hit.target), { label: s.label, url: s.url });
}

await pool(sites, 4, crawl);

for (const repo of repos) {
    const id = repoId(repo);
    if (repo.has_pages) {
        const site = pagesSite(repo);
        refs.push({ source: id, target: site.id, kind: "deploy", from: "GitHub Pages", url: site.url, ...(await health(site.url)) });
    }
    if (repo.homepage) {
        const url = /^https?:/i.test(repo.homepage) ? repo.homepage : `https://${repo.homepage}`;
        const hit = await resolve(url);
        const deploysThere = repo.has_pages && hit?.target === pagesSite(repo).id;
        if (hit?.target && !deploysThere) refs.push({ source: id, target: hit.target, kind: "homepage", from: "About › Website", url, status: hit.status, detail: hit.detail, fix: hit.fix });
    }
}

for (const e of config.edges) {
    if (!nodes.has(e.source) || !nodes.has(e.target)) {
        console.warn(`graph.config.json: skipped edge ${e.source} → ${e.target}, unknown node id`);
        continue;
    }
    refs.push({ source: e.source, target: e.target, kind: "manual", from: "graph.config.json", url: nodes.get(e.target).url, text: e.note, status: "ok" });
}

/* ── Assembling the graph ──────────────────────────────────────────────── */

const worst = (a, b) => (RANK[b] > RANK[a] ? b : a);

/** Merges refs that say the same thing from different places into one entry with a list of `from`s. */
function group(list) {
    const out = new Map();
    for (const r of list) {
        const key = [r.source, r.target, r.kind, r.url, r.status, r.detail].join("\u0000");
        if (!out.has(key)) {
            const { from, source: _s, target: _t, ...rest } = r;
            out.set(key, { ...rest, source: r.source, target: r.target, from: [] });
        }
        if (r.from && !out.get(key).from.includes(r.from)) out.get(key).from.push(r.from);
    }
    return [...out.values()];
}

const edges = new Map();
for (const r of group(refs)) {
    if (r.target === r.source) continue;
    const key = `${r.source}\u0000${r.target}`;
    if (!edges.has(key)) edges.set(key, { source: r.source, target: r.target, kinds: [], status: "ok", refs: [] });
    const e = edges.get(key);
    if (!e.kinds.includes(r.kind)) e.kinds.push(r.kind);
    e.status = worst(e.status, r.status);
    const { source: _s, target: _t, ...rest } = r;
    e.refs.push(rest);
}

const findings = group(refs.filter((r) => r.status !== "ok")).sort((a, b) => RANK[b.status] - RANK[a.status] || a.source.localeCompare(b.source));

/**
 * A Pages site is named by the first of these that gives a real name: the
 * profile's link to it, how its <title> opens, any other link, and at last the
 * repo. Other links come late because they tend to say what to do ("▶ Open the
 * app") rather than what the thing is called.
 */
const GENERIC = /^(live|demo|live demo|try it|open|open app|open the app|link|here|website|app|view|index)$/i;
function properName(raw) {
    const text = (raw ?? "").replace(/^[^\p{L}\p{N}]+|[\s\p{S}]+$/gu, "");
    return text && text.length <= 40 && !/^https?:/i.test(text) && !GENERIC.test(text) ? text : undefined;
}
for (const site of sites.filter((s) => s.live)) {
    const n = nodes.get(site.id);
    const links = refs.filter((r) => r.target === site.id && properName(r.text));
    const title = n.meta.pages?.[0]?.title?.split(/\s+[|·–—-]\s+/)[0];
    n.label = properName(links.find((r) => r.source === PROFILE)?.text) ?? properName(title) ?? properName(links[0]?.text) ?? n.label;
}

for (const n of nodes.values()) Object.assign(n, { inbound: 0, outbound: 0, issues: 0 });
for (const e of edges.values()) {
    nodes.get(e.source).outbound++;
    nodes.get(e.target).inbound++;
}
for (const f of findings) nodes.get(f.source).issues++;

const linkedFrom = (id, except) => [...edges.values()].some((e) => e.target === id && e.source !== except);
const notes = [];
for (const repo of repos) {
    const id = repoId(repo);
    if (id === PROFILE) continue;
    // Linking the live app counts: the profile points at most Pages projects through their site, not their repo.
    const site = repo.has_pages && pagesSite(repo).id;
    if (!linkedFrom(id) && !(site && linkedFrom(site, id))) notes.push({ type: "orphan", node: id, detail: "Nothing links here: not the profile, a website or another repo" });
    if (!nodes.get(id).meta.hasReadme) notes.push({ type: "no-readme", node: id, detail: "No README, so visitors see only a file list" });
}
for (const n of nodes.values()) {
    if (n.type === "site" && n.meta.status === "down") notes.push({ type: "site-down", node: n.id, detail: "The home page did not load" });
}

if (!PRIVATE && [...nodes.values()].some((n) => n.meta.private)) throw new Error("A private repo reached the public graph");

const count = (type) => [...nodes.values()].filter((n) => n.type === type).length;
const graph = {
    generatedAt: new Date().toISOString(),
    owner: OWNER,
    scope: PRIVATE ? "private" : "public",
    stats: {
        repos: count("repo") + 1,
        sites: count("site"),
        socials: count("social"),
        external: count("external"),
        links: edges.size,
        issues: findings.filter((f) => f.status !== "unverified").length,
    },
    nodes: [...nodes.values()],
    links: [...edges.values()],
    findings,
    notes,
};

await mkdir(new URL("public/", root), { recursive: true });
await writeFile(new URL("public/graph.json", root), `${JSON.stringify(graph, null, 1)}\n`);

const s = graph.stats;
console.log(`${graph.scope} graph: ${nodes.size} nodes (${s.repos} repos, ${s.sites} sites, ${s.socials} socials, ${s.external} external), ${s.links} links`);
for (const status of ["broken", "redirect", "unverified"]) {
    const list = findings.filter((f) => f.status === status);
    if (!list.length) continue;
    console.log(`\n${status} (${list.length})`);
    for (const f of list) console.log(`  ${f.source} ${f.from.join(", ")} → ${f.url}  [${f.detail ?? ""}]`);
}
for (const n of notes) console.log(`${n.type}: ${n.node}`);
