# SA production TURN

SA can request a short-lived relay when establishing a new P2P session with Mini. This does not change Mini, signaling, the RTC core, or the core's default ICE policy. The optional relay is appended to the existing STUN configuration; it is not forced.

## Rollout switch

The `sa-production-turn` meta tag in `index.html` is the rollout switch. URL parameters, fragments and local storage cannot enable it. It is public client configuration, not authorization; the issuer must enforce authorization independently.

- `off` (also missing or unrecognized): do not wrap the RTC core, obtain a Firebase token, or contact the issuer.
- `pilot`: only the custom-domain app and a current non-anonymous Firebase user whose UID exactly matches `data-pilot-uid`. That attribute accepts 1–128 ASCII letters, digits, underscores or hyphens. Never commit the test account UID or include it in logs.
- `full`: allow current non-anonymous Firebase users at the two approved top-level app entries: `https://asistencia.erlin.do/` and `https://ercamilo.github.io/-Sistema-de-asistencia/`. Each entry also allows its explicit `index.html` path, with or without a query or fragment. Other paths, preview pages and framed copies are ineligible. No pilot UID is needed.

The full rollout candidate uses `full`. Keep the switch `off` in the bootstrap release until the authorized activation. Guests, unknown auth state, unsupported locations, and explicit caller ICE options retain the original connection flow. A change of Firebase user object or UID during acquisition discards the lease.

## Relay request and fallback

- A qualifying session requests credentials once from `https://turn-api.erlin.do/turn-creds` using the current Firebase ID token. The same two-second budget covers obtaining the token, making the request and reading the response. There is no retry, persistent cache or client logging of the exchange.
- The client accepts only matching password credentials for `turn.erlin.do`; the issuer's STUN servers are ignored. The lease requires JSON, an exposed HTTP `Date` header, a TTL in seconds, Unix-second expiry, and consistent root/ICE credentials and expiry. Denied, invalid, late or identity-stale responses keep the original RTC options.

## Before activation

1. Verify both exact hosted entry points in the approved candidate. CORS preflights passed on both origins; they do not prove Google sign-in, authenticated responses, relay allocation or transfers.
2. On each entry point, use an authorized signed-in account and Mini to check transfer from a different network, then disconnect and reconnect. Check that normal direct transfer still works, that restrictive networks select relay when needed, and that a guest does not contact the issuer. Observe the selected candidate type without recording credentials or tokens.
3. Check the GitHub Pages root assets and the Cloudflare Pages bundle, including normal service-worker update. For rollback, restore `content="off"`, omit the UID, and ship a fresh app version with a new service-worker stamp. Reload/update open clients to stop new requests; previously issued leases expire on their own.
