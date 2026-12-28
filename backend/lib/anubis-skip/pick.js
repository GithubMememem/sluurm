import { pool as defaultPool } from "./pool.js";
export const ROTATION_MIN = Math.max(1, Number(process.env.ANUBIS_ROTATION_MIN || 240));
export const windowOf = (t = Date.now()) => Math.floor(t / (ROTATION_MIN * 60_000));
export function fnv1a(s) {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h >>> 0;
}
export const baseIdx = (host, w, profiles = defaultPool) => fnv1a(`${host}:${w}`) % profiles.length;
