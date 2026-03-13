require('dotenv').config();

const { chromium } = require('playwright');

const db = require('./db');
// const login = require('./login');
const login = require('./login');
const crawlSite = require('./crawler');
const generateScript = require('./aigenerator');
const runTest = require('./runner');

async function agent() {

  const browser = await chromium.launch({
    headless: false
  });

  const context = await browser.newContext({
    httpCredentials: {
      username: process.env.AUTH_USER,
      password: process.env.AUTH_PASS
    }
  });

  const page = await context.newPage();

  // LOGIN
  await login(page);

  console.log("Crawling site...");

  const urls = await crawlSite(page);

  console.log("Discovered pages:", urls.length);

  let passed = 0;
  let failed = 0;

  for (const url of urls) {

    console.log(`Testing: ${url}`);

    await page.goto(url, { waitUntil: "networkidle" });

    const dom = await page.content();
    const title = await page.title();

    const script = await generateScript(dom, url, title);

    const result = await runTest(page, script, url);

    if (result.status === "passed") {
      passed++;
      console.log("✓ Passed");
    } else {
      failed++;
      console.log("✗ Failed:", result.error);
    }

    await db.query(
      `INSERT INTO test_results(url,status,error,screenshot)
       VALUES($1,$2,$3,$4)`,
      [url, result.status, result.error, result.screenshot]
    );

  }

  await browser.close();

  console.log("\nRESULTS");
  console.log("Passed:", passed);
  console.log("Failed:", failed);

}

agent().catch(console.error);