// Loads environment variables. Looks for, in order:
//   1. ENV_FILE (if set)
//   2. <repo>/.env                              (recommended; copy from .env.example)
//   3. <repo>/benq-cookie-consent-tests/.env    (old location, still supported)
const path = require('path');
const fs = require('fs');

const ROOT = path.join(__dirname, '..');
const CANDIDATES = [
  process.env.ENV_FILE,
  path.join(ROOT, '.env'),
  path.join(ROOT, 'benq-cookie-consent-tests', '.env'),
].filter(Boolean);

const ENV_FILE = CANDIDATES.find(f => fs.existsSync(f)) || path.join(ROOT, '.env');
require('dotenv').config({ path: ENV_FILE, quiet: true });

// Browser visibility: HEADLESS=true for servers/VMs without a display.
function headless(defaultValue) {
  const v = process.env.HEADLESS;
  if (v === undefined || v === '') return defaultValue;
  return /^(1|true|yes)$/i.test(v);
}

module.exports = { ROOT, ENV_FILE, headless };
