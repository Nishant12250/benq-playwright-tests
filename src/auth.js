// AEM login with session reuse.
// The first run logs in through the AEM login form and saves cookies to .auth/aem-session_<host>.json.
// Later runs load that file and only log in again if the saved session no longer works.
const fs = require('fs');

const USER_SELECTORS = ['#username', 'input[name="j_username"]'];
const PASS_SELECTORS = ['#password', 'input[name="j_password"]'];
const SUBMIT_SELECTORS = ['#submit-button', 'button[type="submit"]', 'input[type="submit"]'];

const CONTEXT_OPTIONS = {
  viewport: { width: 1366, height: 768 },
  ignoreHTTPSErrors: true,
};

async function isLoginPage(page) {
  if (page.url().includes('/libs/granite/core/content/login.html')) return true;
  return (await page.$('input[name="j_username"], #username')) !== null;
}

async function firstExisting(page, selectors) {
  for (const s of selectors) {
    const el = await page.$(s);
    if (el) return el;
  }
  return null;
}

async function login(page, cfg) {
  console.log(`[auth] Logging in to ${cfg.loginUrl} as ${cfg.username}…`);
  await page.goto(cfg.loginUrl, { waitUntil: 'domcontentloaded', timeout: 60000 });

  const user = await firstExisting(page, USER_SELECTORS);
  const pass = await firstExisting(page, PASS_SELECTORS);
  if (!user || !pass) throw new Error('AEM login form not found on login page.');
  await user.fill(cfg.username);
  await pass.fill(cfg.password);

  const submit = await firstExisting(page, SUBMIT_SELECTORS);
  await Promise.all([
    page.waitForLoadState('domcontentloaded').catch(() => {}),
    submit ? submit.click() : pass.press('Enter'),
  ]);

  // AEM sets a "login-token" cookie on success.
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    const cookies = await page.context().cookies(cfg.origin);
    if (cookies.some(c => c.name === 'login-token')) {
      console.log('[auth] Login successful.');
      return;
    }
    await page.waitForTimeout(500);
  }
  throw new Error('AEM login failed: no login-token cookie after submitting the form. Check AEM_USERNAME / AEM_PASSWORD.');
}

async function sessionWorks(page, cfg) {
  const resp = await page.goto(cfg.startUrl, { waitUntil: 'domcontentloaded', timeout: 60000 }).catch(() => null);
  if (!resp) return false;
  if (resp.status() === 401 || resp.status() === 403) return false;
  return !(await isLoginPage(page));
}

// Returns { context, page } with an authenticated session.
async function getAuthenticatedContext(browser, cfg) {
  if (!cfg.freshLogin && fs.existsSync(cfg.sessionFile)) {
    const context = await browser.newContext({ ...CONTEXT_OPTIONS, storageState: cfg.sessionFile });
    const page = await context.newPage();
    if (await sessionWorks(page, cfg)) {
      console.log(`[auth] Reusing saved session (${cfg.sessionFile}).`);
      return { context, page };
    }
    console.log('[auth] Saved session expired — logging in again.');
    await context.close();
  }

  const context = await browser.newContext(CONTEXT_OPTIONS);
  const page = await context.newPage();
  await login(page, cfg);
  await context.storageState({ path: cfg.sessionFile });
  console.log(`[auth] Session saved to ${cfg.sessionFile}.`);
  if (!(await sessionWorks(page, cfg))) {
    throw new Error(`Logged in, but the start URL still is not accessible: ${cfg.startUrl}`);
  }
  return { context, page };
}

// Used mid-crawl if a page bounces to the login screen.
async function relogin(page, cfg) {
  await login(page, cfg);
  await page.context().storageState({ path: cfg.sessionFile });
}

module.exports = { getAuthenticatedContext, relogin, isLoginPage };
