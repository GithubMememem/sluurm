import test from "node:test"; import assert from "node:assert/strict";
import { fnv1a, baseIdx, windowOf } from "../pick.js";
test("FNV-1a and host/window selection are deterministic",()=>{const p=["a","b","c","d"];assert.equal(fnv1a("x"),fnv1a("x"));assert.equal(baseIdx("a",1,p),baseIdx("a",1,p));assert.notEqual(windowOf(240*60000),windowOf(241*60000));});
