# BenQ Playwright tests

Playwright automation for BenQ AEM sites:

| Command | What it does |
|---|---|
| `npm run audit:images` | Logs in to AEM, crawls every page under `START_URL`'s folder, and checks that every `<img>` src is hosted on benq.com. Writes an HTML and JSON report. |
| `npm run test:cookies:aem` | Cookie consent test cases against the AEM / Hashout instance. |
| `npm run test:cookies` | Cookie consent test cases against the BenQ staging site. |

## Requirements
- Node.js 18 or newer (`node -v`)
- Network access from the machine to the AEM instance in `.env`

## Setup (first time on a machine or VM)

```bash
git clone <repo-url>
cd <repo-folder>
npm ci                    # install dependencies from package-lock.json
npm run setup:linux       # Linux: Chromium + its system libraries (may ask for sudo)
# npm run setup           # Windows / macOS: Chromium only
cp .env.example .env      # Windows: copy .env.example .env
```

Then open `.env` and fill in `AEM_USERNAME`, `AEM_PASSWORD` and `START_URL`.
Keep `HEADLESS=true` on a VM without a display.

## Run the image audit

```bash
npm run audit:images                                   # uses START_URL from .env
npm run audit:images -- --url "<another page URL>"     # run against a different page/site
npm run audit:images -- --max-pages 20                 # limit the crawl
npm run audit:images -- --fresh-login                  # ignore the saved session
npm run audit:images -- --headed                       # show the browser (needs a display)
```

What it does:
1. **Login**: on the first run it logs in with the `.env` username and password and saves the session to `.auth/` (one file per host). Later runs reuse it, and it logs in again on its own if the session has expired.
2. **Crawl**: it visits every `.html` page under the start page's folder. Query params on the start URL (e.g. `?wcmmode=disabled`) are added to every page.
3. **Check**: an `<img>` passes when its `src` is hosted on `benq.com` (or a subdomain) **or** contains `etc.clientlibs/docshub-components`. Anything else is a **FAIL**, for example a missing or empty src, an inline `data:` URI, a `/content/dam/...` path or another domain, and the report gives the reason. Change the domain or the allowed paths with `IMAGE_SRC_DOMAIN` and `IMAGE_SRC_ALLOWED_PATHS` in `.env`.
4. **Report**: written to `benq-cookie-consent-tests/reports/image-audit/image-audit_<host>_<DDMMYYYY_HHMM>.html` (plus `.json`).

The command exits with code `1` if any image fails or a page fails to load, so CI or cron can treat it as a failed run.

## Project layout

```
run-image-audit.js        entry point for the image audit
run-aem-cookie-tests.js   cookie consent runner (AEM)
run-cookie-tests.js       cookie consent runner (staging)
src/
  env.js                  loads .env, HEADLESS setting
  config.js               config from .env + CLI flags
  auth.js                 AEM login and saved session
  crawler.js              page crawl and <img> collection
  image-check.js          the benq.com src rule
  report.js               HTML / JSON report
.env.example              template for .env (the real .env is never committed)
```

## Not in git
`.env`, `.auth/` (saved login sessions), `node_modules/`, and all generated reports and screenshots are listed in `.gitignore`.
