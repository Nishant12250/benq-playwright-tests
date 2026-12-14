// Rule: every <img> must have a src whose URL points to the required domain (default benq.com),
// i.e. the host is benq.com or a subdomain such as image.benq.com.

function isDomainMatch(hostname, domain) {
  const h = hostname.toLowerCase();
  return h === domain || h.endsWith('.' + domain);
}

// img = raw data collected from the page; pageUrl = page it was found on.
function evaluateImage(img, pageUrl, domain) {
  const src = img.src;

  if (src === null) return fail('<img> tag has no src attribute' + lazyHint(img));
  if (src.trim() === '') return fail('src attribute is empty' + lazyHint(img));
  if (/^data:/i.test(src.trim())) return fail(`src is an inline data: URI, not a ${domain} URL` + lazyHint(img));

  let url;
  try { url = new URL(src.trim(), pageUrl); }
  catch { return fail(`src is not a valid URL: "${src}"`); }

  const isRelative = !/^([a-z][a-z0-9+.-]*:)?\/\//i.test(src.trim());
  if (isRelative) {
    return fail(`src is a relative path (resolves to ${url.host}), not a ${domain} URL`);
  }
  if (!isDomainMatch(url.hostname, domain)) {
    return fail(`src points to "${url.hostname}", not ${domain}`);
  }
  return { status: 'PASS', reason: `src is hosted on ${url.hostname}` };
}

function lazyHint(img) {
  return img.dataSrc ? ` (data-src="${img.dataSrc}")` : '';
}

function fail(reason) { return { status: 'FAIL', reason }; }

module.exports = { evaluateImage };
