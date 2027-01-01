import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { TEMPLATES } from "../src/app/templates.js";

/**
 * Builds the product website into site/: every page shares one layout (head, navigation, footer).
 * Sources: site/pages/*.html (hand-written bodies with a small front matter block), the templates
 * in src/app/templates.js, CHANGELOG.md and a few docs/*.md files. No dependencies; the output is
 * committed so the host serves plain files. Run after changing any source:
 *   node scripts/build-site.js
 */
const root = resolve(new URL("..", import.meta.url).pathname);
const ORIGIN = "https://fieldline.dawit.lol";
const CSP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; connect-src 'self' wss://realtime.fieldline.dawit.lol; object-src 'none'; base-uri 'self'; form-action 'none'";

const DOCS = [
  { slug: "", file: "docs/user-guide.md", label: "User guide", description: "How to use Fieldline: boards, drawing, connectors, layouts, sharing, accounts, exporting and keyboard use." },
  { slug: "file-format", file: "docs/format.md", label: "File format", description: "The Fieldline board file format: plain, documented JSON with versioned schemas." },
  { slug: "embedding", file: "docs/api.md", label: "Embedding the engine", description: "Put the Fieldline editor in your own page: the engine API, events, exports and extensions." },
  { slug: "architecture", file: "docs/architecture.md", label: "Architecture", description: "How Fieldline is built: the engine, the app shell, storage and the key algorithms." },
];

const TEMPLATE_COPY = {
  architecture: {
    intro: "A starting point for a typical web service: browser and mobile clients reach an API gateway inside a private network, which calls a users service and an orders service. Sessions live in a cache, orders in a primary database, and order events go out on a queue to an email provider.",
    uses: ["Explain a system to a new teammate or in a design review", "Sketch the services a feature will touch before writing code", "Document what talks to what, and over which protocol"],
  },
  "event-driven": {
    intro: "Checkout and inventory services emit events to a shared topic. A billing worker, an analytics worker and a notifier consume them, and events are batched into an archive.",
    uses: ["Plan producers, topics and consumers for an event bus", "Show which workers react to which events", "Trace where events end up for replay or audit"],
  },
  flowchart: {
    intro: "A request is received, validated and either processed or rejected with an error. One decision, two outcomes and a shared end.",
    uses: ["Describe request handling or a business rule step by step", "Agree on the happy path and the error path", "Turn a written process into something people can point at"],
  },
  sequence: {
    intro: "Four participants with lifelines: a client logs in through an API, which verifies credentials with an auth service that reads the user from a database, then returns a token and a 200 OK.",
    uses: ["Show the order of calls in a login or checkout flow", "Review who calls whom before building an integration", "Document an API interaction for a pull request"],
  },
  brainstorm: {
    intro: "Three frames, Problems, Ideas and Next steps, each holding sticky notes. Drag notes between frames as the discussion moves, then present the frames as slides.",
    uses: ["Run a short retrospective or planning session", "Collect problems and ideas before choosing what to build", "Present the result frame by frame"],
  },
  mindmap: {
    intro: "A central topic, Product launch, with four branches: audience, channels, risks and metrics, each with a few points. Add a branch and let the mind map layout tidy it.",
    uses: ["Break a broad topic into its parts", "Plan a launch, a talk or a piece of writing", "Capture everything first, then reorganize with one click"],
  },
  wireframe: {
    intro: "A simple sign-in screen: a window with an image, a welcome line, email and password inputs, a continue button and a forgot password link.",
    uses: ["Agree on the parts of a screen before designing it", "Pair a screen with the flow and services behind it on one board", "Mark up a layout in a review"],
  },
  timeline: {
    intro: "Four quarters along a line with four milestones, Research, Prototype, Beta and Launch, connected in order.",
    uses: ["Lay out a project plan or a roadmap", "Show dependencies between milestones", "Keep the plan next to the architecture it delivers"],
  },
};

const NAV = [
  ["/features", "Features"],
  ["/templates", "Templates"],
  ["/pricing", "Pricing"],
  ["/docs", "Docs"],
];

const FOOTER = [
  ["Product", [["/features", "Features"], ["/templates", "Templates"], ["/pricing", "Pricing"], ["/changelog", "Changelog"]]],
  ["Resources", [["/docs", "Docs"], ["/security", "Security"], ["/about", "About"]]],
  ["Legal", [["/privacy", "Privacy"], ["/terms", "Terms"]]],
];

const ogKey = (path) => (path === "/" ? "home" : path.slice(1).replace(/\//g, "-"));
const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const slugify = (s) => s.toLowerCase().replace(/<[^>]+>/g, "").replace(/&[a-z]+;/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

function layout({ path, title, description, body, scripts = [], styles = [], section = path }) {
  const current = (href) => (section === href || (href !== "/" && section.startsWith(`${href}/`)) ? ' aria-current="page"' : "");
  const navLinks = NAV.map(([href, label]) => `<a href="${href}"${current(href)}>${label}</a>`).join("\n        ");
  const fullTitle = path === "/" ? title : `${title} · Fieldline`;
  const url = `${ORIGIN}${path}`;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="${CSP}">
<meta name="referrer" content="no-referrer">
<meta name="color-scheme" content="light dark">
<meta name="theme-color" content="#f7f5f0" media="(prefers-color-scheme: light)">
<meta name="theme-color" content="#1c1d21" media="(prefers-color-scheme: dark)">
<title>${esc(fullTitle)}</title>
<meta name="description" content="${esc(description)}">
<link rel="canonical" href="${url}">
<meta property="og:type" content="website">
<meta property="og:site_name" content="Fieldline">
<meta property="og:title" content="${esc(fullTitle)}">
<meta property="og:description" content="${esc(description)}">
<meta property="og:url" content="${url}">
<meta property="og:image" content="${ORIGIN}/site/img/og/${ogKey(path)}.png">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta property="og:image:alt" content="${esc(`Fieldline (beta): ${title}, with a diagram drawn in the editor.`)}">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${esc(fullTitle)}">
<meta name="twitter:description" content="${esc(description)}">
<meta name="twitter:image" content="${ORIGIN}/site/img/og/${ogKey(path)}.png">
<link rel="icon" href="/public/icons/icon.svg" type="image/svg+xml">
<link rel="stylesheet" href="/styles/tokens.css">
${styles.map((s) => `<link rel="stylesheet" href="${s}">\n`).join("")}<link rel="stylesheet" href="/site/site.css">
<script src="/site/boot.js"></script>
<script type="module" src="/site/count.js"></script>
${scripts.map((s) => `<script type="module" src="${s}"></script>\n`).join("")}</head>
<body>
<a class="skip" href="#main">Skip to content</a>

<header class="top">
  <div class="wrap top-inner">
    <a class="brand" href="/" aria-label="Fieldline beta, home">
      <img src="/public/icons/icon.svg" alt="" width="28" height="28">
      <span>Fieldline</span>
      <span class="beta-tag">Beta</span>
    </a>
    <nav class="top-nav" aria-label="Main">
        ${navLinks}
    </nav>
    <div class="top-actions">
      <a class="top-link" href="/app#/signin">Sign in</a>
      <a class="btn btn-primary btn-small" href="/app">Open Fieldline</a>
    </div>
    <details class="top-menu">
      <summary aria-label="Menu"><svg viewBox="0 0 20 20" width="20" height="20" aria-hidden="true"><path d="M3.5 6h13M3.5 10h13M3.5 14h13" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg></summary>
      <nav class="top-menu-panel" aria-label="Main">
        ${navLinks}
        <a href="/app#/signin">Sign in</a>
        <a class="btn btn-primary" href="/app">Open Fieldline</a>
      </nav>
    </details>
  </div>
</header>

${body.trim()}

<footer class="foot">
  <div class="wrap foot-grid">
    <div class="foot-brand">
      <a class="brand" href="/"><img src="/public/icons/icon.svg" alt="" width="24" height="24"><span>Fieldline</span></a>
      <p>A diagram editor for software systems. Free during the beta. Built with HTML, CSS and JavaScript, no framework.</p>
      <p class="foot-beta">Fieldline is in beta. Features may change, and boards live in your browser, so keep a backup.</p>
    </div>
${FOOTER.map(([heading, links]) => `    <nav aria-label="${heading}">
      <h2>${heading}</h2>
      <ul>
${links.map(([href, label]) => `        <li><a href="${href}"${current(href)}>${label}</a></li>`).join("\n")}
      </ul>
    </nav>`).join("\n")}
  </div>
</footer>
</body>
</html>
`;
}

// Markdown ------------------------------------------------------------------------------------

/** Renders the Markdown subset the docs use. Links to other rendered docs are rewritten. */
function markdown(text, { links = {}, shiftHeadings = 0 } = {}) {
  const inline = (s) => {
    const codes = [];
    let out = s.replace(/`([^`]+)`/g, (_, c) => {
      codes.push(`<code>${esc(c)}</code>`);
      return `\u0000${codes.length - 1}\u0000`;
    });
    out = esc(out)
      .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
      .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, label, href) => {
        const target = links[href.replace(/#.*$/, "")];
        if (target) return `<a href="${target}${href.includes("#") ? href.slice(href.indexOf("#")) : ""}">${label}</a>`;
        if (/^https?:\/\//.test(href)) return `<a href="${href}" rel="noopener">${label}</a>`;
        if (href.startsWith("#")) return `<a href="${href}">${label}</a>`;
        return label;
      })
      .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
      .replace(/(^|[^*\w])\*([^*\s][^*]*)\*(?!\w)/g, "$1<em>$2</em>");
    return out.replace(/\u0000(\d+)\u0000/g, (_, i) => codes[Number(i)]);
  };
  const lines = text.replace(/\r/g, "").split("\n");
  const html = [];
  let i = 0;
  // A "|" inside inline code belongs to the code, not the table, so code spans are set aside first.
  const cells = (row) => {
    const codes = [];
    const masked = row.trim().replace(/`[^`]*`/g, (c) => `\u0001${codes.push(c) - 1}\u0001`);
    return masked.replace(/^\||\|$/g, "").split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, "|").replace(/\u0001(\d+)\u0001/g, (_, i) => codes[Number(i)]));
  };
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i++;
      continue;
    }
    const fence = /^```(\w*)/.exec(line);
    if (fence) {
      const body = [];
      i++;
      while (i < lines.length && !lines[i].startsWith("```")) body.push(lines[i++]);
      i++;
      html.push(`<pre class="code" tabindex="0"><code>${esc(body.join("\n"))}</code></pre>`);
      continue;
    }
    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading) {
      const level = Math.min(6, heading[1].length + shiftHeadings);
      const content = inline(heading[2]);
      html.push(`<h${level} id="${slugify(content)}">${content}</h${level}>`);
      i++;
      continue;
    }
    if (line.startsWith("|") && /^\|?\s*:?-{3,}/.test(lines[i + 1] ?? "")) {
      const head = cells(line);
      i += 2;
      const rows = [];
      while (i < lines.length && lines[i].startsWith("|")) rows.push(cells(lines[i++]));
      html.push(`<div class="table-wrap" tabindex="0"><table><thead><tr>${head.map((c) => `<th scope="col">${inline(c)}</th>`).join("")}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${inline(c)}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`);
      continue;
    }
    const item = /^(\s*)([-*]|\d+\.)\s+(.*)$/.exec(line);
    if (item) {
      const ordered = /\d/.test(item[2]);
      const items = [];
      while (i < lines.length) {
        const m = /^(\s*)([-*]|\d+\.)\s+(.*)$/.exec(lines[i]);
        if (m) {
          items.push(m[3]);
          i++;
        } else if (lines[i].trim() && /^\s+/.test(lines[i]) && items.length) items[items.length - 1] += ` ${lines[i++].trim()}`;
        else break;
      }
      const tag = ordered ? "ol" : "ul";
      html.push(`<${tag}>${items.map((x) => `<li>${inline(x)}</li>`).join("")}</${tag}>`);
      continue;
    }
    if (line.startsWith(">")) {
      const body = [];
      while (i < lines.length && lines[i].startsWith(">")) body.push(lines[i++].replace(/^>\s?/, ""));
      html.push(`<blockquote><p>${inline(body.join(" "))}</p></blockquote>`);
      continue;
    }
    const para = [];
    while (i < lines.length && lines[i].trim() && !/^(#{1,6}\s|```|\||\s*([-*]|\d+\.)\s|>)/.test(lines[i])) para.push(lines[i++].trim());
    if (para.length) html.push(`<p>${inline(para.join(" "))}</p>`);
    else i++;
  }
  return html.join("\n");
}

// Pages ---------------------------------------------------------------------------------------

function frontMatter(source) {
  const m = /^---\n([\s\S]*?)\n---\n/.exec(source);
  if (!m) throw new Error("page is missing its front matter");
  const meta = {};
  for (const line of m[1].split("\n")) {
    const i = line.indexOf(":");
    if (i > 0) meta[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  return { meta, body: source.slice(m[0].length) };
}

const pages = [];
const written = [];
async function emit(file, html) {
  await mkdir(join(root, file, ".."), { recursive: true });
  await writeFile(join(root, file), html);
  written.push(file);
}

for (const name of (await readdir(join(root, "site/pages"))).filter((f) => f.endsWith(".html")).sort()) {
  const { meta, body } = frontMatter(await readFile(join(root, "site/pages", name), "utf8"));
  const path = name === "index.html" ? "/" : `/${name.replace(/\.html$/, "")}`;
  const scripts = meta.scripts ? meta.scripts.split(/\s+/) : [];
  const styles = meta.styles ? meta.styles.split(/\s+/) : [];
  await emit(`site/${name}`, layout({ path, title: meta.title, description: meta.description, body, scripts, styles }));
  pages.push(path);
}

const picture = (id, title, { eager = false } = {}) =>
  `<picture><source media="(prefers-color-scheme: dark)" srcset="/site/templates/img/${id}-dark.svg"><img src="/site/templates/img/${id}-light.svg" alt="Preview of the ${esc(title)} template" width="1280" height="800"${eager ? ' fetchpriority="high"' : ' loading="lazy"'} decoding="async"></picture>`;

const templates = TEMPLATES.filter((t) => TEMPLATE_COPY[t.id]);
const missing = TEMPLATES.filter((t) => t.id !== "blank" && !TEMPLATE_COPY[t.id]);
if (missing.length) throw new Error(`No website copy for template(s): ${missing.map((t) => t.id).join(", ")}`);

await emit(
  "site/templates.html",
  layout({
    path: "/templates",
    title: "Diagram templates",
    description: "Free templates for software architecture, event pipelines, sequence diagrams, flowcharts, mind maps, wireframes and timelines. Open one in Fieldline and edit it right away.",
    body: `<main id="main">
  <section class="page-head">
    <div class="wrap">
      <p class="eyebrow">Templates</p>
      <h1>Start from a diagram that already works.</h1>
      <p class="lede">Every template is a normal Fieldline board: connected, editable and yours to change. Open one and it becomes a new board in your browser. No account needed.</p>
    </div>
  </section>
  <section class="page-body">
    <div class="wrap">
      <ul class="template-cards" role="list">
${templates.map((t, i) => `        <li class="template-card">
          <a href="/templates/${t.id}">
            <span class="template-card-thumb">${picture(t.id, t.title, { eager: i < 3 })}</span>
            <span class="template-card-title">${esc(t.title)}</span>
            <span class="template-card-text">${esc(t.description)}</span>
          </a>
        </li>`).join("\n")}
      </ul>
    </div>
  </section>
</main>`,
  }),
);
pages.push("/templates");

for (const t of templates) {
  const copy = TEMPLATE_COPY[t.id];
  const doc = t.build({ effectiveTheme: () => "light" });
  const nodes = doc.elements.filter((e) => e.type !== "connector").length;
  const links = doc.elements.filter((e) => e.type === "connector").length;
  const others = templates.filter((x) => x.id !== t.id).slice(0, 3);
  await emit(
    `site/templates/${t.id}.html`,
    layout({
      path: `/templates/${t.id}`,
      section: "/templates",
      title: `${t.title} template`,
      description: `${t.title} template for Fieldline. ${t.description} Free, editable, and it opens in your browser with no account.`,
      body: `<main id="main">
  <section class="page-head">
    <div class="wrap">
      <nav class="crumbs" aria-label="Breadcrumb"><a href="/templates">Templates</a><span aria-hidden="true">/</span><span aria-current="page">${esc(t.title)}</span></nav>
      <h1>${esc(t.title)}</h1>
      <p class="lede">${esc(copy.intro)}</p>
      <div class="actions">
        <a class="btn btn-primary" href="/app#/new/${t.id}">Open in Fieldline</a>
        <a class="btn" href="/templates">All templates</a>
      </div>
      <p class="muted small action-note">Opens as a new board in this browser. Nothing is uploaded.</p>
    </div>
  </section>
  <section class="page-body">
    <div class="wrap">
      <figure class="template-preview">
        ${picture(t.id, t.title, { eager: true })}
        <figcaption>${nodes} shapes and ${links} connections, drawn by the Fieldline engine from the template itself.</figcaption>
      </figure>
      <div class="split template-detail">
        <div>
          <h2 class="section-title">When to use it</h2>
          <ul class="ticks">
${copy.uses.map((u) => `            <li>${esc(u)}</li>`).join("\n")}
          </ul>
        </div>
        <div>
          <h2 class="section-title">After you open it</h2>
          <p class="muted">Move a shape and its connectors follow. Rename anything by double-clicking it, add shapes from the rail, and run a layout from the command palette (Ctrl or Cmd and K). The board saves itself as you work, and you can export it as PNG, SVG, Mermaid or a board file, or share a view-only link.</p>
        </div>
      </div>
      <h2 class="section-title related-title">Other templates</h2>
      <ul class="template-cards template-cards-small" role="list">
${others.map((o) => `        <li class="template-card">
          <a href="/templates/${o.id}">
            <span class="template-card-thumb">${picture(o.id, o.title)}</span>
            <span class="template-card-title">${esc(o.title)}</span>
            <span class="template-card-text">${esc(o.description)}</span>
          </a>
        </li>`).join("\n")}
      </ul>
    </div>
  </section>
</main>`,
    }),
  );
  pages.push(`/templates/${t.id}`);
}

const docLinks = Object.fromEntries(DOCS.flatMap((d) => [[d.file.replace(/^docs\//, ""), `/docs${d.slug ? `/${d.slug}` : ""}`], [d.file, `/docs${d.slug ? `/${d.slug}` : ""}`], [`../${d.file}`, `/docs${d.slug ? `/${d.slug}` : ""}`]]));
await rm(join(root, "site/docs"), { recursive: true, force: true });
for (const d of DOCS) {
  const path = `/docs${d.slug ? `/${d.slug}` : ""}`;
  const source = await readFile(join(root, d.file), "utf8");
  const title = /^#\s+(.*)$/m.exec(source)?.[1] ?? d.label;
  const content = markdown(source.replace(/^#\s+.*\n/, ""), { links: docLinks });
  const toc = [...content.matchAll(/<h2 id="([^"]+)">(.*?)<\/h2>/g)];
  await emit(
    d.slug ? `site/docs/${d.slug}.html` : "site/docs.html",
    layout({
      path,
      section: "/docs",
      title: d.slug ? d.label : "Documentation",
      description: d.description,
      body: `<main id="main" class="doc-layout wrap">
  <nav class="doc-nav" aria-label="Documentation">
    <p class="doc-nav-title">Docs</p>
    <ul>
${DOCS.map((x) => { const href = `/docs${x.slug ? `/${x.slug}` : ""}`; return `      <li><a href="${href}"${href === path ? ' aria-current="page"' : ""}>${x.label}</a></li>`; }).join("\n")}
    </ul>
  </nav>
  <article class="prose">
    <h1>${esc(title)}</h1>
${toc.length > 2 ? `    <nav class="doc-toc" aria-label="On this page"><p>On this page</p><ul>${toc.map((m) => `<li><a href="#${m[1]}">${m[2]}</a></li>`).join("")}</ul></nav>\n` : ""}    ${content}
  </article>
</main>`,
    }),
  );
  pages.push(path);
}

const changelog = await readFile(join(root, "CHANGELOG.md"), "utf8");
await emit(
  "site/changelog.html",
  layout({
    path: "/changelog",
    title: "Changelog",
    description: "What changed in each Fieldline release: new features, fixes and file format versions, newest first.",
    body: `<main id="main">
  <section class="page-head">
    <div class="wrap">
      <p class="eyebrow">Changelog</p>
      <h1>What changed, release by release.</h1>
    </div>
  </section>
  <section class="page-body">
    <div class="wrap">
      <article class="prose changelog">
${markdown(changelog.replace(/^#\s+.*\n/, ""), { links: docLinks })}
      </article>
    </div>
  </section>
</main>`,
  }),
);
pages.push("/changelog");

await writeFile(join(root, "sitemap.xml"), `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${pages.sort().map((p) => `  <url><loc>${ORIGIN}${p}</loc></url>`).join("\n")}\n</urlset>\n`);
await writeFile(join(root, "robots.txt"), `User-agent: *\nAllow: /\nDisallow: /app\nDisallow: /api/\n\nSitemap: ${ORIGIN}/sitemap.xml\n`);
console.log(`Site built: ${written.length} pages, sitemap with ${pages.length} URLs`);
