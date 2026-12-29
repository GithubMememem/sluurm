import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const server = await readFile(new URL("../server.js", import.meta.url), "utf8");

test("authenticated /api/profile/me GET route precedes the username route", () => {
  const ownProfile = server.indexOf("app.get('/api/profile/me'");
  const publicProfile = server.indexOf("app.get('/api/profile/:username'");
  assert.notEqual(ownProfile, -1, "authenticated profile route must exist");
  assert.notEqual(publicProfile, -1, "public username profile route must exist");
  assert.ok(ownProfile < publicProfile,
    "Express matches routes in declaration order; /me must be registered before /:username");
});

