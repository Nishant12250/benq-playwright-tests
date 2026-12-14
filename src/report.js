// Builds a self-contained HTML report (plus a JSON copy) for one image-audit run.
const fs = require('fs');
const path = require('path');

const esc = s => String(s ?? '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function stamp(d) {
  const p = n => String(n).padStart(2, '0');
  return `${p(d.getDate())}${p(d.getMonth() + 1)}${d.getFullYear()}_${p(d.getHours())}${p(d.getMinutes())}`;
}

function summarize(run) {
  const all = run.pages.flatMap(p => p.images.map(i => ({ ...i, pageUrl: p.url })));
  const failed = all.filter(i => i.status === 'FAIL');

  // Group failures by src so a bad logo repeated on 40 pages shows up once.
  const bySrc = new Map();
  for (const i of failed) {
    const key = i.src ?? '(no src attribute)';
    if (!bySrc.has(key)) bySrc.set(key, { src: key, reason: i.reason, pages: new Set() });
    bySrc.get(key).pages.add(i.pageUrl);
  }
  const uniqueFailures = [...bySrc.values()]
    .map(f => ({ ...f, pages: [...f.pages] }))
    .sort((a, b) => b.pages.length - a.pages.length);

  return {
    pagesCrawled: run.pages.length,
    pageErrors: run.pages.filter(p => p.error).length,
    pagesWithFailures: run.pages.filter(p => p.images.some(i => i.status === 'FAIL')).length,
    totalImages: all.length,
    passed: all.length - failed.length,
    failed: failed.length,
    uniqueFailures,
  };
}

function imageRows(p) {
  if (!p.images.length) return '<tr><td colspan="6" class="muted">No &lt;img&gt; tags on this page.</td></tr>';
  return p.images.map(i => `
    <tr class="row ${i.status.toLowerCase()}">
      <td>${i.index}</td>
      <td><span class="badge ${i.status.toLowerCase()}">${i.status}</span></td>
      <td class="src">${i.src === null ? '<em class="muted">(none)</em>' : esc(i.src)}
        ${i.resolvedSrc && i.resolvedSrc !== i.src ? `<div class="muted small">Resolved: ${esc(i.resolvedSrc)}</div>` : ''}</td>
      <td>${esc(i.reason)}</td>
      <td>${i.alt === null ? '<em class="muted">(missing)</em>' : esc(i.alt)}</td>
      <td>${i.loaded ? 'Yes' : '<span class="warn">No</span>'}</td>
    </tr>`).join('');
}

function buildHtml(run, s) {
  const pageSections = run.pages.map((p, idx) => {
    const f = p.images.filter(i => i.status === 'FAIL').length;
    const state = p.error ? 'error' : f ? 'fail' : 'pass';
    return `
    <details class="page ${state}" data-state="${state}" ${f || p.error ? 'open' : ''}>
      <summary>
        <span class="badge ${state}">${state === 'error' ? 'ERROR' : f ? `${f} FAIL` : 'PASS'}</span>
        <strong>${idx + 1}. ${esc(p.title || '(no title)')}</strong>
        <span class="muted small">${p.images.length} images · HTTP ${p.httpStatus ?? '—'}</span>
        <div class="url"><a href="${esc(p.url)}" target="_blank">${esc(p.url)}</a></div>
      </summary>
      ${p.error ? `<p class="errmsg">${esc(p.error)}</p>` : ''}
      <table>
        <thead><tr><th>#</th><th>Status</th><th>src</th><th>Reason</th><th>alt</th><th>Loaded</th></tr></thead>
        <tbody>${imageRows(p)}</tbody>
      </table>
    </details>`;
  }).join('');

  const uniqueRows = s.uniqueFailures.length
    ? s.uniqueFailures.map((f, i) => `
      <tr><td>${i + 1}</td><td class="src">${esc(f.src)}</td><td>${esc(f.reason)}</td><td>${f.pages.length}</td>
      <td><details><summary>show pages</summary>${f.pages.map(u => `<div class="small"><a href="${esc(u)}" target="_blank">${esc(u)}</a></div>`).join('')}</details></td></tr>`).join('')
    : '<tr><td colspan="5" class="muted">No failing images 🎉</td></tr>';

  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8">
<title>Image src audit — ${esc(run.config.origin)}</title>
<style>
  body{font-family:Segoe UI,Arial,sans-serif;margin:0;background:#f4f6f9;color:#222}
  header{background:#1f2d3d;color:#fff;padding:20px 32px}
  header h1{margin:0 0 6px;font-size:22px}
  header .meta{font-size:13px;opacity:.85;line-height:1.6}
  main{padding:24px 32px}
  .cards{display:flex;gap:14px;flex-wrap:wrap;margin-bottom:24px}
  .card{background:#fff;border-radius:8px;padding:14px 18px;min-width:130px;box-shadow:0 1px 3px #0001}
  .card .n{font-size:26px;font-weight:700}.card .l{font-size:12px;color:#666;text-transform:uppercase}
  .card.pass .n{color:#1e8e3e}.card.fail .n{color:#d93025}.card.error .n{color:#e37400}
  h2{font-size:18px;margin:28px 0 10px}
  table{width:100%;border-collapse:collapse;background:#fff;font-size:13px}
  th,td{border:1px solid #e3e6ea;padding:6px 8px;text-align:left;vertical-align:top}
  th{background:#eef1f5}
  td.src{word-break:break-all;max-width:520px;font-family:Consolas,monospace;font-size:12px}
  .badge{display:inline-block;padding:2px 8px;border-radius:10px;font-size:11px;font-weight:700;color:#fff}
  .badge.pass{background:#1e8e3e}.badge.fail{background:#d93025}.badge.error{background:#e37400}
  tr.fail td{background:#fff5f5}
  details.page{background:#fff;border-radius:8px;margin-bottom:10px;box-shadow:0 1px 3px #0001;padding:10px 14px}
  details.page>summary{cursor:pointer;list-style:none}
  details.page.fail{border-left:4px solid #d93025}details.page.pass{border-left:4px solid #1e8e3e}details.page.error{border-left:4px solid #e37400}
  details.page table{margin-top:10px}
  .url{font-size:12px;margin-top:4px;word-break:break-all}
  .muted{color:#888}.small{font-size:12px}.warn{color:#e37400;font-weight:600}
  .errmsg{color:#e37400;font-weight:600}
  .filters button{border:1px solid #ccd;background:#fff;padding:6px 14px;border-radius:6px;cursor:pointer;margin-right:6px}
  .filters button.active{background:#1f2d3d;color:#fff}
  .note{background:#fff8e1;border:1px solid #f0d58a;padding:10px 14px;border-radius:6px;font-size:13px}
</style></head><body>
<header>
  <h1>Image src audit</h1>
  <div class="meta"><strong>Pass rule:</strong> &lt;img&gt; src is hosted on ${esc(run.config.requiredDomain)}${run.config.allowedPaths.map(p => ` <strong>or</strong> contains "${esc(p)}"`).join('')}. Anything else fails.</div>
  <div class="meta">
    Start URL: ${esc(run.config.startUrl)}<br>
    Crawl scope: ${esc(run.config.origin)}${esc(run.config.scope)}<br>
    Run: ${esc(run.startedAt.toLocaleString())} · Duration: ${Math.round((run.finishedAt - run.startedAt) / 1000)}s
  </div>
</header>
<main>
  <div class="cards">
    <div class="card"><div class="n">${s.pagesCrawled}</div><div class="l">Pages crawled</div></div>
    <div class="card"><div class="n">${s.totalImages}</div><div class="l">Images checked</div></div>
    <div class="card pass"><div class="n">${s.passed}</div><div class="l">Passed</div></div>
    <div class="card fail"><div class="n">${s.failed}</div><div class="l">Failed</div></div>
    <div class="card fail"><div class="n">${s.uniqueFailures.length}</div><div class="l">Unique bad src</div></div>
    <div class="card fail"><div class="n">${s.pagesWithFailures}</div><div class="l">Pages with failures</div></div>
    <div class="card error"><div class="n">${s.pageErrors}</div><div class="l">Page load errors</div></div>
  </div>
  ${run.truncated ? `<p class="note">Stopped at the page limit (${run.config.maxPages}); ${run.remaining} discovered pages were not visited. Raise MAX_PAGES or use --max-pages to crawl them.</p>` : ''}

  <h2>Failed images — grouped by src (bugs to log)</h2>
  <table><thead><tr><th>#</th><th>src</th><th>Reason</th><th>Pages</th><th>Found on</th></tr></thead>
  <tbody>${uniqueRows}</tbody></table>

  <h2>All pages</h2>
  <div class="filters">
    <button class="active" data-f="all">All</button>
    <button data-f="fail">Pages with failures</button>
    <button data-f="pass">Passing pages</button>
    <button data-f="error">Load errors</button>
    <button data-f="failrows">Show only failed images</button>
  </div><br>
  ${pageSections}
</main>
<script>
  document.querySelectorAll('.filters button').forEach(b => b.onclick = () => {
    document.querySelectorAll('.filters button').forEach(x => x.classList.remove('active'));
    b.classList.add('active');
    const f = b.dataset.f;
    document.querySelectorAll('details.page').forEach(d => {
      d.style.display = (f === 'all' || f === 'failrows' || d.dataset.state === f) ? '' : 'none';
      if (f === 'failrows') d.open = d.dataset.state !== 'pass';
    });
    document.querySelectorAll('tr.row').forEach(r => {
      r.style.display = (f === 'failrows' && !r.classList.contains('fail')) ? 'none' : '';
    });
  });
</script>
</body></html>`;
}

function writeReport(run) {
  const s = summarize(run);
  const base = `image-audit_${run.config.hostSlug}_${stamp(run.startedAt)}`;
  const htmlPath = path.join(run.config.reportsDir, base + '.html');
  const jsonPath = path.join(run.config.reportsDir, base + '.json');
  fs.writeFileSync(htmlPath, buildHtml(run, s), 'utf8');

  const { password, username, ...safeConfig } = run.config; // never write creds to disk
  fs.writeFileSync(jsonPath, JSON.stringify({ config: safeConfig, summary: s, pages: run.pages }, null, 2), 'utf8');
  return { htmlPath, jsonPath, summary: s };
}

module.exports = { writeReport };
