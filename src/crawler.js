// Breadth-first crawl of every page under the configured scope, collecting <img> data from each.
const { isLoginPage, relogin } = require('./auth');

const SKIP_PATH = /\/(libs|etc|bin|mnt|crx|apps|system|conf)\/|\/editor\.html|logout/i;
const PAGE_EXT = /\.html?$/i;

// Public AEM sites often map /content/<site>/a/b.html to the short URL /a/b.html, and a page can
// link with either form. Comparing paths with the /content/<site> prefix removed treats both as one page.
const shortPath = p => p.replace(/^\/content\/[^/]+(?=\/)/, '');

// Turn an href into { url, key } (url = what to visit, key = for de-duplication), or null if out of scope.
function normalize(href, cfg) {
  let u;
  try { u = new URL(href); } catch { return null; }
  if (u.origin !== cfg.origin) return null;
  if (!PAGE_EXT.test(u.pathname)) return null;
  if (SKIP_PATH.test(u.pathname)) return null;
  const key = shortPath(u.pathname);
  if (!key.startsWith(shortPath(cfg.scope))) return null;
  u.hash = '';
  u.search = '';
  for (const [k, v] of Object.entries(cfg.carryParams)) u.searchParams.set(k, v);
  return { url: u.href, key };
}

// Scroll to the bottom so lazy-loaded images swap in their real src.
async function autoScroll(page) {
  await page.evaluate(async () => {
    const step = window.innerHeight;
    for (let y = 0; y < document.body.scrollHeight; y += step) {
      window.scrollTo(0, y);
      await new Promise(r => setTimeout(r, 150));
    }
    window.scrollTo(0, 0);
  }).catch(() => {});
}

async function collectPageData(page) {
  return page.evaluate(() => {
    const visible = el => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
    const images = Array.from(document.querySelectorAll('img')).map((img, i) => ({
      index: i + 1,
      src: img.getAttribute('src'),
      resolvedSrc: img.currentSrc || img.src || '',
      srcset: img.getAttribute('srcset'),
      dataSrc: img.getAttribute('data-src'),
      alt: img.getAttribute('alt'),
      loaded: img.complete && img.naturalWidth > 0,
      visible: visible(img),
    }));
    const links = Array.from(document.querySelectorAll('a[href]')).map(a => a.href);
    return { title: document.title, images, links };
  });
}

async function visit(page, url, cfg, allowRelogin = true) {
  const resp = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForLoadState('load', { timeout: 20000 }).catch(() => {});
  if (allowRelogin && ((resp && resp.status() === 401) || await isLoginPage(page))) {
    console.log('  [auth] Session lost mid-crawl — logging in again.');
    await relogin(page, cfg);
    return visit(page, url, cfg, false);
  }
  await autoScroll(page);
  await page.waitForTimeout(800);
  return resp;
}

// onPage(pageResult) is called after each page so the caller can log progress.
async function crawl(page, cfg, onPage = () => {}) {
  const start = normalize(cfg.startUrl, cfg) || { url: cfg.startUrl, key: cfg.startUrl };
  const queue = [start.url];
  const seen = new Set([start.key]);
  const pages = [];

  while (queue.length && pages.length < cfg.maxPages) {
    const url = queue.shift();
    const result = { url, title: '', httpStatus: null, error: null, images: [] };
    try {
      const resp = await visit(page, url, cfg);
      result.httpStatus = resp ? resp.status() : null;
      if (result.httpStatus && result.httpStatus >= 400) {
        result.error = `Page returned HTTP ${result.httpStatus}`;
      }
      const data = await collectPageData(page);
      result.title = data.title;
      result.images = data.images;
      for (const href of data.links) {
        const n = normalize(href, cfg);
        if (n && !seen.has(n.key)) { seen.add(n.key); queue.push(n.url); }
      }
    } catch (e) {
      result.error = `Failed to load: ${e.message.split('\n')[0]}`;
    }
    pages.push(result);
    onPage(result, pages.length, queue.length);
  }

  return { pages, truncated: queue.length > 0, remaining: queue.length };
}

module.exports = { crawl };
