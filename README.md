# Warmer

Guesses roughly where you are by timing round trips from your browser to servers in known places. Light in fibre covers about 200 km per ms, so every 1 ms of round trip puts you at most 100 km away.

It's a toy: expect a region, not an address. Everything runs in the browser.

**So far:** the pinger and a table of results. Still to come: the location estimate, the globe, and a VPN hint.

## Run it

```sh
npm install
npm run dev
```

## Deploy

It's a static site on Cloudflare Workers. Build command `npm run build`, deploy command `npx wrangler deploy`.

Server locations in `src/servers.json` are approximate: each AWS region is placed at its nearest well-known city.
