import https from 'node:https';
import { lookup } from 'node:dns/promises';
import { BlockList, isIPv4 } from 'node:net';
import { createHash } from 'node:crypto';
import { AppError } from './store.mjs';

export const sourceCatalog = [
  { name: 'OpenAI', url: 'https://openai.com/news/' },
  { name: 'Anthropic Engineering', url: 'https://www.anthropic.com/engineering' },
  { name: 'Docker', url: 'https://www.docker.com/blog/' },
  { name: 'GitHub Engineering', url: 'https://github.blog/engineering/' },
  { name: 'AWS AI/ML', url: 'https://aws.amazon.com/blogs/machine-learning/' },
  { name: 'Temporal', url: 'https://temporal.io/blog' },
  { name: 'Kubernetes', url: 'https://kubernetes.io/blog/' }
];
const blocked = new BlockList();
for (const [network, bits] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4]]) blocked.addSubnet(network, bits);
export function publicSourceUrl(value) {
  let url; try { url = new URL(value); } catch { throw new AppError(422, 'source_url', 'Research sources must be valid public HTTPS URLs.'); }
  if (url.protocol !== 'https:' || url.username || url.password || (url.port && url.port !== '443') || url.hash || /^(localhost|.*\.localhost|.*\.local|.*\.internal)$/i.test(url.hostname) || url.hostname.startsWith('[') || (isIPv4(url.hostname) && blocked.check(url.hostname))) throw new AppError(422, 'source_url', 'Research cannot access local, credentialed or non-HTTPS destinations.');
  return url;
}
function plainText(html) {
  return html.replace(/<(script|style|noscript)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]*>/g, ' ').replace(/&(?:nbsp|amp|lt|gt|quot|#39);/g, match => ({ '&nbsp;': ' ', '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'" })[match]).replace(/\s+/g, ' ').trim();
}
// Publication metadata is a claim made by the source. Never substitute a
// retrieval timestamp or a card's date on a listing for a publication date.
function pageMetadata(html) {
  const feed = /<(?:rss|feed|rdf:RDF)\b/i.test(html);
  const count = html.match(/<article\b/gi)?.length ?? 0;
  const tags = html.match(/<(?:meta|time)\b[^>]{1,2048}>/gi) ?? [];
  const isArticle = tags.some(tag => /\bproperty=["']og:type["']/i.test(tag) && /\bcontent=["']article["']/i.test(tag));
  const dateTag = tags.find(tag => /\b(?:property|name|itemprop)=["'](?:article:published_time|datePublished)["']/i.test(tag));
  const date = dateTag?.match(/\b(?:content|datetime)=["']([^"']+)["']/i)?.[1];
  const kind = feed ? 'feed' : count > 1 && !isArticle ? 'index' : isArticle || count === 1 || dateTag ? 'article' : 'unknown';
  const publishedAt = kind === 'article' && /^\d{4}-\d{2}-\d{2}(?:T.+(?:Z|[+-]\d\d:\d\d))?$/i.test(date) && Number.isFinite(Date.parse(date)) ? date : null;
  const publishedTitles = [];
  if (feed) {
    for (const entry of html.split(/<(?:item|entry)\b/i, 31).slice(1)) {
      const title = entry.match(/<title\b[^>]*>([\s\S]{1,512}?)<\/title>/i)?.[1];
      if (title) publishedTitles.push(plainText(title.replace(/^<!\[CDATA\[|\]\]>$/g, '')).slice(0, 250));
    }
  }
  return { kind, publishedAt, ...(publishedTitles.length ? { publishedTitles } : {}) };
}
function underRoot(url, root) {
  const stem = root.pathname.replace(/\/$/, '');
  return url.origin === root.origin && (url.pathname === stem || url.pathname.startsWith(stem + '/'));
}
function articleLinks(html, url, seen) {
  const links = new Map();
  let scanned = 0, inArticle = false;
  for (const match of html.matchAll(/<\/?article\b|<a\s[^>]{1,2048}>/gi)) {
    if (++scanned > 512) break;
    if (/^<\/?article/i.test(match[0])) { inArticle = match[0][1] !== '/'; continue; }
    const href = match[0].match(/\shref\s*=\s*["']([^"'#]+)["']/i)?.[1];
    if (!href) continue;
    let candidate; try { candidate = publicSourceUrl(new URL(href, url).href); } catch { continue; }
    if (!underRoot(candidate, url) || candidate.pathname.replace(/\/$/, '') === url.pathname.replace(/\/$/, '') || candidate.search || seen.has(candidate.href)) continue;
    if (/\.(?:png|jpe?g|svg|ico|webp|gif|woff2?|ttf|pdf|zip|css|js|xml|json)$/i.test(candidate.pathname)) continue;
    const path = candidate.pathname.slice(url.pathname.replace(/\/$/, '').length);
    if (/^\/(?:tags?|categor(?:y|ies)|archives?|authors?|page|feed|rss|search|topics?|index)(?:\/|\.|$)/i.test(path)) continue;
    const score = inArticle || /\brel=["']bookmark["']/i.test(match[0]) ? 2 : /\/20\d\d\/\d\d\/|[\w]+-[\w]+-/.test(path) ? 1 : 0;
    links.set(candidate.href, Math.max(score, links.get(candidate.href) ?? 0));
  }
  return [...links].sort((a, b) => b[1] - a[1]).slice(0, 2).map(([href]) => href);
}
export async function requestPublic(url, { signal, resolver = lookup, maximum = 512_000 } = {}) {
  const addresses = await resolver(url.hostname, { family: 4, all: true });
  if (!addresses.length || addresses.some(item => !isIPv4(item.address) || blocked.check(item.address))) throw new AppError(422, 'source_private_address', 'A research destination resolved to a nonpublic address.');
  // Pin the validated address in this connection: a second DNS lookup cannot rebind it.
  return new Promise((resolve, reject) => {
    const request = https.get(url, { signal, timeout: 12_000, lookup: (_host, options, callback) => callback(null, options.all ? [{ address: addresses[0].address, family: 4 }] : addresses[0].address, 4), headers: { Accept: 'text/html,application/rss+xml,application/atom+xml,text/plain', 'User-Agent': 'HomeLabResearch/0.1' } }, response => {
      const location = response.headers.location;
      if (response.statusCode >= 300 && response.statusCode < 400 && location) { response.resume(); resolve({ redirect: location }); return; }
      if (response.statusCode !== 200 || !/^(text\/|application\/(?:rss\+xml|atom\+xml|xml|json))/.test(response.headers['content-type'] ?? '')) {
        response.resume();
        const error = new AppError(502, 'source_unavailable', `Research source returned ${response.statusCode} or an unsupported document type.`);
        error.statusCode = response.statusCode;
        reject(error);
        return;
      }
      const chunks = []; let bytes = 0;
      response.on('data', chunk => { bytes += chunk.length; if (bytes > maximum) response.destroy(new AppError(413, 'source_too_large', 'Research source exceeds the snapshot limit.')); else chunks.push(chunk); });
      response.on('error', reject); response.on('end', () => resolve({ content: Buffer.concat(chunks).toString('utf8'), contentType: response.headers['content-type'] }));
    });
    request.on('timeout', () => request.destroy(new AppError(504, 'source_timeout', 'Research source timed out.'))); request.on('error', reject);
  });
}
export async function captureSources(sourcePolicy, { signal, request = requestPublic } = {}) {
  const urls = [...new Set(sourcePolicy?.urls ?? [])];
  if (!urls.length || urls.length > 50) throw new AppError(422, 'sources_required', 'Approve one to fifty research sources in the workflow.');
  const roots = urls.map(publicSourceUrl);
  const sources = [], failures = [], seen = new Set();
  const capture = async (initial, discover) => {
    let url = initial, response;
    for (let redirect = 0; redirect <= 3; redirect++) {
      if (!roots.some(root => underRoot(url, root))) throw new AppError(422, 'source_redirect', 'A source redirected outside the approved catalogue.');
      response = await request(url, { signal });
      if (!response.redirect) break;
      url = publicSourceUrl(new URL(response.redirect, url).href);
      if (redirect === 3) throw new AppError(422, 'source_redirect', 'Research source exceeded the redirect limit.');
    }
    if (seen.has(url.href)) return []; seen.add(url.href);
    const html = response.content.replace(/<(script|style|noscript)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ');
    const text = plainText(html).slice(0, 40_000);
    const metadata = pageMetadata(html);
    const links = discover ? articleLinks(html, url, seen) : [];
    if (metadata.kind === 'unknown' && links.length) metadata.kind = 'index';
    sources.push({ url: url.href, title: plainText(html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? url.hostname).slice(0, 250), text, ...metadata, sha256: createHash('sha256').update(response.content).digest('hex'), retrievedAt: new Date().toISOString(), evidenceType: 'source-snapshot', claims: 'unverified-source-claims' });
    return links;
  };
  for (const root of roots) {
    if (signal?.aborted) throw signal.reason ?? new Error('Research canceled.');
    try {
      const links = await capture(root, true);
      for (const link of links) { try { await capture(new URL(link), false); } catch (error) { failures.push({ url: link, message: error.message }); } }
    } catch (error) { failures.push({ url: root.href, message: error.message }); }
  }
  if (!sources.length) throw new AppError(502, 'research_unavailable', 'No approved source could be captured. Research cannot proceed without evidence.');
  return { capturedAt: new Date().toISOString(), sources, failures };
}

// A publication receipt must come from the precise configured production page.
// Do not follow redirects, discover adjacent articles or accept a feed entry.
export async function readPublicArticle(value, { signal, request = requestPublic, wholePage = false } = {}) {
  const url = publicSourceUrl(value);
  const { content, contentType, redirect } = await request(url, { signal });
  if (redirect || !/^text\/html\b/i.test(contentType ?? '') || !content) {
    throw new AppError(422, 'publication_unconfirmed', 'The public article has not been verified.');
  }
  const clean = content.replace(/<!--[\s\S]*?-->/g, ' ').replace(/<(script|style|noscript)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ');
  // A landing page can use <article> for its cards. Its single H1 often
  // sits outside them. Editorial reads stay scoped to the article itself.
  const article = wholePage ? clean : clean.match(/<article\b[^>]*>([\s\S]*?)<\/article>/i)?.[1] ?? clean;
  const entities = { rsquo: '’', lsquo: '‘', ldquo: '“', rdquo: '”', ndash: '–', mdash: '—', hellip: '…', apos: "'" };
  const decode = html => plainText(html)
    .replace(/&([a-z]+);/g, (entity, name) => Object.hasOwn(entities, name) ? entities[name] : entity)
    .replace(/&#(x[0-9a-f]{1,6}|\d{1,7});/gi, (entity, n) => {
      const code = /^x/i.test(n) ? parseInt(n.slice(1), 16) : Number(n);
      return code >= 32 && code <= 0x10ffff ? String.fromCodePoint(code) : entity;
    });
  const title = decode(article.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i)?.[1] ?? '');
  const canonical = clean.match(/<link\b(?=[^>]*\brel=["']?canonical\b)[^>]*>/i)?.[0]?.match(/\bhref=["']?([^\s"'>]+)/i)?.[1];
  if (!title || title.length > 500 || (canonical && new URL(canonical, url).href !== url.href)) {
    throw new AppError(422, 'publication_unconfirmed', 'Expected a published page with a matching canonical URL and heading.');
  }
  return { url: url.href, title, text: decode(article).slice(0, 40000), retrievedAt: new Date().toISOString(), sha256: createHash('sha256').update(content).digest('hex') };
}
