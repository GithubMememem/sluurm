const browserHints = ["sec-ch-ua","sec-ch-ua-mobile","sec-ch-ua-platform","sec-fetch-site","sec-fetch-mode","sec-fetch-dest"];
export function rewriteHeaders(input = {}, ua) {
  const headers = new Headers(input);
  if (ua) headers.set("user-agent", ua);
  return headers;
}
export function stripHopByHop(headers) {
  const out = new Headers(headers);
  const connection = (out.get("connection") || "").split(",").map(x => x.trim().toLowerCase());
  for (const name of ["connection","keep-alive","proxy-authenticate","proxy-authorization","te","trailer","transfer-encoding","upgrade",...connection]) out.delete(name);
  return out;
}
export { browserHints };
