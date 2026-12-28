import test from "node:test";
import assert from "node:assert/strict";
import { egress } from "../egress.js";
import { createStore } from "../store.js";

test("inline policy contract spends exactly one additional request", async () => {
  const pool = ["profile-a", "profile-b"]; let calls = 0; const seen = [];
  const policy = { async onClassify({ idx }) { return { send: true, nextIdx: (idx + 1) % pool.length, meta: { bumped: true } }; } };
  const result = await egress({ url: "https://example.test/" }, {
    store: createStore(), profiles: pool, policy,
    fetchImpl: async (_url, init) => {
      calls++; seen.push(new Headers(init.headers).get("user-agent"));
      return new Response(calls === 1 ? "blocked" : "ok", { headers: { "content-type": "text/html" } });
    }
  });
  assert.equal(calls, 2); assert.equal(seen[1], pool[1]); assert.equal(result.meta.anubis.bumped, true);
});
