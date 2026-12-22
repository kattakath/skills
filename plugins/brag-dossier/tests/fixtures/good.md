# LinkedIn Nugget: The Cache That Slowed the Build

| | |
|---|---|
| **Status** | Draft for review. Not posted. Post it yourself when ready. |
| **Date** | 2026-01-01 |
| **Source** | Synthetic test FACTS |

## Post Text

Our build got 50% slower the day we made it faster.

We added a build cache, a store of earlier results, to speed up our app's builds on shared machines.

→ Average build time went from 6 to 9 minutes, and nobody noticed for a while.

→ The cache sat on a network drive, a disk reached over the network, slower than the machine's own disk.

→ Moving it to the local disk brought builds down to 4 minutes.

The trap: a speed-up feels like progress, so nobody times it before and after.

Our rule now: "measure before and after every speed-up".

The limit: timing will not tell you if a cache hands back stale results.

One honest miss: our first fix shipped without a before number, so we could not prove its gain.

## Before Posting

- Technical terms (at most 2): build cache, network drive
- Jargon kept on purpose: none
- Image: none
- Hashtags (0 to 3, added at the end when posting): #BuildTools #DevEx
- Preview on mobile: the hook must show above "see more".

## Fact Trace

| Post line starts | FACTS anchor | Record |
|---|---|---|
| Our build got 50% slower | B2 | run 101 |
| We added a build cache | B1 | commit aaaa111 |
| → Average build time went | B2 | run 101 |
| → The cache sat on | B3 | run 102 |
| → Moving it to the | B4 | commit bbbb222 |
| The trap: a speed-up feels | F1 | B2 |
| Our rule now: measure | B5 | team notes |
| The limit: timing will not | F2 | inferred |
| One honest miss: our first | B6 | measured |

## Left Out on Purpose

- The build machines' names and the network drive's path: they name an internal system.
