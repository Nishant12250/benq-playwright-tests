// Rule: an <img> PASSES if its src matches either condition:
//   1. it is hosted on the required domain (default benq.com, incl. subdomains like image.benq.com), or
//   2. it contains one of the allowed paths (default "etc.clientlibs/docshub-components").
// Anything else FAILS, with the reason recorded in the report.

function isDomainMatch(hostname, domain) {
  const h = hostname.toLowerCase();
  return h === domain || h.endsWith('.' + domain);
}

function matchedAllowedPath(src, allowedPaths) {
  const s = src.toLowerCase();
  return allowedPaths.find(p => s.includes(p.toLowerCase()));
}

// img = raw data collected from the page; pageUrl = page it was found on.
// rule = { domain, allowedPaths }
function evaluateImage(img, pageUrl, rule) {
  const { domain, allowedPaths } = rule;
  const allowedText = [domain, ...allowedPaths].join(' or ');
  const src = img.src;

  if (src === null) return fail('<img> tag has no src attribute' + lazyHint(img));
  const trimmed = src.trim();
  if (trimmed === '') return fail('src attribute is empty' + lazyHint(img));
  if (/^data:/i.test(trimmed)) return fail(`src is an inline data: URI, not ${allowedText}` + lazyHint(img));

  let url;
  try { url = new URL(trimmed, pageUrl); }
  catch { return fail(`src is not a valid URL: "${src}"`); }

  const isRelative = !/^([a-z][a-z0-9+.-]*:)?\/\//i.test(trimmed);
  if (!isRelative && isDomainMatch(url.hostname, domain)) {
    return { status: 'PASS', reason: `src is hosted on ${url.hostname}` };
  }

  const path = matchedAllowedPath(trimmed, allowedPaths);
  if (path) return { status: 'PASS', reason: `src contains allowed path "${path}"` };

  if (isRelative) return fail(`src is a relative path (resolves to ${url.host}), not ${allowedText}`);
  return fail(`src points to "${url.hostname}", not ${allowedText}`);
}

function lazyHint(img) {
  return img.dataSrc ? ` (data-src="${img.dataSrc}")` : '';
}

function fail(reason) { return { status: 'FAIL', reason }; }

module.exports = { evaluateImage };
