import { Router } from "express";
import { windowOf } from "./pick.js";
export function createAnubisSkipRouter({ store, profiles, adminToken }) {
  const router = Router();
  const hosts = new Set((process.env.ANUBIS_FORCE_HOSTS || "").split(",").map(x => x.trim().toLowerCase()).filter(Boolean));
  const authorize = (req,res,next) => {
    if (!adminToken || req.get("authorization") !== `Bearer ${adminToken}`) return res.sendStatus(404);
    next();
  };
  router.use(authorize);
  router.get("/status", async (_req,res) => {
    const w = windowOf();
    const rows = await store.records();
    res.json({ hosts: rows.map(row => ({ host: row.key.split(":").slice(-2,-1)[0], uaIdx: row.uaIdx, state: row.state, bannedCount: row.banned?.length || 0, nextRollMs: ((w+1)*Number(process.env.ANUBIS_ROTATION_MIN || 240)*60000)-Date.now() })), rotationMin: Number(process.env.ANUBIS_ROTATION_MIN || 240) });
  });
  router.post("/rotate", async (req,res) => { const host=String(req.body?.host||"").toLowerCase(); if(!host) return res.status(400).json({error:"host required"}); await store.drop(host,windowOf()); return res.sendStatus(204); });
  router.post("/hosts", (req,res) => { for(const h of req.body?.add||[]) hosts.add(String(h).toLowerCase()); for(const h of req.body?.remove||[]) hosts.delete(String(h).toLowerCase()); res.json({hosts:[...hosts]}); });
  router.post("/unblock", async (req,res) => { const host=String(req.body?.host||"").toLowerCase(); if(!host) return res.status(400).json({error:"host required"}); await store.drop(host,windowOf()); return res.sendStatus(204); });
  return router;
}
