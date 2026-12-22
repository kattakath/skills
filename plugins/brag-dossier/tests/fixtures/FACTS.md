# FACTS — source of truth for "The cache that slowed the build" (synthetic test fixture)

Invented for nugget_check.py's tests. No real project, person or record.

## A. The setting

The team builds a web app on shared build machines. Goal: faster builds. [source]

## B. Chronological discovery log

1. A build cache was added to cut build time. [measured] (commit aaaa111)
2. Average build time rose from 6 to 9 minutes after the cache was added. [measured] (run 101)
3. The cache was stored on a network drive slower than the local disk. [measured] (run 102)
4. Moving the cache to the local disk brought builds to 4 minutes. [measured] (commit bbbb222)
5. Rule adopted: "measure before and after every speed-up". [source] (team notes)
6. The first fix shipped without a before measurement, so its gain could not be proven. [measured]

## F. Distilled lessons

1. A speed-up that is not measured can be a slow-down. (B2)
2. Measurement does not catch a cache that serves stale results. [inferred] (B4)
