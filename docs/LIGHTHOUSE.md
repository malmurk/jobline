# Lighthouse

Written by `node scripts/lighthouse.mjs` on 2026-12-21, Lighthouse 13.9.1, mobile settings (slow phone and slow network, simulated), against the demo on the same computer.
Each figure is the middle one of 3 runs. The target is 95 or more for performance and accessibility.

| Screen | Performance | Accessibility | Best practices | Largest paint | Blocked | Layout shift |
|---|---|---|---|---|---|---|
| Board | 97 | 100 | 100 | 2.6 s | 78 ms | 0.000 |
| Job | 100 | 100 | 100 | 0.8 s | 54 ms | 0.000 |
| Money | 100 | 100 | 100 | 0.8 s | 43 ms | 0.000 |
| Customer approval | 100 | 100 | 100 | 0.8 s | 86 ms | 0.000 |
| Import | 100 | 100 | 100 | 0.8 s | 42 ms | 0.000 |
| Sign in | 100 | 100 | 100 | 0.8 s | 83 ms | 0.000 |
