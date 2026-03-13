const path = require('path');

async function runTest(page, script, url) {

  let screenshot = null;

  try {

    await page.goto(url, { waitUntil: 'networkidle' });

    const fn = new Function('page', 'playwright', script);

    await fn(page, require('playwright'));

    return {
      status: "passed",
      error: null,
      screenshot
    };

  }
  catch (err) {

    screenshot = path.join(
      process.env.SCREENSHOT_DIR,
      `fail-${Date.now()}.png`
    );

    await page.screenshot({
      path: screenshot,
      fullPage: true
    });

    return {
      status: "failed",
      error: err.message,
      screenshot
    };

  }

}

module.exports = runTest;