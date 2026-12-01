import { describe, expect, it } from 'vitest';
import { readHtml } from './html-tags.js';
import { inspectMetadata } from './inspect-metadata.js';
import { mockPage, rulesFound } from './seo-page.mock.js';
import { brokenSocialHead, crowdedHints, englishCareer, imagePreloadPair } from './seo-pages.mock.js';

describe('inspectMetadata', () => {
  it('should find nothing on a page that follows every rule', () => {
    expect(inspectMetadata(mockPage(englishCareer), 'never')).toEqual([]);
  });

  it('should block too many preconnects, an SVG share image and a second high-priority resource', () => {
    const extra = `${crowdedHints}${brokenSocialHead}<link rel="preload" as="font" href="f.woff2" fetchpriority="high">`;

    expect(rulesFound(inspectMetadata(mockPage(englishCareer, extra), 'never'))).toEqual(['BLOCK SEO01', 'BLOCK SEO03', 'BLOCK SEO04']);
  });

  it('should block a title that repeats the h1', () => {
    const issues = inspectMetadata(mockPage({ ...englishCareer, title: 'A frontend career' }), 'never');

    expect(issues.map(({ message }) => message)).toEqual(['The title and the h1 are identical ("A frontend career").']);
  });

  it('should block canonical and hreflang URLs that break the trailing-slash policy', () => {
    const issues = inspectMetadata(mockPage(englishCareer), 'always');

    expect(new Set(rulesFound(issues))).toEqual(new Set(['BLOCK SEO11']));
  });

  it('should accept fetchpriority high on image preloads with exclusive media', () => {
    const page = { route: '/en', filePath: 'a.html', document: readHtml(imagePreloadPair(' media="(max-width: 767px)"', ' media="(min-width: 768px)"')) };

    expect(rulesFound(inspectMetadata(page, 'never')).filter((rule) => rule.endsWith('SEO03'))).toEqual([]);
  });

  it('should block fetchpriority high on image preloads that share a viewport', () => {
    const page = { route: '/en', filePath: 'a.html', document: readHtml(imagePreloadPair(' media="(max-width: 800px)"', ' media="(min-width: 768px)"')) };

    expect(rulesFound(inspectMetadata(page, 'never')).filter((rule) => rule.endsWith('SEO03'))).toEqual(['BLOCK SEO03']);
  });
});
