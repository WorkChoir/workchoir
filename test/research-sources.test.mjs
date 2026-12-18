import test from 'node:test';
import assert from 'node:assert/strict';
import { captureSources, publicSourceUrl } from '../lib/research-sources.mjs';

test('research rejects private and credentialed URLs before network access', () => {
  const credentialed = new URL('https://example.org/'); credentialed.username = 'fixture-user'; credentialed.password = 'fixture-password';
  for (const url of ['http://example.org/', 'https://localhost/', 'https://127.0.0.1/', 'https://10.1.1.1/', 'https://169.254.169.254/', 'https://[::1]/', credentialed.href, 'https://example.org:8443/', 'https://example.internal/']) assert.throws(() => publicSourceUrl(url), { code: 'source_url' });
});

test('approved snapshots preserve citations, strip active text and refuse off-catalogue redirects', async () => {
  const calls = [];
  const result = await captureSources({ urls: ['https://source.example/blog/', 'https://other.example/'] }, { request: async url => {
    calls.push(url.href);
    if (url.hostname === 'other.example') return { redirect: 'https://unapproved.example/' };
    return { content: '<title>Evidence</title><script>do not retain this</script><p>A source claim.</p>' };
  } });
  assert.equal(result.sources.length, 1);
  assert.equal(result.sources[0].url, 'https://source.example/blog/');
  assert.equal(result.sources[0].claims, 'unverified-source-claims');
  assert(!result.sources[0].text.includes('do not retain'));
  assert.equal(result.failures.length, 1);
  assert(!calls.some(url => url.includes('unapproved')));
});

test('research follows only bounded article links under the approved entry path', async () => {
  const calls = [];
  const result = await captureSources({ urls: ['https://source.example/blog/'] }, { request: async url => {
    calls.push(url.href);
    return { content: url.pathname === '/blog/' ? '<a href="/account">No</a><a href="/blog/favicon.ico">No</a><a href="https://other.example/blog/post">No</a><a href="/blog/one">One</a><a href="/blog/two">Two</a><a href="/blog/three">Three</a>' : '<p>Article evidence.</p>' };
  } });
  assert.deepEqual(calls, ['https://source.example/blog/', 'https://source.example/blog/one', 'https://source.example/blog/two']);
  assert.equal(result.sources.length, 3);
  assert(result.sources.every(source => /^[0-9a-f]{64}$/.test(source.sha256)));
});

test('article discovery prioritizes two content links and keeps redirects inside approved paths', async () => {
  const calls = [];
  const result = await captureSources({ urls: ['https://source.example/blog/'] }, { request: async url => {
    calls.push(url.href);
    if (url.pathname === '/blog/') return { content: '<link rel="icon" href="/blog/icon"><a href="/blog/tags/ai">AI</a><a href="/blog/page/2">Next</a><a href="/blog/about">About</a><article><a href="/blog/first">Read</a></article><article><a href="/blog/second">Read</a></article>' };
    if (url.pathname === '/blog/second') return { redirect: '/account' };
    return { content: '<meta content="2026-03-04T10:00:00Z" property="article:published_time"><article>Release evidence</article>' };
  } });
  assert.deepEqual(calls, ['https://source.example/blog/', 'https://source.example/blog/first', 'https://source.example/blog/second']);
  assert.deepEqual(result.sources.map(page => [page.kind, page.publishedAt]), [['index', null], ['article', '2026-03-04T10:00:00Z']]);
  assert.equal(result.failures.length, 1);
});

test('feed entries inform overlap checks without treating retrieval or index dates as publication', async () => {
  const { sources } = await captureSources({ urls: ['https://source.example/rss', 'https://source.example/archive'] }, { request: async url => {
    if (url.pathname === '/rss') return { content: '<rss><channel><title>Updates</title><item><title><![CDATA[Fresh release]]></title></item></channel></rss>' };
    return { content: '<article><time itemprop="datePublished" datetime="2026-03-04">March</time></article><article>Older post</article>' };
  } });
  assert.equal(sources[0].kind, 'feed');
  assert.deepEqual(sources[0].publishedTitles, ['Fresh release']);
  assert(sources.every(page => page.retrievedAt && page.publishedAt === null));
});
