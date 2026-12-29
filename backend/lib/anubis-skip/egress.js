import { classify } from "./challenge.js";

// This module deliberately performs one ordinary upstream request. It does not
// rotate User-Agent values, retry challenges, or alter browser identity.
export const defaultPolicy = {
  async onClassify({ cls }) {
    return { send: false, meta: { reason: cls } };
  }
};

export async function loadPolicy() {
  return defaultPolicy;
}

export async function egress(req, {
  fetchImpl = fetch
} = {}) {
  const input = req.input ?? req.url ?? req;
  const response = await fetchImpl(input, req.init);
  const challenge = await classify(response);
  return {
    response,
    meta: {
      anubis: {
        challenge,
        requiresHumanVerification: challenge !== "none"
      }
    }
  };
}
