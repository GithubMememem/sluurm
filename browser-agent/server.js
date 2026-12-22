import express from "express";
import { chromium } from "playwright";
import dns from "node:dns/promises";
import net from "node:net";

const app = express();
app.use(express.json({ limit: "1mb" }));
const PORT = Number(process.env.PORT || 3000);
const TOKEN = process.env.BROWSER_AGENT_TOKEN;
if (!TOKEN) throw new Error("BROWSER_AGENT_TOKEN must be configured");

let browser;
let context;
let page;
const consoleLog = [];
const failedRequests = [];

function privateIPv4(ip) {
  const p = ip.split(".").map(Number);
  return p.length !== 4 && net.isIP(ip) !== 4 ||
    p[0] === 10 || p[0] === 127 || p[0] === 0 ||
    (p[0] === 169 && p[1] === 254) ||
    (p[0] === 172 && p[1] >= 16 && p[1] <= 31) ||
    (p[0] === 192 && p[1] === 168) ||
    (p[0] === 100 && p[1] >= 64 && p[1] <= 127) ||
    p[0] >= 224;
}
function privateIPv6(ip) {
  const s = ip.toLowerCase();
  return s === "::1" || s === "::" || s.startsWith("fc") ||
    s.startsWith("fd") || s.startsWith("fe8") || s.startsWith("fe9") ||
    s.startsWith("fea") || s.startsWith("feb") || s.startsWith("::ffff:127.") ||
    s.startsWith("::ffff:10.") || s.startsWith("::ffff:192.168.");
}
async function assertPublicUrl(raw) {
  const u = new URL(raw);
  if (!["http:", "https:"].includes(u.protocol)) throw new Error("Only HTTP and HTTPS URLs are allowed");
  if (u.username || u.password) throw new Error("URLs containing credentials are not allowed");
  const host = u.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host === "metadata.google.internal") {
    throw new Error("Local and metadata hosts are blocked");
  }
  if (net.isIP(host)) {
    if (net.isIP(host) === 4 ? privateIPv4(host) : privateIPv6(host)) throw new Error("Private IP addresses are blocked");
    return;
  }
  const records = await dns.lookup(host, { all: true, verbatim: true });
  if (!records.length || records.some(r => net.isIP(r.address) === 4 ? privateIPv4(r.address) : privateIPv6(r.address))) {
    throw new Error("Host resolves to a private or restricted address");
  }
}
app.get("/health", (_req, res) => res.json({ ok: true, browser: Boolean(browser), page: Boolean(page) }));
app.use("/api", (req, res, next) => {
  if (req.get("authorization") !== `Bearer ${TOKEN}`) return res.status(401).json({ error: "Unauthorized" });
  next();
});
async function ensurePage() {
  if (!browser) {
    browser = await chromium.launch({ headless: true, args: ["--no-sandbox", "--disable-dev-shm-usage"] });
    context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
    page = await context.newPage();
    page.on("console", m => { consoleLog.push({ type: m.type(), text: m.text().slice(0, 1200) }); if (consoleLog.length > 200) consoleLog.shift(); });
    page.on("pageerror", e => { consoleLog.push({ type: "pageerror", text: String(e).slice(0, 1200) }); if (consoleLog.length > 200) consoleLog.shift(); });
    page.on("requestfailed", r => { failedRequests.push({ url: r.url(), error: r.failure()?.errorText || "failed" }); if (failedRequests.length > 200) failedRequests.shift(); });
    await page.route("**/*", async route => {
      try { await assertPublicUrl(route.request().url()); await route.continue(); }
      catch { await route.abort("blockedbyclient"); }
    });
  }
  return page;
}
app.post("/api/navigate", async (req, res) => {
  try {
    const p = await ensurePage();
    await assertPublicUrl(req.body?.url);
    const response = await p.goto(req.body.url, { waitUntil: "domcontentloaded", timeout: 45000 });
    res.json({ url: p.url(), title: await p.title(), status: response?.status() ?? null });
  } catch (e) { res.status(400).json({ error: e.message }); }
});
app.get("/api/snapshot", async (_req, res) => {
  try {
    const p = await ensurePage();
    const data = await p.evaluate(() => ({
      url: location.href, title: document.title,
      text: (document.body?.innerText || "").slice(0, 18000),
      links: [...document.querySelectorAll("a[href]")].slice(0, 100).map(a => ({ text: (a.innerText || a.getAttribute("aria-label") || "").trim().slice(0, 180), href: a.href })),
      buttons: [...document.querySelectorAll("button,[role=button]")].slice(0, 100).map(b => ({ text: (b.innerText || b.getAttribute("aria-label") || "").trim().slice(0, 180), disabled: Boolean(b.disabled) }))
    }));
    res.json(data);
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.post("/api/click", async (req, res) => {
  try {
    const p = await ensurePage();
    const { selector, text } = req.body || {};
    if (selector) await p.locator(selector).first().click({ timeout: 10000 });
    else if (text) await p.getByText(text, { exact: true }).first().click({ timeout: 10000 });
    else throw new Error("Provide selector or exact text");
    res.json({ ok: true, url: p.url() });
  } catch (e) { res.status(400).json({ error: e.message }); }
});
app.post("/api/fill", async (req, res) => {
  try {
    const p = await ensurePage();
    const { selector, value } = req.body || {};
    if (typeof selector !== "string" || typeof value !== "string") throw new Error("Provide selector and string value");
    await p.locator(selector).first().fill(value, { timeout: 10000 });
    res.json({ ok: true });
  } catch (e) { res.status(400).json({ error: e.message }); }
});
app.get("/api/screenshot", async (_req, res) => {
  try {
    const p = await ensurePage();
    const shot = await p.screenshot({ fullPage: true, type: "png" });
    res.type("png").send(shot);
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.get("/api/diagnostics", async (_req, res) => {
  try {
    const p = await ensurePage();
    const styles = await p.evaluate(() => [...document.querySelectorAll("body,*")].slice(0, 250).map(el => {
      const s = getComputedStyle(el), r = el.getBoundingClientRect();
      return { tag: el.tagName.toLowerCase(), id: el.id || null, className: typeof el.className === "string" ? el.className.slice(0,160) : null,
        text: (el.innerText || "").trim().slice(0,100), display: s.display, position: s.position, width: Math.round(r.width), height: Math.round(r.height),
        color: s.color, background: s.backgroundColor, font: s.fontFamily };
    }));
    res.json({ url: p.url(), console: consoleLog.slice(-100), failedRequests: failedRequests.slice(-100), elements: styles });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.post("/api/close", async (_req, res) => {
  if (browser) await browser.close();
  browser = context = page = null;
  consoleLog.length = 0; failedRequests.length = 0;
  res.json({ ok: true });
});
app.listen(PORT, "0.0.0.0", () => console.log(`Browser agent listening on ${PORT}`));
