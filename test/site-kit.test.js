const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { runInNewContext } = require('node:vm');
const {
  EEA_REGIONS,
  isAnalyticsHost,
  isEuropeanTimeZone,
  shouldShowBanner,
  getCookieDomain,
  parseConsentCookie,
  formatConsentCookie
} = require('../rsa-analytics.js');

const blockedAnalyticsHosts = [
  'localhost', 'app.localhost', 'deep.app.localhost', 'LOCALHOST', 'localhost.',
  '127.0.0.0', '127.0.0.1', '127.42.10.8', '127.255.255.255', '0.0.0.0',
  '0.0.0.1', '0.1.2.3', '0.255.255.255',
  '::1', '[::1]', 'printer.local', 'deep.app.local', 'APP.LOCAL.',
  '10.0.0.0', '10.255.255.255', '172.16.0.0', '172.31.255.255',
  '192.168.0.0', '192.168.0.106', '192.168.255.255',
  'deploy-preview-1--academy.netlify.app',
  'deploy-preview-123--academy.netlify.app', 'feature--academy.netlify.app',
  'feature--nested--academy.netlify.app', 'FEATURE--ACADEMY.NETLIFY.APP.', ''
];
const allowedAnalyticsHosts = [
  'rsquaredacademy.com', 'www.rsquaredacademy.com', 'blog.rsquaredacademy.com',
  'docs.rsquaredacademy.com', 'aravindhebbali.com', 'blog.aravindhebbali.com',
  'example.org', 'WWW.EXAMPLE.ORG.', 'academy.netlify.app', 'netlify.app',
  'academy-site.netlify.app', 'feature--academy.example.org',
  'feature--academy.netlify.app.example.org', 'notlocalhost', 'localhost.com',
  'app.local.example.org', 'local', '126.255.255.255', '128.0.0.0', '1.0.0.0',
  '9.255.255.255', '11.0.0.0', '172.15.255.255', '172.32.0.0',
  '192.167.255.255', '192.169.0.0', '8.8.8.8', '2001:db8::1', '[2001:db8::1]'
];
const analyticsSource = readFileSync(require.resolve('../rsa-analytics.js'), 'utf8');

// Every address is exercised as a hostname, including URL-style brackets and zones.
const blockedIPv6Addresses = [
  '::1', '0::1', '0:0:0:0:0:0:0:1', '0000:0000:0000:0000:0000:0000:0000:0001',
  '::0.0.0.1', '::', '0:0:0:0:0:0:0:0', '::0.0.0.0',
  'fe80::', 'fe80::1', 'febf:ffff:ffff:ffff:ffff:ffff:ffff:ffff',
  'fc00::', 'fc12::1', 'fd00::1', 'fdff:ffff:ffff:ffff:ffff:ffff:ffff:ffff'
];
const mappedPrivateIPv4 = [
  '0.0.0.0', '0.1.2.3', '0.255.255.255', '127.0.0.1', '127.255.255.255',
  '10.0.0.0', '10.255.255.255', '172.16.0.0', '172.31.255.255',
  '192.168.0.0', '192.168.255.255'
];
for (const ipv4 of mappedPrivateIPv4) {
  const [a, b, c, d] = ipv4.split('.').map(Number);
  const tail = `${(a * 256 + b).toString(16)}:${(c * 256 + d).toString(16)}`;
  blockedIPv6Addresses.push(`::ffff:${ipv4}`, `::ffff:${tail}`,
    `0:0:0:0:0:ffff:${ipv4}`, `0000:0000:0000:0000:0000:FFFF:${tail}`);
}
const publicIPv6Addresses = [
  '2001:db8::1', '2001:0db8:0000:0000:0000:0000:0000:0001', '2606:4700::1',
  'fe7f:ffff:ffff:ffff:ffff:ffff:ffff:ffff', 'fec0::1', 'fbff::1', 'fe00::1',
  '::2', '::fffe:7f00:1', '::1:ffff:7f00:1',
  '::ffff:1.0.0.0', '::ffff:8.8.8.8', '::ffff:808:808',
  '::ffff:9.255.255.255', '::ffff:b00:0', '::ffff:126.255.255.255',
  '::ffff:8000:0', '::ffff:172.15.255.255', '::ffff:ac20:0',
  '::ffff:192.167.255.255', '::ffff:c0a9:0'
];

// A dependency-free browser fixture: record script insertion, GA commands,
// cookie writes and the existing UI's event handlers without making requests.
function loadAnalytics({ hostname = 'www.rsquaredacademy.com', protocol = 'https:',
  hosts = null, cookie = '', timeZone = 'Europe/London', readyState = 'complete',
  fallbackScript = false, existingGtag = false } = {}) {
  const elements = new Map();
  const listeners = new Map();
  const scripts = [];
  const cookieWrites = [];
  const info = [];
  const warnings = [];
  const externalCalls = [];
  function element(tag) {
    const handlers = new Map();
    return {
      tag, handlers, classList: { add() {}, remove() {} },
      setAttribute() {}, focus() {},
      addEventListener(type, handler) { handlers.set(type, handler); },
      remove() { elements.delete(this.id); },
      set innerHTML(value) {
        this.html = value;
        if (tag === 'aside') {
          for (const id of ['rsa-consent-accept', 'rsa-consent-decline']) {
            elements.set(id, element('button'));
          }
        }
      }
    };
  }
  const script = {
    getAttribute(name) {
      return name === 'data-ga-id' ? 'G-TEST' : name === 'data-ga-hosts' ? hosts : null;
    }
  };
  const document = {
    currentScript: fallbackScript ? null : script,
    querySelector: () => script,
    readyState,
    get cookie() { return cookie; },
    set cookie(value) { cookieWrites.push(value); cookie = value; },
    head: { appendChild(node) { scripts.push(node); } },
    body: { appendChild(node) { elements.set(node.id, node); } },
    createElement: element,
    getElementById: id => elements.get(id) || null,
    addEventListener(type, handler) { listeners.set(type, handler); },
    removeEventListener(type) { listeners.delete(type); }
  };
  const window = { location: { hostname, protocol } };
  if (existingGtag) window.gtag = (...args) => externalCalls.push(args);
  runInNewContext(analyticsSource, {
    window, document,
    console: { info: message => info.push(message), warn: message => warnings.push(message) },
    Intl: { DateTimeFormat: () => ({ resolvedOptions: () => ({ timeZone }) }) },
    setTimeout() {}
  });
  return { window, document, elements, listeners, scripts, cookieWrites, info,
    warnings, externalCalls };
}

function assertAnalyticsSkipped(browser, hostname) {
  assert.strictEqual(browser.window.gtag, undefined);
  assert.strictEqual(browser.window.dataLayer, undefined);
  assert.strictEqual(browser.scripts.length, 0);
  assert.deepStrictEqual(browser.cookieWrites, []);
  assert.deepStrictEqual(browser.info, [
    `rsa-analytics: GA4 skipped on ${hostname} (not a production host)`
  ]);
  assert.deepStrictEqual(browser.warnings, []);
}

describe('Analytics host gate', () => {
  for (const [addresses, allowed] of [[blockedIPv6Addresses, false], [publicIPv6Addresses, true]]) {
    for (const address of addresses) {
      test(`${allowed ? 'allows public' : 'blocks local/private'} IPv6 ${address} in all host forms`, () => {
        for (const spelling of [address, address.toUpperCase()]) {
          for (const zone of ['', '%eth0']) {
            for (const hostname of [`${spelling}${zone}`, `[${spelling}${zone}]`]) {
              for (const protocol of ['http:', 'https:']) {
                assert.strictEqual(isAnalyticsHost(hostname, protocol), allowed, hostname);
                const browser = loadAnalytics({ hostname, protocol });
                if (allowed) {
                  assert.strictEqual(browser.scripts.length, 1, hostname);
                  assert.deepStrictEqual(browser.info, []);
                } else {
                  assertAnalyticsSkipped(browser, hostname);
                  // Even an explicit allow-list cannot enable a denied IPv6 host.
                  assertAnalyticsSkipped(loadAnalytics({ hostname, protocol, hosts: hostname }), hostname);
                }
              }
            }
          }
        }
      });
    }
  }
  for (const hostname of blockedAnalyticsHosts) {
    test(`blocks ${JSON.stringify(hostname)} on HTTP and HTTPS`, () => {
      for (const protocol of ['http:', 'https:']) {
        assert.strictEqual(isAnalyticsHost(hostname, protocol), false);
        assertAnalyticsSkipped(loadAnalytics({ hostname, protocol }), hostname);
      }
    });
  }
  for (const hostname of allowedAnalyticsHosts) {
    test(`allows ${hostname} on HTTP and HTTPS`, () => {
      for (const protocol of ['http:', 'https:']) {
        assert.strictEqual(isAnalyticsHost(hostname, protocol), true);
        const browser = loadAnalytics({ hostname, protocol });
        assert.strictEqual(typeof browser.window.gtag, 'function');
        assert.strictEqual(browser.scripts.length, 1);
        assert.strictEqual(browser.scripts[0].src,
          'https://www.googletagmanager.com/gtag/js?id=G-TEST');
        assert.strictEqual(browser.scripts[0].async, true);
        assert.deepStrictEqual(Array.from(browser.window.dataLayer, args => args[0]),
          ['consent', 'consent', 'js', 'config']);
        assert.deepStrictEqual(browser.info, []);
      }
    });
  }
  test('unknown and malformed address-like hosts retain fail-open behavior', () => {
    for (const hostname of ['intranet', 'staging.example.org', 'fc00.example.org',
      'fe80.example.org', '[fc00::1', 'fc00::1]', 'fc00:::1',
      'fc00:0:0:0:0:0:0:0:1', 'fc00:0:0:0:0:0:1',
      '::ffff:999.1.1.1', '::ffff:7f00:1:2']) {
      assert.strictEqual(isAnalyticsHost(hostname, 'https:'), true, hostname);
    }
  });
  test('blocks file: even with a public hostname', () => {
    for (const hostname of ['', 'www.rsquaredacademy.com']) {
      assert.strictEqual(isAnalyticsHost(hostname, 'file:'), false);
      assertAnalyticsSkipped(loadAnalytics({ hostname, protocol: 'file:' }), hostname);
    }
  });
  test('handles missing or non-string hostnames safely', () => {
    for (const hostname of [null, undefined, 123, '   ']) {
      assert.strictEqual(isAnalyticsHost(hostname, 'https:'), false);
    }
  });
  test('data-ga-hosts permits exact hosts and wildcard subdomains only', () => {
    const hosts = ' A.COM, *.Example.org, , www.rsquaredacademy.com. ';
    for (const fallbackScript of [false, true]) {
      for (const hostname of ['a.com', 'A.COM.', 'sub.example.org',
        'deep.sub.example.org', 'www.rsquaredacademy.com']) {
        const browser = loadAnalytics({ hostname, hosts, fallbackScript });
        assert.strictEqual(browser.scripts.length, 1, hostname);
        assert.deepStrictEqual(browser.info, []);
      }
      for (const hostname of ['b.com', 'sub.a.com', 'example.org', 'badexample.org',
        'sub.example.org.evil.com', 'academy.netlify.app']) {
        assertAnalyticsSkipped(loadAnalytics({ hostname, hosts, fallbackScript }), hostname);
      }
    }
  });
  test('a present but empty allow-list skips all hosts', () => {
    for (const hosts of ['', ' , , ']) {
      assertAnalyticsSkipped(loadAnalytics({ hosts }), 'www.rsquaredacademy.com');
    }
  });
  test('an allow-list cannot enable blocked hosts or file:', () => {
    for (const hostname of blockedAnalyticsHosts) {
      assertAnalyticsSkipped(loadAnalytics({ hostname, hosts: hostname }), hostname);
    }
    assertAnalyticsSkipped(loadAnalytics({ protocol: 'file:',
      hosts: 'www.rsquaredacademy.com' }), 'www.rsquaredacademy.com');
  });
  test('skipped hosts keep Accept, Decline, Escape and opt-out working without writes', () => {
    for (const action of ['accept', 'decline', 'escape', 'optout']) {
      const browser = loadAnalytics({ hostname: '192.168.0.106', readyState: 'loading' });
      assert.strictEqual(browser.elements.has('rsa-consent-banner'), false);
      browser.listeners.get('DOMContentLoaded')();
      assert.strictEqual(browser.elements.has('rsa-consent-banner'), true);
      if (action === 'optout') {
        let prevented = false;
        browser.listeners.get('click')({ target: { closest: () => ({}) },
          preventDefault() { prevented = true; } });
        assert.strictEqual(prevented, true);
        assert.strictEqual(browser.elements.has('rsa-optout-toast'), true);
      } else if (action === 'escape') {
        browser.listeners.get('keydown')({ key: 'Escape' });
      } else {
        browser.elements.get(`rsa-consent-${action}`).handlers.get('click')();
      }
      assert.strictEqual(browser.elements.has('rsa-consent-banner'), false);
      assertAnalyticsSkipped(browser, '192.168.0.106');
    }
  });
  test('skipping respects the existing banner rule and stored choices', () => {
    for (const options of [{ timeZone: 'Asia/Kolkata' },
      { cookie: 'rsa_consent=granted' }, { cookie: 'rsa_consent=denied' }]) {
      const browser = loadAnalytics({ hostname: 'localhost', ...options });
      assert.strictEqual(browser.elements.has('rsa-consent-banner'), false);
      assertAnalyticsSkipped(browser, 'localhost');
    }
  });
  test('skipping never calls an existing gtag', () => {
    const browser = loadAnalytics({ hostname: 'localhost', existingGtag: true });
    browser.elements.get('rsa-consent-accept').handlers.get('click')();
    browser.listeners.get('click')({ target: { closest: () => ({}) }, preventDefault() {} });
    assert.deepStrictEqual(browser.externalCalls, []);
    assert.deepStrictEqual(browser.cookieWrites, []);
    assert.strictEqual(browser.window.dataLayer, undefined);
    assert.strictEqual(browser.scripts.length, 0);
    assert.strictEqual(browser.info.length, 1);
  });
  test('production keeps consent defaults, stored choice, configuration and cookie format', () => {
    const browser = loadAnalytics({ cookie: 'rsa_consent=granted' });
    const commands = JSON.parse(JSON.stringify(browser.window.dataLayer.map(args => [...args])));
    assert.deepStrictEqual(commands[0], ['consent', 'default', {
      analytics_storage: 'denied', ad_storage: 'denied', ad_user_data: 'denied',
      ad_personalization: 'denied', region: EEA_REGIONS, wait_for_update: 500
    }]);
    assert.deepStrictEqual(commands[1], ['consent', 'default', {
      analytics_storage: 'granted', ad_storage: 'denied', ad_user_data: 'denied',
      ad_personalization: 'denied'
    }]);
    assert.deepStrictEqual(commands[2], ['consent', 'update', { analytics_storage: 'granted' }]);
    assert.strictEqual(commands[3][0], 'js');
    assert.deepStrictEqual(commands[4], ['config', 'G-TEST', { cookie_domain: 'auto' }]);
    browser.listeners.get('click')({ target: { closest: () => ({}) }, preventDefault() {} });
    assert.deepStrictEqual(browser.cookieWrites, [
      formatConsentCookie('denied', 'www.rsquaredacademy.com', true)
    ]);
    assert.strictEqual(browser.window.dataLayer.at(-1)[2].analytics_storage, 'denied');
  });
});

describe('Host gate documentation', () => {
  for (const file of ['README.md', 'test/demo.html']) {
    test(`${file} provides reproducible Host gate manual checks`, () => {
      const content = readFileSync(require.resolve(`../${file}`), 'utf8');
      for (const step of ['Host gate', 'npx serve -l 8000',
        'python -m http.server 8000', 'http://localhost:8000/test/demo.html',
        'rsa-analytics: GA4 skipped on localhost (not a production host)',
        'gtag/js', 'data-ga-hosts="localhost"', '127.0.0.1 sitekit.example',
        'http://sitekit.example:8000/test/demo.html', 'data-ga-hosts="other.example"',
        'data-ga-hosts="sitekit.example"']) {
        assert.ok(content.includes(step), `${file} missing manual step: ${step}`);
      }
    });
  }
  test('README explains unknown hosts fail open by design and the strict allow-list option', () => {
    const readme = readFileSync(require.resolve('../README.md'), 'utf8');
    assert.ok(/Unknown hosts \*\*fail open by design\*\*/.test(readme), 'missing fail-open policy');
    assert.ok(/any host not in the deny rules is treated as production/.test(readme), 'missing unknown-host rule');
    assert.ok(/production domains need no configuration/.test(readme), 'missing policy rationale');
    assert.ok(/strict allow-list[^.]*`data-ga-hosts`/.test(readme), 'missing strict allow-list option');
  });
});

describe('site-kit v1.0.0 unit tests', () => {
  describe('EEA region list', () => {
    test('contains exactly 32 country codes (30 EEA + GB + CH)', () => {
      assert.strictEqual(EEA_REGIONS.length, 32);
      // No duplicate entries
      const uniqueSet = new Set(EEA_REGIONS);
      assert.strictEqual(uniqueSet.size, 32);
    });

    test('contains all 27 EU member states', () => {
      const eu27 = [
        'AT', 'BE', 'BG', 'HR', 'CY', 'CZ', 'DK', 'EE', 'FI', 'FR',
        'DE', 'GR', 'HU', 'IE', 'IT', 'LV', 'LT', 'LU', 'MT', 'NL',
        'PL', 'PT', 'RO', 'SK', 'SI', 'ES', 'SE'
      ];
      for (const code of eu27) {
        assert.ok(
          EEA_REGIONS.includes(code),
          `Expected EEA_REGIONS to include EU member state ${code}`
        );
      }
    });

    test('contains EFTA states in EEA (IS, LI, NO)', () => {
      assert.ok(EEA_REGIONS.includes('IS'), 'Expected IS (Iceland) in EEA_REGIONS');
      assert.ok(EEA_REGIONS.includes('LI'), 'Expected LI (Liechtenstein) in EEA_REGIONS');
      assert.ok(EEA_REGIONS.includes('NO'), 'Expected NO (Norway) in EEA_REGIONS');
    });

    test('contains United Kingdom (GB) and Switzerland (CH)', () => {
      assert.ok(EEA_REGIONS.includes('GB'), 'Expected GB in EEA_REGIONS');
      assert.ok(EEA_REGIONS.includes('CH'), 'Expected CH in EEA_REGIONS');
    });

    test('every region is a 2-letter uppercase ISO code', () => {
      for (const code of EEA_REGIONS) {
        assert.match(code, /^[A-Z]{2}$/, `${code} is not a valid 2-letter code`);
      }
    });
  });

  describe('Time zone detection and banner decision', () => {
    test('isEuropeanTimeZone returns true for Europe/* timezones', () => {
      const europeanZones = [
        'Europe/London',
        'Europe/Berlin',
        'Europe/Paris',
        'Europe/Rome',
        'Europe/Madrid',
        'Europe/Warsaw',
        'Europe/Athens',
        'Europe/Amsterdam',
        'Europe/Dublin',
        'Europe/Vienna'
      ];
      for (const tz of europeanZones) {
        assert.strictEqual(isEuropeanTimeZone(tz), true, `Failed for ${tz}`);
      }
    });

    test('isEuropeanTimeZone returns true for Atlantic islands under EEA regulations', () => {
      assert.strictEqual(isEuropeanTimeZone('Atlantic/Canary'), true);
      assert.strictEqual(isEuropeanTimeZone('Atlantic/Madeira'), true);
      assert.strictEqual(isEuropeanTimeZone('Atlantic/Reykjavik'), true);
    });

    test('isEuropeanTimeZone returns false for non-European timezones', () => {
      const nonEuropeanZones = [
        'America/New_York',
        'America/Los_Angeles',
        'America/Chicago',
        'America/Sao_Paulo',
        'Asia/Kolkata',
        'Asia/Tokyo',
        'Asia/Singapore',
        'Australia/Sydney',
        'Africa/Cairo',
        'UTC',
        'Etc/UTC'
      ];
      for (const tz of nonEuropeanZones) {
        assert.strictEqual(isEuropeanTimeZone(tz), false, `Failed for ${tz}`);
      }
    });

    test('isEuropeanTimeZone handles invalid or empty inputs safely', () => {
      assert.strictEqual(isEuropeanTimeZone(''), false);
      assert.strictEqual(isEuropeanTimeZone(null), false);
      assert.strictEqual(isEuropeanTimeZone(undefined), false);
      assert.strictEqual(isEuropeanTimeZone(123), false);
    });

    test('shouldShowBanner shows banner when time zone is European and no choice is stored', () => {
      assert.strictEqual(shouldShowBanner('Europe/London', null), true);
      assert.strictEqual(shouldShowBanner('Europe/Berlin', undefined), true);
      assert.strictEqual(shouldShowBanner('Atlantic/Canary', null), true);
      assert.strictEqual(shouldShowBanner('Atlantic/Madeira', null), true);
      assert.strictEqual(shouldShowBanner('Atlantic/Reykjavik', null), true);
    });

    test('shouldShowBanner does not show banner when non-European time zone', () => {
      assert.strictEqual(shouldShowBanner('America/New_York', null), false);
      assert.strictEqual(shouldShowBanner('Asia/Kolkata', null), false);
      assert.strictEqual(shouldShowBanner('Australia/Sydney', null), false);
      assert.strictEqual(shouldShowBanner('', null), false);
      assert.strictEqual(shouldShowBanner(null, null), false);
    });

    test('shouldShowBanner suppresses banner when a choice is already stored', () => {
      // European timezone, but user already granted consent
      assert.strictEqual(shouldShowBanner('Europe/London', 'granted'), false);
      assert.strictEqual(shouldShowBanner('Europe/Berlin', 'granted'), false);
      assert.strictEqual(shouldShowBanner('Atlantic/Reykjavik', 'granted'), false);

      // European timezone, but user already denied consent
      assert.strictEqual(shouldShowBanner('Europe/London', 'denied'), false);
      assert.strictEqual(shouldShowBanner('Europe/Paris', 'denied'), false);
      assert.strictEqual(shouldShowBanner('Atlantic/Canary', 'denied'), false);
    });
  });

  describe('Cookie domain derivation', () => {
    test('derives .rsquaredacademy.com for rsquaredacademy subdomains and root', () => {
      assert.strictEqual(
        getCookieDomain('blog.rsquaredacademy.com'),
        '.rsquaredacademy.com'
      );
      assert.strictEqual(
        getCookieDomain('www.rsquaredacademy.com'),
        '.rsquaredacademy.com'
      );
      assert.strictEqual(
        getCookieDomain('courses.rsquaredacademy.com'),
        '.rsquaredacademy.com'
      );
      assert.strictEqual(
        getCookieDomain('sub.deep.rsquaredacademy.com'),
        '.rsquaredacademy.com'
      );
      assert.strictEqual(
        getCookieDomain('rsquaredacademy.com'),
        '.rsquaredacademy.com'
      );
    });

    test('derives .aravindhebbali.com for aravindhebbali subdomains and root', () => {
      assert.strictEqual(
        getCookieDomain('www.aravindhebbali.com'),
        '.aravindhebbali.com'
      );
      assert.strictEqual(
        getCookieDomain('blog.aravindhebbali.com'),
        '.aravindhebbali.com'
      );
      assert.strictEqual(
        getCookieDomain('aravindhebbali.com'),
        '.aravindhebbali.com'
      );
    });

    test('returns null (none) for localhost and loopback/IP addresses', () => {
      assert.strictEqual(getCookieDomain('localhost'), null);
      assert.strictEqual(getCookieDomain('127.0.0.1'), null);
      assert.strictEqual(getCookieDomain('::1'), null);
      assert.strictEqual(getCookieDomain('localhost:3000'), null);
      assert.strictEqual(getCookieDomain('127.0.0.1:8080'), null);
    });

    test('returns null for multi-tenant deployment domains', () => {
      assert.strictEqual(getCookieDomain('site.netlify.app'), null);
      assert.strictEqual(getCookieDomain('user.github.io'), null);
      assert.strictEqual(getCookieDomain('app.pages.dev'), null);
    });

    test('handles empty or non-string inputs safely', () => {
      assert.strictEqual(getCookieDomain(''), null);
      assert.strictEqual(getCookieDomain(null), null);
      assert.strictEqual(getCookieDomain(undefined), null);
    });
  });

  describe('Stored-choice cookie parsing and formatting', () => {
    test('parses granted and denied from single cookie strings', () => {
      assert.strictEqual(parseConsentCookie('rsa_consent=granted'), 'granted');
      assert.strictEqual(parseConsentCookie('rsa_consent=denied'), 'denied');
    });

    test('parses rsa_consent when surrounded by other cookies', () => {
      assert.strictEqual(
        parseConsentCookie('user_id=123; rsa_consent=granted; theme=dark'),
        'granted'
      );
      assert.strictEqual(
        parseConsentCookie('rsa_consent=denied; session_token=xyz'),
        'denied'
      );
      assert.strictEqual(
        parseConsentCookie('pref=abc; rsa_consent=denied'),
        'denied'
      );
    });

    test('returns null for missing, malformed or invalid cookie values', () => {
      assert.strictEqual(parseConsentCookie(''), null);
      assert.strictEqual(parseConsentCookie(null), null);
      assert.strictEqual(parseConsentCookie(undefined), null);
      assert.strictEqual(parseConsentCookie('rsa_consent='), null);
      assert.strictEqual(parseConsentCookie('rsa_consent=invalid'), null);
      assert.strictEqual(parseConsentCookie('rsa_consent_backup=granted'), null);
    });

    test('formatConsentCookie constructs valid cookie string with domain and secure on https', () => {
      const cookieStr = formatConsentCookie(
        'granted',
        'blog.rsquaredacademy.com',
        true
      );
      assert.ok(cookieStr.includes('rsa_consent=granted'));
      assert.ok(cookieStr.includes('Path=/'));
      assert.ok(cookieStr.includes('Max-Age=15552000'));
      assert.ok(cookieStr.includes('SameSite=Lax'));
      assert.ok(cookieStr.includes('; Secure'));
      assert.ok(cookieStr.includes('; Domain=.rsquaredacademy.com'));
    });

    test('formatConsentCookie constructs valid cookie without Domain attribute on localhost', () => {
      const cookieStr = formatConsentCookie('denied', 'localhost', false);
      assert.ok(cookieStr.includes('rsa_consent=denied'));
      assert.ok(cookieStr.includes('Path=/'));
      assert.ok(cookieStr.includes('Max-Age=15552000'));
      assert.ok(cookieStr.includes('SameSite=Lax'));
      assert.ok(!cookieStr.includes('Domain='));
      assert.ok(!cookieStr.includes('Secure'));
    });
  });
});
