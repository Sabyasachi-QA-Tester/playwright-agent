async function login(page) {

  console.log("Opening creator page...");

  await page.goto("https://dev.panini8.com/creator", {
    waitUntil: "networkidle"
  });

  await page.waitForSelector('input[type="password"]');

  const inputs = page.locator("input");

  await inputs.nth(0).fill(process.env.LOGIN_EMAIL);

  await page.locator('input[type="password"]').fill(process.env.LOGIN_PASSWORD);

  await page.locator('button').filter({ hasText: /sign in|login/i }).click();

  await page.waitForLoadState("networkidle");

  console.log("Login successful");

}
module.exports = login;