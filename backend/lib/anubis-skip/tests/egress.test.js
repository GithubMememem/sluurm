import test from "node:test";
import assert from "node:assert/strict";
import { egress } from "../egress.js";

test("egress sends one ordinary request without changing request headers", async () => {
  let calls = 0;
  const init = { headers: { "user-agent": "Sluurm user agent" } };
  const result = await egress({ url: "https://example.test/", init }, {
    fetchImpl: async (_url, receivedInit) => {
      calls++;
      assert.equal(receivedInit.headers["user-agent"], "Sluurm user agent");
      return new Response("ok");
    }
  });
  assert.equal(calls, 1);
  assert.equal(await result.response.text(), "ok");
  assert.equal(result.meta.anubis.challenge, "none");
  assert.equal(result.meta.anubis.requiresHumanVerification, false);
});

test("egress detects an Anubis challenge without retrying or changing identity", async () => {
  let calls = 0;
  const result = await egress({ url: "https://example.test/" }, {
    fetchImpl: async () => {
      calls++;
      return new Response('<script id="anubis_challenge">{"rules":{"difficulty":2}}</script>', {
        status: 403, headers: { "content-type": "text/html" }
      });
    }
  });
  assert.equal(calls, 1);
  assert.equal(result.meta.anubis.challenge, "pow");
  assert.equal(result.meta.anubis.requiresHumanVerification, true);
  assert.equal(result.response.status, 403);
});

test("egress reports rate limits without retrying", async () => {
  let calls = 0;
  const result = await egress({ url: "https://example.test/" }, {
    fetchImpl: async () => {
      calls++;
      return new Response("slow down", { status: 429, headers: { "retry-after": "30" } });
    }
  });
  assert.equal(calls, 1);
  assert.equal(result.meta.anubis.challenge, "ratelimit");
});
