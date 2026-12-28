import test from "node:test"; import assert from "node:assert/strict"; import { createStore } from "../store.js";
test("store update supports neutral atomic increments",async()=>{const store=createStore();await Promise.all(Array.from({length:50},()=>store.update("example.test",1,r=>({...r,votes:(r.votes||0)+1}))));assert.equal((await store.get("example.test",1)).votes,50);});
