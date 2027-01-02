import { digest } from './store.mjs';
import { publicSourceUrl, readPublicArticle, requestPublic } from './research-sources.mjs';

// The same decision is used for a rehearsal and for a live observation. A
// healthy build cannot substitute for either the page or its provenance.
export function webVerdict({ content, deployment, requireRevision }) {
  if (requireRevision && deployment === 'mismatch') return {
    status: 'mismatch', reason: 'Production does not contain the expected revision.',
    nextAction: 'Inspect the production alias and rollout before preparing another patch.'
  };
  if (content === 'mismatch') return {
    status: 'mismatch', reason: 'The public heading differs from the expected result.',
    nextAction: deployment === 'match' ? 'Check routing, rendering and caches for the deployed version.'
      : 'Check which deployment is serving this page.'
  };
  if (content !== 'match') return {
    status: 'unknown', reason: 'The page could not be verified.', nextAction: 'Confirm the URL, heading and read access, then check again.'
  };
  if (requireRevision && deployment !== 'match') return {
    status: 'unknown', reason: 'The heading matches. The deployed revision is unconfirmed.',
    nextAction: 'Check the merge, deployment record and read access.'
  };
  return {
    status: 'match', reason: requireRevision ? 'The heading and deployed revision match.' : 'The heading matches. This check covers content only.',
    nextAction: 'Review the observation alongside the remaining criteria.'
  };
}

const sha = value => typeof value === 'string' && /^[a-f0-9]{40}$/.test(value);
const positive = value => Number.isSafeInteger(value) && value > 0;
const sameRepo = (a, b) => typeof a === 'string' && a.toLowerCase() === b.toLowerCase();
const sameHost = (value, target) => {
  try { return publicSourceUrl(value).origin === new URL(target).origin; } catch { return false; }
};
const normalized = text => text.replace(/\s+/gu, ' ').trim();

async function capture(html, url, expected) {
  // Render the exact bytes that passed the public HTTPS guard. Chromium
  // receives no network, user profile, service workers, scripts or cookies.
  const { chromium } = await import('playwright');
  const browser = await chromium.launch({ timeout: 10_000 });
  try {
    const context = await browser.newContext({ javaScriptEnabled: false, serviceWorkers: 'block', offline: true });
    const page = await context.newPage();
    page.setDefaultTimeout(5000);
    await context.route('**/*', route => {
      const r = route.request();
      if (r.url() !== url || r.resourceType() !== 'document' || r.frame() !== page.mainFrame()) return route.abort();
      return route.fulfill({ contentType: 'text/html; charset=utf-8', body: html,
        headers: { 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'none'; base-uri 'none'" } });
    });
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    const images = [];
    let content = 'match';
    for (const width of [390, 1280]) {
      await page.setViewportSize({ width, height: 900 });
      const heading = page.getByRole('heading', { level: 1 });
      if (page.url() !== url || await heading.count() !== 1 || !await heading.isVisible() ||
          await page.getByRole('heading', { level: 1, name: expected, exact: true }).count() !== 1 ||
          normalized(await heading.innerText()) !== expected || !await heading.evaluate(node => {
            if (!node.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false;
            const rect = node.getBoundingClientRect();
            const top = node.ownerDocument.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
            return top && node.contains(top);
          })) content = 'mismatch';
      const bytes = await page.screenshot({ type: 'jpeg', quality: 72, animations: 'disabled', timeout: 5000 });
      if (bytes.length > 700_000) throw new Error('Capture exceeds the storage limit.');
      images.push({ width, sha256: digest(bytes), content: bytes.toString('base64') });
    }
    return { content, images };
  } finally { await browser.close(); }
}

// HTTP checks verify source text only. If inline styling can hide the
// heading, defer to a rendered capture or an owner's observation.
function possiblyHidden(html) {
  const hidden = /(?:left|top|right|bottom)\s*:\s*-|display\s*:\s*none|visibility\s*:\s*(?:collapse|hidden)|opacity\s*:\s*0(?:\.0+)?\s*(?:!important|[;}"]|$)/i;
  if (Array.from(html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi), match => match[1]).some(css => hidden.test(css))) return true;
  const stack = [];
  let inside = false;
  for (const [tag, close, name] of html.matchAll(/<(\/?)([a-z][a-z0-9:-]*)\b[^<>]*>/gi)) {
    const type = name.toLowerCase();
    if (close) {
      if (type === 'h1') return false;
      const index = stack.findLastIndex(item => item.type === type);
      if (index >= 0) stack.length = index;
    } else {
      const invisible = /\s(?:hidden\b|aria-hidden\s*=\s*["']?true)/i.test(tag) || hidden.test(tag);
      if (type === 'h1') {
        inside = true;
        if (stack.some(item => item.invisible)) return true;
      }
      if (inside && invisible) return true;
      if (!/^(area|base|br|col|embed|hr|img|input|link|meta|param|source|track|wbr)$/.test(type)) stack.push({ type, invisible });
    }
  }
  return true;
}

export async function readHeading(target, expected, readPage) {
  const { url } = target;
  try {
    const signal = AbortSignal.timeout(15_000);
    const page = readPage ? await readPage(url, { signal }) : await requestPublic(publicSourceUrl(url), { signal });
    const html = page.html ?? page.content;
    if (page.redirect || (readPage && page.status !== 200) || !html || Buffer.byteLength(html) > 512_000 ||
        (page.url && page.url !== url) || (!readPage && !/^text\/html\b/i.test(page.contentType))) return { content: 'unknown' };
    // Exclude non-content trees before using the existing canonical/heading
    // extractor. Multiple H1s and client-rendered pages need manual evidence.
    const clean = html.replace(/<!--[\s\S]*?-->/g, ' ')
      .replace(/<(script|noscript|template|textarea|title)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ');
    if ((clean.match(/<h1\b/gi)?.length ?? 0) !== 1 || /<meta\b[^>]*http-equiv\s*=\s*["']?refresh/i.test(clean)) return { content: 'unknown' };
    const source = await readPublicArticle(url, { wholePage: true, request: async () => ({ content: clean, contentType: 'text/html' }) });
    if (target.browser) return { ...await capture(html, url, expected), pageDigest: digest(html) };
    if (possiblyHidden(clean)) return { content: 'unknown' };
    return { content: normalized(source.title) === expected ? 'match' : 'mismatch', pageDigest: digest(html) };
  } catch {
    // Do not persist HTML, private filesystem paths, network or browser errors.
    return { content: 'unknown' };
  }
}

// Each request is an authenticated GET to the single GitHub repository
// selected in host configuration. Return only constrained receipt fields.
async function githubEvidence({ github, target, repository, merge, number, vercel }) {
  const read = async path => {
    try { return (await github.request('repos/' + repository + '/' + path)).value; }
    catch { return null; }
  };
  const observations = {};
  if (number) {
    const pr = await read('pulls/' + number);
    if (pr?.number === number && pr.merged === true && pr.base?.ref === 'main' &&
        sameRepo(pr.base.repo?.full_name, repository) && sha(pr.merge_commit_sha)) {
      observations.pullNumber = number;
      merge = pr.merge_commit_sha;
    }
  }
  if (sha(merge)) {
    observations.expectedSha = merge;
    const runs = await read('actions/runs?head_sha=' + merge + '&per_page=5');
    const run = runs?.workflow_runs?.find?.(item => item.head_sha === merge && positive(item.id) &&
      sameRepo(item.repository?.full_name, repository));
    if (run) {
      observations.runId = run.id;
      observations.build = ['success', 'failure', 'skipped', 'cancelled'].includes(run.conclusion) ? run.conclusion : 'unconfirmed';
    }
  }
  const deployments = await read('deployments?environment=' + encodeURIComponent(target.environment) + '&per_page=1');
  const rollout = deployments?.[0];
  let served;
  if (positive(rollout?.id) && rollout.environment === target.environment && sha(rollout.sha)) {
    const status = (await read('deployments/' + rollout.id + '/statuses?per_page=1'))?.[0];
    observations.deploymentId = rollout.id;
    observations.deploymentSha = rollout.sha;
    observations.rollout = ['success', 'failure', 'error', 'inactive', 'pending', 'in_progress', 'queued'].includes(status?.state)
      ? status.state : 'unconfirmed';
    if (observations.rollout === 'success' && sameHost(status.environment_url, target.url)) served = rollout.sha;
  }
  if (target.pages) {
    const site = await read('pages');
    const latest = await read('pages/builds/latest');
    observations.pages = latest?.status === 'built' ? 'built' : 'unconfirmed';
    // A GitHub Pages build is evidence of a build. It does not by itself
    // supersede a deployment receipt for a newer or different revision.
    if (sameHost(site?.html_url, target.url) && observations.pages === 'built' && sha(latest.commit)) {
      observations.pagesSha = latest.commit;
      if (served !== latest.commit) served = undefined;
    } else served = undefined;
  }
  if (target.toolId) {
    served = undefined;
    if (vercel && sameHost(vercel.productionUrl, target.url)) {
      observations.alias = vercel.deploymentId;
      observations.aliasState = vercel.status;
      if (vercel.status === 'READY' && sha(vercel.revision)) served = vercel.revision;
    }
  }
  let deployment = 'unknown';
  if (served) observations.servedSha = served;
  if (served && sha(merge)) {
    if (merge === served) deployment = 'match';
    else {
      const compared = await read('compare/' + merge + '...' + served + '?per_page=1');
      if (compared?.base_commit?.sha === merge && sha(compared.merge_base_commit?.sha)) {
        if (compared.status === 'ahead' && compared.merge_base_commit.sha === merge) deployment = 'match';
        if (['behind', 'diverged'].includes(compared.status) && compared.merge_base_commit.sha !== merge) deployment = 'mismatch';
      }
    }
  }
  return { ...observations, deployment };
}

export async function checkWeb({ target, check, github, repository, teamTools, merge, readPage }) {
  const facts = { deployment: 'unknown' };
  if (check.requireRevision) {
    let vercel;
    if (target.toolId) {
      try {
        const receipt = await teamTools.read(check.domainId, check.agentId, { id: target.toolId, revision: check.grantRevision });
        vercel = receipt.values;
      } catch { /* Missing access or provider evidence cannot prove deployment. */ }
    }
    Object.assign(facts, await githubEvidence({ github, target, repository, merge, number: check.pullNumber, vercel }));
  }
  const { images, ...page } = await readHeading(target, check.expected, readPage);
  Object.assign(facts, page);
  return { ...webVerdict({ ...facts, requireRevision: check.requireRevision }), facts, images };
}
