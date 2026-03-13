require('dotenv').config();
const { chromium, devices } = require('playwright');
const { Pool } = require('pg');
const fs = require('fs');
const path = require('path');

const db = new Pool({
  host: process.env.DB_HOST,
  port: process.env.DB_PORT,
  database: process.env.DB_NAME,
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD
});

const APP_URL = (process.env.APP_URL || '').replace(/\/+$/, '');
const SCREENSHOT_DIR = process.env.SCREENSHOT_DIR || './screenshots';
const MAX_PAGES = Number(process.env.MAX_PAGES || 300);
const CRAWL_CONCURRENCY = Number(process.env.CRAWL_CONCURRENCY || 3);
const TEST_CONCURRENCY = Number(process.env.TEST_CONCURRENCY || 2);
const PAGE_TIMEOUT = Number(process.env.PAGE_TIMEOUT || 30000);
const MOBILE_DEVICE = process.env.MOBILE_DEVICE || 'iPhone 13';
const ENABLE_LLM = String(process.env.ENABLE_LLM || 'true') === 'true';

fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });

async function loginAndGetContext(browser) {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 }
  });

  const page = await context.newPage();

  try {
    await page.goto(process.env.LOGIN_URL, {
      waitUntil: 'domcontentloaded',
      timeout: PAGE_TIMEOUT
    });

    await page.waitForLoadState('networkidle').catch(() => { });

    const emailSelectors = [
      process.env.LOGIN_EMAIL_SELECTOR,
      'input[type="email"]',
      'input[name="email"]',
      'input[id*=\"email\"]',
      'input[name="username"]',
      'input[id*=\"user\"]'
    ].filter(Boolean);

    const passwordSelectors = [
      process.env.LOGIN_PASSWORD_SELECTOR,
      'input[type="password"]',
      'input[name="password"]',
      'input[id*=\"password\"]'
    ].filter(Boolean);

    const submitSelectors = [
      process.env.LOGIN_SUBMIT_SELECTOR,
      'button[type="submit"]',
      'input[type="submit"]',
      'button:has-text("Log in")',
      'button:has-text("Login")',
      'button:has-text("Sign in")'
    ].filter(Boolean);

    await fillInputWithHints(
      page,
      emailSelectors,
      ['email', 'user', 'login'],
      process.env.LOGIN_EMAIL || '',
      15000
    );
    await fillInputWithHints(
      page,
      passwordSelectors,
      ['password', 'pass'],
      process.env.LOGIN_PASSWORD || '',
      15000
    );

    await Promise.all([
      clickFirstMatching(page, submitSelectors, 15000),
      page.waitForLoadState('domcontentloaded').catch(() => { })
    ]);

    await page.waitForLoadState('networkidle').catch(() => { });
    await sleep(1500);

    const finalUrl = page.url();
    const bodyText = await page.locator('body').innerText().catch(() => '');

    const loginFailed =
      finalUrl.includes('/login') ||
      /invalid|incorrect|wrong password|authentication failed|login failed/i.test(bodyText);

    const successHint = process.env.POST_LOGIN_SUCCESS_URL_PART || '/dashboard';
    const loginSucceeded =
      finalUrl.includes(successHint) || !loginFailed;

    if (!loginSucceeded) {
      await context.close();
      return {
        ok: false,
        context: null,
        error: `Login failed. Final URL: ${finalUrl}. Body snippet: ${bodyText.slice(0, 200).replace(/\s+/g, ' ').trim()}`
      };
    }

    return {
      ok: true,
      context,
      error: null
    };
  } catch (err) {
    await context.close();
    return {
      ok: false,
      context: null,
      error: err.message || String(err)
    };
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fillFirstMatching(page, selectors, value, timeout = 10000) {
  for (const selector of selectors) {
    try {
      await page.waitForSelector(selector, { timeout });
      await page.fill(selector, value);
      return selector;
    } catch (err) {
      // ignore and try next selector
    }
  }
  throw new Error(`None of the selectors matched: ${selectors.join(', ')}`);
}

async function clickFirstMatching(page, selectors, timeout = 10000) {
  for (const selector of selectors) {
    try {
      await page.waitForSelector(selector, { timeout });
      await page.click(selector);
      return selector;
    } catch (err) {
      // ignore and try next selector
    }
  }
  throw new Error(`None of the submit selectors matched: ${selectors.join(', ')}`);
}

async function findInputByHints(page, hints, timeout = 10000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const inputs = await page.$$('input');
    for (const input of inputs) {
      const attrs = await Promise.all([
        input.getAttribute('type'),
        input.getAttribute('name'),
        input.getAttribute('id'),
        input.getAttribute('placeholder'),
        input.getAttribute('aria-label')
      ]);
      const haystack = attrs.filter(Boolean).join(' ').toLowerCase();
      if (hints.some((hint) => haystack.includes(hint.toLowerCase()))) {
        return input;
      }
    }
    await sleep(250);
  }
  return null;
}

async function fillInputWithHints(page, selectors, hints, value, timeout = 10000) {
  try {
    return await fillFirstMatching(page, selectors, value, timeout);
  } catch {
    const input = await findInputByHints(page, hints, timeout);
    if (input) {
      await input.fill(value);
      return 'hint';
    }
    throw new Error(`No input matched selectors or hints: ${selectors.join(', ')} / ${hints.join(', ')}`);
  }
}

function makeSafeFileName(input) {
  return String(input || 'page')
    .replace(/[^a-z0-9]+/gi, '-')
    .replace(/^-+|-+$/g, '')
    .toLowerCase()
    .slice(0, 120) || 'page';
}

function isProtectedRoute(url) {
  const lower = String(url).toLowerCase();
  return (
    lower.includes('/dashboard') ||
    lower.includes('/admin') ||
    lower.includes('/support') ||
    lower.includes('/profile') ||
    lower.includes('/account') ||
    lower.includes('/settings') ||
    lower.includes('/tickets') ||
    lower.includes('/user')
  );
}

function isAuthUrl(url) {
  const lower = String(url).toLowerCase();
  return (
    lower.includes('/login') ||
    lower.includes('/signin') ||
    lower.includes('/sign-in') ||
    lower.includes('/auth') ||
    lower.includes('/register') ||
    lower.includes('/signup') ||
    lower.includes('/sign-up')
  );
}

function normalizeUrl(rawUrl, baseOrigin) {
  try {
    const url = new URL(rawUrl, baseOrigin);

    if (url.origin !== baseOrigin) return null;
    if (!/^https?:$/.test(url.protocol)) return null;

    url.hash = '';

    const removeParams = [
      'utm_source',
      'utm_medium',
      'utm_campaign',
      'utm_term',
      'utm_content',
      'fbclid',
      'gclid'
    ];
    removeParams.forEach((p) => url.searchParams.delete(p));

    if (url.pathname.length > 1) {
      url.pathname = url.pathname.replace(/\/+$/, '');
    }

    return url.toString().toLowerCase();
  } catch {
    return null;
  }
}

function shouldSkipUrl(url) {
  if (!url) return true;
  const lower = url.toLowerCase();

  if (
    lower.startsWith('mailto:') ||
    lower.startsWith('tel:') ||
    lower.startsWith('javascript:')
  ) return true;

  const blockedExt = [
    '.jpg', '.jpeg', '.png', '.gif', '.svg', '.webp', '.ico',
    '.pdf', '.zip', '.rar', '.7z',
    '.mp4', '.mp3', '.wav', '.avi', '.mov',
    '.css', '.js', '.json', '.xml',
    '.woff', '.woff2', '.ttf', '.eot',
    '.xlsx', '.xls', '.doc', '.docx', '.ppt', '.pptx'
  ];

  return blockedExt.some((ext) => lower.includes(ext));
}

async function safeGoto(page, url) {
  const response = await page.goto(url, {
    waitUntil: 'domcontentloaded',
    timeout: PAGE_TIMEOUT
  });

  await page.waitForLoadState('networkidle', { timeout: 10000 }).catch(() => { });
  await sleep(800);

  return response;
}

async function extractLinks(context, url) {
  const page = await context.newPage();
  try {
    await safeGoto(page, url);

    const hrefs = await page.$$eval('a[href]', (els) =>
      els.map((a) => a.getAttribute('href')).filter(Boolean)
    );

    return hrefs;
  } catch (err) {
    console.error(`Link extraction failed for ${url}: ${err.message}`);
    return [];
  } finally {
    await page.close();
  }
}

async function crawlWholeSite(context, startUrl, maxPages = MAX_PAGES) {
  const origin = new URL(startUrl).origin;
  const visited = new Set();
  const discovered = [];
  const queue = [startUrl];

  while (queue.length > 0 && visited.size < maxPages) {
    const batch = queue.splice(0, CRAWL_CONCURRENCY);

    const results = await Promise.all(
      batch.map(async (url) => {
        if (visited.has(url)) return [];
        visited.add(url);
        discovered.push(url);
        console.log(`Crawling (${visited.size}/${maxPages}): ${url}`);
        return extractLinks(context, url);
      })
    );

    for (const hrefs of results) {
      for (const href of hrefs) {
        const normalized = normalizeUrl(href, origin);
        if (!normalized) continue;
        if (shouldSkipUrl(normalized)) continue;
        if (!visited.has(normalized) && !queue.includes(normalized)) {
          queue.push(normalized);
        }
      }
    }
  }

  return [...new Set(discovered)];
}

async function inspectPage(context, url) {
  const page = await context.newPage();
  try {
    await safeGoto(page, url);

    const dom = await page.content();
    const title = await page.title();
    const h1s = await page.locator('h1').allTextContents().catch(() => []);
    const buttons = await page.locator('button').count().catch(() => 0);
    const links = await page.locator('a').count().catch(() => 0);
    const forms = await page.locator('form').count().catch(() => 0);
    const images = await page.locator('img').count().catch(() => 0);

    return {
      dom: dom.substring(0, 12000),
      title: title || 'Untitled Page',
      meta: {
        h1s: h1s.slice(0, 5),
        buttons,
        links,
        forms,
        images
      }
    };
  } finally {
    await page.close();
  }
}

function sanitizeGeneratedScript(script) {
  let cleaned = String(script || '').trim();

  cleaned = cleaned.replace(/^```(?:javascript|js)?/i, '').replace(/```$/i, '').trim();
  cleaned = cleaned.replace(/const\s+\{\s*chromium\s*\}\s*=\s*require\(['"]playwright['"]\);?/g, '');
  cleaned = cleaned.replace(/const\s+browser\s*=\s*await\s+chromium\.launch\([\s\S]*?\);?/g, '');
  cleaned = cleaned.replace(/const\s+page\s*=\s*await\s+browser\.newPage\([\s\S]*?\);?/g, '');
  cleaned = cleaned.replace(/await\s+browser\.close\(\);?/g, '');

  return cleaned;
}

async function generateScript(dom, url, title, meta) {
  if (!ENABLE_LLM) return fallbackScript();

  const prompt = [
    'You are a senior QA engineer.',
    'Write executable Playwright JavaScript.',
    'Rules:',
    '- DO NOT launch browser',
    '- DO NOT create a new page',
    '- DO NOT Use ONLY the provided "page"(Use all the pages available in the website)',
    '- Omit the forgot-password page for now',
    '- The page is already open on the target URL',
    '- Use page.waitForSelector() before interactions',
    '- Avoid asserting that document title must be non-empty',
    '- For authenticated or dashboard pages, allow redirect to login/auth pages',
    '- Prefer assertions on visible content, app shell, forms, buttons, nav, tables, headings, and meaningful text',
    '- Add at least 3 meaningful assertions',
    '- Return ONLY executable JavaScript',
    '',
    `Page title: ${title}`,
    `URL: ${url}`,
    `Quick page facts: ${JSON.stringify(meta)}`,
    `DOM snapshot:\n${dom}`
  ].join('\n');

  const res = await fetch(`${process.env.OLLAMA_URL}/api/generate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: process.env.OLLAMA_MODEL,
      prompt,
      stream: false
    })
  });

  if (!res.ok) {
    throw new Error(`LLM generation failed with status ${res.status}`);
  }

  const data = await res.json();
  return sanitizeGeneratedScript(data.response || '');
}

function fallbackScript() {
  return `
const assert = require('assert');

await page.waitForSelector('body', { timeout: 15000 });

const currentUrl = page.url();
const bodyText = await page.locator('body').innerText().catch(() => '');
const bodyHtml = await page.locator('body').innerHTML().catch(() => '');

const h1Count = await page.locator('h1').count().catch(() => 0);
const h2Count = await page.locator('h2').count().catch(() => 0);
const formCount = await page.locator('form').count().catch(() => 0);
const buttonCount = await page.locator('button').count().catch(() => 0);
const linkCount = await page.locator('a').count().catch(() => 0);
const inputCount = await page.locator('input').count().catch(() => 0);
const mainCount = await page.locator('main, [role="main"], #root, #__next').count().catch(() => 0);

assert.ok(bodyHtml && bodyHtml.trim().length > 0, 'Body should not be empty');

assert.ok(
  (bodyText && bodyText.trim().length > 20) ||
  formCount > 0 ||
  buttonCount > 0 ||
  linkCount > 0 ||
  inputCount > 0 ||
  h1Count > 0 ||
  h2Count > 0 ||
  mainCount > 0,
  'Page should contain readable text or interactive structure'
);

const lowerText = (bodyText || '').toLowerCase();
assert.ok(
  !lowerText.includes('application error') &&
  !lowerText.includes('something went wrong') &&
  !lowerText.includes('unexpected error') &&
  !lowerText.includes('cannot read properties of undefined') &&
  !lowerText.includes('server error'),
  'Page appears to show an application error'
);

assert.ok(currentUrl && currentUrl.startsWith('http'), 'Page should have a valid URL');`
}


function createPageMonitors(page) {
  const consoleErrors = [];
  const pageErrors = [];
  const failedRequests = [];
  const brokenApiRequests = [];
  const responseErrors = [];

  page.on('console', (msg) => {
    const type = msg.type();
    if (type === 'error' || type === 'warning') {
      consoleErrors.push({
        type,
        text: msg.text()
      });
    }
  });

  page.on('pageerror', (err) => {
    pageErrors.push({
      message: err.message,
      stack: err.stack || null
    });
  });

  page.on('requestfailed', (request) => {
    failedRequests.push({
      url: request.url(),
      method: request.method(),
      resourceType: request.resourceType(),
      failure: request.failure()?.errorText || 'unknown_failure'
    });
  });

  page.on('response', async (response) => {
    try {
      const status = response.status();
      const url = response.url();
      const request = response.request();
      const resourceType = request.resourceType();

      if (status >= 400) {
        responseErrors.push({
          url,
          status,
          method: request.method(),
          resourceType
        });
      }

      const isApiLike =
        resourceType === 'xhr' ||
        resourceType === 'fetch' ||
        url.includes('/api/') ||
        url.includes('graphql');

      if (isApiLike && status >= 400) {
        brokenApiRequests.push({
          url,
          status,
          method: request.method(),
          resourceType
        });
      }
    } catch (_) { }
  });

  return {
    getResults: () => ({
      consoleErrors,
      pageErrors,
      failedRequests,
      brokenApiRequests,
      responseErrors
    })
  };
}

async function checkMissingImages(page) {
  return await page.$$eval('img', (imgs) => {
    return imgs
      .map((img) => ({
        src: img.currentSrc || img.src || '',
        alt: img.getAttribute('alt'),
        naturalWidth: img.naturalWidth,
        naturalHeight: img.naturalHeight,
        visible: !!(img.offsetWidth || img.offsetHeight || img.getClientRects().length)
      }))
      .filter((img) => !img.src || img.naturalWidth === 0 || img.naturalHeight === 0);
  });
}

async function checkBrokenLinks(page, currentUrl) {
  const hrefs = await page.$$eval('a[href]', (els) =>
    els.map((a) => ({
      href: a.getAttribute('href'),
      text: (a.textContent || '').trim().slice(0, 150)
    }))
  );

  const absoluteLinks = [];
  for (const item of hrefs) {
    try {
      if (!item.href) continue;
      if (
        item.href.startsWith('mailto:') ||
        item.href.startsWith('tel:') ||
        item.href.startsWith('javascript:') ||
        item.href.startsWith('#')
      ) continue;

      const abs = new URL(item.href, currentUrl).toString();
      absoluteLinks.push({ ...item, url: abs });
    } catch (_) { }
  }

  const unique = [];
  const seen = new Set();
  for (const link of absoluteLinks) {
    if (!seen.has(link.url)) {
      seen.add(link.url);
      unique.push(link);
    }
  }

  const broken = [];
  const sample = unique.slice(0, 100);

  for (const link of sample) {
    try {
      const res = await page.request.get(link.url, {
        timeout: 10000,
        failOnStatusCode: false
      });

      if (res.status() >= 400) {
        broken.push({
          url: link.url,
          text: link.text,
          status: res.status()
        });
      }
    } catch (err) {
      broken.push({
        url: link.url,
        text: link.text,
        status: 'request_failed',
        error: err.message
      });
    }
  }

  return broken;
}

async function checkHorizontalScroll(page) {
  return await page.evaluate(() => {
    const doc = document.documentElement;
    return {
      viewportWidth: window.innerWidth,
      scrollWidth: doc.scrollWidth,
      hasHorizontalScroll: doc.scrollWidth > window.innerWidth + 1
    };
  });
}

async function checkResponsiveIssues(page) {
  return await page.evaluate(() => {
    const issues = [];
    const all = Array.from(document.querySelectorAll('body *'));

    for (const el of all) {
      const style = window.getComputedStyle(el);
      const rect = el.getBoundingClientRect();

      if (
        rect.width > window.innerWidth + 1 &&
        style.position !== 'fixed' &&
        style.display !== 'inline'
      ) {
        issues.push({
          tag: el.tagName,
          className: el.className || '',
          id: el.id || '',
          width: Math.round(rect.width)
        });
      }

      if (issues.length >= 25) break;
    }

    return issues;
  });
}

async function runLLMOrFallbackAssertions(page, script) {
  const executableScript = script && script.trim() ? script : fallbackScript();
  const AsyncFunction = Object.getPrototypeOf(async function () { }).constructor;
  const fn = new AsyncFunction('page', 'require', executableScript);
  await fn(page, require);
  return executableScript;
}

async function testPageVariant(context, url, mode = 'desktop', generatedScript = '', authenticated = true) {
  const deviceConfig =
    mode === 'mobile'
      ? devices[MOBILE_DEVICE] || devices['iPhone 13']
      : { viewport: { width: 1440, height: 900 } };

  const page = await context.newPage(deviceConfig);
  const monitor = createPageMonitors(page);

  let screenshotPath = null;
  let responseStatus = null;
  let title = 'Untitled Page';
  let finalScript = generatedScript;

  try {
    const response = await safeGoto(page, url);
    responseStatus = response?.status?.() || null;
    title = (await page.title().catch(() => '')) || 'Untitled Page';

    const finalUrl = page.url();
    const lowerFinalUrl = finalUrl.toLowerCase();

    const redirectedToAuth = isAuthUrl(lowerFinalUrl);
    const attemptedProtected = !isAuthUrl(url) && redirectedToAuth;

    if (attemptedProtected) {
      const missingImages = await checkMissingImages(page);
      const brokenLinks = await checkBrokenLinks(page, finalUrl);
      const scrollCheck = await checkHorizontalScroll(page);
      const responsiveIssues = await checkResponsiveIssues(page);
      const monitorResults = monitor.getResults();

      return {
        status: 'passed',
        error: null,
        screenshotPath,
        title: title || 'Auth Redirect',
        responseStatus,
        mode,
        finalScript: generatedScript || fallbackScript(),
        audit: {
          ...monitorResults,
          missingImages,
          brokenLinks,
          scrollCheck,
          responsiveIssues,
          redirectedToAuth: true,
          finalUrl
        }
      };
    }

    finalScript = await runLLMOrFallbackAssertions(page, generatedScript);

    const missingImages = await checkMissingImages(page);
    const brokenLinks = await checkBrokenLinks(page, finalUrl);
    const scrollCheck = await checkHorizontalScroll(page);
    const responsiveIssues = await checkResponsiveIssues(page);
    const monitorResults = monitor.getResults();

    const fatalProblems = [];

    if (responseStatus && responseStatus >= 400) {
      // When not authenticated, 401/403 are expected for protected pages
      if (!(authenticated === false && (responseStatus === 401 || responseStatus === 403))) {
        fatalProblems.push(`Page returned status ${responseStatus}`);
      }
    }

    if (authenticated && monitorResults.pageErrors.length > 0) {
      fatalProblems.push(`Found ${monitorResults.pageErrors.length} page errors`);
    }

    if (mode === 'mobile' && scrollCheck.hasHorizontalScroll) {
      fatalProblems.push('Horizontal scroll detected on mobile');
    }

    const result = {
      status: fatalProblems.length > 0 ? 'failed' : 'passed',
      error: fatalProblems.length > 0 ? fatalProblems.join(' | ') : null,
      screenshotPath,
      title,
      responseStatus,
      mode,
      finalScript,
      audit: {
        ...monitorResults,
        missingImages,
        brokenLinks,
        scrollCheck,
        responsiveIssues,
        redirectedToAuth: false,
        finalUrl
      }
    };

    if (result.status === 'failed') {
      screenshotPath = path.join(
        SCREENSHOT_DIR,
        `${mode}-fail-${Date.now()}-${makeSafeFileName(title || url)}.png`
      );
      await page.screenshot({ path: screenshotPath, fullPage: true });
      result.screenshotPath = screenshotPath;
    }

    return result;
  } catch (err) {
    screenshotPath = path.join(
      SCREENSHOT_DIR,
      `${mode}-crash-${Date.now()}-${makeSafeFileName(title || url)}.png`
    );

    try {
      await page.screenshot({ path: screenshotPath, fullPage: true });
    } catch (_) { }

    return {
      status: 'failed',
      error: err.message || String(err),
      screenshotPath,
      title,
      responseStatus,
      mode,
      finalScript: generatedScript || fallbackScript(),
      audit: {
        ...monitor.getResults(),
        redirectedToAuth: false,
        finalUrl: page.url()
      }
    };
  } finally {
    await page.close();
  }
}

async function saveResult(runId, name, url, mode, result) {
  const auditJson = JSON.stringify(result.audit || {});
  const { rows } = await db.query(
    `
    INSERT INTO test_cases
    (
      run_id,
      name,
      url_tested,
      status,
      error_message,
      screenshot,
      viewport_mode,
      http_status,
      audit_json
    )
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
    RETURNING id
    `,
    [
      runId,
      name,
      url,
      result.status,
      result.error,
      result.screenshotPath,
      mode,
      result.responseStatus,
      auditJson
    ]
  );

  await db.query(
    `
    INSERT INTO generated_scripts (case_id, script_text, model_used)
    VALUES ($1,$2,$3)
    `,
    [rows[0].id, result.finalScript || '', process.env.OLLAMA_MODEL || 'fallback']
  );
}

async function processWithConcurrency(items, concurrency, handler) {
  let index = 0;
  const results = [];

  async function worker() {
    while (index < items.length) {
      const currentIndex = index++;
      try {
        results[currentIndex] = await handler(items[currentIndex], currentIndex);
      } catch (err) {
        results[currentIndex] = { error: err };
      }
    }
  }

  await Promise.all(Array.from({ length: concurrency }, () => worker()));
  return results;
}

async function ensureColumns() {
  await db.query(`
    ALTER TABLE test_cases
    ADD COLUMN IF NOT EXISTS viewport_mode TEXT,
    ADD COLUMN IF NOT EXISTS http_status INTEGER,
    ADD COLUMN IF NOT EXISTS audit_json JSONB
  `).catch(() => { });
}

async function runAgent() {
  if (!APP_URL) throw new Error('APP_URL is required in .env');

  await ensureColumns();

  const { rows } = await db.query(
    `INSERT INTO test_runs (status, started_at) VALUES ($1, NOW()) RETURNING id`,
    ['running']
  );

  const runId = rows[0].id;
  let passed = 0;
  let failed = 0;

  const browser = await chromium.launch({ headless: true });

  // Login and reuse the authenticated context for all pages
  let context = null;
  let loginResult = { ok: false };

  if (process.env.LOGIN_URL) {
    const missing = [];
    if (!process.env.LOGIN_EMAIL) missing.push('LOGIN_EMAIL');
    if (!process.env.LOGIN_PASSWORD) missing.push('LOGIN_PASSWORD');
    if (missing.length) {
      throw new Error(`Missing required login env vars: ${missing.join(', ')}`);
    }

    if (!process.env.LOGIN_EMAIL_SELECTOR || !process.env.LOGIN_PASSWORD_SELECTOR || !process.env.LOGIN_SUBMIT_SELECTOR) {
      console.warn('Login selectors missing; using fallback selectors for email/password/submit.');
    }

    loginResult = await loginAndGetContext(browser);
    if (!loginResult.ok) {
      console.warn(`Login failed, continuing without auth: ${loginResult.error}`);
      context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    } else {
      context = loginResult.context;
    }
  } else {
    context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  }

  try {
    console.log(`Starting crawl from ${APP_URL}`);
    const crawledUrls = await crawlWholeSite(context, APP_URL, MAX_PAGES);
    const urls = [...new Set(crawledUrls)];
    console.log(`Discovered ${urls.length} internal pages`);

    await processWithConcurrency(urls, TEST_CONCURRENCY, async (url, idx) => {
      console.log(`\n[${idx + 1}/${urls.length}] Inspecting: ${url}`);

      let inspected;
      let generatedScript = fallbackScript();

      try {
        inspected = await inspectPage(context, url);

        try {
          generatedScript = await generateScript(
            inspected.dom,
            url,
            inspected.title,
            inspected.meta
          );
        } catch (err) {
          console.warn(`LLM generation failed for ${url}: ${err.message}`);
          generatedScript = fallbackScript();
        }
      } catch (err) {
        console.warn(`Inspection failed for ${url}: ${err.message}`);
      }

      const desktopResult = await testPageVariant(context, url, 'desktop', generatedScript, loginResult.ok);
      await saveResult(runId, desktopResult.title, url, 'desktop', desktopResult);
      if (desktopResult.status === 'passed') passed++;
      else failed++;
      console.log(`Desktop: ${desktopResult.status}${desktopResult.error ? ` -> ${desktopResult.error}` : ''}`);

      const mobileResult = await testPageVariant(context, url, 'mobile', generatedScript, loginResult.ok);
      await saveResult(runId, mobileResult.title, url, 'mobile', mobileResult);
      if (mobileResult.status === 'passed') passed++;
      else failed++;
      console.log(`Mobile: ${mobileResult.status}${mobileResult.error ? ` -> ${mobileResult.error}` : ''}`);
    });

    await db.query(
      `
      UPDATE test_runs
      SET status=$1, passed=$2, failed=$3, total=$4, finished_at=NOW()
      WHERE id=$5
      `,
      ['complete', passed, failed, passed + failed, runId]
    );

    console.log(`\nRun ${runId} complete: ${passed} passed, ${failed} failed`);
  } catch (err) {
    await db.query(
      `UPDATE test_runs SET status=$1, finished_at=NOW() WHERE id=$2`,
      ['failed', runId]
    );
    throw err;
  } finally {
    if (context) {
      await context.close().catch(() => { });
    }
    await browser.close();
    await db.end();
  }
}

runAgent().catch((err) => {
  console.error('Agent failed:', err);
  process.exit(1);
});