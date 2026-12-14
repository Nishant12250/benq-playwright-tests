// Image src audit for an AEM site.
//
//   npm run audit:images                         # uses START_URL from the .env
//   npm run audit:images -- --url <other url>    # run against a different site/page
//   npm run audit:images -- --max-pages 20 --headed --fresh-login
//
// Flow: log in to AEM (or reuse saved session) → crawl every page under the start URL's
// folder → check every <img> src is on benq.com → write HTML + JSON report.
const { chromium } = require('playwright');
const { loadConfig } = require('./src/config');
const { getAuthenticatedContext } = require('./src/auth');
const { crawl } = require('./src/crawler');
const { evaluateImage } = require('./src/image-check');
const { writeReport } = require('./src/report');

async function main() {
  const cfg = loadConfig();
  console.log('=== Image src audit ===');
  console.log(`Start URL : ${cfg.startUrl}`);
  console.log(`Scope     : ${cfg.origin}${cfg.scope}`);
  console.log(`Rule      : <img> src passes if hosted on ${cfg.requiredDomain}${cfg.allowedPaths.map(p => ` OR contains "${p}"`).join('')}`);
  console.log(`Max pages : ${cfg.maxPages}\n`);

  const startedAt = new Date();
  const browser = await chromium.launch({ headless: cfg.headless });
  let run;
  try {
    const { context, page } = await getAuthenticatedContext(browser, cfg);
    page.setDefaultTimeout(30000);

    const result = await crawl(page, cfg, (p, done, queued) => {
      for (const img of p.images) Object.assign(img, evaluateImage(img, p.url, { domain: cfg.requiredDomain, allowedPaths: cfg.allowedPaths }));
      const failed = p.images.filter(i => i.status === 'FAIL').length;
      const tag = p.error ? 'ERROR' : failed ? `${failed} FAIL` : 'PASS';
      console.log(`[${done}] ${tag.padEnd(7)} ${p.images.length} imgs  ${p.url}${p.error ? '  — ' + p.error : ''}  (queue: ${queued})`);
    });

    // Refresh the saved session at the end so the next run starts with the newest cookies.
    await context.storageState({ path: cfg.sessionFile });
    run = { config: cfg, startedAt, finishedAt: new Date(), ...result };
  } finally {
    await browser.close();
  }

  const { htmlPath, jsonPath, summary: s } = writeReport(run);
  console.log('\n=== Done ===');
  console.log(`Pages ${s.pagesCrawled} | Images ${s.totalImages} | PASS ${s.passed} | FAIL ${s.failed} | Unique bad src ${s.uniqueFailures.length} | Page errors ${s.pageErrors}`);
  if (run.truncated) console.log(`Stopped at page limit; ${run.remaining} pages not visited.`);
  console.log(`HTML report: ${htmlPath}`);
  console.log(`JSON data  : ${jsonPath}`);
  process.exitCode = s.failed || s.pageErrors ? 1 : 0;
}

main().catch(err => { console.error('Fatal:', err.message); process.exit(2); });
