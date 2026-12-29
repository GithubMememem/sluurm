function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, character => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[character]);
}

export function anubisNoticePage({ challenge = 'denied', target }) {
  const safeTarget = escapeHtml(target);
  const labels = {
    pow: 'The site requires a browser verification step.',
    metarefresh: 'The site requires a verification redirect.',
    ratelimit: 'The site is temporarily rate-limiting requests.',
    denied: 'The site declined this proxy request.'
  };
  const message = labels[challenge] || labels.denied;
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Verification required · Sluurm</title>
<style>
:root{color-scheme:dark}*{box-sizing:border-box}
body{margin:0;min-height:100vh;display:grid;place-items:center;padding:24px;
font:15px/1.6 system-ui,-apple-system,sans-serif;background:#101012;color:#f4f4f5}
main{width:min(100%,560px);padding:30px;border:1px solid #ffffff20;border-radius:16px;background:#18181b}
h1{font-size:22px;line-height:1.2;margin:0 0 12px}p{color:#c4c4cc}
a{color:#c4d8ff;overflow-wrap:anywhere}small{display:block;color:#a1a1aa;margin-top:20px}
</style></head><body><main>
<h1>Website verification required</h1>
<p>${escapeHtml(message)}</p>
<p>Sluurm does not bypass this check or imitate a different browser. Open the website directly and complete any verification it requests.</p>
<p><a href="${safeTarget}" target="_blank" rel="noopener noreferrer">Open the original website in a new tab</a></p>
<small>Verification completed in the original website may not carry over to this proxy session.</small>
</main></body></html>`;
}
