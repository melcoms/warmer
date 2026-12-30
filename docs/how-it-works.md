# How Warmer works

Warmer works out roughly where you are from how long servers take to answer your browser. It doesn't use GPS or look up your IP address. This page explains the method, what it learns, and where it falls short. Every formula is in [The math in full](the-math.md).

- [The idea](#the-idea)
- [A game, step by step](#a-game-step-by-step)
- [Choosing servers](#choosing-servers)
- [Timing a server](#timing-a-server)
- [Working out the place](#working-out-the-place)
- [Learning from games](#learning-from-games)
- [What is saved](#what-is-saved)
- [The mystery city](#the-mystery-city)
- [How accurate it is](#how-accurate-it-is)
- [What it can't do](#what-it-cant-do)

## The idea

Light in fiber covers about 200 km per millisecond. A reply has to go there and back, so **every millisecond of round trip puts you at most about 100 km away**. One server gives a circle you must be inside. Many servers give many circles, and you're where they overlap.

That limit is certain, but it's loose. Real replies are slower than light for two reasons:

- **Your own connection** adds a delay to everything: Wi-Fi, the cable to your provider, the browser itself.
- **Routes aren't straight.** Traffic follows cables and the agreements between networks, not the shortest line.

Neither is known in advance. Most of the method is about handling them.

## A game, step by step

```mermaid
flowchart LR
  A[Time 18 servers<br>around the world] --> B[Time 14 in<br>the likely region]
  B --> C[Time the closest:<br>24, then 14]
  C --> D[Time 12<br>on trial]
  D --> E{Jumpy or<br>mobile?}
  E -- yes --> F[Time them<br>all again]
  E -- no --> G[Time the 8 that<br>matter most again]
  F --> G
  G --> H[Final guess]
```

The guess is updated after almost every reply, and each step uses the latest one to choose the next servers.

## Choosing servers

`src/probe/choose.ts`

Warmer knows 439 servers but asks only about 80 per game. A far server can only repeat what is already known, so asking it would waste everyone's time.

- **World and region:** picked to be as far apart as possible, starting from a random one. Where there are enough of them, only large cloud companies are used, because they won't notice being asked by every player.
- **Closest:** at most two in any one place, from different providers if possible. A server whose own location is vague has to be closer to be worth asking.
- **On trial:** servers marked `trial` in `src/data/servers.json` are timed and saved but kept out of the guess, until saved games show that they help.

## Timing a server

`src/probe/timing.ts`

Each request is a `HEAD`, so nothing is downloaded. The first one sets up the connection and isn't counted. After that:

| Server | Timed requests |
|---|---|
| Far | 2 |
| Under 180 ms | 4 |
| Under 80 ms | 7 |
| The 8 that matter most | 4 more, one server at a time |

On a slow connection those limits move up with the fastest reply so far.

**Only the fastest reply counts.** Delays only ever add time, so the fastest is the closest to the truth.

If the server shares its timing (`Timing-Allow-Origin`), the browser reports the exact time between asking and the first byte. Otherwise the whole request is timed, which adds about a millisecond. Timing runs in a worker, so that drawing the globe can't slow it down.

Some browsers blur the clock for privacy. Warmer checks for that, averages over several requests, and rounds up. **A time that's too long only weakens the guess, but one that's too short can rule out where you really are.**

## Working out the place

`src/locate`

Every place on Earth gets a probability. There are three steps: how well a place explains the replies, how likely it was to begin with, and a search that spends its effort where it matters.

### How well a place explains the replies

`fit.ts`

First, any place that light couldn't have reached in time is out. For the rest, the expected time from server *i* is

```
expected = delay + stretch × travel

travel = (distance + detour + learned) / 100      in ms, distances in km
detour = 672 × (1 − e^(−distance / 1050))
```

- **delay** is what your own connection adds.
- **stretch** is how much longer than a straight line your routes are.
- **detour** is extra distance every route has. It matters most on short ones, which wander more for their length.
- **learned** is what past games taught about that server from there. It's zero where nothing has been learned.

The delay and stretch aren't known, so **each place gets to use whichever values suit it best**. Six stretches are tried, from 1.15 to 2.05, and for each one the best delay is found in a few steps. Unusual values cost something, so a place that needs a strange connection to make sense scores worse.

What is left over for each server is then scored:

```
early:  z = off / (noise + 0.04 × travel)      cost = z²
late:   z = off / (noise + 0.81 × travel)      cost = z² / (1 + z² / 4)
```

This is deliberately lopsided. A reply can be late for a hundred reasons, but it can only be early if the place is wrong. So early replies count heavily, and very late ones stop counting: a busy server says nothing about distance.

`noise` covers the server's own vague location and a blurred clock. Servers within a couple of hundred kilometers of each other share most of their route, so each of them counts for a little less.

Finally, the total is scaled down to about a third. The errors aren't independent, and without this Warmer would be far too sure of itself.

### How likely it was to begin with

`world.ts`

People live on land, and mostly where it's lit at night. A place gets a bonus for being on land, and up to a smaller one for bright city lights. This settles which of several similar places is likelier. It can't override the times.

### Searching the map

`chart.ts`

1. Cover the globe in squares of 3° and score each one quickly.
2. Score the best 260 in full.
3. Split the 90 most promising into four, and repeat six times. Where the answer is clear, squares get down to about 5 km across.

While servers are still answering, only two rounds are done.

### From probabilities to a guess

`estimate.ts`

The guess is **the place with the smallest average miss**. That isn't always the single most likely spot: with two likely cities, it leans toward the one with more around it. The circle holds 68% of the probability, so it should contain you about two times out of three.

If no place at all fits, one of the replies must be false, usually because something near you answered for the server. The reply that clashes with the most others is dropped, and it tries again.

## Learning from games

`src/learn`, `worker/learned.ts`

When you confirm your city, Warmer knows the true distance to every server. So it can work out **how much further than expected each one seemed**:

1. Work out the expected time to each server with a simple fixed model.
2. Take out the delay all the replies share. That belongs to your connection, not to the routes.
3. Turn what's left into kilometers.

Once an hour, the Worker takes the middle value of recent games for each city, provider and server. A route needs **at least 3 games**, so no route comes from a single one.

When guessing, each place asks what was learned nearby:

- It counts for less the further away the city is, and for nothing beyond 450 km.
- Games on the same internet provider count fully. Others count for 30%, because two providers in one city can take very different routes.
- More games mean more trust. Where a route is well known, replies are expected to stray less, so a good match there scores higher.

Because this happens **for every place on the map**, Warmer is always asking "what would the times look like if you were there?", even for places the raw times don't point to.

### Recognizing a city

`match.ts`

Your own connection is remarkably steady: the pattern of times barely changes between games. So Warmer also compares your times with each city learned on your provider. It names that city if the times fit within 5 ms, and at least three times better than they fit the guess.

The strict limits are there so that people in other cities aren't pulled toward it.

## What is saved

For each confirmed game: the city, the internet provider, the week, the time to each server, how far off the guess was, and whether the device gave the location. Never the IP address or the exact location.

Your own history, the row of dots under "Your games", stays in your browser and is never sent anywhere. For up to 50 games, it holds when you played, the guess, the city you confirmed and how far off the guess was.

Games from a VPN aren't saved. The Worker rejects games that didn't come from Warmer's own page, that are too large, that break the speed of light, or that come too fast from one network.

Single games are deleted after about four weeks. Learned routes are deleted after 26 weeks without an update.

## The mystery city

`src/game/mystery.ts`

The same idea, the other way around. The clues are real times from a hidden city to servers around the world, measured with [RIPE Atlas](https://atlas.ripe.net/). Each ring is as far as light could have traveled in that time, so the city is inside all of them. Every wrong guess adds a tighter ring.

Cities were left out if their times didn't fit where they are, or if the clues were too vague to be fair.

## How accurate it is

The settings in `settings.ts` were tuned with RIPE Atlas: half of 443 cities worldwide, plus 47 more in five regions. The other half was held back and used only to check the result.

| Test | Servers | Typical miss | Average miss |
|---|---|---|---|
| 219 held-back cities worldwide | 60, spread thinly | 505 km | 878 km |
| 47 cities in five regions (used in tuning) | up to 70, chosen for the region | 154 km | 241 km |

Nothing had been learned in either test. In a real game the servers are chosen around you, so the second is closer to a first game. The circle held the true place about 60% of the time, a little short of the 68% it aims for.

Where a few games have been confirmed on the same provider, it usually names the right city.

## What it can't do

- **Tell nearby towns apart.** One millisecond is up to 100 km, and a home connection adds more doubt than that.
- **See past a shared hub.** If your provider sends a whole region through one city, everyone there looks alike. Mobile data is the worst case: it often enters the internet hundreds of kilometers away.
- **Make up for missing servers.** Where the nearest one is far away, the guess is rough. Africa, South America and the Middle East have the fewest.
- **See through a VPN.** It finds where the VPN comes out, not where you are.
- **Stay right forever.** Routes change, so what was learned slowly goes out of date. New games replace it.
