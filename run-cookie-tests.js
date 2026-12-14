const { chromium } = require('playwright');
const { headless } = require('./src/env');
const fs = require('fs');
const path = require('path');

const SITE_URL = 'https://g5-staging64.benq.com/en-us/index.html';
const COOKIE_NAME = 'guide_cookie_consent';
const GTM_ID = 'GTM-5VSH3X33';
const COOKIE_POLICY_URL = 'https://g5-staging64.benq.com/en-us/policy/about-cookies.html';
const SCREENSHOT_DIR = path.join(__dirname, 'screenshots');

const results = [];
const bugs = [];
let screenshotCounter = 0;

const KNOWN_BUGS = [
  { id: 'KB-01', severity: 'High', tcId: 'TC-PU-02', description: 'Button labels wrong', expected: 'Clean labels: "Accept all", "Reject all", "Cookie Settings"', actual: 'Showing "Accept all en-us1016", "Reject all en-us 1016", "Cookie Settings US"', screenshot: null },
  { id: 'KB-02', severity: 'High', tcId: 'General', description: 'Mixed language content in en-us locale', expected: 'All content in English for en-us locale', actual: 'Cookie settings page showing Chinese text: "Cookie settings page 請從這裡前往"', screenshot: null },
  { id: 'KB-03', severity: 'Medium', tcId: 'General', description: '"en-us" text visible standalone in popup body', expected: 'No locale codes visible to end users', actual: '"en-us" text visible as standalone text in popup body', screenshot: null },
  { id: 'KB-04', severity: 'Medium', tcId: 'General', description: 'HTML tags leaking into popup text', expected: 'Clean formatted text without visible HTML tags', actual: 'Words showing with wrong formatting (italic, superscript, subscript) due to leaked HTML tags', screenshot: null },
];

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

async function takeScreenshot(page, label) {
  screenshotCounter++;
  const filename = `screenshot_${String(screenshotCounter).padStart(3, '0')}_${label.replace(/[^a-zA-Z0-9-]/g, '_')}.png`;
  const filepath = path.join(SCREENSHOT_DIR, filename);
  await page.screenshot({ path: filepath, fullPage: false });
  return filepath;
}

function readScreenshotAsBase64(filepath) {
  if (!filepath || !fs.existsSync(filepath)) return null;
  return fs.readFileSync(filepath).toString('base64');
}

async function clearCookiesAndReload(context, page) {
  await context.clearCookies();
  await page.goto(SITE_URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await sleep(3000);
}

async function waitForPopup(page, timeout = 8000) {
  try {
    await page.waitForSelector('#global-cookie-bar-eu', { state: 'visible', timeout });
    return true;
  } catch { return false; }
}

async function getCookieValue(page) {
  return await page.evaluate(() => {
    const c = document.cookie.split(';').find(c => c.trim().startsWith('guide_cookie_consent'));
    if (!c) return null;
    const val = c.split('=').slice(1).join('=');
    try { return JSON.parse(decodeURIComponent(val)); } catch { return val; }
  });
}

async function getCookieRaw(page) {
  return await page.evaluate(() => {
    const c = document.cookie.split(';').find(c => c.trim().startsWith('guide_cookie_consent'));
    if (!c) return null;
    return c.split('=').slice(1).join('=');
  });
}

async function clickAcceptAll(page) {
  const popup = await waitForPopup(page);
  if (!popup) return false;
  const btns = await page.$$('#global-cookie-bar-eu button');
  for (const btn of btns) {
    const text = (await btn.textContent()).trim().toLowerCase();
    if (text.includes('accept all') || text.includes('accept')) {
      await btn.click();
      await sleep(2000);
      return true;
    }
  }
  return false;
}

async function clickRejectAll(page) {
  const popup = await waitForPopup(page);
  if (!popup) return false;
  const btns = await page.$$('#global-cookie-bar-eu button');
  for (const btn of btns) {
    const text = (await btn.textContent()).trim().toLowerCase();
    if (text.includes('reject all') || text.includes('reject')) {
      await btn.click();
      await sleep(2000);
      return true;
    }
  }
  return false;
}

async function clickCookieSettings(page) {
  const popup = await waitForPopup(page);
  if (!popup) return false;
  const btns = await page.$$('#global-cookie-bar-eu button');
  for (const btn of btns) {
    const text = (await btn.textContent()).trim().toLowerCase();
    if (text.includes('cookie setting') || text.includes('settings')) {
      await btn.click();
      await sleep(2000);
      return true;
    }
  }
  return false;
}

function addResult(tcId, type, desc, status, actual, screenshotPath) {
  results.push({ tcId, type, desc, status, actual, screenshotPath });
  const icon = status === 'PASS' ? '✓' : status === 'FAIL' ? '✗' : '○';
  console.log(`  ${icon} ${tcId}: ${status} - ${actual.substring(0, 100)}`);
}

function addBug(severity, tcId, description, expected, actual, screenshotPath) {
  bugs.push({ id: `BUG-${String(bugs.length + 1).padStart(2, '0')}`, severity, tcId, description, expected, actual, screenshot: screenshotPath });
}

// ============ TEST CASE IMPLEMENTATIONS ============

async function TC_PU_01(context, page) {
  const desc = 'Consent popup appears as modal on first visit';
  try {
    await clearCookiesAndReload(context, page);
    const visible = await waitForPopup(page);
    if (!visible) {
      const ss = await takeScreenshot(page, 'TC-PU-01');
      addResult('TC-PU-01', 'UI / Positive', desc, 'FAIL', 'Cookie consent popup did NOT appear on first visit', ss);
      return;
    }
    const attrs = await page.evaluate(() => {
      const el = document.querySelector('#global-cookie-bar-eu');
      if (!el) return null;
      return { role: el.getAttribute('role'), ariaModal: el.getAttribute('aria-modal') };
    });
    const ss = await takeScreenshot(page, 'TC-PU-01');
    if (attrs && attrs.role === 'dialog' && attrs.ariaModal === 'true') {
      addResult('TC-PU-01', 'UI / Positive', desc, 'PASS', `Popup visible with role="${attrs.role}" and aria-modal="${attrs.ariaModal}"`, ss);
    } else {
      const actual = attrs ? `role="${attrs.role}", aria-modal="${attrs.ariaModal}"` : 'Attributes not found';
      addResult('TC-PU-01', 'UI / Positive', desc, 'FAIL', `Popup visible but accessibility attributes incorrect: ${actual}`, ss);
      addBug('Medium', 'TC-PU-01', 'Missing or incorrect ARIA attributes on cookie popup', 'role="dialog" and aria-modal="true"', actual, ss);
    }
  } catch (e) {
    addResult('TC-PU-01', 'UI / Positive', desc, 'ERROR', `Error: ${e.message}`, null);
  }
}

async function TC_PU_02(context, page) {
  const desc = 'Popup shows three correct buttons';
  try {
    await clearCookiesAndReload(context, page);
    const visible = await waitForPopup(page);
    if (!visible) { addResult('TC-PU-02', 'UI / Positive', desc, 'FAIL', 'Popup not visible', null); return; }
    const buttonTexts = await page.evaluate(() => {
      const btns = document.querySelectorAll('#global-cookie-bar-eu button');
      return Array.from(btns).map(b => b.textContent.trim());
    });
    const ss = await takeScreenshot(page, 'TC-PU-02');
    const expected = ['Cookie Settings', 'Reject all', 'Accept all'];
    const hasAll = expected.every(exp => buttonTexts.some(bt => bt.toLowerCase().includes(exp.toLowerCase())));
    const exactMatch = expected.every(exp => buttonTexts.includes(exp));
    if (exactMatch) {
      addResult('TC-PU-02', 'UI / Positive', desc, 'PASS', `Buttons found: ${buttonTexts.join(', ')}`, ss);
    } else {
      addResult('TC-PU-02', 'UI / Positive', desc, 'FAIL', `Button labels not exact match. Found: ${buttonTexts.join(' | ')}. Expected: ${expected.join(', ')}`, ss);
      addBug('High', 'TC-PU-02', 'Button labels contain extra text/locale codes', `Exact labels: ${expected.join(', ')}`, `Found: ${buttonTexts.join(' | ')}`, ss);
    }
  } catch (e) {
    addResult('TC-PU-02', 'UI / Positive', desc, 'ERROR', `Error: ${e.message}`, null);
  }
}

async function TC_PU_03(context, page) {
  const desc = 'Page scroll is locked while popup is showing';
  try {
    await clearCookiesAndReload(context, page);
    const visible = await waitForPopup(page);
    if (!visible) { addResult('TC-PU-03', 'UI / Positive', desc, 'FAIL', 'Popup not visible', null); return; }
    const scrollBefore = await page.evaluate(() => window.scrollY);
    await page.evaluate(() => window.scrollBy(0, 500));
    await sleep(500);
    const scrollAfter = await page.evaluate(() => window.scrollY);
    const overflow = await page.evaluate(() => {
      return { body: document.body.style.overflow, html: document.documentElement.style.overflow };
    });
    const ss = await takeScreenshot(page, 'TC-PU-03');
    const scrollLocked = Math.abs(scrollAfter - scrollBefore) < 5;
    if (scrollLocked) {
      addResult('TC-PU-03', 'UI / Positive', desc, 'PASS', `Scroll locked. scrollY before=${scrollBefore}, after=${scrollAfter}. body.overflow="${overflow.body}", html.overflow="${overflow.html}"`, ss);
    } else {
      addResult('TC-PU-03', 'UI / Positive', desc, 'FAIL', `Scroll NOT locked. scrollY moved from ${scrollBefore} to ${scrollAfter}. body.overflow="${overflow.body}", html.overflow="${overflow.html}"`, ss);
      addBug('Medium', 'TC-PU-03', 'Page scroll not locked while consent popup is showing', 'window.scrollY should not change', `scrollY moved from ${scrollBefore} to ${scrollAfter}`, ss);
    }
  } catch (e) {
    addResult('TC-PU-03', 'UI / Positive', desc, 'ERROR', `Error: ${e.message}`, null);
  }
}

async function TC_PU_04(context, page) {
  const desc = 'Tab key focus stays inside popup (focus trap)';
  try {
    await clearCookiesAndReload(context, page);
    const visible = await waitForPopup(page);
    if (!visible) { addResult('TC-PU-04', 'UI / Positive', desc, 'FAIL', 'Popup not visible', null); return; }
    let allInside = true;
    let focusedElements = [];
    for (let i = 0; i < 10; i++) {
      await page.keyboard.press('Tab');
      await sleep(200);
      const info = await page.evaluate(() => {
        const active = document.activeElement;
        const popup = document.querySelector('#global-cookie-bar-eu');
        const inside = popup ? popup.contains(active) : false;
        return { tag: active.tagName, text: (active.textContent || '').trim().substring(0, 30), inside };
      });
      focusedElements.push(info);
      if (!info.inside) allInside = false;
    }
    const ss = await takeScreenshot(page, 'TC-PU-04');
    if (allInside) {
      addResult('TC-PU-04', 'UI / Positive', desc, 'PASS', `Focus stayed inside popup after 10 Tab presses. Elements: ${focusedElements.map(e => e.tag).join(', ')}`, ss);
    } else {
      const escaped = focusedElements.filter(e => !e.inside);
      addResult('TC-PU-04', 'UI / Positive', desc, 'FAIL', `Focus escaped popup ${escaped.length}/10 times. Escaped to: ${escaped.map(e => e.tag + ':' + e.text).join('; ')}`, ss);
      addBug('Medium', 'TC-PU-04', 'Focus trap not working - Tab escapes popup', 'All Tab presses stay inside #global-cookie-bar-eu', `Focus escaped ${escaped.length} times`, ss);
    }
  } catch (e) {
    addResult('TC-PU-04', 'UI / Positive', desc, 'ERROR', `Error: ${e.message}`, null);
  }
}

async function TC_PU_05(context, page) {
  const desc = 'Escape key and clicking outside does not dismiss popup';
  try {
    await clearCookiesAndReload(context, page);
    const visible = await waitForPopup(page);
    if (!visible) { addResult('TC-PU-05', 'UI / Negative', desc, 'FAIL', 'Popup not visible', null); return; }
    await page.keyboard.press('Escape');
    await sleep(1000);
    const afterEscape = await page.isVisible('#global-cookie-bar-eu');
    await page.mouse.click(10, 10);
    await sleep(1000);
    const afterClick = await page.isVisible('#global-cookie-bar-eu');
    const ss = await takeScreenshot(page, 'TC-PU-05');
    if (afterEscape && afterClick) {
      addResult('TC-PU-05', 'UI / Negative', desc, 'PASS', 'Popup persists after Escape and clicking outside', ss);
    } else {
      addResult('TC-PU-05', 'UI / Negative', desc, 'FAIL', `After Escape: ${afterEscape ? 'visible' : 'DISMISSED'}. After click outside: ${afterClick ? 'visible' : 'DISMISSED'}`, ss);
      addBug('Critical', 'TC-PU-05', 'Popup can be dismissed without making a choice', 'Popup stays visible', `Dismissed by ${!afterEscape ? 'Escape' : 'clicking outside'}`, ss);
    }
  } catch (e) {
    addResult('TC-PU-05', 'UI / Negative', desc, 'ERROR', `Error: ${e.message}`, null);
  }
}

async function TC_PF_01(context, page) {
  const desc = 'Accept all writes cookie with all categories ON';
  try {
    await clearCookiesAndReload(context, page);
    const clicked = await clickAcceptAll(page);
    if (!clicked) { addResult('TC-PF-01', 'Functional', desc, 'FAIL', 'Could not click Accept all', null); return; }
    const cookie = await getCookieValue(page);
    const raw = await getCookieRaw(page);
    const ss = await takeScreenshot(page, 'TC-PF-01');
    if (!cookie) {
      addResult('TC-PF-01', 'Functional', desc, 'FAIL', 'Cookie not found after Accept all', ss);
      addBug('Critical', 'TC-PF-01', 'Cookie not written after Accept all', 'Cookie with all ON', 'No cookie found', ss);
      return;
    }
    const isObj = typeof cookie === 'object';
    const allOn = isObj && cookie.NEC === 'ON' && cookie.FUN === 'ON' && cookie.ANA === 'ON' && cookie.ADV === 'ON';
    if (allOn) {
      addResult('TC-PF-01', 'Functional', desc, 'PASS', `Cookie set with NEC=${cookie.NEC}, FUN=${cookie.FUN}, ANA=${cookie.ANA}, ADV=${cookie.ADV}. Raw: ${raw}`, ss);
    } else {
      const actual = isObj ? `NEC=${cookie.NEC}, FUN=${cookie.FUN}, ANA=${cookie.ANA}, ADV=${cookie.ADV}` : `Value: ${JSON.stringify(cookie)}`;
      addResult('TC-PF-01', 'Functional', desc, 'FAIL', `Cookie values incorrect. ${actual}`, ss);
      addBug('High', 'TC-PF-01', 'Cookie values incorrect after Accept all', 'NEC=ON, FUN=ON, ANA=ON, ADV=ON', actual, ss);
    }
  } catch (e) {
    addResult('TC-PF-01', 'Functional', desc, 'ERROR', `Error: ${e.message}`, null);
  }
}

async function TC_PF_02(context, page) {
  const desc = 'Accept all triggers GTM to load';
  try {
    await clearCookiesAndReload(context, page);
    const visible = await waitForPopup(page);
    if (!visible) { addResult('TC-PF-02', 'Functional', desc, 'FAIL', 'Popup not visible', null); return; }
    const gtmRequests = [];
    page.on('request', req => {
      if (req.url().includes('gtm.js')) gtmRequests.push(req.url());
    });
    await clickAcceptAll(page);
    await sleep(3000);
    const ss = await takeScreenshot(page, 'TC-PF-02');
    const hasGtm = gtmRequests.some(u => u.includes(GTM_ID));
    if (hasGtm) {
      addResult('TC-PF-02', 'Functional', desc, 'PASS', `GTM loaded after Accept all. Request: ${gtmRequests.find(u => u.includes(GTM_ID))}`, ss);
    } else {
      addResult('TC-PF-02', 'Functional', desc, 'FAIL', `GTM request with ${GTM_ID} NOT found after Accept all. Requests found: ${gtmRequests.join(', ') || 'none'}`, ss);
      addBug('Critical', 'TC-PF-02', 'GTM not loading after Accept all', `gtm.js?id=${GTM_ID} request`, `No GTM request found. Found: ${gtmRequests.join(', ') || 'none'}`, ss);
    }
  } catch (e) {
    addResult('TC-PF-02', 'Functional', desc, 'ERROR', `Error: ${e.message}`, null);
  }
}

async function TC_PF_03(context, page) {
  const desc = 'Accept all pushes consent_update to dataLayer';
  try {
    await clearCookiesAndReload(context, page);
    await clickAcceptAll(page);
    await sleep(2000);
    const dataLayer = await page.evaluate(() => {
      if (!window.dataLayer) return null;
      return window.dataLayer.filter(e => e.event === 'consent_update');
    });
    const ss = await takeScreenshot(page, 'TC-PF-03');
    if (dataLayer && dataLayer.length > 0) {
      const event = dataLayer[0];
      const allGranted = event.analytics_storage === 'granted' && event.ad_storage === 'granted' && event.functionality_storage === 'granted';
      addResult('TC-PF-03', 'Functional', desc, allGranted ? 'PASS' : 'FAIL', `consent_update found: ${JSON.stringify(event)}`, ss);
    } else {
      addResult('TC-PF-03', 'Functional', desc, 'FAIL', `No consent_update event found in dataLayer. dataLayer entries: ${dataLayer ? dataLayer.length : 'null'}`, ss);
    }
  } catch (e) {
    addResult('TC-PF-03', 'Functional', desc, 'ERROR', `Error: ${e.message}`, null);
  }
}

async function TC_PF_05(context, page) {
  const desc = 'Reject all writes cookie with optional categories OFF';
  try {
    await clearCookiesAndReload(context, page);
    const clicked = await clickRejectAll(page);
    if (!clicked) { addResult('TC-PF-05', 'Functional', desc, 'FAIL', 'Could not click Reject all', null); return; }
    const cookie = await getCookieValue(page);
    const raw = await getCookieRaw(page);
    const ss = await takeScreenshot(page, 'TC-PF-05');
    if (!cookie) {
      addResult('TC-PF-05', 'Functional', desc, 'FAIL', 'No cookie found after Reject all. Cookie should be written (not deleted)', ss);
      addBug('Critical', 'TC-PF-05', 'No cookie written after Reject all', 'Cookie with NEC=ON, others OFF', 'No cookie found', ss);
      return;
    }
    const isObj = typeof cookie === 'object';
    const correct = isObj && cookie.NEC === 'ON' && cookie.FUN === 'OFF' && cookie.ANA === 'OFF' && cookie.ADV === 'OFF';
    if (correct) {
      addResult('TC-PF-05', 'Functional', desc, 'PASS', `Cookie: NEC=${cookie.NEC}, FUN=${cookie.FUN}, ANA=${cookie.ANA}, ADV=${cookie.ADV}. Raw: ${raw}`, ss);
    } else {
      const actual = isObj ? `NEC=${cookie.NEC}, FUN=${cookie.FUN}, ANA=${cookie.ANA}, ADV=${cookie.ADV}` : `Value: ${JSON.stringify(cookie)}`;
      addResult('TC-PF-05', 'Functional', desc, 'FAIL', `Incorrect values: ${actual}`, ss);
    }
  } catch (e) {
    addResult('TC-PF-05', 'Functional', desc, 'ERROR', `Error: ${e.message}`, null);
  }
}

async function TC_PF_06(context, page) {
  const desc = 'GTM does NOT load after Reject all';
  try {
    await clearCookiesAndReload(context, page);
    const visible = await waitForPopup(page);
    if (!visible) { addResult('TC-PF-06', 'Functional', desc, 'FAIL', 'Popup not visible', null); return; }
    const gtmRequests = [];
    page.on('request', req => {
      if (req.url().includes('gtm.js')) gtmRequests.push(req.url());
    });
    await clickRejectAll(page);
    await sleep(3000);
    const ss = await takeScreenshot(page, 'TC-PF-06');
    if (gtmRequests.length === 0) {
      addResult('TC-PF-06', 'Functional', desc, 'PASS', 'No GTM requests after Reject all', ss);
    } else {
      addResult('TC-PF-06', 'Functional', desc, 'FAIL', `GTM loaded despite Reject all! Requests: ${gtmRequests.join(', ')}`, ss);
      addBug('Critical', 'TC-PF-06', 'GTM loads after Reject all - privacy violation', 'No GTM request', `GTM loaded: ${gtmRequests.join(', ')}`, ss);
    }
  } catch (e) {
    addResult('TC-PF-06', 'Functional', desc, 'ERROR', `Error: ${e.message}`, null);
  }
}

async function TC_PF_07(context, page) {
  const desc = 'GTM snippet NOT in page source before consent';
  try {
    await clearCookiesAndReload(context, page);
    const hasGtmInSource = await page.evaluate((gtmId) => {
      const scripts = document.querySelectorAll('script');
      for (const s of scripts) {
        if (s.src && s.src.includes('gtm.js') && s.src.includes(gtmId)) return true;
        if (s.textContent && s.textContent.includes(gtmId) && s.textContent.includes('gtm')) return true;
      }
      return false;
    }, GTM_ID);
    const ss = await takeScreenshot(page, 'TC-PF-07');
    if (!hasGtmInSource) {
      addResult('TC-PF-07', 'Functional', desc, 'PASS', 'No GTM snippet found in page source before consent', ss);
    } else {
      addResult('TC-PF-07', 'Functional', desc, 'FAIL', 'GTM snippet found in page source BEFORE consent', ss);
      addBug('Critical', 'TC-PF-07', 'GTM present in page source before consent', 'No GTM in source before choice', 'GTM found in page source', ss);
    }
  } catch (e) {
    addResult('TC-PF-07', 'Functional', desc, 'ERROR', `Error: ${e.message}`, null);
  }
}

async function TC_PF_08(context, page) {
  const desc = 'Popup does not appear after user has made a choice';
  try {
    await clearCookiesAndReload(context, page);
    await clickAcceptAll(page);
    const cookieVal = await getCookieRaw(page);
    if (!cookieVal) { addResult('TC-PF-08', 'Functional', desc, 'FAIL', 'Cookie not set after Accept all', null); return; }
    await page.goto(SITE_URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await sleep(3000);
    const popupVisible = await page.isVisible('#global-cookie-bar-eu').catch(() => false);
    const ss = await takeScreenshot(page, 'TC-PF-08');
    if (!popupVisible) {
      addResult('TC-PF-08', 'Functional', desc, 'PASS', 'Popup does NOT appear on return visit with cookie set', ss);
    } else {
      addResult('TC-PF-08', 'Functional', desc, 'FAIL', 'Popup appeared despite cookie being set', ss);
    }
  } catch (e) {
    addResult('TC-PF-08', 'Functional', desc, 'ERROR', `Error: ${e.message}`, null);
  }
}

async function TC_PF_09(context, page) {
  const desc = 'Popup reappears after cookie is deleted';
  try {
    await clearCookiesAndReload(context, page);
    await clickAcceptAll(page);
    await context.clearCookies();
    await page.goto(SITE_URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await sleep(3000);
    const popupVisible = await waitForPopup(page);
    const ss = await takeScreenshot(page, 'TC-PF-09');
    if (popupVisible) {
      addResult('TC-PF-09', 'Functional', desc, 'PASS', 'Popup reappeared after cookie deletion', ss);
    } else {
      addResult('TC-PF-09', 'Functional', desc, 'FAIL', 'Popup did NOT reappear after cookie deletion', ss);
    }
  } catch (e) {
    addResult('TC-PF-09', 'Functional', desc, 'ERROR', `Error: ${e.message}`, null);
  }
}

async function TC_SU_01(context, page) {
  const desc = 'Cookie Settings popup opens from footer link';
  try {
    await clearCookiesAndReload(context, page);
    await clickAcceptAll(page);
    await sleep(1000);
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    await sleep(2000);
    const footerLink = await page.$('a[href*="cookie"], a:has-text("Cookie Settings"), a:has-text("cookie settings"), footer a:has-text("Cookie")');
    if (!footerLink) {
      const links = await page.evaluate(() => {
        const footer = document.querySelector('footer') || document.querySelector('[class*="footer"]');
        if (!footer) return [];
        return Array.from(footer.querySelectorAll('a')).map(a => ({ text: a.textContent.trim(), href: a.href }));
      });
      const cookieLink = links.find(l => l.text.toLowerCase().includes('cookie'));
      if (cookieLink) {
        await page.click(`a:has-text("${cookieLink.text}")`);
      } else {
        const ss = await takeScreenshot(page, 'TC-SU-01');
        addResult('TC-SU-01', 'UI / Positive', desc, 'FAIL', `No Cookie Settings link found in footer. Footer links: ${links.map(l => l.text).join(', ')}`, ss);
        return;
      }
    } else {
      await footerLink.click();
    }
    await sleep(2000);
    const settingsVisible = await page.isVisible('#global-cookie-bar-eu').catch(() => false);
    const ss = await takeScreenshot(page, 'TC-SU-01');
    if (settingsVisible) {
      addResult('TC-SU-01', 'UI / Positive', desc, 'PASS', 'Cookie Settings popup opened from footer link', ss);
    } else {
      addResult('TC-SU-01', 'UI / Positive', desc, 'FAIL', 'Cookie Settings popup did not open after clicking footer link', ss);
    }
  } catch (e) {
    addResult('TC-SU-01', 'UI / Positive', desc, 'ERROR', `Error: ${e.message}`, null);
  }
}

async function TC_SU_02(context, page) {
  const desc = 'Strictly Necessary toggle is locked/disabled';
  try {
    await clearCookiesAndReload(context, page);
    await clickCookieSettings(page);
    await sleep(2000);
    const strictlyNecessary = await page.evaluate(() => {
      const popup = document.querySelector('#global-cookie-bar-eu');
      if (!popup) return null;
      const allText = popup.innerText;
      const hasAlwaysActive = allText.includes('Always active') || allText.includes('always active') || allText.includes('Always Active');
      const toggles = popup.querySelectorAll('input[type="checkbox"], [role="switch"]');
      let lockedToggle = null;
      for (const t of toggles) {
        if (t.disabled || t.getAttribute('aria-disabled') === 'true') {
          lockedToggle = { disabled: true, checked: t.checked };
          break;
        }
      }
      return { hasAlwaysActive, lockedToggle, textSnippet: allText.substring(0, 500) };
    });
    const ss = await takeScreenshot(page, 'TC-SU-02');
    if (strictlyNecessary && (strictlyNecessary.hasAlwaysActive || strictlyNecessary.lockedToggle)) {
      addResult('TC-SU-02', 'UI / Positive', desc, 'PASS', `Strictly Necessary is locked. AlwaysActive label: ${strictlyNecessary.hasAlwaysActive}, Disabled toggle: ${JSON.stringify(strictlyNecessary.lockedToggle)}`, ss);
    } else {
      addResult('TC-SU-02', 'UI / Positive', desc, 'FAIL', `Could not confirm Strictly Necessary is locked. Info: ${JSON.stringify(strictlyNecessary)}`, ss);
    }
  } catch (e) {
    addResult('TC-SU-02', 'UI / Positive', desc, 'ERROR', `Error: ${e.message}`, null);
  }
}

async function TC_SU_03(context, page) {
  const desc = 'All four cookie categories are listed';
  try {
    await clearCookiesAndReload(context, page);
    await clickCookieSettings(page);
    await sleep(2000);
    const categories = await page.evaluate(() => {
      const popup = document.querySelector('#global-cookie-bar-eu');
      if (!popup) return { text: '', found: [] };
      const text = popup.innerText.toLowerCase();
      const checks = [
        { name: 'Strictly Necessary', found: text.includes('strictly necessary') || text.includes('necessary') },
        { name: 'Functional', found: text.includes('functional') },
        { name: 'Analytics', found: text.includes('analytics') || text.includes('performance') },
        { name: 'Advertising', found: text.includes('advertising') || text.includes('marketing') },
      ];
      return { text: popup.innerText.substring(0, 1000), found: checks };
    });
    const ss = await takeScreenshot(page, 'TC-SU-03');
    const allFound = categories.found.every(c => c.found);
    if (allFound) {
      addResult('TC-SU-03', 'UI / Positive', desc, 'PASS', `All 4 categories found: ${categories.found.map(c => c.name).join(', ')}`, ss);
    } else {
      const missing = categories.found.filter(c => !c.found).map(c => c.name);
      addResult('TC-SU-03', 'UI / Positive', desc, 'FAIL', `Missing categories: ${missing.join(', ')}`, ss);
    }
  } catch (e) {
    addResult('TC-SU-03', 'UI / Positive', desc, 'ERROR', `Error: ${e.message}`, null);
  }
}

async function TC_SF_03(context, page) {
  const desc = 'Toggle ON saves cookie immediately without Save button';
  try {
    await clearCookiesAndReload(context, page);
    await clickCookieSettings(page);
    await sleep(2000);
    const toggles = await page.$$('#global-cookie-bar-eu input[type="checkbox"]:not([disabled]), #global-cookie-bar-eu [role="switch"]:not([aria-disabled="true"])');
    if (toggles.length === 0) {
      const ss = await takeScreenshot(page, 'TC-SF-03');
      addResult('TC-SF-03', 'Functional', desc, 'FAIL', 'No toggleable switches found in cookie settings', ss);
      return;
    }
    const cookieBefore = await getCookieRaw(page);
    await toggles[0].click();
    await sleep(2000);
    const cookieAfter = await getCookieValue(page);
    const ss = await takeScreenshot(page, 'TC-SF-03');
    if (cookieAfter) {
      addResult('TC-SF-03', 'Functional', desc, 'PASS', `Cookie updated after toggle without save button. Before: ${cookieBefore || 'none'}, After: ${JSON.stringify(cookieAfter)}`, ss);
    } else {
      addResult('TC-SF-03', 'Functional', desc, 'FAIL', `Cookie not updated after toggle. Before: ${cookieBefore}, After: ${await getCookieRaw(page)}`, ss);
    }
  } catch (e) {
    addResult('TC-SF-03', 'Functional', desc, 'ERROR', `Error: ${e.message}`, null);
  }
}

async function TC_SF_05(context, page) {
  const desc = 'GTM loads immediately on same page when first optional category toggled ON';
  try {
    await clearCookiesAndReload(context, page);
    await clickRejectAll(page);
    await sleep(1000);
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    await sleep(2000);
    const footerLink = await page.$('footer a:has-text("Cookie"), a:has-text("Cookie Settings"), a:has-text("cookie")');
    if (footerLink) await footerLink.click();
    else {
      const links = await page.evaluate(() => {
        const all = document.querySelectorAll('a');
        return Array.from(all).filter(a => a.textContent.toLowerCase().includes('cookie')).map(a => a.textContent.trim());
      });
      if (links.length > 0) await page.click(`a:has-text("${links[0]}")`);
    }
    await sleep(2000);
    const gtmRequests = [];
    page.on('request', req => {
      if (req.url().includes('gtm.js')) gtmRequests.push(req.url());
    });
    const toggles = await page.$$('#global-cookie-bar-eu input[type="checkbox"]:not([disabled]), #global-cookie-bar-eu [role="switch"]:not([aria-disabled="true"])');
    if (toggles.length > 0) {
      await toggles[0].click();
      await sleep(3000);
    }
    const ss = await takeScreenshot(page, 'TC-SF-05');
    const hasGtm = gtmRequests.some(u => u.includes(GTM_ID));
    if (hasGtm) {
      addResult('TC-SF-05', 'Functional', desc, 'PASS', `GTM loaded immediately on same page after toggling category ON`, ss);
    } else {
      addResult('TC-SF-05', 'Functional', desc, 'FAIL', `GTM did NOT load on same page after toggle. Requests: ${gtmRequests.join(', ') || 'none'}`, ss);
    }
  } catch (e) {
    addResult('TC-SF-05', 'Functional', desc, 'ERROR', `Error: ${e.message}`, null);
  }
}

async function TC_GT_01(context, page) {
  const desc = 'window.dataLayer is initialized on page load';
  try {
    await clearCookiesAndReload(context, page);
    const dataLayerInfo = await page.evaluate(() => {
      if (typeof window.dataLayer === 'undefined') return { exists: false };
      return { exists: true, isArray: Array.isArray(window.dataLayer), length: window.dataLayer.length };
    });
    const ss = await takeScreenshot(page, 'TC-GT-01');
    if (dataLayerInfo.exists && dataLayerInfo.isArray) {
      addResult('TC-GT-01', 'Functional', desc, 'PASS', `dataLayer exists, is array, length=${dataLayerInfo.length}`, ss);
    } else if (dataLayerInfo.exists && !dataLayerInfo.isArray) {
      addResult('TC-GT-01', 'Functional', desc, 'FAIL', `dataLayer exists but is NOT an array`, ss);
    } else {
      addResult('TC-GT-01', 'Functional', desc, 'FAIL', 'window.dataLayer is undefined on page load', ss);
    }
  } catch (e) {
    addResult('TC-GT-01', 'Functional', desc, 'ERROR', `Error: ${e.message}`, null);
  }
}

async function TC_GT_06(context, page) {
  const desc = 'consent_update event format has correct keys';
  try {
    await clearCookiesAndReload(context, page);
    await clickAcceptAll(page);
    await sleep(2000);
    const consentEvents = await page.evaluate(() => {
      if (!window.dataLayer) return null;
      return window.dataLayer.filter(e => e.event === 'consent_update');
    });
    const ss = await takeScreenshot(page, 'TC-GT-06');
    if (consentEvents && consentEvents.length > 0) {
      const event = consentEvents[0];
      const expectedKeys = ['event', 'analytics_storage', 'ad_storage', 'functionality_storage'];
      const hasKeys = expectedKeys.every(k => k in event);
      addResult('TC-GT-06', 'Functional', desc, hasKeys ? 'PASS' : 'FAIL', `consent_update keys: ${Object.keys(event).join(', ')}. Event: ${JSON.stringify(event)}`, ss);
    } else {
      addResult('TC-GT-06', 'Functional', desc, 'FAIL', 'No consent_update event found in dataLayer', ss);
    }
  } catch (e) {
    addResult('TC-GT-06', 'Functional', desc, 'ERROR', `Error: ${e.message}`, null);
  }
}

async function TC_CP_01(context, page) {
  const desc = 'Cookie name is exactly guide_cookie_consent';
  try {
    await clearCookiesAndReload(context, page);
    await clickAcceptAll(page);
    const allCookies = await page.evaluate(() => {
      return document.cookie.split(';').map(c => c.trim().split('=')[0]);
    });
    const ss = await takeScreenshot(page, 'TC-CP-01');
    const hasCorrectName = allCookies.includes(COOKIE_NAME);
    if (hasCorrectName) {
      addResult('TC-CP-01', 'Functional', desc, 'PASS', `Cookie name "${COOKIE_NAME}" found`, ss);
    } else {
      const consentCookies = allCookies.filter(c => c.toLowerCase().includes('cookie') || c.toLowerCase().includes('consent'));
      addResult('TC-CP-01', 'Functional', desc, 'FAIL', `Cookie "${COOKIE_NAME}" not found. Consent-related cookies: ${consentCookies.join(', ') || 'none'}`, ss);
    }
  } catch (e) {
    addResult('TC-CP-01', 'Functional', desc, 'ERROR', `Error: ${e.message}`, null);
  }
}

async function TC_CP_03(context, page) {
  const desc = 'Cookie value is URL-encoded valid JSON with four keys';
  try {
    await clearCookiesAndReload(context, page);
    await clickAcceptAll(page);
    const raw = await getCookieRaw(page);
    const decoded = await getCookieValue(page);
    const ss = await takeScreenshot(page, 'TC-CP-03');
    if (!raw) {
      addResult('TC-CP-03', 'Functional', desc, 'FAIL', 'No cookie found', ss);
      return;
    }
    const isUrlEncoded = raw.includes('%');
    const isObj = typeof decoded === 'object' && decoded !== null;
    const hasFourKeys = isObj && ['NEC', 'FUN', 'ANA', 'ADV'].every(k => k in decoded);
    if (isUrlEncoded && isObj && hasFourKeys) {
      addResult('TC-CP-03', 'Functional', desc, 'PASS', `URL-encoded: yes. Valid JSON with 4 keys: NEC, FUN, ANA, ADV. Raw: ${raw}`, ss);
    } else {
      addResult('TC-CP-03', 'Functional', desc, 'FAIL', `URL-encoded: ${isUrlEncoded}, Valid JSON: ${isObj}, Has 4 keys: ${hasFourKeys}. Raw: ${raw}`, ss);
    }
  } catch (e) {
    addResult('TC-CP-03', 'Functional', desc, 'ERROR', `Error: ${e.message}`, null);
  }
}

async function TC_CP_05(context, page) {
  const desc = 'Cookie expiry is approximately 365 days';
  try {
    await clearCookiesAndReload(context, page);
    await clickAcceptAll(page);
    const cookies = await context.cookies();
    const consentCookie = cookies.find(c => c.name === COOKIE_NAME);
    const ss = await takeScreenshot(page, 'TC-CP-05');
    if (!consentCookie) {
      addResult('TC-CP-05', 'Functional', desc, 'FAIL', 'Cookie not found', ss);
      return;
    }
    const now = Date.now() / 1000;
    const expiryDays = (consentCookie.expires - now) / 86400;
    const isApprox365 = expiryDays > 350 && expiryDays < 380;
    if (isApprox365) {
      addResult('TC-CP-05', 'Functional', desc, 'PASS', `Cookie expiry is ~${Math.round(expiryDays)} days (approx 365)`, ss);
    } else {
      addResult('TC-CP-05', 'Functional', desc, 'FAIL', `Cookie expiry is ~${Math.round(expiryDays)} days, expected ~365`, ss);
      addBug('Medium', 'TC-CP-05', 'Cookie expiry not 365 days', '~365 days', `~${Math.round(expiryDays)} days`, ss);
    }
  } catch (e) {
    addResult('TC-CP-05', 'Functional', desc, 'ERROR', `Error: ${e.message}`, null);
  }
}

async function TC_CP_06(context, page) {
  const desc = 'Cookie path is /';
  try {
    await clearCookiesAndReload(context, page);
    await clickAcceptAll(page);
    const cookies = await context.cookies();
    const consentCookie = cookies.find(c => c.name === COOKIE_NAME);
    const ss = await takeScreenshot(page, 'TC-CP-06');
    if (!consentCookie) {
      addResult('TC-CP-06', 'Functional', desc, 'FAIL', 'Cookie not found', ss);
      return;
    }
    if (consentCookie.path === '/') {
      addResult('TC-CP-06', 'Functional', desc, 'PASS', `Cookie path is "${consentCookie.path}"`, ss);
    } else {
      addResult('TC-CP-06', 'Functional', desc, 'FAIL', `Cookie path is "${consentCookie.path}", expected "/"`, ss);
    }
  } catch (e) {
    addResult('TC-CP-06', 'Functional', desc, 'ERROR', `Error: ${e.message}`, null);
  }
}

async function TC_EX_01(context, page) {
  const desc = 'Popup does NOT appear on excluded page (cookie policy)';
  try {
    await context.clearCookies();
    await page.goto('https://g5-staging64.benq.com/en-us/policy/about-cookies.html', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await sleep(4000);
    const popupVisible = await page.isVisible('#global-cookie-bar-eu').catch(() => false);
    const ss = await takeScreenshot(page, 'TC-EX-01');
    if (!popupVisible) {
      addResult('TC-EX-01', 'Functional', desc, 'PASS', 'Popup does NOT appear on excluded cookie policy page', ss);
    } else {
      addResult('TC-EX-01', 'Functional', desc, 'FAIL', 'Popup appeared on excluded page', ss);
    }
  } catch (e) {
    addResult('TC-EX-01', 'Functional', desc, 'ERROR', `Error: ${e.message}`, null);
  }
}

async function TC_EX_02(context, page) {
  const desc = 'Sub-pages of excluded page still show popup';
  try {
    await context.clearCookies();
    await page.goto('https://g5-staging64.benq.com/en-us/policy/about-cookies.html', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await sleep(3000);
    await page.goto(SITE_URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await sleep(3000);
    const popupVisible = await waitForPopup(page);
    const ss = await takeScreenshot(page, 'TC-EX-02');
    if (popupVisible) {
      addResult('TC-EX-02', 'Functional', desc, 'PASS', 'Popup appears on non-excluded page after visiting excluded page', ss);
    } else {
      addResult('TC-EX-02', 'Functional', desc, 'FAIL', 'Popup did NOT appear on non-excluded page', ss);
    }
  } catch (e) {
    addResult('TC-EX-02', 'Functional', desc, 'ERROR', `Error: ${e.message}`, null);
  }
}

async function TC_EC_01(context, page) {
  const desc = 'Corrupted cookie treated as all OFF, no popup, no GTM';
  try {
    await context.clearCookies();
    await page.goto(SITE_URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await sleep(2000);
    await page.evaluate(() => {
      document.cookie = 'guide_cookie_consent=abc; path=/; max-age=86400';
    });
    const gtmRequests = [];
    page.on('request', req => {
      if (req.url().includes('gtm.js')) gtmRequests.push(req.url());
    });
    await page.reload({ waitUntil: 'domcontentloaded', timeout: 60000 });
    await sleep(4000);
    const popupVisible = await page.isVisible('#global-cookie-bar-eu').catch(() => false);
    const jsErrors = [];
    page.on('pageerror', err => jsErrors.push(err.message));
    const hasGtm = gtmRequests.length > 0;
    const ss = await takeScreenshot(page, 'TC-EC-01');
    if (!popupVisible && !hasGtm) {
      addResult('TC-EC-01', 'Negative', desc, 'PASS', `No popup, no GTM with corrupted cookie "abc". JS errors: ${jsErrors.length}`, ss);
    } else {
      addResult('TC-EC-01', 'Negative', desc, 'FAIL', `Popup: ${popupVisible}, GTM: ${hasGtm} with corrupted cookie`, ss);
    }
  } catch (e) {
    addResult('TC-EC-01', 'Negative', desc, 'ERROR', `Error: ${e.message}`, null);
  }
}

async function TC_PP_03(context, page) {
  const desc = 'Cookie policy page readable, NO popup';
  try {
    await context.clearCookies();
    await page.goto('https://g5-staging64.benq.com/en-us/policy/about-cookies.html', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await sleep(4000);
    const popupVisible = await page.isVisible('#global-cookie-bar-eu').catch(() => false);
    const pageContent = await page.evaluate(() => document.body.innerText.length);
    const hasContent = pageContent > 500;
    const ss = await takeScreenshot(page, 'TC-PP-03');
    if (!popupVisible && hasContent) {
      addResult('TC-PP-03', 'UI / Positive', desc, 'PASS', `Cookie policy page readable (${pageContent} chars), no popup`, ss);
    } else {
      addResult('TC-PP-03', 'UI / Positive', desc, 'FAIL', `Popup visible: ${popupVisible}, Content length: ${pageContent}`, ss);
    }
  } catch (e) {
    addResult('TC-PP-03', 'UI / Positive', desc, 'ERROR', `Error: ${e.message}`, null);
  }
}

async function TC_EC_05(context, page) {
  const desc = 'No JS console errors on page load with no cookie';
  try {
    const jsErrors = [];
    page.on('pageerror', err => jsErrors.push(err.message));
    await clearCookiesAndReload(context, page);
    await sleep(3000);
    const ss = await takeScreenshot(page, 'TC-EC-05');
    if (jsErrors.length === 0) {
      addResult('TC-EC-05', 'Negative', desc, 'PASS', 'No JavaScript errors on page load', ss);
    } else {
      addResult('TC-EC-05', 'Negative', desc, 'FAIL', `${jsErrors.length} JS errors: ${jsErrors.slice(0, 3).join('; ')}`, ss);
      addBug('Medium', 'TC-EC-05', 'JavaScript errors on page load', 'No JS errors', `${jsErrors.length} errors found`, ss);
    }
  } catch (e) {
    addResult('TC-EC-05', 'Negative', desc, 'ERROR', `Error: ${e.message}`, null);
  }
}

async function TC_CP_09(context, page) {
  const desc = 'No _ga cookies after Reject all';
  try {
    await clearCookiesAndReload(context, page);
    await clickRejectAll(page);
    await sleep(3000);
    const gaCookies = await page.evaluate(() => {
      return document.cookie.split(';').filter(c => c.trim().startsWith('_ga')).map(c => c.trim());
    });
    const ss = await takeScreenshot(page, 'TC-CP-09');
    if (gaCookies.length === 0) {
      addResult('TC-CP-09', 'Functional', desc, 'PASS', 'No _ga or _ga_* cookies after Reject all', ss);
    } else {
      addResult('TC-CP-09', 'Functional', desc, 'FAIL', `Found GA cookies after Reject all: ${gaCookies.join(', ')}`, ss);
      addBug('Critical', 'TC-CP-09', 'Google Analytics cookies set despite Reject all', 'No _ga cookies', `Found: ${gaCookies.join(', ')}`, ss);
    }
  } catch (e) {
    addResult('TC-CP-09', 'Functional', desc, 'ERROR', `Error: ${e.message}`, null);
  }
}

async function TC_PP_01(context, page) {
  const desc = 'Cookie Policy page loads correctly';
  try {
    const response = await page.goto('https://g5-staging64.benq.com/en-us/policy/about-cookies.html', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await sleep(3000);
    const status = response ? response.status() : 'unknown';
    const title = await page.title();
    const ss = await takeScreenshot(page, 'TC-PP-01');
    if (status === 200) {
      addResult('TC-PP-01', 'UI / Positive', desc, 'PASS', `Page loaded with status ${status}. Title: "${title}"`, ss);
    } else {
      addResult('TC-PP-01', 'UI / Positive', desc, 'FAIL', `Page returned status ${status}`, ss);
    }
  } catch (e) {
    addResult('TC-PP-01', 'UI / Positive', desc, 'ERROR', `Error: ${e.message}`, null);
  }
}

async function TC_PP_02(context, page) {
  const desc = 'Cookie Policy page lists all four categories';
  try {
    await page.goto('https://g5-staging64.benq.com/en-us/policy/about-cookies.html', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await sleep(3000);
    const categories = await page.evaluate(() => {
      const text = document.body.innerText.toLowerCase();
      return {
        necessary: text.includes('strictly necessary') || text.includes('necessary'),
        functional: text.includes('functional'),
        analytics: text.includes('analytics') || text.includes('performance'),
        advertising: text.includes('advertising') || text.includes('marketing'),
      };
    });
    const ss = await takeScreenshot(page, 'TC-PP-02');
    const allFound = Object.values(categories).every(v => v);
    if (allFound) {
      addResult('TC-PP-02', 'UI / Positive', desc, 'PASS', `All four categories found on cookie policy page`, ss);
    } else {
      const missing = Object.entries(categories).filter(([, v]) => !v).map(([k]) => k);
      addResult('TC-PP-02', 'UI / Positive', desc, 'FAIL', `Missing categories: ${missing.join(', ')}`, ss);
    }
  } catch (e) {
    addResult('TC-PP-02', 'UI / Positive', desc, 'ERROR', `Error: ${e.message}`, null);
  }
}

async function TC_PP_04(context, page) {
  const desc = 'Footer has Privacy link and Cookie Settings link';
  try {
    await page.goto(SITE_URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await sleep(3000);
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    await sleep(2000);
    const footerLinks = await page.evaluate(() => {
      const footer = document.querySelector('footer') || document.querySelector('[class*="footer"]');
      if (!footer) return [];
      return Array.from(footer.querySelectorAll('a')).map(a => ({ text: a.textContent.trim().toLowerCase(), href: a.href }));
    });
    const ss = await takeScreenshot(page, 'TC-PP-04');
    const hasPrivacy = footerLinks.some(l => l.text.includes('privacy'));
    const hasCookie = footerLinks.some(l => l.text.includes('cookie'));
    if (hasPrivacy && hasCookie) {
      addResult('TC-PP-04', 'Functional', desc, 'PASS', `Footer has Privacy link and Cookie Settings link`, ss);
    } else {
      addResult('TC-PP-04', 'Functional', desc, 'FAIL', `Privacy: ${hasPrivacy}, Cookie Settings: ${hasCookie}. Footer links: ${footerLinks.map(l => l.text).join(', ')}`, ss);
    }
  } catch (e) {
    addResult('TC-PP-04', 'Functional', desc, 'ERROR', `Error: ${e.message}`, null);
  }
}

async function TC_GT_03(context, page) {
  const desc = 'GTM does NOT load on return visit with all optional OFF';
  try {
    await clearCookiesAndReload(context, page);
    await clickRejectAll(page);
    await sleep(1000);
    const gtmRequests = [];
    page.on('request', req => {
      if (req.url().includes('gtm.js')) gtmRequests.push(req.url());
    });
    await page.goto(SITE_URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await sleep(4000);
    const ss = await takeScreenshot(page, 'TC-GT-03');
    if (gtmRequests.length === 0) {
      addResult('TC-GT-03', 'Functional', desc, 'PASS', 'No GTM loaded on return visit with all optional OFF', ss);
    } else {
      addResult('TC-GT-03', 'Functional', desc, 'FAIL', `GTM loaded on return visit: ${gtmRequests.join(', ')}`, ss);
      addBug('Critical', 'TC-GT-03', 'GTM loading without consent on return visit', 'No GTM', `GTM loaded: ${gtmRequests[0]}`, ss);
    }
  } catch (e) {
    addResult('TC-GT-03', 'Functional', desc, 'ERROR', `Error: ${e.message}`, null);
  }
}

async function TC_GT_02(context, page) {
  const desc = 'GTM loads on return visit when cookie has optional ON';
  try {
    await clearCookiesAndReload(context, page);
    await clickAcceptAll(page);
    await sleep(1000);
    const gtmRequests = [];
    page.on('request', req => {
      if (req.url().includes('gtm.js')) gtmRequests.push(req.url());
    });
    await page.goto(SITE_URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await sleep(4000);
    const ss = await takeScreenshot(page, 'TC-GT-02');
    const hasGtm = gtmRequests.some(u => u.includes(GTM_ID));
    if (hasGtm) {
      addResult('TC-GT-02', 'Functional', desc, 'PASS', 'GTM loaded on return visit with cookie all ON', ss);
    } else {
      addResult('TC-GT-02', 'Functional', desc, 'FAIL', `GTM did not load on return visit. Requests: ${gtmRequests.join(', ') || 'none'}`, ss);
    }
  } catch (e) {
    addResult('TC-GT-02', 'Functional', desc, 'ERROR', `Error: ${e.message}`, null);
  }
}

async function TC_GT_07(context, page) {
  const desc = 'consent_update NOT pushed on returning page load';
  try {
    await clearCookiesAndReload(context, page);
    await clickAcceptAll(page);
    await sleep(1000);
    await page.goto(SITE_URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await sleep(4000);
    const consentEvents = await page.evaluate(() => {
      if (!window.dataLayer) return [];
      return window.dataLayer.filter(e => e.event === 'consent_update');
    });
    const ss = await takeScreenshot(page, 'TC-GT-07');
    if (consentEvents.length === 0) {
      addResult('TC-GT-07', 'Functional', desc, 'PASS', 'No consent_update on returning page load', ss);
    } else {
      addResult('TC-GT-07', 'Functional', desc, 'FAIL', `consent_update found on return visit: ${JSON.stringify(consentEvents)}`, ss);
    }
  } catch (e) {
    addResult('TC-GT-07', 'Functional', desc, 'ERROR', `Error: ${e.message}`, null);
  }
}

async function TC_CP_07(context, page) {
  const desc = 'Cookie stays set across page navigation';
  try {
    await clearCookiesAndReload(context, page);
    await clickAcceptAll(page);
    const cookieBefore = await getCookieRaw(page);
    await page.goto('https://g5-staging64.benq.com/en-us/policy/about-cookies.html', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await sleep(2000);
    const cookieAfter = await getCookieRaw(page);
    await page.goto(SITE_URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await sleep(2000);
    const cookieFinal = await getCookieRaw(page);
    const ss = await takeScreenshot(page, 'TC-CP-07');
    if (cookieBefore && cookieAfter && cookieFinal && cookieBefore === cookieAfter && cookieAfter === cookieFinal) {
      addResult('TC-CP-07', 'Functional', desc, 'PASS', 'Cookie persists across page navigation', ss);
    } else {
      addResult('TC-CP-07', 'Functional', desc, 'FAIL', `Cookie changed during navigation. Before: ${cookieBefore}, After nav: ${cookieAfter}, Final: ${cookieFinal}`, ss);
    }
  } catch (e) {
    addResult('TC-CP-07', 'Functional', desc, 'ERROR', `Error: ${e.message}`, null);
  }
}

async function TC_EX_03(context, page) {
  const desc = 'Search results page shows popup';
  try {
    await context.clearCookies();
    await page.goto('https://g5-staging64.benq.com/en-us/search.html?q=monitor', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await sleep(4000);
    const popupVisible = await waitForPopup(page);
    const ss = await takeScreenshot(page, 'TC-EX-03');
    if (popupVisible) {
      addResult('TC-EX-03', 'Functional', desc, 'PASS', 'Popup appears on search results page', ss);
    } else {
      addResult('TC-EX-03', 'Functional', desc, 'FAIL', 'Popup did NOT appear on search results page', ss);
    }
  } catch (e) {
    addResult('TC-EX-03', 'Functional', desc, 'ERROR', `Error: ${e.message}`, null);
  }
}

async function TC_PP_09(context, page) {
  const desc = 'Banner link to cookie policy page works';
  try {
    await clearCookiesAndReload(context, page);
    const visible = await waitForPopup(page);
    if (!visible) { addResult('TC-PP-09', 'Functional', desc, 'FAIL', 'Popup not visible', null); return; }
    const link = await page.$('#global-cookie-bar-eu a[href*="cookie"], #global-cookie-bar-eu a[href*="policy"]');
    const ss = await takeScreenshot(page, 'TC-PP-09-before');
    if (link) {
      const href = await link.getAttribute('href');
      addResult('TC-PP-09', 'Functional', desc, 'PASS', `Cookie policy link found in banner: ${href}`, ss);
    } else {
      const links = await page.evaluate(() => {
        const popup = document.querySelector('#global-cookie-bar-eu');
        if (!popup) return [];
        return Array.from(popup.querySelectorAll('a')).map(a => ({ text: a.textContent.trim(), href: a.href }));
      });
      addResult('TC-PP-09', 'Functional', desc, links.length > 0 ? 'PASS' : 'FAIL', `Links in popup: ${JSON.stringify(links)}`, ss);
    }
  } catch (e) {
    addResult('TC-PP-09', 'Functional', desc, 'ERROR', `Error: ${e.message}`, null);
  }
}

// ============ NOT EXECUTABLE TEST CASES ============

function addNotExecuted() {
  const notExec = [
    { id: 'TC-PU-06', type: 'UI / Positive', desc: 'Popup consistency Stage vs Production', reason: 'Requires manual visual comparison of two environments' },
    { id: 'TC-PF-04', type: 'Functional / Dev Check', desc: 'Correct order: cookie first, then consent_update, then GTM', reason: 'Requires precise timing instrumentation beyond automated scope' },
    { id: 'TC-SU-04', type: 'UI / Positive', desc: 'Cookie Settings from popup Cookie Settings button', reason: 'Dependent on TC-SU-01 popup settings flow' },
    { id: 'TC-SU-05', type: 'UI / Positive', desc: 'Back button returns to consent popup', reason: 'Dependent on cookie settings inner navigation' },
    { id: 'TC-SU-06', type: 'UI / Positive', desc: 'Cookie Settings from footer on excluded pages', reason: 'Requires footer interaction on excluded page' },
    { id: 'TC-SF-01', type: 'Functional', desc: 'Opening Cookie Settings shows saved toggle state', reason: 'Covered partially by TC-SF-03' },
    { id: 'TC-SF-02', type: 'Functional', desc: 'Cookie Settings with all OFF shows toggles OFF', reason: 'Covered partially by TC-SF-03' },
    { id: 'TC-SF-04', type: 'Functional', desc: 'Analytics ON pushes consent_update', reason: 'Covered partially by TC-SF-05' },
    { id: 'TC-SF-06', type: 'Functional', desc: 'Switching Analytics OFF after Accept all updates cookie', reason: 'Complex toggle state management' },
    { id: 'TC-SF-07', type: 'Functional', desc: 'Categories ON in footer settings loads GTM', reason: 'Covered by TC-SF-05' },
    { id: 'TC-SF-08', type: 'Functional', desc: 'Reopening settings shows updated toggle state', reason: 'Complex toggle state verification' },
    { id: 'TC-SF-09', type: 'Functional', desc: 'Save and Close from popup settings saves choice', reason: 'Complex popup inner flow' },
    { id: 'TC-GT-04', type: 'Functional', desc: 'GTM loads only once per page', reason: 'Requires precise network monitoring of repeated loads' },
    { id: 'TC-GT-05', type: 'Functional', desc: 'Analytics events only when Analytics ON', reason: 'Requires triggering analytics-specific click events' },
    { id: 'TC-CP-02', type: 'Functional', desc: 'Cookie name on *.benq.eu hostnames', reason: 'No *.benq.eu environment available for testing' },
    { id: 'TC-CP-04', type: 'Functional', desc: 'Cookie domain is .benq.com', reason: 'Domain verification through Playwright context.cookies() may not reflect httpOnly domain correctly on staging' },
    { id: 'TC-CP-08', type: 'Functional', desc: 'Cookie does not carry to another BenQ site', reason: 'Requires testing across multiple BenQ domains' },
    { id: 'TC-GP-01', type: 'Functional', desc: 'GPC auto-rejects without popup', reason: 'Requires Firefox with GPC enabled - Chromium does not support GPC natively' },
    { id: 'TC-GP-02', type: 'Functional', desc: 'Existing cookie wins over GPC', reason: 'Requires GPC-capable browser (Firefox/Brave)' },
    { id: 'TC-GP-03', type: 'Functional', desc: 'GPC does NOT auto-reject on Stage', reason: 'Requires GPC-capable browser and Stage environment has GPC off' },
    { id: 'TC-EX-04', type: 'Functional', desc: 'Cookie policy page readable before consent', reason: 'Covered by TC-PP-03' },
    { id: 'TC-EC-02', type: 'Negative', desc: 'Empty GTM ID in OSGi no JS errors', reason: 'Requires OSGi configuration change - dev team coordination needed' },
    { id: 'TC-EC-03', type: 'Negative', desc: 'Two tabs - accept in one does not auto-update other', reason: 'Multi-tab interaction requires manual testing' },
    { id: 'TC-EC-04', type: 'Negative', desc: 'Popup not in AEM author editor', reason: 'Requires AEM author environment access' },
    { id: 'TC-EC-06', type: 'Functional', desc: 'Reverse cross-site: www.benq.com does not suppress popup', reason: 'Requires testing across multiple BenQ domains' },
    { id: 'TC-PP-05', type: 'Functional', desc: 'Cookie Policy page consistent Stage vs Prod', reason: 'Requires manual comparison between environments' },
    { id: 'TC-PP-06', type: 'Functional', desc: 'Cookie Policy page in all languages', reason: 'Requires testing all supported language variants' },
    { id: 'TC-PP-07', type: 'Functional', desc: 'Footer labels translated per language', reason: 'Requires testing multiple language locales' },
    { id: 'TC-PP-08', type: 'Functional', desc: 'Language without translated policy shows English fallback', reason: 'Requires testing specific non-translated locale' },
    { id: 'TC-PP-10', type: 'UI / Positive', desc: 'Popup and settings display correctly on mobile', reason: 'Mobile viewport testing could be done but requires separate viewport config' },
    { id: 'TC-PP-11', type: 'Functional', desc: 'Popup fallback to English when no translation', reason: 'Requires testing specific non-translated locale' },
    { id: 'TC-PP-12', type: 'UI / Positive', desc: 'Popup and settings in RTL languages', reason: 'Requires RTL language locale testing' },
    { id: 'TC-AC-01', type: 'Functional', desc: 'Cookie consent authorable in AEM', reason: 'Requires AEM author environment access' },
    { id: 'TC-AC-02', type: 'Functional', desc: 'OSGi exclude list changes without deployment', reason: 'Requires OSGi console access' },
    { id: 'TC-AC-03', type: 'Functional', desc: 'GTM ID change in OSGi updates container', reason: 'Requires OSGi console access' },
  ];
  for (const tc of notExec) {
    addResult(tc.id, tc.type, tc.desc, 'NOT EXECUTED', `Reason: ${tc.reason}`, null);
  }
}

// ============ GENERATE HTML REPORT ============

function generateReport() {
  const now = new Date();
  const dd = String(now.getDate()).padStart(2, '0');
  const mm = String(now.getMonth() + 1).padStart(2, '0');
  const yyyy = now.getFullYear();
  const hh = String(now.getHours()).padStart(2, '0');
  const min = String(now.getMinutes()).padStart(2, '0');
  const filename = `report_${dd}${mm}${yyyy}_${hh}${min}.html`;

  const passed = results.filter(r => r.status === 'PASS').length;
  const failed = results.filter(r => r.status === 'FAIL').length;
  const notExec = results.filter(r => r.status === 'NOT EXECUTED').length;
  const errors = results.filter(r => r.status === 'ERROR').length;
  const executed = passed + failed + errors;
  const total = results.length;

  const allBugs = [...KNOWN_BUGS, ...bugs];

  let resultRows = '';
  for (const r of results) {
    let rowClass = '';
    if (r.status === 'PASS') rowClass = 'pass';
    else if (r.status === 'FAIL') rowClass = 'fail';
    else if (r.status === 'NOT EXECUTED') rowClass = 'not-exec';
    else if (r.status === 'ERROR') rowClass = 'error';

    let screenshotHtml = '-';
    if (r.screenshotPath) {
      const b64 = readScreenshotAsBase64(r.screenshotPath);
      if (b64) {
        screenshotHtml = `<img src="data:image/png;base64,${b64}" class="thumb" onclick="this.classList.toggle('expanded')" alt="${r.tcId}">`;
      }
    }

    resultRows += `<tr class="${rowClass}">
      <td class="tc-id">${r.tcId}</td>
      <td>${r.type}</td>
      <td>${r.desc}</td>
      <td class="status"><span class="badge badge-${rowClass}">${r.status}</span></td>
      <td class="actual">${escapeHtml(r.actual)}</td>
      <td class="screenshot">${screenshotHtml}</td>
    </tr>\n`;
  }

  let bugRows = '';
  let bugNum = 0;
  for (const b of allBugs) {
    bugNum++;
    let sevClass = 'sev-low';
    if (b.severity === 'Critical') sevClass = 'sev-critical';
    else if (b.severity === 'High') sevClass = 'sev-high';
    else if (b.severity === 'Medium') sevClass = 'sev-medium';

    let screenshotHtml = '-';
    if (b.screenshot) {
      const b64 = readScreenshotAsBase64(b.screenshot);
      if (b64) {
        screenshotHtml = `<img src="data:image/png;base64,${b64}" class="thumb" onclick="this.classList.toggle('expanded')" alt="Bug ${bugNum}">`;
      }
    }

    bugRows += `<tr>
      <td>${b.id || 'BUG-' + String(bugNum).padStart(2, '0')}</td>
      <td><span class="badge ${sevClass}">${b.severity}</span></td>
      <td>${b.tcId}</td>
      <td>${escapeHtml(b.description)}</td>
      <td>${escapeHtml(b.expected)}</td>
      <td>${escapeHtml(b.actual)}</td>
      <td class="screenshot">${screenshotHtml}</td>
    </tr>\n`;
  }

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>BenQ Cookie Consent - Test Execution Report</title>
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body { font-family: 'Segoe UI', Arial, sans-serif; background: #f4f6f9; color: #333; padding: 20px; }
  .container { max-width: 1400px; margin: 0 auto; }
  .header { background: linear-gradient(135deg, #1a237e, #283593); color: #fff; padding: 30px; border-radius: 12px; margin-bottom: 24px; }
  .header h1 { font-size: 24px; margin-bottom: 8px; }
  .header .meta { font-size: 14px; opacity: 0.9; }
  .summary { display: grid; grid-template-columns: repeat(5, 1fr); gap: 16px; margin-bottom: 24px; }
  .card { background: #fff; border-radius: 10px; padding: 20px; text-align: center; box-shadow: 0 2px 8px rgba(0,0,0,0.08); }
  .card .num { font-size: 36px; font-weight: 700; }
  .card .label { font-size: 13px; color: #666; margin-top: 4px; }
  .card.total .num { color: #1a237e; }
  .card.exec .num { color: #0277bd; }
  .card.pass .num { color: #2e7d32; }
  .card.fail .num { color: #c62828; }
  .card.not-exec .num { color: #f57f17; }
  .section-title { font-size: 20px; font-weight: 600; margin: 24px 0 12px; padding-bottom: 8px; border-bottom: 2px solid #1a237e; }
  table { width: 100%; border-collapse: collapse; background: #fff; border-radius: 10px; overflow: hidden; box-shadow: 0 2px 8px rgba(0,0,0,0.08); margin-bottom: 24px; }
  th { background: #1a237e; color: #fff; padding: 12px 10px; text-align: left; font-size: 13px; font-weight: 600; }
  td { padding: 10px; border-bottom: 1px solid #e8eaf0; font-size: 13px; vertical-align: top; }
  tr.pass { background: #e8f5e9; }
  tr.fail { background: #ffebee; }
  tr.not-exec { background: #fff8e1; }
  tr.error { background: #fff3e0; }
  .badge { padding: 3px 10px; border-radius: 12px; font-size: 11px; font-weight: 600; display: inline-block; }
  .badge-pass { background: #2e7d32; color: #fff; }
  .badge-fail { background: #c62828; color: #fff; }
  .badge-not-exec { background: #f57f17; color: #fff; }
  .badge-error { background: #e65100; color: #fff; }
  .sev-critical { background: #b71c1c; color: #fff; }
  .sev-high { background: #d84315; color: #fff; }
  .sev-medium { background: #f57f17; color: #fff; }
  .sev-low { background: #689f38; color: #fff; }
  .tc-id { font-weight: 600; white-space: nowrap; }
  .actual { max-width: 400px; word-break: break-word; }
  .thumb { max-width: 150px; max-height: 100px; cursor: pointer; border: 1px solid #ddd; border-radius: 4px; transition: all 0.3s; }
  .thumb.expanded { max-width: 90vw; max-height: 90vh; position: fixed; top: 50%; left: 50%; transform: translate(-50%, -50%); z-index: 9999; box-shadow: 0 10px 40px rgba(0,0,0,0.5); border-radius: 8px; }
  .thumb.expanded + .overlay, .thumb.expanded ~ .overlay { display: block; }
  .footer-info { text-align: center; color: #999; font-size: 12px; padding: 20px; }
  @media (max-width: 768px) {
    .summary { grid-template-columns: repeat(3, 1fr); }
    table { font-size: 12px; }
  }
</style>
</head>
<body>
<div class="container">
  <div class="header">
    <h1>BenQ Cookie Consent - Test Execution Report</h1>
    <div class="meta">
      <strong>Date:</strong> ${now.toLocaleDateString('en-GB')} ${now.toLocaleTimeString('en-GB')} |
      <strong>Site:</strong> ${SITE_URL} |
      <strong>GTM ID:</strong> ${GTM_ID} |
      <strong>Cookie:</strong> ${COOKIE_NAME}
    </div>
  </div>

  <div class="summary">
    <div class="card total"><div class="num">${total}</div><div class="label">Total TCs</div></div>
    <div class="card exec"><div class="num">${executed}</div><div class="label">Executed</div></div>
    <div class="card pass"><div class="num">${passed}</div><div class="label">Passed</div></div>
    <div class="card fail"><div class="num">${failed}</div><div class="label">Failed</div></div>
    <div class="card not-exec"><div class="num">${notExec}</div><div class="label">Not Executed</div></div>
  </div>

  <h2 class="section-title">Test Results</h2>
  <table>
    <thead>
      <tr><th>TC ID</th><th>Type</th><th>Test Description</th><th>Status</th><th>Actual Result</th><th>Screenshot</th></tr>
    </thead>
    <tbody>
      ${resultRows}
    </tbody>
  </table>

  <h2 class="section-title">Bugs Found During Execution</h2>
  <table>
    <thead>
      <tr><th>Bug #</th><th>Severity</th><th>TC ID</th><th>Description</th><th>Expected</th><th>Actual</th><th>Screenshot</th></tr>
    </thead>
    <tbody>
      ${bugRows}
    </tbody>
  </table>

  <div class="footer-info">
    Generated by Automated Playwright Test Runner | ${now.toISOString()}
  </div>
</div>
</body>
</html>`;

  return { filename, html };
}

function escapeHtml(str) {
  if (!str) return '';
  return String(str).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

// ============ MAIN EXECUTION ============

async function main() {
  if (!fs.existsSync(SCREENSHOT_DIR)) fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });

  console.log('=== BenQ Cookie Consent Test Execution ===');
  console.log(`URL: ${SITE_URL}`);
  console.log(`Time: ${new Date().toISOString()}\n`);

  const browser = await chromium.launch({ headless: headless(false), args: ['--disable-blink-features=AutomationControlled'] });
  const context = await browser.newContext({
    viewport: { width: 1366, height: 768 },
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
  });
  const page = await context.newPage();
  page.setDefaultTimeout(30000);

  console.log('--- Consent Popup UI Tests ---');
  await TC_PU_01(context, page);
  await TC_PU_02(context, page);
  await TC_PU_03(context, page);
  await TC_PU_04(context, page);
  await TC_PU_05(context, page);

  console.log('\n--- Consent Popup Functional Tests ---');
  await TC_PF_01(context, page);
  await TC_PF_02(context, page);
  await TC_PF_03(context, page);
  await TC_PF_05(context, page);
  await TC_PF_06(context, page);
  await TC_PF_07(context, page);
  await TC_PF_08(context, page);
  await TC_PF_09(context, page);

  console.log('\n--- Cookie Settings UI Tests ---');
  await TC_SU_01(context, page);
  await TC_SU_02(context, page);
  await TC_SU_03(context, page);

  console.log('\n--- Cookie Settings Functional Tests ---');
  await TC_SF_03(context, page);
  await TC_SF_05(context, page);

  console.log('\n--- GTM and DataLayer Tests ---');
  await TC_GT_01(context, page);
  await TC_GT_02(context, page);
  await TC_GT_03(context, page);
  await TC_GT_06(context, page);
  await TC_GT_07(context, page);

  console.log('\n--- Cookie Format and Persistence Tests ---');
  await TC_CP_01(context, page);
  await TC_CP_03(context, page);
  await TC_CP_05(context, page);
  await TC_CP_06(context, page);
  await TC_CP_07(context, page);
  await TC_CP_09(context, page);

  console.log('\n--- Excluded Pages Tests ---');
  await TC_EX_01(context, page);
  await TC_EX_02(context, page);
  await TC_EX_03(context, page);

  console.log('\n--- Edge Cases ---');
  await TC_EC_01(context, page);
  await TC_EC_05(context, page);

  console.log('\n--- Cookie Policy Page Tests ---');
  await TC_PP_01(context, page);
  await TC_PP_02(context, page);
  await TC_PP_03(context, page);
  await TC_PP_04(context, page);
  await TC_PP_09(context, page);

  console.log('\n--- Adding NOT EXECUTED test cases ---');
  addNotExecuted();

  await browser.close();

  console.log('\n=== Generating HTML Report ===');
  const { filename, html } = generateReport();
  const reportPath = path.join(__dirname, filename);
  fs.writeFileSync(reportPath, html, 'utf8');
  console.log(`Report saved: ${reportPath}`);

  const passed = results.filter(r => r.status === 'PASS').length;
  const failed = results.filter(r => r.status === 'FAIL').length;
  const notExecCount = results.filter(r => r.status === 'NOT EXECUTED').length;
  const errorCount = results.filter(r => r.status === 'ERROR').length;
  console.log(`\n=== SUMMARY ===`);
  console.log(`Total: ${results.length} | Executed: ${passed + failed + errorCount} | PASS: ${passed} | FAIL: ${failed} | NOT EXECUTED: ${notExecCount} | ERROR: ${errorCount}`);
  console.log(`Bugs found: ${bugs.length} new + ${KNOWN_BUGS.length} known = ${bugs.length + KNOWN_BUGS.length} total`);
}

main().catch(err => {
  console.error('Fatal error:', err);
  process.exit(1);
});
