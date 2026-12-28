# Sluurm egress compatibility layer

This module centralizes outbound HTTP requests, normalizes configured application headers, classifies Anubis challenge responses, and provides bounded policy hooks. It does not solve challenges or rotate identities to avoid upstream protections.

## Environment

| Variable | Purpose |
|---|---|
| `ANUBIS_SKIP=on|off` | Enable or disable the compatibility layer. |
| `ANUBIS_ROTATION_MIN=240` | Host/window bucket duration for deterministic profile selection. |
| `ANUBIS_POOL` | Comma-separated application profiles; defaults to SluurmProxy/1.0. |
| `ANUBIS_STORE=memory|sqlite` | Store backend; the backend injects its existing SQLite connection. |
| `ANUBIS_FORCE_HOSTS` | Optional comma-separated host scope for administrative configuration. |
| `ANUBIS_POLICY=default|./policies/bump.js` | Named policy module; custom modules export named `onClassify`. |

## API

| Function | Signature | Behavior |
|---|---|---|
| `get` | `get(host, window) -> Promise<Record|null>` | Returns full `{uaIdx,state,banned,ts}` record or null. |
| `update` | `update(host, window, fn) -> Promise<Record>` | Atomic SQLite read-modify-write when supplied the backend DB. |
| `drop` | `drop(host, window)` | Deletes the host/window record. |
| `records` | `records(prefix)` | Lists matching records. |

## Extending

- `onClassify` runs after classification, once per egress call.
- Return `{send:true,nextIdx:N}` to spend the second request on `pool[N]`.
- `{send:false}` returns the current response with your metadata attached.
- Egress, not the policy, enforces the two-request ceiling.

## Troubleshooting

| Symptom | Check |
|---|---|
| Challenge response | The upstream requires authorization; this layer reports the classification. |
| Repeated rate limits | Reduce request frequency and honor upstream limits. |
| Missing host state across workers | Use the shared SQLite database rather than the in-memory store. |
| Broken embedded page | Check upstream cookies, redirects, and content-security restrictions. |

## Observed upstream behaviour

> example fixture, not measured

Files under `tests/fixtures/observed/` are illustrative only and are not evidence of a general Anubis behavior.
