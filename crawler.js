async function crawlSite(page) {

  const links = await page.evaluate(() => {
    const anchors = Array.from(document.querySelectorAll('a'));
    return anchors
      .map(a => a.href)
      .filter(href => href.includes('/creator'));
  });

  return [...new Set(links)];
}

module.exports = crawlSite;