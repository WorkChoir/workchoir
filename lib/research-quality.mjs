import { AppError } from './store.mjs';

export const topicResearch = step => step.capabilities.includes('research.read') && step.outputContract.requiredFields.includes('topics');

const text = value => typeof value === 'string' ? value.trim() : '';
const normalize = value => text(value).normalize('NFKC').toLowerCase().replace(/\s+/g, ' ');
const titleKey = title => normalize(title).replace(/[^\p{Letter}\p{Number}]+/gu, ' ').trim();
const topicTitle = topic => titleKey(typeof topic === 'string' ? topic : topic?.title);
const millisecondsPerDay = 86_400_000;

function capturedPages(urls, byUrl) {
  if (!Array.isArray(urls) || urls.length > 100 || urls.some(url => !byUrl.has(url))) {
    throw new AppError(422, 'unverified_citation', 'Cite only exact URLs in the captured sources, including each topic’s source URLs.');
  }
  return [...new Set(urls)].map(url => byUrl.get(url));
}

// Also check follow-up proposals and drafts against the inherited capture.
// Never resolve a URL supplied by an Agent.
export function checkCitations(result, captured, step) {
  const byUrl = new Map(captured.sources.map(page => [page.url, page]));
  if (result.citations !== undefined && !Array.isArray(result.citations)) throw new AppError(422, 'invalid_result', 'Citations must be an array.');
  if (Array.isArray(result.topics) && result.topics.length > step.outputContract.maxTopics) throw new AppError(422, 'invalid_result', 'Topic count exceeds the approved bound.');
  const global = capturedPages((result.citations ?? []).map(item => item?.url), byUrl);
  const perTopic = step.outputContract.requiredFields.includes('topics') && Array.isArray(result.topics)
    ? result.topics.map(topic => capturedPages(topic?.sourceUrls === undefined ? [] : topic.sourceUrls, byUrl)) : [];
  return { global, perTopic };
}

const percentage = /\b\d{1,8}(?:[.,]\d{1,6})?\s?%/g;
const compact = number => number.replace(/\s/g, '');

function checkClaims(topic, pages, flags) {
  const evidence = normalize(topic?.evidence);
  const claims = [typeof topic === 'string' ? topic : topic?.title, topic?.angle, evidence].map(text).join(' ');
  const percentages = claims.match(percentage) ?? [];
  if (percentages.length > 12) flags.push('Too many percentage claims to check automatically.');
  const unmatched = new Set(percentages.slice(0, 12).map(compact));
  const quote = evidence.replace(/^["“]|["”]$/g, '').trim();
  let matched = false;
  for (const page of pages) {
    if ((!quote || matched) && !unmatched.size) break;
    const excerpt = normalize(page.text);
    if (quote && excerpt.includes(quote)) matched = true;
    if (unmatched.size) for (const [number] of excerpt.matchAll(percentage)) {
      unmatched.delete(compact(number));
      if (!unmatched.size) break;
    }
  }
  if (!quote) flags.push('No textual evidence supplied for this topic. Check the original sources.');
  else if (!matched) flags.push('Evidence does not match the captured text verbatim. Check paraphrases and attribution.');
  if (unmatched.size) flags.push('A percentage in this topic was not found in the cited text.');
}

// Deterministic evidence signals only. The source and its claims remain unverified.
// Use the sealed capture clock, never wall time or an Agent's observedAt field.
export function assessResearch(result, captured, references, priorTopics = [], requireCitations = true) {
  const { global, perTopic } = references;
  const cited = [...new Set([...global, ...perTopic.flat()])];
  const articles = cited.filter(page => page.kind === 'article');
  const dated = cited.filter(page => Number.isFinite(Date.parse(page.publishedAt)));
  const warnings = [];
  if (captured.failures?.length) warnings.push('Some source requests failed. Research coverage is incomplete.');
  if (cited.length && !articles.length) warnings.push('No cited page was identified as an article. Check listings, feeds and unknown pages.');
  if (dated.length < cited.length) warnings.push('Publication dates are missing for some citations. Retrieval time does not establish freshness.');
  const ages = dated.map(page => (Date.parse(page.retrievedAt ?? captured.capturedAt) - Date.parse(page.publishedAt)) / millisecondsPerDay);
  if (ages.some(days => days > 90)) warnings.push('A source was published more than 90 days before capture. Check time-sensitive claims.');
  if (ages.some(days => days < 0)) warnings.push('A publication date is later than retrieval. Check the source metadata.');

  const published = new Set(captured.sources.flatMap(page => page.kind === 'article' ? [page.title] : page.publishedTitles ?? []).map(titleKey));
  const recent = new Set(priorTopics.map(topicTitle));
  const seen = new Set();
  let insufficient = false;
  const topics = result.topics.map((topic, index) => {
    const flags = [];
    const key = topicTitle(topic);
    if (!key) flags.push('No recognizable topic title. Check for overlap manually.');
    else {
      if (seen.has(key)) flags.push('Repeats a title in this result.');
      if (recent.has(key)) flags.push('Matches a recent recommendation from this workflow.');
      if (published.has(key)) flags.push('Matches a captured article or feed title. Check for published overlap.');
      seen.add(key);
    }
    const pages = perTopic[index].length ? perTopic[index] : global;
    if (!pages.some(page => text(page.text))) {
      flags.push('No captured source text supports this topic.');
      insufficient = true;
    } else {
      if (!perTopic[index].length) flags.push('Only shared citations are available. Confirm which source supports this topic.');
      if (!pages.some(page => page.kind === 'article')) flags.push('No identified article for this topic.');
      checkClaims(topic, pages, flags);
    }
    return { index: index + 1, flags };
  });
  const abstain = result.status === 'no_change' || !topics.length || (requireCitations && insufficient);
  if (!topics.length) warnings.push('No useful topics were proposed.');
  if (insufficient && requireCitations) warnings.push('No handoff. Every recommendation needs a citation with captured text.');
  const review = warnings.length || topics.some(topic => topic.flags.length);
  return { verdict: abstain ? 'abstained' : review ? 'needs_review' : 'supported',
    capturedPages: captured.sources.length, failedPages: captured.failures?.length ?? 0, citedPages: cited.length,
    articleCitations: articles.length, datedCitations: dated.length, warnings, topics };
}
