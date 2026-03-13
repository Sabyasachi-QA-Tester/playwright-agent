const fetch = require('node-fetch');

async function generateScript(dom, url, title) {

  const prompt = `
You are a QA engineer.

Write a Playwright Node.js test.

Page title: ${title}
URL: ${url}

DOM:
${dom.substring(0,3000)}

Requirements:
- launch chromium
- use page.waitForSelector
- add 3 assertions
- close browser properly

Return only JavaScript.
`;

  const res = await fetch(`${process.env.OLLAMA_URL}/api/generate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: process.env.OLLAMA_MODEL,
      prompt: prompt,
      stream: false
    })
  });

  const data = await res.json();
  return data.response;
}

module.exports = generateScript;