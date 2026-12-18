# Reviewing editorial research

For research steps whose approved contract requests topics, Home Lab evaluates the collected result before sealing the handoff. The report travels with the research receipt as `output.researchQuality`. It uses local capture data and earlier review packages. The check makes no extra network or model calls. Existing receipts and workflow definitions stay unchanged.

## Read the signals

- `supported` means the coverage checks found no warnings. A reviewer still needs to confirm the claims, their attribution and their relevance.
- `needs_review` identifies issues to inspect while keeping the approved workflow moving. Look for an index or feed standing in for an article, missing or old publication dates, a failed source request, or uncertain evidence for a particular topic.
- `abstained` ends research without sending the work to a drafting Agent. An empty topic set or explicit `no_change` qualifies. For a contract requiring citations, any topic without cited, nonempty source text also stops the handoff. Explicit blocking questions still take precedence. An unavailable capture or uncaptured citation fails the step separately.

The source counts cover distinct captured and cited URLs. The failure count covers failed page requests. The collector can follow up to two article candidates under each approved entry path. It favors article markup and bookmark links over generic links and skips common archive, category and pagination paths. Redirects stay inside an approved origin and path. Classification is heuristic. Article markup alone does not establish that the source is authoritative.

For a proposed topic, include a title, an angle, a short verbatim evidence excerpt and exact captured URLs in `sourceUrls`. Put citations in the top-level `citations` array as well. A legacy topic can rely on the shared citations, with a warning that their association needs checking. Each explicit topic URL and top-level citation must match a captured page, including in downstream topic drafts. The check does not inspect arbitrary links in prose or artifacts.

## Limits

Publication dates come only from explicit publication metadata on an identified article. Retrieval comes from the capture clock. The report warns about future dates or publication more than 90 days before retrieval. This threshold prompts a timeliness check even when an older source remains useful. Unknown dates remain unknown.

Evidence comparisons ignore case and whitespace. A paraphrase may trigger a warning. A matching quotation can still be misleading out of context. The percentage check covers up to twelve percentage values per topic across its title, angle and evidence. It does not evaluate causality, general factual accuracy or claims in attachments.

Title comparison ignores punctuation, spacing and case. It compares recommendations within the result, against captured article titles and up to 30 entries per captured feed, and against the same step from up to ten earlier review packages in this Domain and workflow. Only accepted or awaiting-review packages qualify. A title match signals possible overlap. A feed may belong to another publisher, and a title change can hide a duplicate.

Run `node --import ./test/fixtures/isolate.mjs --test test/research*.test.mjs` from Home Lab to exercise positive and negative examples with synthetic sources and a temporary journal.
