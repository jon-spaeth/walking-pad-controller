# Walking Pad Remote (web)

A Web Bluetooth port of the controller. Runs in Chrome/Edge on Android and desktop, or the Bluefy browser on iOS.
Web Bluetooth requires HTTPS, so it is hosted on Cloudflare Pages.

```bash
bun install
bun test          # protocol + controller tests
bun run build     # bundles to dist/
bun run deploy    # builds and runs: wrangler pages deploy dist --project-name walking-pad
```

First deploy needs `bunx wrangler login` (or `CLOUDFLARE_API_TOKEN` + `CLOUDFLARE_ACCOUNT_ID`).
`bun run dev` serves dist/ locally; Web Bluetooth also works on `http://localhost`.

Ported from `../src`: commands, CADENZA handshake, speed loop. Not ported: FTMS data parsing and incline (unused by the controller).
