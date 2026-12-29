# Proxy verification behavior

Sluurm's HTTP proxy makes one ordinary upstream request. It does not rotate User-Agent
profiles, retry Anubis challenges, or spoof browser fingerprints.

When an upstream response is recognized as an Anubis challenge or rate limit, the
proxy returns a clear verification notice with a link to the original URL. Users
must complete verification on the original website. That verification is not
promised to transfer into the Railway proxy session.

The proxy continues to validate HTTPS destinations and public DNS addresses before
connecting. Redirects are followed by the browser as new proxy requests, so each
new destination passes through the same route and destination validation.

## Browser-session architecture still required

A true hybrid mode needs a separately provisioned, maintained Chromium runtime
(e.g. Playwright with browser binaries available in the Railway deployment), an
isolated context per user session, explicit session lifecycle limits, and a
front-end transport for rendering that browser session. This change does not
silently enable that runtime or claim that an iframe over HTTP Fetch is a full
browser session. It is intentionally left for a separately deployable stage.
