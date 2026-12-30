# Warmer

Guesses roughly where you are from how long servers around the world take to answer your browser. Then you tell it where you really are, and the next guess gets warmer.

Light in fibre covers about 200 km per ms, so every 1 ms of round trip puts you at most about 100 km away.

## How it guesses

1. Times about 80 of 439 servers, starting worldwide and narrowing in. Servers marked `trial` are timed and saved but kept out of the guess, until saved games show that they help.
2. Rules out everywhere that would need faster-than-light replies.
3. On mobile data or a jumpy connection, times them all again and keeps the fastest.
4. Finds the spot that best explains the times, allowing for your connection's own delay and for routes that aren't straight.
5. Corrects for routes that past games showed to be slower or faster than expected from there.
6. If the times clearly match earlier games from a city on the same internet provider, picks that city.

## How it learns

When you confirm your city, it saves the city, your internet provider, the week, the time to each server, how far off the guess was and whether your device gave the location. "Use my location" only picks the nearest city, in your browser. It doesn't save your IP address, exact location or anything that identifies you. VPN games and claims that break the speed of light aren't saved.

Once an hour it works out how much further than expected each server seems from each city and provider, once there are at least 3 games to go on. Single games are deleted after about four weeks. A learned route is deleted after 26 weeks without an update.

## Mystery city

A new hidden city every day, and six guesses to find it. The clues are real times from that city to servers around the world, measured with [RIPE Atlas](https://atlas.ripe.net/). They're in `public/data/mystery.json`, lightly encoded so the answers aren't easy to read by accident.

## Sharing

Results can be shared as a picture. It never names or shows a place.

## Where things are

| Folder | What's in it |
|---|---|
| `src/game` | Playing a round, showing the result, the mystery city |
| `src/ui` | Views, units, the city search, sharing |
| `src/globe` | The camera, the controls, and a file for each layer drawn |
| `src/locate` | Working out the location from the times |
| `src/learn` | What past games teach it. Shared with the Worker |
| `src/probe` | Choosing and timing servers |
| `src/data` | Cities and servers |
| `worker` | Saving games and handing out learned routes |

## Run it

```sh
npm install
npm run dev
```

That runs without the database, so nothing is saved or learned. To run it all locally:

```sh
npx wrangler d1 migrations apply warmer --local
npm run build
npx wrangler dev
```

## Deploy to Cloudflare

Create the database once and paste the id it prints into `wrangler.jsonc`:

```sh
npx wrangler d1 create warmer
npx wrangler d1 migrations apply warmer --remote
```

Then use build command `npm run build` and deploy command `npx wrangler deploy`.

The licences for Roughly Here and the Unbounded typeface are comments in `src/locate/estimate.ts`, `src/probe/worker.ts` and `src/ui/fonts.css`. They start with `/*!` so that the build keeps them.
