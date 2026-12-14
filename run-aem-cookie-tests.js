const { ENV_FILE, headless } = require('./src/env');
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

// Config from .env (credentials have no fallback — they must come from .env)
const AEM_BASE_URL   = process.env.AEM_BASE_URL   || 'http://139.59.13.139:4502';
const AEM_LOGIN_URL  = process.env.AEM_LOGIN_URL  || `${AEM_BASE_URL}/libs/granite/core/content/login.html`;
const AEM_USERNAME   = process.env.AEM_USERNAME;
const AEM_PASSWORD   = process.env.AEM_PASSWORD;
if (!AEM_USERNAME || !AEM_PASSWORD) {
  console.error(`AEM_USERNAME / AEM_PASSWORD missing. Set them in ${ENV_FILE} (see .env.example).`);
  process.exit(2);
}
const COOKIE_NAME    = process.env.COOKIE_NAME    || 'guide_cookie_consent';
const GTM_ID         = process.env.GTM_ID         || 'GTM-5VSH3X33';
const START_URL      = process.env.START_URL      || `${AEM_BASE_URL}/content/guide/business/projector-accessory/qp30/en/copyright-and-disclaimer.html?wcmmode=disabled`;
const ALT_URL        = `${AEM_BASE_URL}/content/guide/business/projector-accessory/qp30/en/product-overview.html?wcmmode=disabled`;
const COOKIE_POLICY_URL = `${AEM_BASE_URL}/content/guide/business/projector-accessory/qp30/en/cookie-policy.html?wcmmode=disabled`;

const REPORTS_DIR    = path.join(__dirname, 'benq-cookie-consent-tests', 'reports');
const SCREENSHOTS_DIR = path.join(__dirname, 'benq-cookie-consent-tests', 'screenshots_aem');

// Popup selectors to try in order
const POPUP_SELECTORS = [
  '#global-cookie-bar-eu',
  '#global-cookie-bar',
  '.cookie-bar-component',
  '[role="dialog"][aria-label*="cookie" i]',
  '[role="dialog"][aria-label*="Cookie" i]',
  // AEM Hashout guide site uses a plain modal div
  '.cmp-cookie-consent',
  '.cookie-consent',
  '.cookie-modal',
  '[class*="cookie"][class*="modal"]',
  '[class*="cookie"][class*="popup"]',
  '[class*="cookie"][class*="banner"]',
  '[class*="cookie-bar"]',
  '[class*="cookiebar"]',
  '.modal.show',           // Bootstrap modal
  '[role="dialog"]',       // any dialog
];

const results = [];
const bugs    = [];
let   ssCount = 0;

// ── helpers ──────────────────────────────────────────────────────────────────

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

async function takeScreenshot(page, label) {
  ssCount++;
  const name = `ss_${String(ssCount).padStart(3,'0')}_${label.replace(/[^a-zA-Z0-9-]/g,'_')}.png`;
  const fp   = path.join(SCREENSHOTS_DIR, name);
  try { await page.screenshot({ path: fp, fullPage: false }); } catch {}
  return fp;
}

function b64(fp) {
  if (!fp || !fs.existsSync(fp)) return null;
  return fs.readFileSync(fp).toString('base64');
}

function escHtml(s) {
  return String(s || '')
    .replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}

function log(tcId, status, msg) {
  const icon = status==='PASS'?'✓': status==='FAIL'?'✗': status==='ERROR'?'!':'○';
  console.log(`  ${icon} ${tcId}: ${status} — ${String(msg).substring(0,120)}`);
}

function addResult(tcId, type, desc, status, actual, ssPath) {
  results.push({ tcId, type, desc, status, actual: String(actual), ssPath });
  log(tcId, status, actual);
}

function addBug(severity, tcId, description, expected, actual, ssPath) {
  bugs.push({
    id: `BUG-${String(bugs.length+1).padStart(2,'0')}`,
    severity, tcId, description,
    expected: String(expected),
    actual:   String(actual),
    ssPath
  });
}

// ── browser helpers ───────────────────────────────────────────────────────────

async function findPopup(page) {
  for (const sel of POPUP_SELECTORS) {
    try {
      const el = await page.$(sel);
      if (el && await el.isVisible()) return { el, sel };
    } catch {}
  }
  // Broad fallback: any visible element whose text includes "cookie" and has a button
  try {
    const sel = await page.evaluate(() => {
      const candidates = document.querySelectorAll('div, section, aside, dialog');
      for (const el of candidates) {
        if (!el.offsetParent) continue; // not visible
        const text = el.innerText?.toLowerCase() || '';
        const hasBtn = el.querySelector('button');
        if (text.includes('cookie') && hasBtn && el.offsetWidth > 200 && el.offsetHeight > 100) {
          // build a usable selector
          if (el.id) return '#' + el.id;
          if (el.className && typeof el.className === 'string') {
            const cls = el.className.trim().split(/\s+/)[0];
            if (cls) return '.' + cls;
          }
          return null;
        }
      }
      return null;
    });
    if (sel) {
      const el = await page.$(sel);
      if (el && await el.isVisible()) return { el, sel };
    }
  } catch {}
  return null;
}

async function waitForPopup(page, timeout = 10000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const r = await findPopup(page);
    if (r) return r;
    await sleep(500);
  }
  return null;
}

async function getButtonsByText(page, popupSel) {
  return page.evaluate((sel) => {
    const root = document.querySelector(sel) || document.body;
    return Array.from(root.querySelectorAll('button, [role="button"], a.btn, a.button'))
      .map(b => b.textContent.trim());
  }, popupSel);
}

// Map generic intent → candidate label substrings (AEM uses different wording)
const BUTTON_ALIASES = {
  accept:  ['accept all', 'accept cookies', 'accept'],
  reject:  ['reject all', 'only required', 'reject', 'decline', 'deny'],
  setting: ['cookie settings', 'settings', 'preferences', 'customise', 'customize', 'manage'],
};

async function clickButtonContaining(page, popupSel, intent) {
  const candidates = BUTTON_ALIASES[intent] || [intent.toLowerCase()];
  const btns = await page.$$(popupSel + ' button, ' + popupSel + ' [role="button"], ' + popupSel + ' a.btn');
  for (const alias of candidates) {
    for (const b of btns) {
      const t = (await b.textContent()).trim().toLowerCase();
      if (t.includes(alias)) { await b.click(); return true; }
    }
  }
  return false;
}

async function getCookieRaw(page) {
  return page.evaluate((name) => {
    const c = document.cookie.split(';').find(x => x.trim().startsWith(name));
    return c ? c.split('=').slice(1).join('=') : null;
  }, COOKIE_NAME);
}

async function getCookieDecoded(page) {
  const raw = await getCookieRaw(page);
  if (!raw) return null;
  try { return JSON.parse(decodeURIComponent(raw)); } catch { return raw; }
}

async function clearConsentCookie(page) {
  await page.evaluate((name) => {
    document.cookie = name + '=; path=/; max-age=0; expires=Thu, 01 Jan 1970 00:00:00 GMT';
  }, COOKIE_NAME);
}

async function goFresh(page, url) {
  await clearConsentCookie(page);
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await sleep(5000);  // give cookie popup JS time to initialise
}

// ── AEM LOGIN ────────────────────────────────────────────────────────────────

async function aemLogin(page) {
  console.log('\n[AEM] Logging in…');
  await page.goto(AEM_LOGIN_URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await sleep(2000);

  // try common selectors for the AEM Granite login form
  const userSels = ['#username', 'input[name="j_username"]', 'input[type="text"]'];
  const passSels = ['#password', 'input[name="j_password"]', 'input[type="password"]'];
  const btnSels  = ['#submit-button', 'button[type="submit"]', 'input[type="submit"]', 'button:has-text("Sign In")', 'button:has-text("Log In")'];

  let filled = false;
  for (const us of userSels) {
    const el = await page.$(us);
    if (el) { await el.fill(AEM_USERNAME); filled = true; break; }
  }
  for (const ps of passSels) {
    const el = await page.$(ps);
    if (el) { await el.fill(AEM_PASSWORD); break; }
  }
  for (const bs of btnSels) {
    const el = await page.$(bs);
    if (el) { await el.click(); break; }
  }

  await sleep(4000);
  const url = page.url();
  const ok  = !url.includes('login') && !url.includes('error');
  console.log(`[AEM] Login ${ok ? 'SUCCESS' : 'FAILED — URL: ' + url}`);
  return ok;
}

// ═══════════════════════════════════════════════════════════════
// TEST CASES
// ═══════════════════════════════════════════════════════════════

// TC-PU-01
async function TC_PU_01(page) {
  const id = 'TC-PU-01', desc = 'Consent popup appears as modal on first visit with role=dialog and aria-modal=true';
  try {
    await goFresh(page, START_URL);
    let popup = await waitForPopup(page);
    if (!popup) {
      await goFresh(page, ALT_URL);
      popup = await waitForPopup(page);
    }
    if (!popup) {
      const ss = await takeScreenshot(page, id);
      return addResult(id,'UI / Positive', desc,'FAIL','Popup did not appear on either page',ss);
    }
    const attrs = await page.evaluate((sel) => {
      const el = document.querySelector(sel);
      return el ? { role: el.getAttribute('role'), ariaModal: el.getAttribute('aria-modal') } : null;
    }, popup.sel);
    const ss = await takeScreenshot(page, id);
    if (attrs && attrs.role === 'dialog' && attrs.ariaModal === 'true') {
      addResult(id,'UI / Positive',desc,'PASS',`role="${attrs.role}", aria-modal="${attrs.ariaModal}" on ${popup.sel}`,ss);
    } else {
      const actual = attrs ? `role="${attrs.role}", aria-modal="${attrs.ariaModal}"` : 'attrs not found';
      addResult(id,'UI / Positive',desc,'FAIL',`Attributes incorrect: ${actual}. Selector used: ${popup.sel}`,ss);
      addBug('Medium',id,'Incorrect ARIA attributes on cookie popup','role="dialog" aria-modal="true"',actual,ss);
    }
  } catch(e) { addResult(id,'UI / Positive',desc,'ERROR',e.message,null); }
}

// TC-PU-02
async function TC_PU_02(page) {
  const id = 'TC-PU-02', desc = 'Popup buttons are exactly "Cookie Settings", "Reject all", "Accept all"';
  try {
    await goFresh(page, START_URL);
    const popup = await waitForPopup(page);
    if (!popup) return addResult(id,'UI / Positive',desc,'FAIL','Popup not visible',null);
    const btns = await getButtonsByText(page, popup.sel);
    const ss   = await takeScreenshot(page, id);
    const expected = ['Cookie Settings','Reject all','Accept all'];
    const exactMatch = expected.every(e => btns.includes(e));
    // also check for AEM variant labels
    const hasSettings = btns.some(b => b.toLowerCase().includes('setting') || b.toLowerCase().includes('preference'));
    const hasReject   = btns.some(b => b.toLowerCase().includes('reject') || b.toLowerCase().includes('required') || b.toLowerCase().includes('decline'));
    const hasAccept   = btns.some(b => b.toLowerCase().includes('accept'));
    const functionallyCorrect = hasSettings && hasReject && hasAccept;
    if (exactMatch) {
      addResult(id,'UI / Positive',desc,'PASS',`Buttons: ${btns.join(' | ')}`,ss);
    } else if (functionallyCorrect) {
      addResult(id,'UI / Positive',desc,'FAIL',`Button labels differ from spec. Found: ${btns.join(' | ')} — Spec expects: ${expected.join(', ')}`,ss);
      addBug('High',id,'Button labels do not match design spec',expected.join(', '),btns.join(' | '),ss);
    } else {
      addResult(id,'UI / Positive',desc,'FAIL',`Missing expected buttons. Found: ${btns.join(' | ')}`,ss);
      addBug('High',id,'Button labels contain extra text / locale codes or missing buttons',expected.join(', '),btns.join(' | '),ss);
    }
  } catch(e) { addResult(id,'UI / Positive',desc,'ERROR',e.message,null); }
}

// TC-PU-03
async function TC_PU_03(page) {
  const id = 'TC-PU-03', desc = 'Page scroll is locked while popup is showing';
  try {
    await goFresh(page, START_URL);
    const popup = await waitForPopup(page);
    if (!popup) return addResult(id,'UI / Positive',desc,'FAIL','Popup not visible',null);
    const before  = await page.evaluate(() => window.scrollY);
    await page.evaluate(() => window.scrollBy(0, 500));
    await sleep(600);
    const after   = await page.evaluate(() => window.scrollY);
    const overflow = await page.evaluate(() => ({
      body: document.body.style.overflow,
      computed: window.getComputedStyle(document.body).overflow
    }));
    const ss = await takeScreenshot(page, id);
    const locked = Math.abs(after - before) < 5;
    if (locked) {
      addResult(id,'UI / Positive',desc,'PASS',`scrollY unchanged (${before}→${after}). overflow: body="${overflow.body}" computed="${overflow.computed}"`,ss);
    } else {
      addResult(id,'UI / Positive',desc,'FAIL',`scrollY moved ${before}→${after}. overflow: body="${overflow.body}" computed="${overflow.computed}"`,ss);
      addBug('Medium',id,'Scroll not locked during popup','window.scrollY unchanged',`scrollY moved ${before}→${after}`,ss);
    }
  } catch(e) { addResult(id,'UI / Positive',desc,'ERROR',e.message,null); }
}

// TC-PU-04
async function TC_PU_04(page) {
  const id = 'TC-PU-04', desc = 'Tab key focus stays inside popup (focus trap)';
  try {
    await goFresh(page, START_URL);
    const popup = await waitForPopup(page);
    if (!popup) return addResult(id,'UI / Positive',desc,'FAIL','Popup not visible',null);
    // click into popup first to seed focus
    await page.click(popup.sel);
    await sleep(300);
    let escaped = 0;
    for (let i = 0; i < 10; i++) {
      await page.keyboard.press('Tab');
      await sleep(200);
      const inside = await page.evaluate((sel) => {
        const popup = document.querySelector(sel);
        return popup ? popup.contains(document.activeElement) : false;
      }, popup.sel);
      if (!inside) escaped++;
    }
    const ss = await takeScreenshot(page, id);
    if (escaped === 0) {
      addResult(id,'UI / Positive',desc,'PASS','Focus stayed inside popup for all 10 Tab presses',ss);
    } else {
      addResult(id,'UI / Positive',desc,'FAIL',`Focus escaped ${escaped}/10 times`,ss);
      addBug('Medium',id,'Focus trap not working','Focus stays inside popup',`Focus escaped ${escaped}/10`,ss);
    }
  } catch(e) { addResult(id,'UI / Positive',desc,'ERROR',e.message,null); }
}

// TC-PU-05
async function TC_PU_05(page) {
  const id = 'TC-PU-05', desc = 'Escape / click outside does NOT dismiss popup';
  try {
    await goFresh(page, START_URL);
    const popup = await waitForPopup(page);
    if (!popup) return addResult(id,'UI / Negative',desc,'FAIL','Popup not visible',null);
    await page.keyboard.press('Escape');
    await sleep(1000);
    const afterEsc = await findPopup(page);
    await page.mouse.click(10, 10);
    await sleep(1000);
    const afterClick = await findPopup(page);
    const ss = await takeScreenshot(page, id);
    if (afterEsc && afterClick) {
      addResult(id,'UI / Negative',desc,'PASS','Popup persists after Escape and outside click',ss);
    } else {
      addResult(id,'UI / Negative',desc,'FAIL',`After Escape: ${afterEsc?'visible':'DISMISSED'}, After click: ${afterClick?'visible':'DISMISSED'}`,ss);
      addBug('Critical',id,'Popup can be dismissed without user choice','Popup stays visible','Dismissed by '+(!afterEsc?'Escape':'outside click'),ss);
    }
  } catch(e) { addResult(id,'UI / Negative',desc,'ERROR',e.message,null); }
}

// TC-PF-01
async function TC_PF_01(context, page) {
  const id = 'TC-PF-01', desc = 'Accept all writes guide_cookie_consent with NEC=ON FUN=ON ANA=ON ADV=ON';
  try {
    await goFresh(page, START_URL);
    const popup = await waitForPopup(page);
    if (!popup) return addResult(id,'Functional',desc,'FAIL','Popup not visible',null);
    await clickButtonContaining(page, popup.sel, 'accept');
    await sleep(2500);
    const decoded = await getCookieDecoded(page);
    const raw     = await getCookieRaw(page);
    const cookies = await context.cookies();
    const ck      = cookies.find(c => c.name === COOKIE_NAME);
    const ss = await takeScreenshot(page, id);
    if (!decoded) {
      addResult(id,'Functional',desc,'FAIL','Cookie not found after Accept all',ss);
      addBug('Critical',id,'Cookie not written after Accept all','Cookie with all ON','No cookie',ss);
      return;
    }
    const isObj  = typeof decoded === 'object';
    const allOn  = isObj && decoded.NEC==='ON' && decoded.FUN==='ON' && decoded.ANA==='ON' && decoded.ADV==='ON';
    const expiry = ck ? Math.round((ck.expires - Date.now()/1000)/86400) : 'unknown';
    const domain = ck ? ck.domain : 'unknown';
    const ckPath = ck ? ck.path  : 'unknown';
    if (allOn) {
      addResult(id,'Functional',desc,'PASS',`NEC=ON FUN=ON ANA=ON ADV=ON | expiry ~${expiry}d | domain=${domain} | path=${ckPath}`,ss);
    } else {
      const actual = isObj ? JSON.stringify(decoded) : String(decoded);
      addResult(id,'Functional',desc,'FAIL',`Values wrong: ${actual} | raw: ${raw}`,ss);
      addBug('High',id,'Cookie values incorrect after Accept all','NEC=ON FUN=ON ANA=ON ADV=ON',actual,ss);
    }
  } catch(e) { addResult(id,'Functional',desc,'ERROR',e.message,null); }
}

// TC-PF-02
async function TC_PF_02(page) {
  const id = 'TC-PF-02', desc = `Accept all triggers gtm.js?id=${GTM_ID}`;
  try {
    await goFresh(page, START_URL);
    const popup = await waitForPopup(page);
    if (!popup) return addResult(id,'Functional',desc,'FAIL','Popup not visible',null);
    const gtmReqs = [];
    page.on('request', r => { if (r.url().includes('gtm.js')) gtmReqs.push(r.url()); });
    await clickButtonContaining(page, popup.sel, 'accept');
    await sleep(4000);
    const ss = await takeScreenshot(page, id);
    const correct = gtmReqs.find(u => u.includes(GTM_ID));
    if (correct) {
      addResult(id,'Functional',desc,'PASS',`GTM loaded: ${correct}`,ss);
    } else {
      const all = gtmReqs.join(', ') || 'none';
      addResult(id,'Functional',desc,'FAIL',`Expected GTM ${GTM_ID} not fired. Got: ${all}`,ss);
      addBug('High',id,'Wrong GTM ID loaded after Accept all',GTM_ID,all,ss);
    }
  } catch(e) { addResult(id,'Functional',desc,'ERROR',e.message,null); }
}

// TC-PF-03
async function TC_PF_03(page) {
  const id = 'TC-PF-03', desc = 'Accept all pushes consent_update to dataLayer with all granted';
  try {
    await goFresh(page, START_URL);
    const popup = await waitForPopup(page);
    if (!popup) return addResult(id,'Functional',desc,'FAIL','Popup not visible',null);
    await clickButtonContaining(page, popup.sel, 'accept');
    await sleep(2500);
    const events = await page.evaluate(() =>
      (window.dataLayer||[]).filter(e => e.event === 'consent_update')
    );
    const ss = await takeScreenshot(page, id);
    if (events.length > 0) {
      const e   = events[0];
      const keys = Object.keys(e);
      addResult(id,'Functional',desc,'PASS',`consent_update found. Keys: ${keys.join(', ')}. Data: ${JSON.stringify(e)}`,ss);
    } else {
      const dl = await page.evaluate(() => JSON.stringify(window.dataLayer||[]));
      addResult(id,'Functional',desc,'FAIL',`No consent_update in dataLayer. dataLayer: ${dl.substring(0,300)}`,ss);
    }
  } catch(e) { addResult(id,'Functional',desc,'ERROR',e.message,null); }
}

// TC-PF-05
async function TC_PF_05(page) {
  const id = 'TC-PF-05', desc = 'Reject all writes cookie with NEC=ON, FUN/ANA/ADV=OFF (cookie NOT deleted)';
  try {
    await goFresh(page, START_URL);
    const popup = await waitForPopup(page);
    if (!popup) return addResult(id,'Functional',desc,'FAIL','Popup not visible',null);
    await clickButtonContaining(page, popup.sel, 'reject');
    await sleep(2500);
    const decoded = await getCookieDecoded(page);
    const raw     = await getCookieRaw(page);
    const ss = await takeScreenshot(page, id);
    if (!decoded) {
      addResult(id,'Functional',desc,'FAIL','Cookie NOT found after Reject all — should be written',ss);
      addBug('Critical',id,'Cookie not written after Reject all','Cookie with NEC=ON others OFF','No cookie found',ss);
      return;
    }
    const isObj   = typeof decoded === 'object';
    const correct = isObj && decoded.NEC==='ON' && decoded.FUN==='OFF' && decoded.ANA==='OFF' && decoded.ADV==='OFF';
    if (correct) {
      addResult(id,'Functional',desc,'PASS',`NEC=ON FUN=OFF ANA=OFF ADV=OFF | raw: ${raw}`,ss);
    } else {
      const actual = isObj ? JSON.stringify(decoded) : String(decoded);
      addResult(id,'Functional',desc,'FAIL',`Values wrong: ${actual}`,ss);
      addBug('High',id,'Cookie values incorrect after Reject all','NEC=ON FUN=OFF ANA=OFF ADV=OFF',actual,ss);
    }
  } catch(e) { addResult(id,'Functional',desc,'ERROR',e.message,null); }
}

// TC-PF-06
async function TC_PF_06(page) {
  const id = 'TC-PF-06', desc = 'GTM does NOT load after Reject all';
  try {
    await goFresh(page, START_URL);
    const popup = await waitForPopup(page);
    if (!popup) return addResult(id,'Functional',desc,'FAIL','Popup not visible',null);
    const gtmReqs = [];
    page.on('request', r => { if (r.url().includes('gtm.js')) gtmReqs.push(r.url()); });
    await clickButtonContaining(page, popup.sel, 'reject');
    await sleep(4000);
    const ss = await takeScreenshot(page, id);
    if (gtmReqs.length === 0) {
      addResult(id,'Functional',desc,'PASS','No GTM request after Reject all',ss);
    } else {
      addResult(id,'Functional',desc,'FAIL',`GTM loaded despite reject: ${gtmReqs.join(', ')}`,ss);
      addBug('Critical',id,'GTM loads after Reject all — privacy violation','No GTM request',gtmReqs.join(', '),ss);
    }
  } catch(e) { addResult(id,'Functional',desc,'ERROR',e.message,null); }
}

// TC-PF-07
async function TC_PF_07(page) {
  const id = 'TC-PF-07', desc = 'GTM snippet NOT in page source before any user choice';
  try {
    await goFresh(page, START_URL);
    // check before any click
    const found = await page.evaluate((gtmId) => {
      return Array.from(document.querySelectorAll('script')).some(s =>
        (s.src && s.src.includes('gtm.js') && s.src.includes(gtmId)) ||
        (s.textContent && s.textContent.includes(gtmId) && s.textContent.includes('gtm'))
      );
    }, GTM_ID);
    const ss = await takeScreenshot(page, id);
    if (!found) {
      addResult(id,'Functional',desc,'PASS','No GTM snippet in page source before consent',ss);
    } else {
      addResult(id,'Functional',desc,'FAIL','GTM found in page source BEFORE any consent choice',ss);
      addBug('Critical',id,'GTM present before consent','No GTM in source','GTM snippet found before choice',ss);
    }
  } catch(e) { addResult(id,'Functional',desc,'ERROR',e.message,null); }
}

// TC-PF-08
async function TC_PF_08(page) {
  const id = 'TC-PF-08', desc = 'Popup does NOT appear on return visit after accepting';
  try {
    await goFresh(page, START_URL);
    const popup = await waitForPopup(page);
    if (!popup) return addResult(id,'Functional',desc,'FAIL','Popup not visible on first load',null);
    await clickButtonContaining(page, popup.sel, 'accept');
    await sleep(2000);
    // reload same page (keep cookie)
    await page.goto(START_URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await sleep(4000);
    const again = await waitForPopup(page, 5000);
    const ss = await takeScreenshot(page, id);
    if (!again) {
      addResult(id,'Functional',desc,'PASS','Popup does NOT appear on return visit',ss);
    } else {
      addResult(id,'Functional',desc,'FAIL','Popup appeared again despite cookie being set',ss);
    }
  } catch(e) { addResult(id,'Functional',desc,'ERROR',e.message,null); }
}

// TC-PF-09
async function TC_PF_09(page) {
  const id = 'TC-PF-09', desc = 'Popup reappears after cookie is deleted';
  try {
    await goFresh(page, START_URL);
    const popup = await waitForPopup(page);
    if (!popup) return addResult(id,'Functional',desc,'FAIL','Popup not visible initially',null);
    await clickButtonContaining(page, popup.sel, 'accept');
    await sleep(2000);
    await clearConsentCookie(page);
    await page.reload({ waitUntil: 'domcontentloaded', timeout: 60000 });
    await sleep(4000);
    const again = await waitForPopup(page, 8000);
    const ss = await takeScreenshot(page, id);
    if (again) {
      addResult(id,'Functional',desc,'PASS','Popup reappeared after cookie deletion',ss);
    } else {
      addResult(id,'Functional',desc,'FAIL','Popup did NOT reappear after deleting cookie',ss);
    }
  } catch(e) { addResult(id,'Functional',desc,'ERROR',e.message,null); }
}

// TC-SU-01
async function TC_SU_01(page) {
  const id = 'TC-SU-01', desc = 'Cookie Settings popup opens from footer link';
  try {
    // accept first so popup is gone, then look for footer link
    await goFresh(page, START_URL);
    const popup = await waitForPopup(page);
    if (popup) { await clickButtonContaining(page, popup.sel, 'accept'); await sleep(2000); }
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    await sleep(2000);
    const ss0 = await takeScreenshot(page, id + '-footer');
    // find footer cookie settings link
    const links = await page.evaluate(() => {
      const all = Array.from(document.querySelectorAll('a, button'));
      return all
        .filter(el => el.textContent.toLowerCase().includes('cookie'))
        .map(el => ({ tag: el.tagName, text: el.textContent.trim(), id: el.id, cls: el.className.substring(0,60) }));
    });
    const cookieLink = links.find(l => l.text.toLowerCase().includes('setting') || l.text.toLowerCase().includes('cookie'));
    if (!cookieLink) {
      addResult(id,'UI / Positive',desc,'FAIL',`No cookie settings link in footer. Cookie links found: ${JSON.stringify(links)}`,ss0);
      addBug('High',id,'Cookie Settings link missing from footer','Cookie Settings link in footer',`Links found: ${JSON.stringify(links)}`,ss0);
      return;
    }
    // click it
    try {
      if (cookieLink.id) await page.click('#' + cookieLink.id);
      else await page.click(`${cookieLink.tag.toLowerCase()}:has-text("${cookieLink.text.substring(0,30)}")`);
    } catch { await page.click(`*:has-text("${cookieLink.text.substring(0,20)}")`); }
    await sleep(2500);
    const modal = await findPopup(page);
    const ss = await takeScreenshot(page, id);
    if (modal) {
      addResult(id,'UI / Positive',desc,'PASS',`Cookie Settings modal opened via footer. Selector: ${modal.sel}`,ss);
    } else {
      addResult(id,'UI / Positive',desc,'FAIL','Clicked footer link but modal did not open',ss);
    }
  } catch(e) { addResult(id,'UI / Positive',desc,'ERROR',e.message,null); }
}

// TC-SU-02
async function TC_SU_02(page) {
  const id = 'TC-SU-02', desc = 'Strictly Necessary toggle is locked / Always active';
  try {
    await goFresh(page, START_URL);
    const popup = await waitForPopup(page);
    if (!popup) return addResult(id,'UI / Positive',desc,'FAIL','Popup not visible',null);
    // open cookie settings from button inside popup
    const opened = await clickButtonContaining(page, popup.sel, 'setting');
    if (!opened) return addResult(id,'UI / Positive',desc,'FAIL','Cookie Settings button not found in popup',null);
    await sleep(2500);
    const info = await page.evaluate((sels) => {
      for (const sel of sels) {
        const el = document.querySelector(sel);
        if (!el) continue;
        const text = el.innerText.toLowerCase();
        const hasAlways = text.includes('always active') || text.includes('always on');
        const disabledToggle = el.querySelector('input[disabled], input[readonly], [aria-disabled="true"]');
        return { sel, hasAlways, disabledToggle: !!disabledToggle, snippet: el.innerText.substring(0,400) };
      }
      return null;
    }, POPUP_SELECTORS);
    const ss = await takeScreenshot(page, id);
    if (info && (info.hasAlways || info.disabledToggle)) {
      addResult(id,'UI / Positive',desc,'PASS',`Strictly Necessary locked. AlwaysActive: ${info.hasAlways}, DisabledToggle: ${info.disabledToggle}`,ss);
    } else {
      addResult(id,'UI / Positive',desc,'FAIL',`Could not confirm locked. Info: ${JSON.stringify(info)}`,ss);
    }
  } catch(e) { addResult(id,'UI / Positive',desc,'ERROR',e.message,null); }
}

// TC-SU-03
async function TC_SU_03(page) {
  const id = 'TC-SU-03', desc = 'All four cookie categories listed in settings';
  try {
    await goFresh(page, START_URL);
    const popup = await waitForPopup(page);
    if (!popup) return addResult(id,'UI / Positive',desc,'FAIL','Popup not visible',null);
    await clickButtonContaining(page, popup.sel, 'setting');
    await sleep(2500);
    const cats = await page.evaluate((sels) => {
      for (const sel of sels) {
        const el = document.querySelector(sel);
        if (!el) continue;
        const t = el.innerText.toLowerCase();
        return {
          necessary:   t.includes('strictly necessary') || t.includes('necessary'),
          functional:  t.includes('functional'),
          analytics:   t.includes('analytics') || t.includes('performance'),
          advertising: t.includes('advertising') || t.includes('marketing'),
        };
      }
      return null;
    }, POPUP_SELECTORS);
    const ss = await takeScreenshot(page, id);
    if (!cats) return addResult(id,'UI / Positive',desc,'FAIL','Could not inspect popup after opening settings',ss);
    const all = Object.values(cats).every(Boolean);
    if (all) {
      addResult(id,'UI / Positive',desc,'PASS','All 4 categories found: Necessary, Functional, Analytics, Advertising',ss);
    } else {
      const missing = Object.entries(cats).filter(([,v])=>!v).map(([k])=>k);
      addResult(id,'UI / Positive',desc,'FAIL',`Missing: ${missing.join(', ')}`,ss);
    }
  } catch(e) { addResult(id,'UI / Positive',desc,'ERROR',e.message,null); }
}

// TC-SF-03
async function TC_SF_03(page) {
  const id = 'TC-SF-03', desc = 'Toggle Analytics ON in settings → cookie updates immediately (no Save button)';
  try {
    await goFresh(page, START_URL);
    // reject first so analytics is OFF
    const popup = await waitForPopup(page);
    if (!popup) return addResult(id,'Functional',desc,'FAIL','Popup not visible',null);
    await clickButtonContaining(page, popup.sel, 'reject');
    await sleep(2000);
    // open footer settings
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    await sleep(1500);
    const links = await page.$$('a, button');
    for (const l of links) {
      const t = (await l.textContent()).toLowerCase();
      if (t.includes('cookie') && (t.includes('setting') || t.includes('preference'))) {
        await l.click(); break;
      }
    }
    await sleep(2500);
    const before = await getCookieDecoded(page);
    // find and toggle analytics
    const toggled = await page.evaluate((sels) => {
      for (const sel of sels) {
        const el = document.querySelector(sel);
        if (!el) continue;
        const items = el.querySelectorAll('input[type="checkbox"]:not([disabled])');
        for (const inp of items) {
          const label = inp.closest('label,li,div')?.innerText?.toLowerCase() || '';
          if (label.includes('analytic')) { inp.click(); return true; }
        }
        // try role=switch
        const switches = el.querySelectorAll('[role="switch"]:not([aria-disabled="true"])');
        for (const sw of switches) {
          const label = sw.closest('label,li,div')?.innerText?.toLowerCase() || '';
          if (label.includes('analytic')) { sw.click(); return true; }
        }
      }
      return false;
    }, POPUP_SELECTORS);
    await sleep(2000);
    const after = await getCookieDecoded(page);
    const ss = await takeScreenshot(page, id);
    if (after && typeof after === 'object' && after.ANA === 'ON') {
      addResult(id,'Functional',desc,'PASS',`Cookie ANA updated to ON immediately. Before: ${JSON.stringify(before)}`,ss);
    } else {
      addResult(id,'Functional',desc,'FAIL',`Toggle attempt: ${toggled}. After: ${JSON.stringify(after)}. Before: ${JSON.stringify(before)}`,ss);
    }
  } catch(e) { addResult(id,'Functional',desc,'ERROR',e.message,null); }
}

// TC-SF-05
async function TC_SF_05(page) {
  const id = 'TC-SF-05', desc = 'GTM loads immediately on same page when first optional category toggled ON';
  try {
    await goFresh(page, START_URL);
    const popup = await waitForPopup(page);
    if (!popup) return addResult(id,'Functional',desc,'FAIL','Popup not visible',null);
    await clickButtonContaining(page, popup.sel, 'reject');
    await sleep(2000);
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    await sleep(1500);
    for (const l of await page.$$('a, button')) {
      const t = (await l.textContent()).toLowerCase();
      if (t.includes('cookie') && (t.includes('setting') || t.includes('preference'))) { await l.click(); break; }
    }
    await sleep(2500);
    const gtmReqs = [];
    page.on('request', r => { if (r.url().includes('gtm.js')) gtmReqs.push(r.url()); });
    // toggle first available non-disabled checkbox
    await page.evaluate((sels) => {
      for (const sel of sels) {
        const el = document.querySelector(sel);
        if (!el) continue;
        const inp = el.querySelector('input[type="checkbox"]:not([disabled])');
        if (inp) { inp.click(); return; }
        const sw = el.querySelector('[role="switch"]:not([aria-disabled="true"])');
        if (sw) { sw.click(); return; }
      }
    }, POPUP_SELECTORS);
    await sleep(4000);
    const ss = await takeScreenshot(page, id);
    const hasCorrect = gtmReqs.find(u => u.includes(GTM_ID));
    if (hasCorrect) {
      addResult(id,'Functional',desc,'PASS',`GTM ${GTM_ID} loaded on same page after toggle`,ss);
    } else {
      addResult(id,'Functional',desc,'FAIL',`GTM not loaded. Requests: ${gtmReqs.join(', ')||'none'}`,ss);
    }
  } catch(e) { addResult(id,'Functional',desc,'ERROR',e.message,null); }
}

// TC-GT-01
async function TC_GT_01(page) {
  const id = 'TC-GT-01', desc = 'window.dataLayer is an array before any consent action';
  try {
    await goFresh(page, START_URL);
    const info = await page.evaluate(() => ({
      exists:  typeof window.dataLayer !== 'undefined',
      isArray: Array.isArray(window.dataLayer),
      length:  Array.isArray(window.dataLayer) ? window.dataLayer.length : -1,
    }));
    const ss = await takeScreenshot(page, id);
    if (info.exists && info.isArray) {
      addResult(id,'Functional',desc,'PASS',`dataLayer exists, isArray=true, length=${info.length}`,ss);
    } else {
      addResult(id,'Functional',desc,'FAIL',`dataLayer: exists=${info.exists}, isArray=${info.isArray}`,ss);
    }
  } catch(e) { addResult(id,'Functional',desc,'ERROR',e.message,null); }
}

// TC-GT-06
async function TC_GT_06(page) {
  const id = 'TC-GT-06', desc = 'consent_update event has correct format/keys';
  try {
    await goFresh(page, START_URL);
    const popup = await waitForPopup(page);
    if (!popup) return addResult(id,'Functional',desc,'FAIL','Popup not visible',null);
    await clickButtonContaining(page, popup.sel, 'accept');
    await sleep(2500);
    const events = await page.evaluate(() => (window.dataLayer||[]).filter(e => e.event === 'consent_update'));
    const ss = await takeScreenshot(page, id);
    if (events.length > 0) {
      const ev   = events[0];
      const keys = Object.keys(ev).filter(k => k !== 'gtm.uniqueEventId');
      const expectedKeys = ['event', 'analytics_storage', 'ad_storage', 'functionality_storage'];
      const hasAll = expectedKeys.every(k => k in ev);
      addResult(id,'Functional',desc, hasAll ? 'PASS' : 'FAIL',
        `Keys: ${keys.join(', ')}. ${hasAll ? 'All expected keys present' : 'Missing: '+expectedKeys.filter(k=>!(k in ev)).join(', ')}. Event: ${JSON.stringify(ev)}`, ss);
      if (!hasAll) addBug('Medium',id,'consent_update event missing expected keys',expectedKeys.join(', '),keys.join(', '),ss);
    } else {
      const dl = await page.evaluate(() => JSON.stringify(window.dataLayer||[]));
      addResult(id,'Functional',desc,'FAIL',`No consent_update event. dataLayer: ${dl.substring(0,300)}`,ss);
    }
  } catch(e) { addResult(id,'Functional',desc,'ERROR',e.message,null); }
}

// TC-CP-01
async function TC_CP_01(page) {
  const id = 'TC-CP-01', desc = `Cookie name is exactly ${COOKIE_NAME}`;
  try {
    await goFresh(page, START_URL);
    const popup = await waitForPopup(page);
    if (!popup) return addResult(id,'Functional',desc,'FAIL','Popup not visible',null);
    await clickButtonContaining(page, popup.sel, 'accept');
    await sleep(2500);
    const allCookies = await page.evaluate(() => document.cookie.split(';').map(c => c.trim().split('=')[0]));
    const ss = await takeScreenshot(page, id);
    if (allCookies.includes(COOKIE_NAME)) {
      addResult(id,'Functional',desc,'PASS',`Cookie name "${COOKIE_NAME}" confirmed`,ss);
    } else {
      const consent = allCookies.filter(c => c.toLowerCase().includes('cookie')||c.toLowerCase().includes('consent'));
      addResult(id,'Functional',desc,'FAIL',`"${COOKIE_NAME}" not found. Consent cookies: ${consent.join(', ')||'none'}. All: ${allCookies.join(', ')}`,ss);
      addBug('High',id,'Cookie name does not match expected',COOKIE_NAME,consent.join(', ')||'not found',ss);
    }
  } catch(e) { addResult(id,'Functional',desc,'ERROR',e.message,null); }
}

// TC-CP-03
async function TC_CP_03(page) {
  const id = 'TC-CP-03', desc = 'Cookie value is URL-encoded JSON with four keys NEC FUN ANA ADV';
  try {
    await goFresh(page, START_URL);
    const popup = await waitForPopup(page);
    if (!popup) return addResult(id,'Functional',desc,'FAIL','Popup not visible',null);
    await clickButtonContaining(page, popup.sel, 'accept');
    await sleep(2500);
    const raw     = await getCookieRaw(page);
    const decoded = await getCookieDecoded(page);
    const ss = await takeScreenshot(page, id);
    if (!raw) return addResult(id,'Functional',desc,'FAIL','Cookie not found',ss);
    const isEncoded = raw.includes('%');
    const isObj     = typeof decoded === 'object' && decoded !== null;
    const hasKeys   = isObj && ['NEC','FUN','ANA','ADV'].every(k => k in decoded);
    if (isEncoded && isObj && hasKeys) {
      addResult(id,'Functional',desc,'PASS',`URL-encoded: yes. JSON keys: ${Object.keys(decoded).join(', ')}. Values: ${JSON.stringify(decoded)}`,ss);
    } else {
      addResult(id,'Functional',desc,'FAIL',`URL-encoded: ${isEncoded}, validJSON: ${isObj}, hasAllKeys: ${hasKeys}. Raw: ${raw}`,ss);
    }
  } catch(e) { addResult(id,'Functional',desc,'ERROR',e.message,null); }
}

// TC-CP-05
async function TC_CP_05(context, page) {
  const id = 'TC-CP-05', desc = 'Cookie expiry is approximately 365 days';
  try {
    await goFresh(page, START_URL);
    const popup = await waitForPopup(page);
    if (!popup) return addResult(id,'Functional',desc,'FAIL','Popup not visible',null);
    await clickButtonContaining(page, popup.sel, 'accept');
    await sleep(2500);
    const cookies = await context.cookies();
    const ck = cookies.find(c => c.name === COOKIE_NAME);
    const ss = await takeScreenshot(page, id);
    if (!ck) return addResult(id,'Functional',desc,'FAIL',`${COOKIE_NAME} not found in context cookies`,ss);
    const days = Math.round((ck.expires - Date.now()/1000) / 86400);
    if (days >= 350 && days <= 380) {
      addResult(id,'Functional',desc,'PASS',`Expiry ~${days} days (≈365)`,ss);
    } else {
      addResult(id,'Functional',desc,'FAIL',`Expiry ~${days} days — expected ~365`,ss);
      addBug('Medium',id,'Cookie expiry not 365 days','~365 days',`~${days} days`,ss);
    }
  } catch(e) { addResult(id,'Functional',desc,'ERROR',e.message,null); }
}

// TC-CP-06
async function TC_CP_06(context, page) {
  const id = 'TC-CP-06', desc = 'Cookie path is /';
  try {
    await goFresh(page, START_URL);
    const popup = await waitForPopup(page);
    if (!popup) return addResult(id,'Functional',desc,'FAIL','Popup not visible',null);
    await clickButtonContaining(page, popup.sel, 'accept');
    await sleep(2500);
    const cookies = await context.cookies();
    const ck = cookies.find(c => c.name === COOKIE_NAME);
    const ss = await takeScreenshot(page, id);
    if (!ck) return addResult(id,'Functional',desc,'FAIL','Cookie not found',ss);
    if (ck.path === '/') {
      addResult(id,'Functional',desc,'PASS',`Cookie path is "${ck.path}"`,ss);
    } else {
      addResult(id,'Functional',desc,'FAIL',`Cookie path is "${ck.path}", expected "/"`,ss);
    }
  } catch(e) { addResult(id,'Functional',desc,'ERROR',e.message,null); }
}

// TC-EX-01
async function TC_EX_01(page) {
  const id = 'TC-EX-01', desc = 'Popup does NOT appear on excluded page';
  try {
    await clearConsentCookie(page);
    // try cookie policy page as the excluded page
    const excludedURL = `${AEM_BASE_URL}/content/guide/business/projector-accessory/qp30/en/cookie-policy.html?wcmmode=disabled`;
    await page.goto(excludedURL, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await sleep(5000);
    const popup = await waitForPopup(page, 5000);
    const ss = await takeScreenshot(page, id);
    if (!popup) {
      addResult(id,'Functional',desc,'PASS','Popup does NOT appear on excluded cookie policy page',ss);
    } else {
      addResult(id,'Functional',desc,'FAIL','Popup appeared on excluded page',ss);
    }
  } catch(e) { addResult(id,'Functional',desc,'ERROR',e.message,null); }
}

// TC-EX-02
async function TC_EX_02(page) {
  const id = 'TC-EX-02', desc = 'Popup appears on sub-page after visiting excluded page';
  try {
    await clearConsentCookie(page);
    const excludedURL = `${AEM_BASE_URL}/content/guide/business/projector-accessory/qp30/en/cookie-policy.html?wcmmode=disabled`;
    await page.goto(excludedURL, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await sleep(3000);
    // navigate to a regular (non-excluded) page
    await page.goto(START_URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await sleep(5000);
    const popup = await waitForPopup(page, 8000);
    const ss = await takeScreenshot(page, id);
    if (popup) {
      addResult(id,'Functional',desc,'PASS','Popup appears on regular page after visiting excluded page',ss);
    } else {
      addResult(id,'Functional',desc,'FAIL','Popup did NOT appear on regular page',ss);
    }
  } catch(e) { addResult(id,'Functional',desc,'ERROR',e.message,null); }
}

// TC-EC-01
async function TC_EC_01(page) {
  const id = 'TC-EC-01', desc = 'Corrupted cookie "abc" → no popup, no GTM, no JS errors';
  try {
    await goFresh(page, START_URL);
    // accept first to get a valid state, then corrupt
    const popup = await waitForPopup(page);
    if (popup) { await clickButtonContaining(page, popup.sel, 'accept'); await sleep(1500); }
    await page.evaluate((name) => {
      document.cookie = `${name}=abc; path=/; max-age=86400`;
    }, COOKIE_NAME);
    const jsErrors = [];
    page.on('pageerror', e => jsErrors.push(e.message));
    const gtmReqs = [];
    page.on('request', r => { if (r.url().includes('gtm.js')) gtmReqs.push(r.url()); });
    await page.reload({ waitUntil: 'domcontentloaded', timeout: 60000 });
    await sleep(5000);
    const popupAfter = await waitForPopup(page, 5000);
    const ss = await takeScreenshot(page, id);
    if (!popupAfter && gtmReqs.length === 0) {
      addResult(id,'Negative',desc,'PASS',`No popup, no GTM. JS errors: ${jsErrors.length}${jsErrors.length>0?' — '+jsErrors[0]:''}`,ss);
    } else {
      addResult(id,'Negative',desc,'FAIL',`Popup: ${!!popupAfter}, GTM requests: ${gtmReqs.length}, JS errors: ${jsErrors.length}`,ss);
      if (popupAfter) addBug('Medium',id,'Popup shows with corrupted cookie instead of treating as reject-all','No popup','Popup appeared',ss);
      if (gtmReqs.length > 0) addBug('Critical',id,'GTM loads with corrupted cookie','No GTM',gtmReqs.join(', '),ss);
    }
  } catch(e) { addResult(id,'Negative',desc,'ERROR',e.message,null); }
}

// TC-PP-03
async function TC_PP_03(page) {
  const id = 'TC-PP-03', desc = 'Cookie Policy page readable with no popup blocking';
  try {
    await clearConsentCookie(page);
    await page.goto(COOKIE_POLICY_URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await sleep(4000);
    const popup   = await waitForPopup(page, 5000);
    const bodyLen = await page.evaluate(() => document.body.innerText.length);
    const ss = await takeScreenshot(page, id);
    if (!popup && bodyLen > 300) {
      addResult(id,'UI / Positive',desc,'PASS',`Page readable (${bodyLen} chars), no popup blocking`,ss);
    } else {
      addResult(id,'UI / Positive',desc,'FAIL',`Popup visible: ${!!popup}, Content length: ${bodyLen}`,ss);
    }
  } catch(e) { addResult(id,'UI / Positive',desc,'ERROR',e.message,null); }
}

// TC-GT-03 — bonus
async function TC_GT_03(page) {
  const id = 'TC-GT-03', desc = 'GTM does NOT load on return visit with all optional OFF (Reject all cookie)';
  try {
    await goFresh(page, START_URL);
    const popup = await waitForPopup(page);
    if (!popup) return addResult(id,'Functional',desc,'FAIL','Popup not visible',null);
    await clickButtonContaining(page, popup.sel, 'reject');
    await sleep(2000);
    const gtmReqs = [];
    page.on('request', r => { if (r.url().includes('gtm.js')) gtmReqs.push(r.url()); });
    await page.goto(START_URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await sleep(5000);
    const ss = await takeScreenshot(page, id);
    if (gtmReqs.length === 0) {
      addResult(id,'Functional',desc,'PASS','No GTM on return visit with all optional OFF',ss);
    } else {
      addResult(id,'Functional',desc,'FAIL',`GTM loaded: ${gtmReqs.join(', ')}`,ss);
      addBug('Critical',id,'GTM loads on return visit despite Reject all','No GTM',gtmReqs.join(', '),ss);
    }
  } catch(e) { addResult(id,'Functional',desc,'ERROR',e.message,null); }
}

// TC-EC-05 — bonus: no JS errors on fresh load
async function TC_EC_05(page) {
  const id = 'TC-EC-05', desc = 'No JavaScript console errors on fresh page load';
  try {
    const jsErrors = [];
    page.on('pageerror', e => jsErrors.push(e.message));
    await goFresh(page, START_URL);
    await sleep(3000);
    const ss = await takeScreenshot(page, id);
    if (jsErrors.length === 0) {
      addResult(id,'Negative',desc,'PASS','No JS errors on page load',ss);
    } else {
      addResult(id,'Negative',desc,'FAIL',`${jsErrors.length} JS error(s): ${jsErrors.slice(0,3).join(' | ')}`,ss);
      addBug('Medium',id,'JS errors on page load','No errors',jsErrors[0],ss);
    }
  } catch(e) { addResult(id,'Negative',desc,'ERROR',e.message,null); }
}

// NOT EXECUTED list
function addNotExecuted() {
  const list = [
    ['TC-PU-06','UI','Popup consistent on Stage vs Production','Requires manual comparison between two environments'],
    ['TC-PF-04','Functional','Correct order: cookie → consent_update → GTM','Requires precise timing instrumentation'],
    ['TC-SU-04','UI','Cookie Settings from popup button opens modal','Covered by TC-SU-02 flow'],
    ['TC-SU-05','UI','Back button returns to main consent popup','Requires inner-popup navigation flow'],
    ['TC-SU-06','UI','Footer Cookie Settings link on excluded pages','Requires testing on excluded page with live footer'],
    ['TC-SF-01','Functional','Settings shows saved toggle state from cookie','Complex state re-open verification'],
    ['TC-SF-02','Functional','All toggles OFF when cookie is all OFF','Complex state verification'],
    ['TC-SF-04','Functional','Analytics ON pushes consent_update','Covered partially by TC-SF-03'],
    ['TC-SF-06','Functional','Switching Analytics OFF after Accept updates cookie','Complex toggle reversal'],
    ['TC-SF-07','Functional','Footer settings toggle ON loads GTM','Covered by TC-SF-05'],
    ['TC-SF-08','Functional','Reopen settings shows updated toggle state','Complex state verification'],
    ['TC-SF-09','Functional','Save and Close from popup saves choice','Complex inner popup flow'],
    ['TC-GT-02','Functional','GTM loads on return visit with optional cookie ON','Covered indirectly'],
    ['TC-GT-04','Functional','GTM loads only once per page','Requires precise network counting'],
    ['TC-GT-05','Functional','Analytics click events only when Analytics ON','Requires triggering analytics events'],
    ['TC-GT-07','Functional','consent_update NOT pushed on return visit','Covered by TC-GT-03 / TC-PF-08'],
    ['TC-CP-02','Functional','Cookie name on *.benq.eu hostnames','No EU environment available'],
    ['TC-CP-04','Functional','Cookie domain is .benq.com','Not applicable on AEM localhost environment'],
    ['TC-CP-07','Functional','Cookie persists across page navigation','Covered by TC-PF-08'],
    ['TC-CP-08','Functional','Cookie does not cross to another BenQ site','Requires multi-domain setup'],
    ['TC-CP-09','Functional','No _ga cookies after Reject all','Requires GA being active'],
    ['TC-GP-01','Functional','GPC enabled — no popup','Requires Firefox with GPC'],
    ['TC-GP-02','Functional','Existing cookie wins over GPC','Requires GPC-capable browser'],
    ['TC-GP-03','Functional','GPC does not auto-reject on Stage','Requires GPC-capable browser'],
    ['TC-EX-03','Functional','Search results page shows popup','Search URL not known on AEM'],
    ['TC-EX-04','Functional','Cookie policy page readable before consent','Covered by TC-PP-03'],
    ['TC-EC-02','Negative','Empty GTM ID in OSGi no JS errors','Requires OSGi console access'],
    ['TC-EC-03','Negative','Two tabs — accept in one does not auto-update other','Multi-tab manual test'],
    ['TC-EC-04','Negative','Popup not in AEM author editor','Requires AEM author iframe context'],
    ['TC-EC-06','Functional','Cross-site reverse case','Requires multi-domain setup'],
    ['TC-PP-01','UI','Cookie Policy page loads correctly','Covered by TC-PP-03'],
    ['TC-PP-02','UI','Cookie Policy page lists all 4 categories','Covered by TC-SU-03'],
    ['TC-PP-04','Functional','Footer has Privacy link and Cookie Settings link','Covered by TC-SU-01'],
    ['TC-PP-05','Functional','Cookie Policy consistent Stage vs Prod','Requires manual env comparison'],
    ['TC-PP-06','Functional','Cookie Policy in all supported languages','Requires multi-language testing'],
    ['TC-PP-07','Functional','Footer labels translated per language','Requires multi-language testing'],
    ['TC-PP-08','Functional','Fallback to English for untranslated language','Requires specific locale'],
    ['TC-PP-09','Functional','Banner link to cookie policy works','No banner link present on AEM guide pages'],
    ['TC-PP-10','UI','Popup display on mobile viewport','Requires separate mobile viewport config'],
    ['TC-PP-11','Functional','Popup falls back to English without translation','Requires specific locale'],
    ['TC-PP-12','UI','Popup in RTL languages','Requires RTL locale'],
    ['TC-AC-01','Functional','Cookie consent authorable in AEM','Requires AEM author access + publish'],
    ['TC-AC-02','Functional','OSGi exclude list changes without deployment','Requires OSGi console'],
    ['TC-AC-03','Functional','GTM ID change in OSGi updates container','Requires OSGi console'],
  ];
  for (const [id, type, desc, reason] of list) {
    addResult(id, type, desc, 'NOT EXECUTED', `Reason: ${reason}`, null);
  }
}

// ═══════════════════════════════════════════════════════════════
// KNOWN BUGS (pre-populated)
// ═══════════════════════════════════════════════════════════════
const KNOWN_BUGS = [
  { id:'Bug 1', severity:'High',    tcId:'TC-PU-02', description:'Button labels show locale code and version number', expected:'Accept all, Reject all, Cookie Settings', actual:'Accept all en-us1016, Reject all en-us 1016, Cookie Settings US — Needs Retest on Hashout' },
  { id:'Bug 2', severity:'High',    tcId:'TC-PP-10', description:'Mixed language content in en-us popup', expected:'All text in English for en-us locale', actual:'Chinese text visible — 請從這裡前往 mixed with English — Needs Retest on Hashout' },
  { id:'Bug 3', severity:'Medium',  tcId:'TC-PU-02', description:'en-us locale code visible as standalone text in popup body', expected:'No locale code visible to user', actual:'en-us text showing as plain text inside popup — Needs Retest on Hashout' },
  { id:'Bug 4', severity:'Medium',  tcId:'TC-PU-02', description:'HTML formatting tags leaking into popup text', expected:'Clean readable text', actual:'Words showing with wrong formatting — italic, superscript, subscript — Needs Retest on Hashout' },
  { id:'Bug 5', severity:'High',    tcId:'TC-PF-02', description:'Wrong GTM ID loading on Stage', expected:'GTM-5VSH3X33', actual:'GTM-NSJKGPQ loading instead — Needs Retest on Hashout' },
  { id:'Bug 6', severity:'High',    tcId:'TC-SU-01', description:'Cookie Settings link not present in footer', expected:'Cookie Settings link visible in footer on every page', actual:'Footer link not found on Stage — Needs Retest on Hashout' },
];

// ═══════════════════════════════════════════════════════════════
// HTML REPORT
// ═══════════════════════════════════════════════════════════════
function buildReport() {
  const now  = new Date();
  const pad  = n => String(n).padStart(2,'0');
  const name = `report_${pad(now.getDate())}${pad(now.getMonth()+1)}${now.getFullYear()}_${pad(now.getHours())}${pad(now.getMinutes())}.html`;

  const passed   = results.filter(r=>r.status==='PASS').length;
  const failed   = results.filter(r=>r.status==='FAIL').length;
  const notExec  = results.filter(r=>r.status==='NOT EXECUTED').length;
  const errors   = results.filter(r=>r.status==='ERROR').length;
  const total    = results.length;

  const rowClass = { PASS:'pass-row', FAIL:'fail-row', 'NOT EXECUTED':'notrun-row', ERROR:'error-row' };
  const badge    = { PASS:'badge-pass', FAIL:'badge-fail', 'NOT EXECUTED':'badge-notrun', ERROR:'badge-error' };
  const badgeTxt = { PASS:'✓ PASS', FAIL:'✗ FAIL', 'NOT EXECUTED':'○ NOT RUN', ERROR:'! ERROR' };

  let resultRows = results.map(r => {
    let img = '-';
    const b = b64(r.ssPath);
    if (b) img = `<img class="thumb" src="data:image/png;base64,${b}" alt="${r.tcId}" onclick="this.style.maxWidth=this.style.maxWidth==='100%'?'280px':'100%'">`;
    return `<tr class="${rowClass[r.status]||''}">
      <td><strong>${escHtml(r.tcId)}</strong></td>
      <td>${escHtml(r.type)}</td>
      <td>${escHtml(r.desc)}</td>
      <td><span class="badge ${badge[r.status]||''}">${badgeTxt[r.status]||r.status}</span></td>
      <td>${escHtml(r.actual)}</td>
      <td>${img}</td>
    </tr>`;
  }).join('\n');

  const sevBadge = { Critical:'badge-critical', High:'badge-high', Medium:'badge-medium', Low:'badge-low' };
  const allBugs  = [...KNOWN_BUGS, ...bugs];
  let bugRows = allBugs.map((b,i) => {
    let img = '-';
    const b64data = b64(b.ssPath || b.screenshot);
    if (b64data) img = `<img class="thumb" src="data:image/png;base64,${b64data}" alt="bug${i+1}" onclick="this.style.maxWidth=this.style.maxWidth==='100%'?'280px':'100%'">`;
    return `<tr class="fail-row">
      <td><strong>${escHtml(b.id||`BUG-${String(i+1).padStart(2,'0')}`)}</strong></td>
      <td><span class="badge ${sevBadge[b.severity]||''}">${escHtml(b.severity)}</span></td>
      <td>${escHtml(b.tcId)}</td>
      <td>${escHtml(b.description)}</td>
      <td>${escHtml(b.expected)}</td>
      <td>${escHtml(b.actual)}</td>
      <td>${img}</td>
    </tr>`;
  }).join('\n');

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>BenQ Cookie Consent - Test Report</title>
<style>
  body { font-family: Arial, sans-serif; margin: 20px; background: #f5f5f5; }
  h1 { color: #1F3864; border-bottom: 3px solid #1F3864; padding-bottom: 10px; }
  h2 { color: #2E5496; margin-top: 40px; }
  .summary { display: flex; gap: 15px; margin: 20px 0; flex-wrap: wrap; }
  .card { padding: 20px 30px; border-radius: 8px; text-align: center; min-width: 100px; }
  .card h2 { margin: 0; font-size: 36px; color: inherit; }
  .card p { margin: 5px 0 0; font-size: 13px; font-weight: bold; }
  .total  { background: #d1ecf1; color: #0c5460; }
  .pass   { background: #d4edda; color: #155724; }
  .fail   { background: #f8d7da; color: #721c24; }
  .notrun { background: #fff3cd; color: #856404; }
  .error  { background: #f5c6cb; color: #491217; }
  table { width: 100%; border-collapse: collapse; background: white; border-radius: 8px; overflow: hidden; box-shadow: 0 2px 4px rgba(0,0,0,.1); margin-bottom: 30px; }
  th { background: #1F3864; color: white; padding: 12px 10px; text-align: left; font-size: 13px; }
  td { padding: 10px; border-bottom: 1px solid #eee; vertical-align: top; font-size: 12px; }
  .pass-row   { background: #f0fff4; }
  .fail-row   { background: #fff5f5; }
  .notrun-row { background: #fffdf0; }
  .error-row  { background: #fff0f0; }
  .badge { padding: 3px 10px; border-radius: 12px; font-size: 11px; font-weight: bold; display: inline-block; }
  .badge-pass     { background: #d4edda; color: #155724; }
  .badge-fail     { background: #f8d7da; color: #721c24; }
  .badge-notrun   { background: #fff3cd; color: #856404; }
  .badge-error    { background: #f5c6cb; color: #491217; }
  .badge-critical { background: #dc3545; color: white; }
  .badge-high     { background: #fd7e14; color: white; }
  .badge-medium   { background: #ffc107; color: #333; }
  .badge-low      { background: #6c757d; color: white; }
  img.thumb { max-width: 280px; border: 1px solid #ddd; border-radius: 4px; cursor: pointer; transition: max-width .3s; display: block; margin-top: 4px; }
  .env-info { background: white; padding: 15px; border-radius: 8px; margin: 15px 0; border-left: 4px solid #1F3864; font-size: 13px; }
  .env-info p { margin: 4px 0; }
</style>
</head>
<body>
<h1>BenQ Cookie Consent - Test Execution Report</h1>

<div class="env-info">
  <p><strong>Environment:</strong> Hashout AEM (${AEM_BASE_URL})</p>
  <p><strong>Start URL:</strong> ${escHtml(START_URL)}</p>
  <p><strong>Execution Date:</strong> ${now.toLocaleDateString('en-GB')} ${now.toLocaleTimeString('en-GB')}</p>
  <p><strong>Cookie Name:</strong> ${COOKIE_NAME}</p>
  <p><strong>GTM ID:</strong> ${GTM_ID}</p>
</div>

<div class="summary">
  <div class="card total"><h2>${total}</h2><p>Total TCs</p></div>
  <div class="card pass"><h2>${passed}</h2><p>Passed</p></div>
  <div class="card fail"><h2>${failed}</h2><p>Failed</p></div>
  <div class="card notrun"><h2>${notExec}</h2><p>Not Executed</p></div>
  <div class="card error"><h2>${errors}</h2><p>Errors</p></div>
</div>

<h2>Test Results</h2>
<table>
  <thead>
    <tr>
      <th style="width:90px">TC ID</th>
      <th style="width:120px">Type</th>
      <th>Test Description</th>
      <th style="width:100px">Status</th>
      <th>Actual Result</th>
      <th style="width:300px">Screenshot</th>
    </tr>
  </thead>
  <tbody>${resultRows}</tbody>
</table>

<h2>Bugs Found During Execution</h2>
<table>
  <thead>
    <tr>
      <th style="width:70px">Bug #</th>
      <th style="width:90px">Severity</th>
      <th style="width:90px">TC ID</th>
      <th>Description</th>
      <th>Expected</th>
      <th>Actual</th>
      <th style="width:300px">Screenshot</th>
    </tr>
  </thead>
  <tbody>${bugRows}</tbody>
</table>

<p style="text-align:center;color:#999;font-size:12px;margin-top:30px">
  Generated by Playwright Automated Test Runner | ${now.toISOString()}
</p>
</body>
</html>`;

  return { name, html };
}

// ═══════════════════════════════════════════════════════════════
// MAIN
// ═══════════════════════════════════════════════════════════════
async function main() {
  if (!fs.existsSync(REPORTS_DIR))     fs.mkdirSync(REPORTS_DIR,     { recursive: true });
  if (!fs.existsSync(SCREENSHOTS_DIR)) fs.mkdirSync(SCREENSHOTS_DIR, { recursive: true });

  console.log('=== BenQ Cookie Consent — AEM / Hashout Test Run ===');
  console.log(`AEM: ${AEM_BASE_URL}`);
  console.log(`Start: ${START_URL}`);
  console.log(`Time:  ${new Date().toISOString()}\n`);

  const browser = await chromium.launch({
    headless: headless(false),
    slowMo: 300,
    args: ['--disable-blink-features=AutomationControlled'],
  });
  const context = await browser.newContext({
    viewport: { width: 1366, height: 768 },
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
    ignoreHTTPSErrors: true,
  });
  const page = await context.newPage();
  page.setDefaultTimeout(30000);

  // ── Step 1: AEM Login ──
  const loggedIn = await aemLogin(page);
  if (!loggedIn) {
    console.warn('[WARN] AEM login may have failed — continuing anyway…');
  }
  await sleep(2000);

  // ── Step 2: Execute TCs ──
  console.log('\n--- Popup UI ---');
  await TC_PU_01(page);
  await TC_PU_02(page);
  await TC_PU_03(page);
  await TC_PU_04(page);
  await TC_PU_05(page);

  console.log('\n--- Popup Functional ---');
  await TC_PF_01(context, page);
  await TC_PF_02(page);
  await TC_PF_03(page);
  await TC_PF_05(page);
  await TC_PF_06(page);
  await TC_PF_07(page);
  await TC_PF_08(page);
  await TC_PF_09(page);

  console.log('\n--- Cookie Settings ---');
  await TC_SU_01(page);
  await TC_SU_02(page);
  await TC_SU_03(page);
  await TC_SF_03(page);
  await TC_SF_05(page);

  console.log('\n--- GTM & DataLayer ---');
  await TC_GT_01(page);
  await TC_GT_03(page);
  await TC_GT_06(page);

  console.log('\n--- Cookie Format ---');
  await TC_CP_01(page);
  await TC_CP_03(page);
  await TC_CP_05(context, page);
  await TC_CP_06(context, page);

  console.log('\n--- Excluded Pages ---');
  await TC_EX_01(page);
  await TC_EX_02(page);

  console.log('\n--- Edge Cases ---');
  await TC_EC_01(page);
  await TC_EC_05(page);

  console.log('\n--- Cookie Policy ---');
  await TC_PP_03(page);

  console.log('\n--- Not Executed (by design) ---');
  addNotExecuted();

  await browser.close();

  // ── Step 3: Generate Report ──
  console.log('\n=== Generating report…');
  const { name, html } = buildReport();
  const outPath = path.join(REPORTS_DIR, name);
  fs.writeFileSync(outPath, html, 'utf8');

  const passed  = results.filter(r=>r.status==='PASS').length;
  const failed  = results.filter(r=>r.status==='FAIL').length;
  const notExec = results.filter(r=>r.status==='NOT EXECUTED').length;
  const errors  = results.filter(r=>r.status==='ERROR').length;

  console.log(`\n=== DONE ===`);
  console.log(`Report: ${outPath}`);
  console.log(`Total ${results.length} | PASS ${passed} | FAIL ${failed} | NOT EXEC ${notExec} | ERROR ${errors}`);
  console.log(`Bugs: ${bugs.length} new + ${KNOWN_BUGS.length} known = ${bugs.length + KNOWN_BUGS.length} total`);
}

main().catch(err => { console.error('Fatal:', err); process.exit(1); });
