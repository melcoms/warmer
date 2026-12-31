# Warmer

Guesses roughly where you are from how long servers around the world take to answer your browser. Then you tell it where you really are, and the next guess gets warmer.

Light in fiber covers about 200 km per ms, so every 1 ms of round trip puts you at most about 100 km away.

## How it guesses

1. Times about 80 of 439 servers, starting worldwide and narrowing in. Servers marked `trial` are timed and saved but kept out of the guess, until saved games show that they help.
2. On mobile data or a jumpy connection, times them all again and keeps the fastest.
3. Rules out everywhere that would need faster-than-light replies.
4. Gives every other place a probability: how well does it explain the times, allowing for your connection's own delay, for routes that aren't straight, and for what past games taught about routes from there?
5. Guesses the place with the smallest average miss. The circle around it should hold you about two times out of three.
6. If the times clearly match earlier games from a city on the same internet provider, picks that city.

The method is explained in [How Warmer works](docs/how-it-works.md), and every formula is in [The math in full](docs/the-math.md).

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
| `tests` | Tests for all of the above |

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

## Test it

```sh
npm test
```

The tests never use the network. Players and reply times are made up, the Worker's SQL runs on SQLite in memory, and whole games are played through the real page without a browser.

## Deploy to Cloudflare

Create the database once and paste the id it prints into `wrangler.jsonc`:

```sh
npx wrangler d1 create warmer
npx wrangler d1 migrations apply warmer --remote
```

Then use build command `npm run build` and deploy command `npx wrangler deploy`.

## Credits

Thanks to [Roughly Here](https://github.com/GBerghoff/roughly-here) by GBerghoff. Warmer started from it: the idea of finding people by reply times, the first 248 servers and the map data come from there.

The typeface is [Unbounded](https://github.com/googlefonts/unbounded), under the SIL Open Font License in `licenses/unbounded.txt`. The build adds it to the finished stylesheet. Undersea cables are © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright) (ODbL).
