import test from "node:test";
import assert from "node:assert/strict";
import { anubisNoticePage } from "../lib/proxy/anubis-notice.js";

test("notice escapes the target URL and explains human verification", () => {
  const html = anubisNoticePage({ challenge: "pow", target: 'https://example.test/?x="<script>' });
  assert.match(html, /Website verification required/);
  assert.match(html, /does not bypass this check/);
  assert.doesNotMatch(html, /href="https:\/\/example\.test\/[^"]*<script>/);
  assert.match(html, /rel="noopener noreferrer"/);
});

test("unknown challenge types use a safe generic message", () => {
  assert.match(anubisNoticePage({ challenge: "unknown", target: "https://example.test/" }), /declined this proxy request/);
});
