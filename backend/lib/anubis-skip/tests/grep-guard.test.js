import test from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
async function walk(dir) { const out=[]; for (const e of await readdir(dir,{withFileTypes:true})) { const p=path.join(dir,e.name); if(e.isDirectory()) out.push(...await walk(p)); else if(p.endsWith(".js")) out.push(p); } return out; }
test("module guard: no timers, while loops, or egress recursion", async () => {
  for (const file of await walk(new URL("..", import.meta.url).pathname)) {
    const source=await readFile(file,"utf8");
    assert.doesNotMatch(source,/setInterval|\\bwhile\\s*\\(/);
    if (!file.includes("/policies/")) assert.doesNotMatch(source,/\\begress\\s*\\(/);
  }
});
