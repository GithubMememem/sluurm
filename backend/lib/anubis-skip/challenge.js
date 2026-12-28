const SCRIPT = /<script\b[^>]*id=["']anubis_challenge["'][^>]*>([\s\S]*?)<\/script>/i;
export async function classify(resp) {
  const type = resp.headers.get("content-type") || "";
  if (!/text\/html/i.test(type)) return "none";
  const body = await resp.clone().text().catch(() => "");
  if (body.length > 512 * 1024) return "none";
  const match = SCRIPT.exec(body);
  if (match) {
    let data = {};
    try { data = JSON.parse(match[1]); } catch {}
    if (/metarefresh/i.test(JSON.stringify(data.rules || {})) ||
        /metarefresh/i.test(JSON.stringify(data.subchallenges || []))) return "metarefresh";
    const difficulty = Number(data.rules?.difficulty || 0);
    return difficulty > 0 ? "pow" : "denied";
  }
  if (resp.status === 429 && resp.headers.has("retry-after")) return "ratelimit";
  if ([403,429,503].includes(resp.status) && /blocked|denied|user agent|bot/i.test(body)) return "denied";
  return "none";
}
export function refTarget(_resp) { return null; }
export function retryAfterMs(resp, now = Date.now()) {
  const value = resp.headers.get("retry-after");
  if (!value) return null;
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const date = Date.parse(value);
  return Number.isFinite(date) ? Math.max(0, date - now) : null;
}
