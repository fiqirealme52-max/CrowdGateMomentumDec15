# Crowd-Gated Momentum Ladder + Completion Rider

[![make.fun](https://make.fun/badge/u-tidy-panda-57-1115-pump-fun-6h-paper-trading-608f15d5.svg)](https://make.fun/bounty/u-tidy-panda-57-1115-pump-fun-6h-paper-trading-608f15d5?utm_source=github&utm_medium=readme&utm_campaign=u-tidy-panda-57-1115-pump-fun-6h-paper-trading-608f15d5)
[![rank](https://make.fun/badge/u-tidy-panda-57-1115-pump-fun-6h-paper-trading-608f15d5/fiqirealme52-max/CrowdGateMomentumDec15/rank.svg)](https://make.fun/bounty/u-tidy-panda-57-1115-pump-fun-6h-paper-trading-608f15d5?utm_source=github&utm_medium=readme&utm_campaign=u-tidy-panda-57-1115-pump-fun-6h-paper-trading-608f15d5)
[![reward](https://make.fun/badge/u-tidy-panda-57-1115-pump-fun-6h-paper-trading-608f15d5/fiqirealme52-max/CrowdGateMomentumDec15/reward.svg)](https://make.fun/bounty/u-tidy-panda-57-1115-pump-fun-6h-paper-trading-608f15d5?utm_source=github&utm_medium=readme&utm_campaign=u-tidy-panda-57-1115-pump-fun-6h-paper-trading-608f15d5)

A deterministic pump.fun paper-trading bot for the 6-hour replay sprint
(10 SOL capital, at most 5 open positions, each order at most 1% of a coin's
real reserve, guardrails: round trips of at least 0.01 SOL on at least 20
coins and maximum drawdown at most 50%).

## Idea

The 1%-of-reserve order cap means position size only exists where reserve
already exists. Probing young coins can never grow into a position that
matters, and the ranking is a right-tail lottery: winners pyramid into coins
that already carry tens of SOL of reserve while a crowd is still arriving.
This bot therefore waits for reserve plus crowd evidence, starts near the
cap, and earns size only from profit.

## Strategy

- **Crowd-gated momentum entry** (real reserve in a mid/large band): many
  unique buyers in a short trailing slot window, strong net inflow both in
  absolute SOL and as a fraction of reserve, reserve up materially across
  the window and rising in both halves of it, sell pressure contained, no
  single wallet dominating the buys, no creator dumping into the window,
  and the most recent third of the window still net positive.
- **Completion rider**: the same crowd logic at reserve near completion,
  with tiered sizing, for coins finishing their curve under continued flow.
- **Pyramid adds**: only into positions already in profit, each time the
  reserve steps up by a fixed ratio from the last add, each add near the
  1% cap, up to a large per-coin budget and many adds. Winners accumulate
  the fill count and size that the tail demands; losers never average down.
- **Exits**: staged harvests bank a slice at rising multiples, the remainder
  rides a loose trailing stop on both position value and reserve, with a
  hard stop under entry, loser/stale/time stops for rotation, and a
  portfolio drawdown breaker that pauses entries and cuts size after a deep
  slide.
- **Guardrail filler**: a separate small-probe sleeve that only opens when
  the counted round-trip pace falls behind the slot clock, exits quickly,
  and graduates to the main rules if it starts running. It never competes
  with main sizing.

All decisions are a pure function of the batch stream and fixed parameters:
no clock, no randomness, no network, no environment.

## Local verification

Parameters were chosen by a 100+ variant sweep on the dev window (four
quarter-span folds plus the full window), scoring best fold and fold sum
subject to max drawdown at most 40% and at least 20 counted mints per fold.
Short-window momentum and bounce entries lost heavily in every fold;
sustained crowd inflow over a 3000-slot window, positive in both halves of
the window, was the only entry shape near breakeven, and late staged banks
with a loose trailing stop gave the best right tail on that frontier.

Chosen parameters, in brief: entry at 10-45 SOL real reserve on a young
coin (age at most 8000 slots) with at least 6 unique buyers, net inflow at
least 1.2 SOL, reserve growth at least 1.35x and sell ratio at most 0.3
over the trailing 3000 slots; initial size 0.98x the 1% order cap, at most
0.6 SOL; pyramid adds only in profit on 1.25x reserve steps up to a 4 SOL
per-coin budget; harvests of 55%/30%/15% at 1.18x/1.45x/2.2x; trailing stop
keeping 0.7 of the peak multiple (armed at 1.4x); hard stop at 0.82x;
filler probes of 0.015 SOL on 8-20 SOL reserve coins, paced to 24 counted
round trips.

A second optimization round (60+ further variants) found that pairing the
fast staged harvest with the loose trailing stop — banking most of a
position early while the remainder rides — beat both the fast-harvest/
tight-trail and late-harvest/loose-trail extremes on the full dev window,
and that restricting filler probes to mid-reserve coins cut guardrail
drag. Loosening the both-halves inflow filter even slightly (first half
allowed -0.1 SOL) was catastrophic (fold sum -12.9 SOL), so it stays strict.

Results on the dev window:

- Folds (net SOL, local replay): +0.026, -0.038, -0.173, +0.155; sum
  -0.030; worst-fold max drawdown 2.0%; counted mints 24-25 per fold.
- 54k-slot sub-windows (approx. final length): counted 22-24, max
  drawdown at most 0.5%.
- Kit `grade-local` (process driver, worktree): net +15723274 lamports
  (+0.0157 SOL), max drawdown 0.0268, 63 fills, 27 distinct mints, ranked.
  (The local replay's full-window figure, +0.160 SOL, overstates the kit
  grade for harvest-heavy variants; the kit number is the one reported.)

Honest note: the dev grade is now slightly positive but still below the
dev board's paid zone, and the main sleeve fires rarely on the dev window.
The entry is built for the right tail — a young coin with sustained crowd
inflow in the final window — with a small loss floor and safe guardrails
if none appears.

## License

MIT, see `LICENSE`. The vendored protocol shim in `vendor/` is the kit SDK.
