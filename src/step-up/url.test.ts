import { buildStepUpUrl, pathnameOf, toSameOriginPath, toSiteUrl } from './url';

const SITE = 'https://myapp.com';

describe('toSameOriginPath', () => {
  it.each([
    ['/billing', '/billing'],
    ['/billing?tab=cards#top', '/billing?tab=cards#top'],
    ['https://myapp.com/billing?x=1', '/billing?x=1'],
    ['billing', '/billing'],
  ])('keeps the path, query and hash of %s', (value, expected) => {
    expect(toSameOriginPath(value, SITE)).toBe(expected);
  });

  it.each([
    ['an external URL', 'https://evil.com/billing'],
    ['a protocol-relative URL', '//evil.com/billing'],
    ['a backslash URL', '/\\evil.com/billing'],
    ['a backslash-only URL', '\\\\evil.com'],
    ['a URL with credentials for another host', 'https://myapp.com@evil.com/'],
    ['a different port', 'https://myapp.com:8443/billing'],
    ['a different scheme', 'http://myapp.com/billing'],
    ['a javascript: URL', 'javascript:alert(1)'],
    ['a data: URL', 'data:text/html,<script>alert(1)</script>'],
    ['a tab-split protocol-relative URL', '/\t/evil.com'],
  ])('turns %s into /', (_, value) => {
    expect(toSameOriginPath(value, SITE)).toBe('/');
  });

  it.each([null, undefined, ''])('uses / for %s', (value) => {
    expect(toSameOriginPath(value, SITE)).toBe('/');
  });

  it('collapses a leading // in a same-origin path so it can not be read as a host', () => {
    expect(toSameOriginPath('https://myapp.com//evil.com/x', SITE)).toBe('/evil.com/x');
  });

  it('drops a step_up_error from an earlier attempt', () => {
    expect(toSameOriginPath('/billing?tab=1&step_up_error=unmet', SITE)).toBe('/billing?tab=1');
    expect(toSameOriginPath('/billing?step_up_error=unmet', SITE)).toBe('/billing');
  });

  it('uses / for an overly long value', () => {
    expect(toSameOriginPath(`/${'a'.repeat(3000)}`, SITE)).toBe('/');
  });
});

describe('toSiteUrl', () => {
  it('builds an absolute URL on the site and adds the error', () => {
    expect(toSiteUrl('/billing?tab=1', SITE, 'unmet')).toBe('https://myapp.com/billing?tab=1&step_up_error=unmet');
  });

  it('checks the path again', () => {
    expect(toSiteUrl('//evil.com', SITE)).toBe('https://myapp.com/');
    expect(toSiteUrl('https://evil.com/x', SITE, 'unmet')).toBe('https://myapp.com/?step_up_error=unmet');
  });
});

describe('pathnameOf', () => {
  it('ignores the query and hash', () => {
    expect(pathnameOf('/billing?tab=1#x')).toBe('/billing');
  });
});

describe('buildStepUpUrl', () => {
  it('adds the requirement and return path', () => {
    const url = new URL(
      buildStepUpUrl('https://myapp.com/api/auth/step-up', { acr: 'mfa', maxAge: 0, returnTo: '/x' }),
    );
    expect(Object.fromEntries(url.searchParams)).toEqual({ acr: 'mfa', max_age: '0', return_to: '/x' });
  });

  it('adds auto and fallback only for protect()', () => {
    const url = new URL(
      buildStepUpUrl('https://myapp.com/api/auth/step-up', { maxAge: 60, returnTo: '/x', fallback: '/', auto: true }),
    );
    expect(Object.fromEntries(url.searchParams)).toEqual({ max_age: '60', return_to: '/x', auto: '1', fallback: '/' });
  });
});
