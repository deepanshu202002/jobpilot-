import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PolicyGuard } from '@jobpilot/core';
import { detectSecurityWall } from '@jobpilot/apply';
import {
  CUTTSHORT_SELECTORS,
  GENERIC_BOARD_SELECTORS,
  LINKEDIN_SELECTORS,
  ListCollector,
  NAUKRI_SELECTORS,
  SelectorDriftError,
  type SiteCollectorConfig,
  type SiteSelectors,
  checkPageChallengeOrExpired,
  extractCardsFromDomSpec,
} from '@jobpilot/sources';

const MOCK_SELECTORS: SiteSelectors = {
  card: '.job-card',
  skeleton: '.skeleton-card, [aria-busy="true"]',
  loadMoreButton: '#load-more',
  idAttr: 'data-job-id',
  title: '.job-title',
  company: '.job-company',
  location: '.job-location',
  postedTime: '.job-posted',
  link: 'a.job-link',
  description: '.job-snippet',
};

function renderCardsHtml(start: number, count: number): string {
  return Array.from({ length: count }, (_, idx) => {
    const id = start + idx;
    return `
      <article class="job-card" data-job-id="job-${id}" style="height:120px;margin-bottom:12px;border:1px solid #ccc;padding:8px;">
        <a class="job-link" href="/jobs/${id}"><span class="job-title">Engineer ${id}</span></a>
        <div class="job-company">Company ${id}</div>
        <div class="job-location">Bengaluru</div>
        <div class="job-posted">2 hours ago</div>
        <div class="job-snippet">TypeScript and Playwright automation</div>
      </article>
    `;
  }).join('\n');
}

describe('ListCollector & Pacer Playwright E2E + Fixture Regressions', () => {
  let server: http.Server;
  let baseUrl = '';
  let browser: Browser;

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      const reqUrl = new URL(req.url ?? '/', 'http://127.0.0.1');
      if (reqUrl.pathname === '/rate-limited') {
        res.writeHead(429, { 'Content-Type': 'text/html' });
        res.end('<html><body><h1>429 Too Many Requests</h1></body></html>');
        return;
      }
      if (reqUrl.pathname === '/slow') {
        setTimeout(() => {
          res.writeHead(200, { 'Content-Type': 'text/html' });
          res.end(`<html><body>${renderCardsHtml(1, 2)}</body></html>`);
        }, 900);
        return;
      }
      if (reqUrl.pathname === '/challenge') {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end(`
          <html><body>
            <div class="g-recaptcha" style="width:300px;height:80px;border:1px solid red;">Please verify you are human</div>
          </body></html>
        `);
        return;
      }
      if (reqUrl.pathname === '/naukri-hidden-captcha') {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end(`
          <html><body>
            <iframe src="https://www.google.com/recaptcha/api2/anchor?k=hidden" style="width:0px;height:0px;display:none;"></iframe>
            <div class="srp-jobtuple-wrapper" data-job-id="90001">
              <a class="title" href="/job-listings-backend-90001">Senior Backend Dev</a>
              <a class="comp-name">NaukriTest Co</a>
              <span class="locWdth">Bengaluru</span>
              <span class="job-post-day">1 Day Ago</span>
            </div>
            <div class="srp-jobtuple-wrapper" data-job-id="90002">
              <a class="title" href="/job-listings-fullstack-90002">Full Stack Dev</a>
              <a class="comp-name">CloudNine</a>
              <span class="locWdth">Remote</span>
              <span class="job-post-day">2 Days Ago</span>
            </div>
          </body></html>
        `);
        return;
      }
      if (reqUrl.pathname === '/selector-drift') {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end('<html><body><div id="empty">Nothing matches old classes</div></body></html>');
        return;
      }
      if (reqUrl.pathname === '/inner-scroll') {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end(`
          <html><body style="margin:0;overflow:hidden;">
            <div id="scroll-pane" style="height:400px;overflow-y:auto;border:1px solid #000;">
              <div id="list">${renderCardsHtml(1, 5)}</div>
            </div>
            <script>
              const pane = document.getElementById('scroll-pane');
              const list = document.getElementById('list');
              let loaded = 5;
              pane.addEventListener('scroll', () => {
                if (pane.scrollTop + pane.clientHeight >= pane.scrollHeight - 120 && loaded < 12) {
                  const next = Math.min(4, 12 - loaded);
                  const html = Array.from({ length: next }, (_, i) => {
                    const id = loaded + i + 1;
                    return '<article class="job-card" data-job-id="job-' + id + '" style="height:120px;margin-bottom:12px;">' +
                      '<a class="job-link" href="/jobs/' + id + '"><span class="job-title">Engineer ' + id + '</span></a>' +
                      '<div class="job-company">Company ' + id + '</div>' +
                      '<div class="job-location">Bengaluru</div>' +
                      '<div class="job-posted">1 hour ago</div></article>';
                  }).join('');
                  loaded += next;
                  list.insertAdjacentHTML('beforeend', html);
                }
              });
            </script>
          </body></html>
        `);
        return;
      }
      if (reqUrl.pathname === '/virtualized') {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end(`
          <html><body style="margin:0;">
            <div id="virt-pane" style="height:380px;overflow-y:auto;">
              <div id="spacer" style="height:2200px;position:relative;">
                <div id="window-slice"></div>
              </div>
            </div>
            <script>
              const pane = document.getElementById('virt-pane');
              const slice = document.getElementById('window-slice');
              const TOTAL = 12;
              const WINDOW = 5;
              function renderWindow(startIdx) {
                const end = Math.min(TOTAL, startIdx + WINDOW);
                let out = '';
                for (let id = startIdx + 1; id <= end; id++) {
                  out += '<article class="job-card" data-job-id="vjob-' + id + '" style="height:100px;margin-bottom:10px;">' +
                    '<a class="job-link" href="/jobs/' + id + '"><span class="job-title">VirtEng ' + id + '</span></a>' +
                    '<div class="job-company">VirtCo ' + id + '</div>' +
                    '<div class="job-location">Remote</div>' +
                    '<div class="job-posted">Just now</div></article>';
                }
                slice.innerHTML = out;
                slice.style.paddingTop = (startIdx * 110) + 'px';
              }
              renderWindow(0);
              pane.addEventListener('scroll', () => {
                const maxScroll = Math.max(1, pane.scrollHeight - pane.clientHeight);
                const frac = Math.min(1, pane.scrollTop / maxScroll);
                const startIdx = Math.min(TOTAL - WINDOW, Math.floor(frac * (TOTAL - WINDOW + 1)));
                renderWindow(startIdx);
              });
            </script>
          </body></html>
        `);
        return;
      }
      if (reqUrl.pathname === '/intersection-observer') {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end(`
          <html><body>
            <div id="io-list">${renderCardsHtml(1, 5)}</div>
            <div id="sentinel" style="height:20px;"></div>
            <script>
              let count = 5;
              const list = document.getElementById('io-list');
              const io = new IntersectionObserver((entries) => {
                if (entries[0].isIntersecting && count < 10) {
                  for (let i = 0; i < 5; i++) {
                    count++;
                    const el = document.createElement('article');
                    el.className = 'job-card';
                    el.setAttribute('data-job-id', 'io-' + count);
                    el.style.height = '130px';
                    el.innerHTML = '<a class="job-link" href="/jobs/' + count + '"><span class="job-title">IOEng ' + count + '</span></a>' +
                      '<div class="job-company">IOCo ' + count + '</div>' +
                      '<div class="job-location">Hyderabad</div>' +
                      '<div class="job-posted">3 hours ago</div>';
                    list.appendChild(el);
                  }
                }
              });
              io.observe(document.getElementById('sentinel'));
            </script>
          </body></html>
        `);
        return;
      }
      if (reqUrl.pathname === '/load-more') {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end(`
          <html><body>
            <div id="lm-list">${renderCardsHtml(1, 4)}</div>
            <button id="load-more" type="button">Show more jobs</button>
            <script>
              let loaded = 4;
              const btn = document.getElementById('load-more');
              const list = document.getElementById('lm-list');
              btn.addEventListener('click', () => {
                const batch = Math.min(4, 12 - loaded);
                for (let i = 0; i < batch; i++) {
                  loaded++;
                  const el = document.createElement('article');
                  el.className = 'job-card';
                  el.setAttribute('data-job-id', 'lm-' + loaded);
                  el.innerHTML = '<a class="job-link" href="/jobs/' + loaded + '"><span class="job-title">LoadEng ' + loaded + '</span></a>' +
                    '<div class="job-company">LoadCo ' + loaded + '</div>' +
                    '<div class="job-location">Pune</div>' +
                    '<div class="job-posted">5 hours ago</div>';
                  list.appendChild(el);
                }
                if (loaded >= 12) btn.remove();
              });
            </script>
          </body></html>
        `);
        return;
      }
      if (reqUrl.pathname === '/paginated') {
        const page = Number(reqUrl.searchParams.get('page') ?? '1');
        res.writeHead(200, { 'Content-Type': 'text/html' });
        if (page > 3) {
          res.end('<html><body><div id="done">No more results</div></body></html>');
          return;
        }
        const start = (page - 1) * 4 + 1;
        res.end(`<html><body>${renderCardsHtml(start, 4)}</body></html>`);
        return;
      }
      if (reqUrl.pathname === '/skeletons') {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end(`
          <html><body>
            <div id="host">
              <div class="job-card skeleton-card" aria-busy="true"><div class="job-title"></div><div class="job-company"></div></div>
              <div class="job-card skeleton-card" aria-busy="true"><div class="job-title"></div><div class="job-company"></div></div>
            </div>
            <script>
              setTimeout(() => {
                document.getElementById('host').innerHTML = ${JSON.stringify(renderCardsHtml(1, 3))};
              }, 260);
            </script>
          </body></html>
        `);
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end('<html><body>OK</body></html>');
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address() as { port: number };
    baseUrl = `http://127.0.0.1:${addr.port}`;
    browser = await chromium.launch({ headless: true });
  });

  afterAll(async () => {
    await browser?.close();
    await new Promise<void>((resolve) => server?.close(() => resolve()));
  });

  const fastSleep = async () => Promise.resolve();
  const makeConfig = (
    pathname: string,
    strategyOrder: SiteCollectorConfig['strategyOrder'],
    overrides?: Partial<SiteCollectorConfig>,
  ): SiteCollectorConfig => ({
    id: `mock-${pathname.replace(/\W+/g, '')}`,
    name: 'Mock Board',
    allowedHosts: ['127.0.0.1'],
    strategyOrder,
    pageSize: 4,
    maxPages: 5,
    maxItems: 50,
    consecutiveNoGrowthLimit: 3,
    selectors: MOCK_SELECTORS,
    buildPageUrl: ({ pageNum }) =>
      pageNum > 1 ? `${baseUrl}${pathname}?page=${pageNum}` : `${baseUrl}${pathname}`,
    ...overrides,
  });

  it('collects all jobs once via inner-container auto-detection and wheel events', async () => {
    const context = await browser.newContext({ viewport: { width: 1200, height: 800 } });
    const page = await context.newPage();
    try {
      const collector = new ListCollector(new PolicyGuard({ allowLocalhostForTests: true }));
      const cfg = makeConfig('/inner-scroll', ['inner_scroll'], { maxPages: 1 });
      const res = await collector.collect(page, cfg, {
        keyword: 'engineer',
        seed: 42,
        sleepFn: fastSleep,
      });
      expect(res.jobs).toHaveLength(12);
      expect(new Set(res.jobs.map((j) => j.externalId)).size).toBe(12);
      expect(res.stats.scrollGestures).toBeGreaterThan(0);
    } finally {
      await context.close();
    }
  }, 30_000);

  it('extracts all jobs from virtualized DOM sliding window without losing scrolled-out items', async () => {
    const context = await browser.newContext({ viewport: { width: 1200, height: 800 } });
    const page = await context.newPage();
    try {
      const collector = new ListCollector(new PolicyGuard({ allowLocalhostForTests: true }));
      const cfg = makeConfig('/virtualized', ['inner_scroll'], {
        maxPages: 1,
        pacing: { maxScrollGesturesPerPage: 20 },
      });
      const res = await collector.collect(page, cfg, {
        keyword: 'engineer',
        seed: 42,
        sleepFn: fastSleep,
      });
      expect(res.jobs).toHaveLength(12);
      expect(res.stats.duplicates).toBeGreaterThan(0);
    } finally {
      await context.close();
    }
  }, 45_000);

  it('triggers IntersectionObserver via scrollIntoView and collects appended batch', async () => {
    const context = await browser.newContext({ viewport: { width: 1200, height: 600 } });
    const page = await context.newPage();
    try {
      const collector = new ListCollector(new PolicyGuard({ allowLocalhostForTests: true }));
      const cfg = makeConfig('/intersection-observer', ['window_scroll'], { maxPages: 1 });
      const res = await collector.collect(page, cfg, {
        keyword: 'engineer',
        seed: 11,
        sleepFn: fastSleep,
      });
      expect(res.jobs).toHaveLength(10);
    } finally {
      await context.close();
    }
  }, 30_000);

  it('clicks "Show more" button cleanly and collects all jobs', async () => {
    const context = await browser.newContext({ viewport: { width: 1200, height: 800 } });
    const page = await context.newPage();
    try {
      const collector = new ListCollector(new PolicyGuard({ allowLocalhostForTests: true }));
      const cfg = makeConfig('/load-more', ['load_more_button'], { maxPages: 1 });
      const res = await collector.collect(page, cfg, {
        keyword: 'engineer',
        seed: 22,
        sleepFn: fastSleep,
      });
      expect(res.jobs).toHaveLength(12);
    } finally {
      await context.close();
    }
  }, 30_000);

  it('follows URL pagination until exhausted', async () => {
    const context = await browser.newContext({ viewport: { width: 1200, height: 800 } });
    const page = await context.newPage();
    try {
      const collector = new ListCollector(new PolicyGuard({ allowLocalhostForTests: true }));
      const cfg = makeConfig('/paginated', ['url_pagination'], { maxPages: 5 });
      const res = await collector.collect(page, cfg, {
        keyword: 'engineer',
        seed: 33,
        sleepFn: fastSleep,
      });
      expect(res.jobs).toHaveLength(12);
      expect(res.stats.pagesVisited).toBe(4);
      expect(res.stats.stopReason).toBe('exhausted');
    } finally {
      await context.close();
    }
  }, 30_000);

  it('waits for skeleton placeholders to hydrate before extracting', async () => {
    const context = await browser.newContext();
    const page = await context.newPage();
    try {
      const collector = new ListCollector(new PolicyGuard({ allowLocalhostForTests: true }));
      const cfg = makeConfig('/skeletons', ['url_pagination'], { maxPages: 1 });
      const res = await collector.collect(page, cfg, {
        keyword: 'engineer',
        seed: 44,
        sleepFn: fastSleep,
      });
      expect(res.jobs).toHaveLength(3);
      expect(res.jobs.every((j) => j.title.startsWith('Engineer '))).toBe(true);
    } finally {
      await context.close();
    }
  });

  it('backs off and notifies on HTTP 429, slow timeout, visible challenge, and throws on selector drift', async () => {
    const guard = new PolicyGuard({ allowLocalhostForTests: true });
    const collector = new ListCollector(guard);
    const context = await browser.newContext();
    const page = await context.newPage();

    try {
      // 429
      const notifications429: string[] = [];
      const res429 = await collector.collect(
        page,
        makeConfig('/rate-limited', ['url_pagination'], { maxPages: 2 }),
        {
          keyword: 'engineer',
          sleepFn: fastSleep,
          onNotifyUser: (m) => {
            notifications429.push(m);
          },
        },
      );
      expect(res429.stats.stopReason).toBe('backoff');
      expect(notifications429).toHaveLength(1);

      // Slow timeout
      const notificationsSlow: string[] = [];
      const resSlow = await collector.collect(
        page,
        makeConfig('/slow', ['url_pagination'], { maxPages: 2 }),
        {
          keyword: 'engineer',
          sleepFn: fastSleep,
          gotoTimeoutMs: 250,
          onNotifyUser: (m) => {
            notificationsSlow.push(m);
          },
        },
      );
      expect(resSlow.stats.stopReason).toBe('backoff');
      expect(notificationsSlow).toHaveLength(1);

      // Visible CAPTCHA challenge
      const notificationsWall: string[] = [];
      const resWall = await collector.collect(
        page,
        makeConfig('/challenge', ['url_pagination'], { maxPages: 1 }),
        {
          keyword: 'engineer',
          sleepFn: fastSleep,
          onNotifyUser: (m) => {
            notificationsWall.push(m);
          },
        },
      );
      expect(resWall.stats.stopReason).toBe('challenge');
      expect(notificationsWall).toHaveLength(1);

      // Selector drift raises loudly
      await expect(
        collector.collect(
          page,
          makeConfig('/selector-drift', ['url_pagination'], { maxPages: 1 }),
          { keyword: 'engineer', sleepFn: fastSleep },
        ),
      ).rejects.toThrow(SelectorDriftError);

      // Regression (Step 1): Naukri hidden 0x0 reCAPTCHA iframe must NOT false-trigger challenge
      const resNaukriReg = await collector.collect(
        page,
        {
          ...makeConfig('/naukri-hidden-captcha', ['url_pagination'], { maxPages: 1 }),
          selectors: NAUKRI_SELECTORS,
        },
        { keyword: 'developer', sleepFn: fastSleep },
      );
      expect(resNaukriReg.stats.stopReason).toBe('exhausted');
      expect(resNaukriReg.jobs).toHaveLength(2);

      // Also check detectSecurityWall directly ignores 0x0 hidden iframe
      const wall = await detectSecurityWall(page);
      expect(wall.kind).toBe('none');
      const challengeCheck = await checkPageChallengeOrExpired(page);
      expect(challengeCheck.stopReason).toBeNull();
    } finally {
      await context.close();
    }
  }, 30_000);

  it('parses recorded live Step 1 DOM fixtures accurately (LinkedIn, Naukri, Cutshort, Greenhouse)', async () => {
    const __dirname = path.dirname(fileURLToPath(import.meta.url));
    const fixDir = path.resolve(__dirname, '../../../fixtures/debug');
    const context = await browser.newContext();
    const page = await context.newPage();

    try {
      const liHtml = fs.readFileSync(path.join(fixDir, 'linkedin-left-cards.html'), 'utf8');
      await page.setContent(`<body>${liHtml}</body>`);
      const liOut = await page.evaluate(extractCardsFromDomSpec, {
        siteId: 'linkedin',
        baseUrl: 'https://www.linkedin.com/jobs/search/',
        selectors: LINKEDIN_SELECTORS,
      });
      expect(liOut.cards.length).toBeGreaterThan(0);
      expect(liOut.cards[0]?.url).toContain('https://www.linkedin.com/jobs/view/');
      for (const c of liOut.cards) {
        expect(c.title).not.toMatch(/Verified job|with verification/i);
        // Must not contain raw XYXY title duplication from paired accessibility spans
        expect(c.title).not.toMatch(/^(.{6,})\1$/i);
      }

      const liMainHtml = fs.readFileSync(path.join(fixDir, 'linkedin-cards.html'), 'utf8');
      await page.setContent(`<body>${liMainHtml}</body>`);
      const liMainOut = await page.evaluate(extractCardsFromDomSpec, {
        siteId: 'linkedin',
        baseUrl: 'https://www.linkedin.com/jobs/search/',
        selectors: {
          ...LINKEDIN_SELECTORS,
          card: 'div:has(> p a[href*="/jobs/view/"])',
        },
      });
      if (liMainOut.cards.length > 0) {
        expect(liMainOut.cards[0]?.title).not.toMatch(/Verified job/i);
      }

      const naukriHtml = fs.readFileSync(path.join(fixDir, 'naukri-cards.html'), 'utf8');
      await page.setContent(`<body>${naukriHtml}</body>`);
      const naukriOut = await page.evaluate(extractCardsFromDomSpec, {
        siteId: 'naukri',
        baseUrl: 'https://www.naukri.com/backend-developer-jobs',
        selectors: NAUKRI_SELECTORS,
      });
      expect(naukriOut.cards.length).toBeGreaterThan(0);
      expect(naukriOut.cards[0]?.title.length).toBeGreaterThan(2);

      const cutHtml = fs.readFileSync(path.join(fixDir, 'cuttshort-backend-cards.html'), 'utf8');
      await page.setContent(`<body>${cutHtml}</body>`);
      // Truncated Step 1 snapshot still matches card/title selectors (rawCardCount > 0)
      const cutTruncOut = await page.evaluate(extractCardsFromDomSpec, {
        siteId: 'cuttshort',
        baseUrl: 'https://cutshort.io/jobs/backend-developer-jobs',
        selectors: CUTTSHORT_SELECTORS,
      });
      expect(cutTruncOut.rawCardCount).toBeGreaterThan(0);

      // Complete Cutshort card structure (without mid-SVG truncation) extracts company, location, date & link
      await page.setContent(`
        <body>
          <div class="sc-a3cdf77c-21">
            <div><h2><a href="https://cutshort.io/job/Senior-PHP-Developer-Tirupati-QuaXigma-IT-solutions-Private-Limited-dlic6HLu">Senior PHP Developer</a></h2></div>
            <div>at QuaXigma IT solutions · Tirupati · Posted 4 Dec 2026</div>
          </div>
        </body>
      `);
      const cutOut = await page.evaluate(extractCardsFromDomSpec, {
        siteId: 'cuttshort',
        baseUrl: 'https://cutshort.io/jobs/backend-developer-jobs',
        selectors: CUTTSHORT_SELECTORS,
      });
      expect(cutOut.cards.length).toBe(1);
      expect(cutOut.cards[0]?.company).toBe('QuaXigma IT solutions');
      expect(cutOut.cards[0]?.url).toContain('https://cutshort.io/job/');

      const ghHtml = fs.readFileSync(path.join(fixDir, 'greenhouse-generic-cards.html'), 'utf8');
      await page.setContent(`<body>${ghHtml}</body>`);
      const ghOut = await page.evaluate(extractCardsFromDomSpec, {
        siteId: 'greenhouse-generic',
        baseUrl: 'https://job-boards.greenhouse.io/anthropic',
        selectors: GENERIC_BOARD_SELECTORS,
      });
      expect(ghOut.cards.length).toBeGreaterThan(0);
    } finally {
      await context.close();
    }
  }, 60_000);
});
