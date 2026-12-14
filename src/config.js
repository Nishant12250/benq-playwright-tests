// Central config: reads the .env file, then lets CLI flags override it.
//   node run-image-audit.js --url <start url> [--max-pages 50] [--headed] [--fresh-login]
const path = require('path');
const fs = require('fs');
const { ROOT, ENV_FILE, headless } = require('./env');

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) continue;
    const key = a.slice(2);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) args[key] = true;
    else { args[key] = next; i++; }
  }
  return args;
}

function bool(v, dflt) {
  if (v === undefined || v === '') return dflt;
  return v === true || /^(1|true|yes)$/i.test(String(v));
}

function loadConfig(argv = process.argv.slice(2)) {
  const args = parseArgs(argv);

  const startUrl = args.url || process.env.START_URL;
  if (!startUrl) throw new Error(`START_URL is not set. Add it to ${ENV_FILE} or pass --url <url>.`);
  const start = new URL(startUrl);

  const username = process.env.AEM_USERNAME;
  const password = process.env.AEM_PASSWORD;
  if (!username || !password) throw new Error(`AEM_USERNAME / AEM_PASSWORD missing in ${ENV_FILE}.`);

  // Use AEM_LOGIN_URL from .env as-is. Only when --url switches to a different host than the
  // .env START_URL is the login URL derived from the new host instead.
  const envStartOrigin = process.env.START_URL ? new URL(process.env.START_URL).origin : null;
  const switchedHost = args.url && envStartOrigin && envStartOrigin !== start.origin;
  const loginUrl = (!switchedHost && process.env.AEM_LOGIN_URL)
    || `${start.origin}/libs/granite/core/content/login.html`;

  // Crawl scope: by default the folder that contains the start page,
  // e.g. /content/guide/business/projector-accessory/qp30/en/
  const scope = args.scope || process.env.CRAWL_SCOPE
    || start.pathname.substring(0, start.pathname.lastIndexOf('/') + 1);

  const hostSlug = start.host.replace(/[^a-zA-Z0-9]+/g, '_');
  const authDir = path.join(ROOT, '.auth');
  const reportsDir = process.env.REPORTS_DIR || path.join(ROOT, 'benq-cookie-consent-tests', 'reports', 'image-audit');
  fs.mkdirSync(authDir, { recursive: true });
  fs.mkdirSync(reportsDir, { recursive: true });

  return {
    envFile: ENV_FILE,
    startUrl: start.href,
    origin: start.origin,
    loginUrl,
    username,
    password,
    scope,
    // Query params from the start URL (e.g. wcmmode=disabled) are carried to every crawled page.
    carryParams: Object.fromEntries(start.searchParams),
    requiredDomain: (args.domain || process.env.IMAGE_SRC_DOMAIN || 'benq.com').toLowerCase(),
    // Comma-separated; an <img> src containing any of these also passes.
    allowedPaths: (process.env.IMAGE_SRC_ALLOWED_PATHS ?? 'etc.clientlibs/docshub-components')
      .split(',').map(s => s.trim()).filter(Boolean),
    maxPages: parseInt(args['max-pages'] || process.env.MAX_PAGES || '500', 10),
    headless: !bool(args.headed, false) && headless(true),
    freshLogin: bool(args['fresh-login'], false) || bool(process.env.FORCE_LOGIN, false),
    sessionFile: path.join(authDir, `aem-session_${hostSlug}.json`),
    reportsDir,
    hostSlug,
  };
}

module.exports = { loadConfig };
