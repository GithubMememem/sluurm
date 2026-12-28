import { pool as defaultPool } from "./pool.js";
import { baseIdx, windowOf } from "./pick.js";
import { rewriteHeaders } from "./rewrite.js";
import { classify, retryAfterMs } from "./challenge.js";

export const defaultPolicy = {
  async onClassify({ cls }) {
    return cls === "ratelimit" ? { send: true, meta: { retried: "ratelimit" } } : { send: false, meta: { reason: cls } };
  }
};
export async function loadPolicy(value = process.env.ANUBIS_POLICY || "default") {
  if (value === "default") return defaultPolicy;
  const url = new URL(value, import.meta.url);
  const mod = await import(url.href);
  if (typeof mod.onClassify !== "function") throw new Error("Policy must export named onClassify().");
  return mod;
}
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
export async function egress(req, {
  policy = defaultPolicy, store, fetchImpl = fetch, profiles = defaultPool,
  enabled = process.env.ANUBIS_SKIP !== "off", now = Date.now, wait = sleep
} = {}) {
  if (!enabled) return { response: await fetchImpl(req.input ?? req.url ?? req, req.init), meta: { anubis: { skipped: false, reason: "disabled" } } };
  const target = new URL(req.input ?? req.url ?? req);
  const host = target.hostname.toLowerCase(), window = windowOf(now());
  const forcedHosts = String(process.env.ANUBIS_FORCE_HOSTS || "").split(",").map(x => x.trim().toLowerCase()).filter(Boolean);
  if (forcedHosts.length && !forcedHosts.includes(host)) {
    return { response: await fetchImpl(req.input ?? req.url ?? req, req.init), meta: { anubis: { skipped: false, reason: "host-not-configured" } } };
  }
  const record = await store?.get(host, window);
  const idx = Number.isInteger(record?.uaIdx) && record.state !== "blocked" ? record.uaIdx : baseIdx(host, window, profiles);
  const ua = profiles[idx] || profiles[0];
  const init = { ...(req.init || {}), headers: rewriteHeaders(req.init?.headers || req.headers, ua) };
  let response = await fetchImpl(req.input ?? req.url ?? req, init);
  let cls = await classify(response);
  let meta = {};
  if (cls === "ratelimit") {
    const action = await policy.onClassify({ host, window, idx, ua, pool: profiles, cls, resp: response, store });
    if (action.send) {
      await wait(Math.min(retryAfterMs(response) ?? 1000, 5000));
      response = await fetchImpl(req.input ?? req.url ?? req, init);
      cls = await classify(response);
    }
    return { response, meta: { anubis: { skipped: cls === "none", reason: cls, ...action.meta } } };
  }
  const action = await policy.onClassify({ host, window, idx, ua, pool: profiles, cls, resp: response, store });
  meta = action.meta || {};
  if (action.send) {
    const nextIdx = Number.isInteger(action.nextIdx) ? action.nextIdx : idx;
    const nextUa = profiles[nextIdx] || ua;
    response = await fetchImpl(req.input ?? req.url ?? req, {
      ...init, headers: rewriteHeaders(req.init?.headers || req.headers, nextUa)
    });
    cls = await classify(response);
  }
  return { response, meta: { anubis: { skipped: cls === "none", reason: cls, ...meta } } };
}
