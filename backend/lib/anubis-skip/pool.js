export const fallbackUa = "SluurmProxy/1.0";
export function loadPool(value = process.env.ANUBIS_POOL) {
  const entries = (value ? String(value).split(",") : [fallbackUa])
    .map(item => item.trim()).filter(Boolean);
  if (!entries.length) throw new Error("ANUBIS_POOL must contain at least one profile.");
  return [...new Set(entries)];
}
export const pool = loadPool();
