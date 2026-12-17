// A run's findings as one self-contained HTML page: the verdicts with the
// evidence the actor cited and the screenshot taken at that moment, and the
// journey the actor took through the product drawn as a map of pages with the
// steps between them. It is built from the run's own files (run.json,
// activity.jsonl, shots/, steps/) and opens offline, so it can be attached to
// a ticket or a pull request.
//
// Nothing here calls a model, and nothing in the page loads anything: images
// are inlined, there is no script, and every string from the run is escaped.

import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { iconSvg, lockupSvg } from './brand.ts';
import type { Run } from './files.ts';

/** One line of activity.jsonl, as much of it as the report reads. */
export type ActivityLine = {
  at?: string;
  tool?: string;
  input?: Record<string, unknown>;
  text?: string;
  ms?: number;
  page?: { url?: string; title?: string };
  shot?: string;
};

/** The pictures inlined stop here, so a long run stays a page a person can open and send. */
export const MAX_REPORT_IMAGE_BYTES = 12_000_000;
const MAX_STEP_PICTURES = 24;
const STEP_TOOLS = new Set(['click', 'type', 'form_input', 'key', 'scroll']);

const esc = (value: unknown): string =>
  String(value ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!
  );

const clip = (text: string, max: number): string => {
  const line = text.split('\n')[0] ?? '';
  return line.length > max ? `${line.slice(0, max - 3)}...` : line;
};

export type JourneyPage = { url: string; title: string; visits: number; steps: number };
export type JourneyEdge = { from: number; to: number; count: number };
export type JourneyMap = { pages: JourneyPage[]; edges: JourneyEdge[]; steps: number };

/**
 * The pages the actor was on, in the order it first reached them, and how it
 * moved between them. A page is its address without the query. A step that
 * leaves the page where it was counts as a step on that page.
 */
export function journeyMap(activity: ActivityLine[]): JourneyMap {
  const pages: JourneyPage[] = [];
  const edges = new Map<string, JourneyEdge>();
  let current = -1;
  let steps = 0;
  const arrive = (url: string, title: string) => {
    let index = pages.findIndex((p) => p.url === url);
    if (index < 0) {
      pages.push({ url, title, visits: 0, steps: 0 });
      index = pages.length - 1;
    }
    const page = pages[index]!;
    if (title && !page.title) page.title = title;
    if (index !== current) {
      page.visits += 1;
      if (current >= 0) {
        const key = `${current}>${index}`;
        const edge = edges.get(key) ?? { from: current, to: index, count: 0 };
        edge.count += 1;
        edges.set(key, edge);
      }
      current = index;
    }
  };
  for (const line of activity) {
    const where = line.page?.url;
    if (where && (line.tool === 'navigate' || STEP_TOOLS.has(line.tool ?? ''))) {
      arrive(where, line.page?.title ?? '');
    }
    if (STEP_TOOLS.has(line.tool ?? '')) {
      steps += 1;
      if (current >= 0) pages[current]!.steps += 1;
    }
  }
  return { pages, edges: [...edges.values()], steps };
}

const COLUMN = 220;
const ROW = 96;
const NODE_W = 188;
const NODE_H = 56;

/** The map as inline SVG: pages in a left to right snake, arrows labelled with how often. */
export function journeySvg(map: JourneyMap): string {
  if (map.pages.length === 0) return '';
  const perRow = 4;
  const at = (i: number) => ({
    x: 16 + (i % perRow) * COLUMN,
    y: 16 + Math.floor(i / perRow) * ROW,
  });
  const rows = Math.ceil(map.pages.length / perRow);
  const width = 32 + Math.min(map.pages.length, perRow) * COLUMN - (COLUMN - NODE_W);
  const height = 32 + (rows - 1) * ROW + NODE_H;
  const arrows = map.edges
    .map((e) => {
      const a = at(e.from);
      const b = at(e.to);
      const ax = a.x + NODE_W / 2;
      const ay = a.y + NODE_H / 2;
      const bx = b.x + NODE_W / 2;
      const by = b.y + NODE_H / 2;
      const back = e.to < e.from;
      const bend = back ? 28 : 0;
      const mx = (ax + bx) / 2;
      const my = (ay + by) / 2 + (back ? -bend : 0);
      const label = e.count > 1 ? `<text x="${mx}" y="${my - 4}" class="n">x${e.count}</text>` : '';
      return `<path d="M${ax} ${ay} Q${mx} ${my} ${bx} ${by}" class="edge${back ? ' back' : ''}" marker-end="url(#a)"/>${label}`;
    })
    .join('');
  const nodes = map.pages
    .map((p, i) => {
      const { x, y } = at(i);
      let path = p.url;
      try {
        const u = new URL(p.url);
        path = u.pathname === '/' ? u.host : u.pathname;
      } catch {
        // A non-URL address is shown as it is.
      }
      return `<g><rect x="${x}" y="${y}" width="${NODE_W}" height="${NODE_H}" rx="10" class="node"/><text x="${x + 12}" y="${y + 22}" class="t">${esc(clip(p.title || path, 24))}</text><text x="${x + 12}" y="${y + 42}" class="s">${esc(clip(path, 26))} · ${p.steps} step${p.steps === 1 ? '' : 's'}</text><circle cx="${x + NODE_W - 14}" cy="${y + 14}" r="9" class="badge"/><text x="${x + NODE_W - 14}" y="${y + 18}" class="b">${i + 1}</text></g>`;
    })
    .join('');
  return `<svg viewBox="0 0 ${width} ${height}" width="${width}" role="img" aria-label="Pages the actor visited, in order">
<defs><marker id="a" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0L10 5L0 10z" class="head"/></marker></defs>
${arrows}${nodes}</svg>`;
}

type Reader = (rel: string) => Promise<Buffer | null>;

/** Reads under a run's folder; a name that climbs out of it, or is missing, is null. */
export function runFileReader(root: string, id: string): Reader {
  const base = join(root, 'runs', id);
  return async (rel) => {
    if (!/^(shots|steps)\/[\w.-]+\.(png|jpg)$/.test(rel)) return null;
    return readFile(join(base, rel)).catch(() => null);
  };
}

const STATUS_ORDER = ['failed', 'error', 'passed', 'informational', 'skipped'] as const;
const STATUS_LABEL: Record<string, string> = {
  failed: 'Failed',
  error: 'Not judged',
  passed: 'Passed',
  informational: 'Informational',
  skipped: 'Skipped',
};

// Continuity, Stunt Double's design system: the same tokens, type stacks and
// radii as ui.html. Fonts are used when installed, since nothing is loaded.
// Dark follows the screen only, so a printed report stays ink on paper.
const CSS = `
:root{color-scheme:light dark;
--background:oklch(0.985 0.005 250);--foreground:oklch(0.18 0.016 268);--card:oklch(1 0 0);--muted:oklch(0.955 0.007 255);--muted-foreground:oklch(0.46 0.017 268);--primary:oklch(0.52 0.22 268);--primary-foreground:oklch(0.985 0.005 250);--destructive:oklch(0.53 0.215 22);--border:oklch(0.88 0.01 255);--success:oklch(0.6 0.13 160);--success-ink:oklch(0.52 0.12 160);--warning:oklch(0.75 0.15 75);--warning-ink:oklch(0.52 0.13 70);--brand:#0e1119;
--font-sans:'Untitled Sans',ui-sans-serif,system-ui,-apple-system,'Segoe UI',Roboto,sans-serif;--font-display:'Space Grotesk',var(--font-sans);--font-mono:'Geist Mono',ui-monospace,'SF Mono',Menlo,Consolas,'Liberation Mono',monospace}
@media screen and (prefers-color-scheme:dark){:root{
--background:oklch(0.14 0.014 265);--foreground:oklch(0.95 0.006 250);--card:oklch(0.17 0.014 265);--muted:oklch(0.22 0.014 265);--muted-foreground:oklch(0.68 0.014 250);--primary:oklch(0.68 0.165 276);--primary-foreground:oklch(0.14 0.014 265);--destructive:oklch(0.64 0.2 22);--border:oklch(0.95 0.006 250/0.1);--success:oklch(0.68 0.14 160);--success-ink:oklch(0.72 0.14 160);--warning:oklch(0.82 0.15 75);--warning-ink:oklch(0.82 0.15 75);--brand:#f8fafd}}
body{font:15px/1.5 var(--font-sans);margin:0;background:var(--background);color:var(--foreground);-webkit-font-smoothing:antialiased}
main{max-width:960px;margin:0 auto;padding:32px 20px 64px}
header{display:flex;align-items:center;justify-content:space-between;gap:16px;padding-bottom:16px;margin-bottom:32px;border-bottom:1px solid var(--border)}
header .lockup{display:block;height:32px;color:var(--brand)}
header span,dt,footer{font:12px var(--font-mono);color:var(--muted-foreground)}
h1,h2,h3{font-weight:500;text-wrap:balance}
h1,h2,dd{font-family:var(--font-display);letter-spacing:-0.012em}
h1{font-size:28px;margin:0 0 4px}h2{font-size:18px;margin:32px 0 12px}
.muted{color:var(--muted-foreground)}
.pill{display:inline-block;vertical-align:middle;border:1px solid currentColor;border-radius:999px;padding:1px 10px;font:500 12px/1.6 var(--font-mono);letter-spacing:0}
.passed{color:var(--success-ink)}.failed{color:var(--destructive)}.error,.skipped,.inconclusive{color:var(--warning-ink)}.informational{color:var(--primary)}
.card{background:var(--card);border:1px solid var(--border);border-radius:6px;padding:16px;margin:12px 0}
.card h3{font-size:15px;margin:0 0 6px}.card p{margin:6px 0}
.card img{max-width:100%;border:1px solid var(--border);border-radius:4px;margin-top:8px}
.map{overflow-x:auto;background:var(--card);border:1px solid var(--border);border-radius:6px;padding:8px}
.node{fill:var(--muted);stroke:var(--border)}.t{font:500 13px var(--font-sans);fill:var(--foreground)}.s,.n{font:11px var(--font-mono);fill:var(--muted-foreground)}
.edge{fill:none;stroke:var(--muted-foreground);stroke-width:1.5}.edge.back{stroke-dasharray:4 3}.head{fill:var(--muted-foreground)}
.badge{fill:var(--primary)}.b{font:600 11px var(--font-mono);fill:var(--primary-foreground);text-anchor:middle}
ol.rail{list-style:none;margin:0;padding:0 0 0 20px;border-left:2px solid var(--border)}
ol.rail li{margin:0 0 14px;position:relative}ol.rail li::before{content:"";position:absolute;left:-26px;top:6px;width:10px;height:10px;border-radius:50%;background:var(--muted-foreground)}
ol.rail li.check::before{background:var(--warning)}ol.rail li.check.passed::before{background:var(--success)}ol.rail li.check.failed::before{background:var(--destructive)}ol.rail li.check.informational::before{background:var(--primary)}
ol.rail li.check{color:var(--foreground)}
ol.rail img{display:block;max-width:240px;border:1px solid var(--border);border-radius:4px;margin-top:6px}
dl{display:flex;gap:24px;flex-wrap:wrap;margin:16px 0}dd{margin:0;font-size:18px}
footer{margin-top:48px;padding-top:16px;border-top:1px solid var(--border)}
@media print{body{print-color-adjust:exact;-webkit-print-color-adjust:exact}.card,li{break-inside:avoid}}
`;

function duration(run: Run): string {
  if (!run.started_at || !run.finished_at) return '-';
  const s = Math.max(0, (Date.parse(run.finished_at) - Date.parse(run.started_at)) / 1000);
  return s < 90 ? `${Math.round(s)}s` : `${Math.round(s / 60)} min`;
}

/**
 * The report. `readImage` is how pictures are fetched, so tests need no files;
 * past MAX_REPORT_IMAGE_BYTES a picture is left out and its place says so.
 */
export async function buildReport(options: {
  run: Run;
  activity: ActivityLine[];
  actorName?: string | null;
  readImage: Reader;
}): Promise<string> {
  const { run, activity, readImage } = options;
  const checks = new Map(run.checklist_snapshot.checks.map((c) => [c.key, c]));
  let budget = MAX_REPORT_IMAGE_BYTES;
  const picture = async (rel: string | undefined, alt: string): Promise<string> => {
    if (!rel) return '';
    const data = await readImage(rel);
    if (!data) return '';
    if (data.length > budget)
      return '<p class="muted">Screenshot left out to keep this page small.</p>';
    budget -= data.length;
    const type = rel.endsWith('.png') ? 'image/png' : 'image/jpeg';
    return `<img alt="${esc(alt)}" src="data:${type};base64,${data.toString('base64')}">`;
  };

  const counts = new Map<string, number>();
  for (const r of run.results) counts.set(r.status, (counts.get(r.status) ?? 0) + 1);
  const outcome = run.score?.outcome ?? 'inconclusive';

  const findings: string[] = [];
  for (const status of STATUS_ORDER) {
    const group = run.results.filter((r) => r.status === status);
    if (group.length === 0) continue;
    const cards: string[] = [];
    for (const r of group) {
      const check = checks.get(r.check);
      cards.push(
        `<div class="card"><h3>${esc(check?.description ?? r.check)} <span class="pill ${status}">${STATUS_LABEL[status]}</span></h3>` +
          `<p>${esc(r.evidence)}</p>` +
          (r.locator?.text ? `<p class="muted">Cited: "${esc(r.locator.text)}"</p>` : '') +
          (await picture(r.screenshot, `Screenshot for ${r.check}`)) +
          '</div>'
      );
    }
    findings.push(`<h2>${STATUS_LABEL[status]} (${group.length})</h2>${cards.join('')}`);
  }

  const map = journeyMap(activity);
  // The rail: pages opened, the steps between them (a few with pictures) and each verdict.
  const rail: string[] = [];
  let pictures = 0;
  for (const line of activity) {
    const tool = line.tool ?? '';
    if (tool === 'start_run') {
      rail.push(`<li>${esc(clip(line.text ?? 'Started', 160))}</li>`);
    } else if (tool === 'navigate') {
      rail.push(`<li>Opened ${esc(String(line.input?.url ?? 'a page'))}</li>`);
    } else if (STEP_TOOLS.has(tool)) {
      const shot =
        line.shot && pictures < MAX_STEP_PICTURES ? await picture(line.shot, `After ${tool}`) : '';
      if (shot) pictures += 1;
      rail.push(
        `<li>${esc(tool)}${line.page?.title ? ` on ${esc(clip(line.page.title, 60))}` : ''}${shot}</li>`
      );
    } else if (tool === 'evaluate_check') {
      const key = String(line.input?.check ?? '');
      const result = run.results.find((r) => r.check === key);
      if (result) {
        rail.push(
          `<li class="check ${result.status}"><span class="pill ${result.status}">${STATUS_LABEL[result.status]}</span> ${esc(checks.get(key)?.description ?? key)}</li>`
        );
      }
    } else if (tool === 'finish_run' || tool === 'stop') {
      rail.push(`<li>${esc(clip(line.text ?? 'Finished', 160))}</li>`);
    }
  }

  return `<!doctype html>
<html lang="en-GB"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(run.checklist)} - run ${esc(run.id)} - Stunt Double</title>
<link rel="icon" href="data:image/svg+xml,${encodeURIComponent(iconSvg())}"><style>${CSS}</style></head>
<body><main>
<header>${lockupSvg()}<span>Run report</span></header>
<h1>${esc(run.checklist)} <span class="pill ${outcome}">${esc(outcome)}</span></h1>
<p class="muted">Run ${esc(run.id)} · ${esc(options.actorName ?? run.actor)} · ${esc(run.url)}${run.runner.kind === 'local' ? ' · self-judged by the actor' : ''}</p>
<dl><div><dt>Score</dt><dd>${run.score?.score == null ? '-' : esc(run.score.score)}${run.score?.unit ? ` ${esc(run.score.unit)}` : ''}</dd></div>
<div><dt>Passed</dt><dd>${counts.get('passed') ?? 0} of ${run.checklist_snapshot.checks.length}</dd></div>
<div><dt>Failed</dt><dd>${counts.get('failed') ?? 0}</dd></div>
<div><dt>Duration</dt><dd>${esc(duration(run))}</dd></div>
<div><dt>Pages visited</dt><dd>${map.pages.length}</dd></div>
<div><dt>Browser steps</dt><dd>${map.steps}</dd></div></dl>
${run.summary ? `<div class="card"><h3>Summary</h3><p>${esc(run.summary)}</p></div>` : ''}
<h2>Journey</h2>
${map.pages.length ? `<div class="map">${journeySvg(map)}</div>` : '<p class="muted">No pages were recorded for this run.</p>'}
${rail.length ? `<h2>Step by step</h2><ol class="rail">${rail.join('')}</ol>` : ''}
${findings.join('')}
<footer>Made with Stunt Double Studio · stuntdouble.io</footer>
</main></body></html>`;
}
