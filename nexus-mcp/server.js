import express from "express";
import crypto from "node:crypto";
import dns from "node:dns/promises";
import net from "node:net";
import { chromium } from "playwright";
import * as cheerio from "cheerio";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";

const app = express();
app.disable("x-powered-by");
app.use(express.json({ limit: "2mb" }));

const PORT = Number(process.env.PORT || 3000);
const TOKEN = process.env.MCP_AUTH_TOKEN || "";
if (TOKEN.length < 32) {
  console.error("MCP_AUTH_TOKEN must be set to a random value of at least 32 characters.");
  process.exit(1);
}

let browser;
let context;
let activePage;
const pageLogs = new WeakMap();
const pageRequests = new WeakMap();

function isPublicIp(address) {
  if (net.isIPv4(address)) {
    const p = address.split(".").map(Number), [a,b] = p;
    if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
    if (a === 100 && b >= 64 && b <= 127) return false;
    if (a === 169 && b === 254) return false;
    if (a === 172 && b >= 16 && b <= 31) return false;
    if (a === 192 && (b === 0 || b === 168)) return false;
    if (a === 198 && (b === 18 || b === 19 || b === 51)) return false;
    if (a === 203 && b === 0) return false;
    return true;
  }
  if (net.isIPv6(address)) {
    const s = address.toLowerCase();
    return (/^(2|3)/.test(s) && !s.startsWith("2001:db8:") && !s.startsWith("2001:10:") && !s.startsWith("2002:"));
  }
  return false;
}
async function validateUrl(raw) {
  const u = new URL(raw);
  if (!["http:", "https:"].includes(u.protocol)) throw new Error("Only public HTTP and HTTPS pages are supported.");
  if (u.username || u.password) throw new Error("URLs containing credentials are not allowed.");
  const host = u.hostname.toLowerCase();
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) {
    throw new Error("Local and internal network destinations are blocked.");
  }
  const records = net.isIP(host) ? [{ address: host }] : await dns.lookup(host, { all: true, verbatim: true });
  if (!records.length || records.some(r => !isPublicIp(r.address))) throw new Error("Destination is not a public internet address.");
  return u.href;
}
async function getBrowser() {
  if (!browser) {
    browser = await chromium.launch({ headless: true, args: ["--no-sandbox", "--disable-dev-shm-usage"] });
    context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, acceptDownloads: false });
    context.on("page", attachPage);
    activePage = await context.newPage();
    attachPage(activePage);
  }
  if (!activePage || activePage.isClosed()) activePage = context.pages()[0] || await context.newPage();
  return activePage;
}
function attachPage(page) {
  pageLogs.set(page, []);
  pageRequests.set(page, []);
  page.on("console", msg => {
    const logs = pageLogs.get(page) || [];
    logs.push({ type: msg.type(), text: msg.text().slice(0, 1000), at: new Date().toISOString() });
    if (logs.length > 200) logs.shift();
  });
  page.on("pageerror", err => {
    const logs = pageLogs.get(page) || [];
    logs.push({ type: "pageerror", text: String(err).slice(0, 1000), at: new Date().toISOString() });
    if (logs.length > 200) logs.shift();
  });
  page.on("request", req => {
    const rows = pageRequests.get(page) || [];
    rows.push({ method: req.method(), url: req.url().slice(0, 1500), resourceType: req.resourceType() });
    if (rows.length > 300) rows.shift();
  });
  page.on("close", () => { if (activePage === page) activePage = context?.pages()[0] || null; });
}
async function guardPage(page) {
  await page.route("**/*", async route => {
    const url = route.request().url();
    if (url.startsWith("data:") || url.startsWith("blob:") || url.startsWith("about:")) return route.continue();
    try { await validateUrl(url); return route.continue(); }
    catch { return route.abort("blockedbyclient"); }
  });
}
function textResult(value) { return { content: [{ type: "text", text: typeof value === "string" ? value : JSON.stringify(value, null, 2) }] }; }
function define(server, name, description, schema, handler) {
  server.tool(name, description, schema, async args => {
    try { return await handler(args); }
    catch (e) { return { isError: true, content: [{ type: "text", text: String(e?.message || e) }] }; }
  });
}

function createMcpServer() {
  const server = new McpServer({ name: "Nexus MCP", version: "1.0.0" });

  define(server, "web_search", "Search the public web and return ranked result titles, URLs and snippets.", {
    query: z.string().min(2).max(300),
    limit: z.number().int().min(1).max(10).default(6)
  }, async ({ query, limit }) => {
    const url = "https://html.duckduckgo.com/html/?q=" + encodeURIComponent(query);
    const response = await fetch(url, { headers: { "user-agent": "Mozilla/5.0 NexusMCP/1.0" }, signal: AbortSignal.timeout(15000) });
    if (!response.ok) throw new Error("Search provider returned HTTP " + response.status);
    const html = await response.text();
    const $ = cheerio.load(html);
    const results = [];
    $(".result").each((_, el) => {
      if (results.length >= limit) return;
      const a = $(el).find(".result__a").first();
      const href = a.attr("href");
      if (!href) return;
      let resolved;
      try { resolved = new URL(href, "https://duckduckgo.com").href; } catch { return; }
      const title = a.text().trim();
      const snippet = $(el).find(".result__snippet").text().trim();
      if (title) results.push({ title, url: resolved, snippet });
    });
    return textResult({ query, results });
  });

  define(server, "browser_navigate", "Open a public web page in the persistent browser session.", {
    url: z.string().url(),
    waitUntil: z.enum(["domcontentloaded", "load", "networkidle"]).default("domcontentloaded")
  }, async ({ url, waitUntil }) => {
    const safe = await validateUrl(url);
    const page = await getBrowser();
    activePage = page;
    await guardPage(page);
    await page.goto(safe, { waitUntil, timeout: 45000 });
    return textResult({ title: await page.title(), url: page.url() });
  });

  define(server, "open_page", "Open a URL and return its visible page text and metadata.", {
    url: z.string().url(),
    maxChars: z.number().int().min(500).max(30000).default(12000)
  }, async ({ url, maxChars }) => {
    const safe = await validateUrl(url);
    const page = await getBrowser();
    activePage = page;
    await guardPage(page);
    await page.goto(safe, { waitUntil: "domcontentloaded", timeout: 45000 });
    const data = await page.evaluate(() => ({
      title: document.title,
      url: location.href,
      description: document.querySelector('meta[name="description"]')?.content || "",
      text: document.body?.innerText || ""
    }));
    data.text = data.text.slice(0, maxChars);
    return textResult(data);
  });

  define(server, "extract_content", "Extract readable text, headings and links from the current page or a supplied public URL.", {
    url: z.string().url().optional(),
    maxChars: z.number().int().min(500).max(30000).default(15000)
  }, async ({ url, maxChars }) => {
    let html;
    let pageUrl;
    if (url) {
      pageUrl = await validateUrl(url);
      const response = await fetch(pageUrl, { redirect: "follow", signal: AbortSignal.timeout(20000), headers: { "user-agent": "Mozilla/5.0 NexusMCP/1.0" } });
      if (!response.ok) throw new Error("Page returned HTTP " + response.status);
      html = await response.text();
    } else {
      const page = await getBrowser();
      pageUrl = page.url();
      html = await page.content();
    }
    const $ = cheerio.load(html);
    $("script,style,noscript,svg,iframe,nav,footer,header").remove();
    const headings = $("h1,h2,h3").map((_, el) => $(el).text().trim()).get().filter(Boolean).slice(0, 100);
    const links = $("a[href]").map((_, el) => ({ text: $(el).text().trim().slice(0, 160), url: new URL($(el).attr("href"), pageUrl).href })).get().filter(x => x.text).slice(0, 100);
    const text = $("body").text().replace(/\s+/g, " ").trim().slice(0, maxChars);
    return textResult({ url: pageUrl, title: $("title").text(), headings, links, text });
  });

  define(server, "browser_click", "Click an element by a CSS selector in the active browser tab.", {
    selector: z.string().min(1).max(500),
    timeout: z.number().int().min(500).max(15000).default(5000)
  }, async ({ selector, timeout }) => {
    const page = await getBrowser();
    await page.locator(selector).first().click({ timeout });
    return textResult({ clicked: selector, url: page.url(), title: await page.title() });
  });

  define(server, "browser_type", "Fill a form field selected by CSS selector in the active browser tab.", {
    selector: z.string().min(1).max(500),
    text: z.string().max(5000),
    submit: z.boolean().default(false)
  }, async ({ selector, text, submit }) => {
    const page = await getBrowser();
    const field = page.locator(selector).first();
    await field.fill(text);
    if (submit) await field.press("Enter");
    return textResult({ filled: selector, submitted: submit });
  });

  define(server, "browser_wait", "Wait for a selector or a fixed short delay in the active browser tab.", {
    selector: z.string().max(500).optional(),
    milliseconds: z.number().int().min(0).max(10000).default(500)
  }, async ({ selector, milliseconds }) => {
    const page = await getBrowser();
    if (selector) await page.locator(selector).first().waitFor({ state: "visible", timeout: 15000 });
    else await page.waitForTimeout(milliseconds);
    return textResult({ url: page.url(), title: await page.title(), waitedFor: selector || milliseconds });
  });

  define(server, "browser_tabs", "List open tabs and identify the active tab.", {}, async () => {
    const page = await getBrowser();
    return textResult(await Promise.all(context.pages().map(async (p, index) => ({ index, active: p === page, url: p.url(), title: p.isClosed() ? "" : await p.title() }))));
  });

  define(server, "browser_new_tab", "Open a new tab in the persistent browser session, optionally navigating to a public URL.", {
    url: z.string().url().optional()
  }, async ({ url }) => {
    const page = await getBrowser();
    const next = await context.newPage();
    attachPage(next);
    await guardPage(next);
    activePage = next;
    if (url) await next.goto(await validateUrl(url), { waitUntil: "domcontentloaded", timeout: 45000 });
    return textResult({ url: next.url(), tabs: context.pages().length });
  });

  define(server, "browser_screenshot", "Capture a screenshot of the active browser tab. Returns an image.", {
    fullPage: z.boolean().default(false)
  }, async ({ fullPage }) => {
    const page = await getBrowser();
    const buffer = await page.screenshot({ type: "png", fullPage, animations: "disabled", timeout: 20000 });
    return { content: [{ type: "image", data: buffer.toString("base64"), mimeType: "image/png" }] };
  });

  define(server, "devtools_inspect", "Inspect the active tab with browser DevTools data: DOM outline, console errors, network requests, performance metrics, viewport and document state. Does not expose cookies or secret storage values.", {
    includeDom: z.boolean().default(true),
    includeNetwork: z.boolean().default(true),
    includeConsole: z.boolean().default(true)
  }, async ({ includeDom, includeNetwork, includeConsole }) => {
    const page = await getBrowser();
    const result = {
      url: page.url(),
      title: await page.title(),
      viewport: page.viewportSize(),
      document: await page.evaluate(() => ({ readyState: document.readyState, width: document.documentElement.scrollWidth, height: document.documentElement.scrollHeight, bodyTextLength: document.body?.innerText?.length || 0 })),
      performance: await page.evaluate(() => {
        const nav = performance.getEntriesByType("navigation")[0];
        return nav ? { domContentLoaded: Math.round(nav.domContentLoadedEventEnd), load: Math.round(nav.loadEventEnd), transferSize: nav.transferSize } : {};
      })
    };
    if (includeDom) result.dom = await page.locator("body").evaluate(el => {
      const walk = (node, depth = 0) => {
        if (depth > 4 || !node) return null;
        return [...node.children].slice(0, 35).map(child => ({
          tag: child.tagName.toLowerCase(),
          id: child.id || undefined,
          classes: typeof child.className === "string" ? child.className.split(/\s+/).filter(Boolean).slice(0, 5) : [],
          text: (child.children.length ? "" : (child.innerText || child.textContent || "")).trim().slice(0, 120),
          children: walk(child, depth + 1)
        }));
      };
      return walk(el);
    });
    if (includeConsole) result.console = (pageLogs.get(page) || []).slice(-80);
    if (includeNetwork) result.network = (pageRequests.get(page) || []).slice(-150);
    return textResult(result);
  });

  define(server, "devtools_console", "Read recent console messages and page exceptions from the active tab.", {}, async () => {
    const page = await getBrowser();
    return textResult(pageLogs.get(page) || []);
  });

  define(server, "devtools_network", "Read recent network requests observed in the active tab, including method and resource type.", {}, async () => {
    const page = await getBrowser();
    return textResult(pageRequests.get(page) || []);
  });

  define(server, "browser_close", "Close the browser session and its tabs.", {}, async () => {
    if (browser) await browser.close();
    browser = context = activePage = undefined;
    return textResult({ closed: true });
  });

  return server;
}

function authorized(req) {
  const value = req.headers.authorization || "";
  const supplied = value.startsWith("Bearer ") ? value.slice(7) : "";
  const a = Buffer.from(supplied);
  const b = Buffer.from(TOKEN);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
app.get("/health", (_req, res) => res.json({ ok: true, service: "nexus-mcp", version: "1.0.0" }));
app.all("/mcp", async (req, res) => {
  if (!authorized(req)) return res.status(401).json({ error: "Unauthorized" });
  const server = createMcpServer();
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  res.on("close", () => { transport.close().catch(() => {}); server.close().catch(() => {}); });
  try {
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  } catch (error) {
    console.error("MCP request failed:", error);
    if (!res.headersSent) res.status(500).json({ error: "MCP request failed" });
  }
});
app.listen(PORT, "0.0.0.0", () => console.log("Nexus MCP listening on " + PORT));
