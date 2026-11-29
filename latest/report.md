# GitQuire load test

Machine: GitQuire container limited to **2 CPUs / 4GB** (docker) on a host with 4 CPUs (AMD EPYC 9V74 80-Core Processor); commit `0cbc88e`. Hold per level: 180 s, repeats: 3.

**Tested scale (2 vCPU / 4GB):** 40 people typing in one page, 25 people signed in to one wiki, a wiki of 1000 pages, 1 wiki open at once, 1 draft in use — each on its own, with no edit lost.

## S0 — Idle footprint

| Level | Result | Edit seen p95 | Edit ack p95 | Page open p95 | Slowest API p95 | Wiki resp. p95 | Save to host p95 | Memory peak | Per wiki process | CPU p95 | Errors | Lost edits (worst run) |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 100 pages | ✅ 3/3 | – | – | – | – | – | – | 286 MB | 226 MB | 0.1 | 0/0 | 0 |
| 5000 pages | ✅ 3/3 | – | – | – | – | – | – | 522 MB | 446 MB | 1.4 | 0/0 | 0 |

- 100 pages: server start 760 ms, front door alone 113 MB, first open of the wiki 3277 ms, wake after sleep 1895 ms
- 5000 pages: server start 759 ms, front door alone 113 MB, first open of the wiki 10908 ms, wake after sleep 5676 ms

## S1 — One page, many editors

| Level | Result | Edit seen p95 | Edit ack p95 | Page open p95 | Slowest API p95 | Wiki resp. p95 | Save to host p95 | Memory peak | Per wiki process | CPU p95 | Errors | Lost edits (worst run) |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 2 on one page | ✅ 3/3 | 2.1 ms | 5.6 ms | – | – | 3.9 ms | 2 s | 303 MB | 236 MB | 0.1 | 0/0 | 0 |
| 5 on one page | ✅ 3/3 | 2.2 ms | 6.1 ms | – | – | 4.2 ms | 2 s | 333 MB | 286 MB | 0.1 | 0/0 | 0 |
| 10 on one page | ✅ 3/3 | 3.2 ms | 7.8 ms | – | – | 4.2 ms | 2 s | 399 MB | 302 MB | 0.2 | 0/0 | 0 |
| 20 on one page | ✅ 3/3 | 8.8 ms | 15.3 ms | – | – | 11.1 ms | 2 s | 418 MB | 321 MB | 0.3 | 0/0 | 0 |
| 40 on one page | ✅ 3/3 | 310 ms | 87.7 ms | – | – | 241 ms | 0 s | 475 MB | 364 MB | 1 | 0/0 | 0 |

## S10 — Wiki process killed while typing (real browser)

| Level | Result | Edit seen p95 | Edit ack p95 | Page open p95 | Slowest API p95 | Wiki resp. p95 | Save to host p95 | Memory peak | Per wiki process | CPU p95 | Errors | Lost edits (worst run) |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 kill | ✅ 3/3 | – | – | – | – | – | – | – | – | – | 0/0 | 0 |
| 4 kills | ✅ 3/3 | – | – | – | – | – | – | – | – | – | 0/0 | 0 |
| 2 kills, a phrase every 150 ms | ✅ 3/3 | – | – | – | – | – | – | – | – | – | 0/0 | 0 |
| 1 kill, a deletion before the kill | ✅ 3/3 | – | – | – | – | – | – | – | – | – | 0/0 | 0 |

## S2 — One wiki, normal day

| Level | Result | Edit seen p95 | Edit ack p95 | Page open p95 | Slowest API p95 | Wiki resp. p95 | Save to host p95 | Memory peak | Per wiki process | CPU p95 | Errors | Lost edits (worst run) |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 10 people | ✅ 3/3 | – | 55.7 ms | 71.1 ms | 271 ms | 29.4 ms | – | 451 MB | 367 MB | 0.3 | 0/139 | 0 |
| 25 people | ✅ 3/3 | – | 48.7 ms | 71.5 ms | 679 ms | 16 ms | – | 460 MB | 372 MB | 0.4 | 0/345 | 0 |
| 50 people | ❌ 0/3 | – | 53.3 ms | 1278 ms | 1398 ms | 21.1 ms | – | 483 MB | 387 MB | 0.6 | 0/677 | 0 |

- 50 people failed: page open p95 ms up to 1349 (limit 1000); api.documents p95 ms up to 1474 (limit 800); api.mentions p95 ms up to 1393 (limit 800)

## S3 — Big wiki

| Level | Result | Edit seen p95 | Edit ack p95 | Page open p95 | Slowest API p95 | Wiki resp. p95 | Save to host p95 | Memory peak | Per wiki process | CPU p95 | Errors | Lost edits (worst run) |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1000 pages, 1000 commits | ✅ 3/3 | – | 59.8 ms | 119 ms | 719 ms | 6.6 ms | – | 457 MB | 211 MB | 0.3 | 0/138 | 0 |
| 5000 pages, 5000 commits | ❌ 0/3 | – | 926 ms | 1340 ms | 9220 ms | 200 ms | – | 609 MB | 509 MB | 1.8 | 0/135 | 0 |

- 5000 pages, 5000 commits failed: edit ack p95 ms up to 1077 (limit 500); page open p95 ms up to 1588 (limit 1000); api.documents p95 ms up to 1988 (limit 800); api.search p95 ms up to 9336 (limit 1500); api.mentions p95 ms up to 1633 (limit 800)
- 1000 pages, 1000 commits: first open of the wiki 4620 ms, backlinks ready 73 ms, rename of a page with 200+ backlinks 1120 ms
- 5000 pages, 5000 commits: first open of the wiki 10413 ms, backlinks ready 281 ms, rename of a page with 200+ backlinks 7150 ms

## S4 — Many wikis

| Level | Result | Edit seen p95 | Edit ack p95 | Page open p95 | Slowest API p95 | Wiki resp. p95 | Save to host p95 | Memory peak | Per wiki process | CPU p95 | Errors | Lost edits (worst run) |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 wiki open | ✅ 3/3 | – | 35.2 ms | 55.8 ms | 42.9 ms | 5.4 ms | – | 417 MB | 342 MB | 0.2 | 0/32 | 0 |
| 5 wikis open | ❌ 0/3 | – | 782 ms | 634 ms | 552 ms | 55.3 ms | – | 1672 MB | 358 MB | 0.9 | 0/159 | 0 |
| 10 wikis open | ❌ 0/3 | – | 2593 ms | 1884 ms | 2114 ms | 197 ms | – | 3248 MB | 360 MB | 1.6 | 0/309 | 0 |
| 20 wikis open | ❌ 0/3 | – | 3947 ms | 2456 ms | 4601 ms | 51.1 ms | – | 4035 MB | 254 MB | 1.8 | 107/365 | 130 |

- 5 wikis open failed: edit ack p95 ms up to 998 (limit 500); doubled.server 26; doubled.server 27; doubled.server 28
- 10 wikis open failed: edit ack p95 ms up to 2757 (limit 500); page open p95 ms up to 4201 (limit 1000); api.mentions p95 ms up to 3318 (limit 800); api.linkgraph p95 ms up to 3091 (limit 1500); doubled.server 130; api.documents p95 ms up to 1673 (limit 800); api.search p95 ms up to 1989 (limit 1500); doubled.server 140
- 20 wikis open failed: edit ack p95 ms up to 6958 (limit 500); page open p95 ms up to 10437 (limit 1000); cold open ms up to 63232 (limit 8000); api.search p95 ms up to 4601 (limit 1500); api.documents p95 ms up to 5958 (limit 800); api.linkgraph p95 ms up to 3590 (limit 1500); errors 107/365; lost.server 130; doubled.server 156; processes killed for memory: 8; wiki processes restarted: 6; memory 4060 MB > 3482 MB; api.mentions p95 ms up to 9481 (limit 800); errors 164/529; lost.server 125; doubled.server 260; processes killed for memory: 11; wiki processes restarted: 9; memory 4035 MB > 3482 MB; doubled.server 275; server answered busy: 11 wikis open, no room for more; memory 3585 MB > 3482 MB

## S5 — Drafts

| Level | Result | Edit seen p95 | Edit ack p95 | Page open p95 | Slowest API p95 | Wiki resp. p95 | Save to host p95 | Memory peak | Per wiki process | CPU p95 | Errors | Lost edits (worst run) |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 draft in use | ✅ 3/3 | – | 35.5 ms | 65.8 ms | 66.5 ms | 10.9 ms | – | 620 MB | 359 MB | 0.3 | 0/36 | 0 |
| 5 drafts in use | ❌ 0/3 | – | 34.4 ms | 35.3 ms | 37.7 ms | 18 ms | – | 1345 MB | 367 MB | 0.4 | 0/36 | 0 |
| 10 drafts in use | ❌ 0/3 | – | 31.7 ms | 74.5 ms | 85.6 ms | 11.7 ms | – | 2249 MB | 369 MB | 0.4 | 0/36 | 0 |
| 20 drafts in use | ❌ 0/2 | – | 38.5 ms | 592 ms | 76.1 ms | 31 ms | – | 3507 MB | 373 MB | 0.7 | 0/36 | 0 |
| error | ❌ sync timeout area-6/Topic 00106 | | | | | | | | | | | |

- 5 drafts in use failed: doubled.server 84; doubled.server 79; doubled.server 82
- 10 drafts in use failed: doubled.server 84; doubled.server 79; doubled.server 82
- 20 drafts in use failed: doubled.server 84; server answered busy: 17 drafts in use, no room for more; doubled.server 79; server answered busy: 18 drafts in use, no room for more; memory 3507 MB > 3482 MB
- 1 draft in use: about 237 MB per draft process, a draft's first open 2033 ms (median)
- 5 drafts in use: about 225 MB per draft process, a draft's first open 2070 ms (median)
- 10 drafts in use: about 224 MB per draft process, a draft's first open 24.9 ms (median)
- 20 drafts in use: about 219 MB per draft process, a draft's first open 49.8 ms (median), publish 1305 ms

## S6 — Git under load

| Level | Result | Edit seen p95 | Edit ack p95 | Page open p95 | Slowest API p95 | Wiki resp. p95 | Save to host p95 | Memory peak | Per wiki process | CPU p95 | Errors | Lost edits (worst run) |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| delay-0 | ✅ 3/3 | – | 27.3 ms | 41.9 ms | 343 ms | 4 ms | 63.3 s | 462 MB | 373 MB | 0.2 | 0/345 | 0 |
| delay-500 | ❌ 0/3 | – | 27.3 ms | 506 ms | 505 ms | 6 ms | 75.5 s | 468 MB | 376 MB | 0.2 | 0/345 | 0 |
| delay-3000 | ❌ 0/3 | – | 25.6 ms | 23.7 ms | 86.1 ms | 8.3 ms | 131 s | 489 MB | 388 MB | 0.2 | 0/346 | 0 |
| down-120 | ❌ 0/3 | – | 26.9 ms | 31 ms | 139 ms | 5.9 ms | 174 s | 465 MB | 391 MB | 0.2 | 0/346 | 0 |

- delay-500 failed: doubled.server 133; doubled.server 131; doubled.server 138
- delay-3000 failed: doubled.server 133; save to host p95 s up to 131 (limit 120); doubled.server 131; doubled.server 138
- down-120 failed: doubled.server 133; doubled.server 131; doubled.server 138

