# The math in full

The complete method, precisely enough to rebuild it. For the reasoning in plain words, start with [How Warmer works](how-it-works.md).

- [1. Notation](#1-notation)
- [2. The speed-of-light limit](#2-the-speed-of-light-limit)
- [3. Expected times](#3-expected-times)
- [4. Scoring a place](#4-scoring-a-place)
- [5. Finding the delay](#5-finding-the-delay)
- [6. From score to probability](#6-from-score-to-probability)
- [7. Searching the map](#7-searching-the-map)
- [8. The guess and its circle](#8-the-guess-and-its-circle)
- [9. False replies](#9-false-replies)
- [10. What a game teaches](#10-what-a-game-teaches)
- [11. Using what was learned](#11-using-what-was-learned)
- [12. Recognizing a city](#12-recognizing-a-city)
- [13. Choosing servers](#13-choosing-servers)
- [14. Measuring](#14-measuring)
- [15. Worked example](#15-worked-example)
- [16. How the settings were found](#16-how-the-settings-were-found)
- [17. Known weaknesses](#17-known-weaknesses)

## 1. Notation

| Symbol | Meaning | Unit |
|---|---|---|
| $x$ | A place on Earth | |
| $n$ | Number of servers that answered and count toward the guess | |
| $t_i$ | Fastest round trip measured to server $i$ | ms |
| $d_i(x)$ | Great-circle distance from $x$ to server $i$, on a sphere of radius 6371 km | km |
| $u_i$ | How far server $i$ may be from its listed place | km |
| $c_i$ | Extra uncertainty from a blurred browser clock, usually 0 | ms |
| $h$ | Half the size of the map square that $x$ stands for | km |
| $D$ | Delay the player's own connection adds to everything | ms |
| $s$ | Stretch: how much longer routes are than expected | |

Two constants turn distance into time. Light in fiber covers about 200 km/ms, so a round trip takes $1/100$ ms per km. The hard limit uses 205.2 km/ms, with a small safety margin.

## 2. The speed-of-light limit

The player can't be further from server $i$ than

```math
R_i = \min\left(\pi \cdot 6371,\; \frac{205.2}{2}\, t_i + u_i\right)
```

A place is ruled out completely if $d_i(x) - h > R_i$ for any server.

## 3. Expected times

Travel time to server $i$, before stretch and delay:

```math
\tau_i = \frac{1}{100}\max\left(0,\; d_i + \delta(d_i) + \lambda_i\right)
\qquad
\delta(d) = 672\left(1 - e^{-d/1050}\right)
```

$\delta$ is a detour every route makes. It grows quickly at first and levels off at 672 km, so it matters most on short routes. $\lambda_i$ is the learned correction from [section 11](#11-using-what-was-learned), or 0.

The expected reply time and what is left over are

```math
\hat t_i = D + s\,\tau_i \qquad r_i = t_i - \hat t_i
```

## 4. Scoring a place

### How far a reply may stray

```math
\eta_i = 0.589 + \frac{u_i + h}{100} + c_i
\qquad
\sigma_i^- = \eta_i + 0.04\,\tau_i\,q_i
\qquad
\sigma_i^+ = \eta_i + 0.81\,\tau_i\,q_i
```

$\sigma^-$ applies to early replies and $\sigma^+$ to late ones. $q_i = 1 - 0.25\,\rho_i$ tightens both where a route is well known, with $\rho_i$ from section 11, or 0.

### Cost of one reply

With $z_i = r_i / \sigma_i^-$ if $r_i < 0$, and $z_i = r_i / \sigma_i^+$ otherwise:

```math
\phi(r_i) = \begin{cases} z_i^2 & r_i < 0 \quad\text{(early)} \\[4pt] \dfrac{z_i^2}{1 + z_i^2/4} & r_i \ge 0 \quad\text{(late)} \end{cases}
```

An early reply's cost grows without limit. A late one's can never exceed 4.

### Crowded servers

Servers near each other share most of their route, so they aren't independent evidence. Each gets a weight

```math
w_i = \left(\sum_{j=1}^{n} e^{-(d_{ij}/204)^2}\right)^{-0.222}
```

where $d_{ij}$ is the distance between servers $i$ and $j$. A server on its own has $w = 1$. Five in one city have about $0.70$ each.

### Total

Unusual delays and stretches cost something too:

```math
C(s, D) = \left(\frac{s - 1.107}{0.1325}\right)^2 + \left(\frac{\max(0,\, D - 6)}{9.33}\right)^2 + \sum_{i=1}^{n} w_i\,\phi(r_i)
```

The score of a place uses the best stretch and delay for it, with $s \in \{1.15, 1.3, 1.45, 1.6, 1.8, 2.05\}$ and $D \ge 0$:

```math
S(x) = -0.331\left(\tfrac{1}{2}\min_{s,\,D} C(s, D) + \sum_{i=1}^{n} w_i \ln\left(\sigma_i^- + \sigma_i^+\right)\right)
```

The logarithm keeps this fair. Without it, far places would win by allowing every reply to stray a lot. The factor 0.331 makes up for errors that aren't independent.

## 5. Finding the delay

For each stretch, the best $D$ is found by repeated weighted averaging. With $v_i = t_i - s\,\tau_i$:

1. **Start** at the value 35% of the way up the list of $v_i$, by weight, using 64 bins of 2 ms and taking the middle of the bin.
2. **Weigh** each reply by how much it should pull:

```math
a_i = \begin{cases} w_i / (\sigma_i^-)^2 & v_i < D \\[4pt] \dfrac{w_i}{(\sigma_i^+)^2 \left(1 + z_i^2/4\right)^2} & v_i \ge D \end{cases}
```

3. **Update**, with $\beta = 1/9.33^2$ if $D > 6$ and 0 otherwise:

```math
D \leftarrow \max\left(0,\; \frac{\sum a_i v_i + 6\beta}{\sum a_i + \beta}\right)
```

4. Stop after three rounds, or when $C$ improves by less than 0.02. The lowest cost seen is kept.

This is a local search. It's fast enough to run for thousands of places, but $C$ can have more than one low point in $D$, so it doesn't always find the lowest. See [section 17](#17-known-weaknesses).

## 6. From score to probability

Before any reply, a place is worth

```math
B(x) = 3.39 \cdot [x \text{ on land}] + 2.2 \cdot \ell(x)
```

in log units, where $\ell$ is the brightness of night lights from 0 to 1. "On land" includes about 50 km of sea, so coastal cities count.

A square of height $2a$ degrees at latitude $\varphi$ has area proportional to $(2a)^2\cos\varphi$. The log of the chance that the player is in it, up to a constant, is

```math
K = S(x) + B(x) + \ln\left((2a)^2 \cos\varphi\right)
```

## 7. Searching the map

1. Cover the globe in squares of about 3°, with fewer per row toward the poles so that they stay about equal in size.
2. Score all of them with two stretches only, 1.35 and 1.7.
3. Score the best 260 again with all six, if they're within 14 of the best score.
4. Split up to 90 squares into four each, highest $K$ first, if they're within 9 of the highest. Score the new ones.
5. Repeat step 4, six times in all, or twice while servers are still answering.

Every split halves a square, so six could take it down to about 5 km across. They only get that small if the answer is that clear. When it isn't, the effort goes into covering more ground.

## 8. The guess and its circle

Give each square $k$ the share $p_k = e^{K_k - K_{\max}}$, and ignore those below $10^{-6}$.

The guess is the point with the smallest average miss, the geometric median:

```math
m = \arg\min_{y} \sum_k p_k \; d(y, x_k)
```

It's found with Weiszfeld's method on unit vectors. Starting from the square with the largest share, repeat 12 times:

```math
m \leftarrow \frac{\sum_k g_k x_k}{\left\lVert \sum_k g_k x_k \right\rVert} \qquad g_k = \frac{p_k}{\max(15 \text{ km},\; d(m, x_k))}
```

The circle's radius is the smallest $r$ for which the squares within $r$ of $m$ hold 68% of the total share.

The colors on the globe show $e^{S - S_{\max}}$, without the land and light bonuses, so they show only what the times say.

## 9. False replies

If every place on Earth is ruled out, at least one reply is false. Two replies clash if their limits can't both be true:

```math
d_{ij} > R_i + R_j
```

The reply with the most clashes is dropped, or the one with the smallest $R$ if there's a tie. Then everything runs again.

## 10. What a game teaches

Once the player confirms a city $y$, the extra distance for each server is worked out with a simpler model, in which every route has the same stretch:

```math
e_i = 0.0145\left(d_i(y) + 0.2 \min(d_i(y),\, 3000)\right)
```

The delay all the replies share is a weighted median, and belongs to the player, not the routes:

```math
\Delta = \max\left(0,\; \operatorname{median}_{\omega}(t_i - e_i)\right) \qquad \omega_i = \frac{1}{(2 + 0.2\,e_i)^2}
```

What's left, in kilometers:

```math
\xi_i = \min\left(10000,\; \max\left(-0.4\,d_i(y),\; \frac{t_i - e_i - \Delta}{0.0145}\right)\right)
```

Servers on trial get a $\xi$ but have no say in $\Delta$.

**Every hour**, the median of $\xi$ over the last four weeks or so is stored for each city, provider and server, and once more for all providers together. It takes at least 3 games. An existing value is only replaced by one based on at least as many games, or at least 5.

## 11. Using what was learned

Take a learned route from city $y$ to server $i$, with median $\xi$ from $N$ games. Its weight is $N$ if it's from the player's own provider, and $0.3N$ if it's from all providers together. A city can have both, and their weights add up. Call the sum $G_{yi}$, and the weighted average $\bar\xi_{yi}$.

For a place $x$, cities within 450 km are blended by closeness:

```math
\kappa_y = e^{-(d(x,y)/150)^2} \qquad G_i = \sum_y \kappa_y G_{yi}
```

```math
\lambda_i = \frac{\sum_y \kappa_y G_{yi}\,\bar\xi_{yi}}{G_i + 1.5} \qquad \rho_i = \frac{G_i}{G_i + 1.5}
```

With little evidence, $\lambda$ shrinks toward 0 and nothing changes. With a lot, the correction applies in full, $\rho$ approaches 1, and replies are expected to stray up to 25% less.

These are worked out separately for every place on the map.

## 12. Recognizing a city

For a city $y$ learned on the player's own provider, take the servers they have in common, without those on trial. There must be at least 25. The misfit is a median of what's left over once the correction and shared delay are taken out:

```math
\epsilon_i = t_i - e_i(y) - 0.0145\,\xi_{yi}
\qquad
\Delta_y = \max\left(0, \operatorname{median}_{\nu}(\epsilon_i)\right)
\qquad
M(y) = \operatorname{median}_{\nu}\left|\epsilon_i - \Delta_y\right|
```

with weights $\nu_i = 1/(4 + 0.05\,e_i)$. $M_0$ is the same thing at the current guess, without corrections. City $y$ is named if

```math
M(y) \le 5 \text{ ms} \quad\text{and}\quad M(y) \le 0.35\,M_0
```

If several qualify, the one with the lowest $M$ wins. The guess moves to that city, with a circle of 40 km.

## 13. Choosing servers

**Spread out** (18 worldwide, then 14 within 4,500 km of the guess). Start from a random server and keep adding the one with the largest

```math
\min_{j \in \text{chosen}} d_{ij} - 0.3\,u_i
```

Only large cloud providers are used if there are enough of them.

**Closest** (24, then 14, then 12 on trial). Servers are taken in order of $d_i + 0.3\,u_i$ from the guess, with at most two within 60 km of each other. The first pass doesn't take two from the same provider in one place. A second pass fills any gaps.

## 14. Measuring

The first request to a server sets up the connection and is thrown away. With $t_{\min}$ the fastest reply from any server so far:

| If the server's fastest reply is under | It gets |
|---|---|
| any time | 2 requests |
| $\max(180,\; t_{\min} + 150)$ ms | 2 more |
| $\max(80,\; t_{\min} + 50)$ ms | 3 more |

$t_i$ is the fastest of them all.

A connection is jumpy if, for the middle server, the median reply takes over 6 ms longer than the fastest. Then, or if the browser reports mobile data, every counted server gets 4 more requests. Last, the 8 most decisive servers get 4 more each, one server at a time: 4 of the quickest, then the nearest to the guess, from different places where possible.

**Blurred clocks.** If the browser's clock moves in steps of $\theta \ge 5$ ms, single replies can't be timed. Instead, $k$ requests are timed together, taking $T$ on that clock:

```math
t_i = \frac{T + \theta}{k} \qquad c_i = \frac{\theta}{k}
```

$T$ can be up to one step too short, so adding a step means $t_i$ is never less than the true average.

## 15. Worked example

Four servers have answered. Is the player in Lisbon?

| Server | $t$ | $u$ | $R$ | $d$ to Lisbon |
|---|---|---|---|---|
| Madrid | 17 ms | 50 km | 1,794 km | 504 km |
| Paris | 32 ms | 50 km | 3,333 km | 1,454 km |
| Frankfurt | 43 ms | 50 km | 4,462 km | 1,891 km |
| Ashburn | 88 ms | 80 km | 9,109 km | 5,766 km |

Every distance is within its limit, so Lisbon is possible.

**Travel time to Madrid:** the detour is $672(1 - e^{-504/1050}) = 256$ km, so $\tau = (504 + 256)/100 = 7.60$ ms.

**Best fit:** stretch 1.15 and a delay of 8.11 ms. With those:

| Server | $\tau$ | Expected | Left over | $\sigma^+$ | $z$ | Cost |
|---|---|---|---|---|---|---|
| Madrid | 7.60 | 16.8 | 0.15 | 7.24 | 0.02 | 0.000 |
| Paris | 19.58 | 30.6 | 1.38 | 16.95 | 0.08 | 0.007 |
| Frankfurt | 24.52 | 36.3 | 6.69 | 20.95 | 0.32 | 0.099 |
| Ashburn | 64.35 | 82.1 | 5.89 | 53.51 | 0.11 | 0.012 |

The replies cost 0.118. The stretch adds $((1.15 - 1.107)/0.1325)^2 = 0.105$ and the delay $((8.11 - 6)/9.33)^2 = 0.051$, so $C = 0.275$. The logarithms add up to 12.273:

```math
S = -0.331\left(\tfrac{1}{2} \cdot 0.275 + 12.273\right) = -4.108
```

**Berlin**, for comparison, is 1,868 km from Madrid. The limit is 1,794 km, so it's ruled out: light couldn't have made the trip in 17 ms.

Porto scores -4.022 and Madrid -4.201, so four servers can't tell these cities apart. The circle around the guess is over 1,100 km wide in every direction. That's why a game times about 80.

## 16. How the settings were found

The constants in `src/locate/settings.ts` were tuned with RIPE Atlas, on 219 cities worldwide and 47 in five regions. Another 219 were held back.

The quantity to minimize was

```math
\frac{\sum_k g_k \ln(60 + \text{miss}_k)}{\sum_k g_k} + 0.35\,(\text{inside} - 0.68)^2
```

with $g = 2$ for the 47 cities and 1 for the rest. The logarithm stops a few hopeless cities from deciding everything. The second part rewards a circle that holds the true place 68% of the time.

Fifteen settings were changed one at a time, by a factor of 1.5, then 1.22, then 1.11, keeping whatever helped. How much to trust learned routes ($q$) was set separately: low enough that places in other cities weren't pulled toward a learned one.

The results are in [How accurate it is](how-it-works.md#how-accurate-it-is).

## 17. Known weaknesses

- **The delay search is approximate.** In random checks it usually came within about 0.1 of the best possible score, but was sometimes off by several. The larger gaps can make a place look less likely than it is.
- **Two models.** What games teach is worked out with a simpler model (section 10) than the one that uses it (section 3). It works in practice, but the corrections aren't exact.
- **The lowest stretch is popular.** The tuned value, 1.107, is below the smallest one tried, 1.15. The detour and the generous $\sigma^+$ do much of the work the stretch was meant to do.
- **The circle is a little too small.** It held the true place about 60% of the time in tests, not 68%.
- **One stretch per place.** Real routes differ from server to server. Only learning accounts for that.
