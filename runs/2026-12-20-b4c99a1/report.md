# GitQuire load test

Machine: GitQuire container limited to **2 CPUs / 4GB** (docker) on a host with 4 CPUs (AMD EPYC 9V45 96-Core Processor); commit `b4c99a1`. Hold per level: 180 s, repeats: 3.

**Tested scale (2 vCPU / 4GB):** 20 people typing in one page, 25 people signed in to one wiki, a wiki of 1000 pages, 1 wiki open at once, 1 draft in use — each on its own, with no edit lost.

**Regressions against the last run:**
- s2 10 people: apiWorstP95 151 → 314
- s2 25 people: apiWorstP95 542 → 751
- s2 50 people: pageOpenP95 1073 → 1402
- s2 50 people: apiWorstP95 1143 → 1521
- s4 1 wiki open: apiWorstP95 55.1 → 119
- s4 5 wikis open: apiWorstP95 1133 → 1784
- s4 10 wikis open: editAckP95 3404 → 8774
- s4 10 wikis open: pageOpenP95 2767 → 4544
- s4 10 wikis open: apiWorstP95 1558 → 9475
- s4 20 wikis open: editAckP95 8465 → 34703
- s4 20 wikis open: pageOpenP95 8120 → 20682
- s4 20 wikis open: apiWorstP95 5293 → 19192
- s5 5 drafts in use: pageOpenP95 65.3 → 127
- s5 10 drafts in use: apiWorstP95 198 → 423
- s6 delay-3000: apiWorstP95 197 → 274

## S0 — Idle footprint

| Level | Result | Edit seen p95 | Edit ack p95 | Page open p95 | Slowest API p95 | Wiki resp. p95 | Save to host p95 | Memory peak | Per wiki process | CPU p95 | Errors | Lost edits (worst run) |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 100 pages | ✅ 3/3 | – | – | – | – | – | – | 292 MB | 221 MB | 0 | 0/0 | 0 |
| 5000 pages | ✅ 3/3 | – | – | – | – | – | – | 556 MB | 472 MB | 1.3 | 0/0 | 0 |

- 100 pages: server start 508 ms, front door alone 120 MB, first open of the wiki 2315 ms, wake after sleep 1412 ms
- 5000 pages: server start 507 ms, front door alone 121 MB, first open of the wiki 7261 ms, wake after sleep 3672 ms

## S1 — One page, many editors

| Level | Result | Edit seen p95 | Edit ack p95 | Page open p95 | Slowest API p95 | Wiki resp. p95 | Save to host p95 | Memory peak | Per wiki process | CPU p95 | Errors | Lost edits (worst run) |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 2 on one page | ✅ 3/3 | 1.8 ms | 5.5 ms | – | – | 4.1 ms | 2 s | 302 MB | 230 MB | 0.1 | 0/0 | 0 |
| 5 on one page | ✅ 3/3 | 2.1 ms | 7 ms | – | – | 4.1 ms | 2 s | 365 MB | 286 MB | 0.1 | 0/0 | 0 |
| 10 on one page | ✅ 3/3 | 2.6 ms | 8.7 ms | – | – | 4.3 ms | 2 s | 377 MB | 298 MB | 0.2 | 0/0 | 0 |
| 20 on one page | ✅ 3/3 | 10 ms | 18.6 ms | – | – | 10 ms | 2 s | 393 MB | 311 MB | 0.4 | 0/0 | 0 |
| 40 on one page | ❌ 0/3 | 1308 ms | 485 ms | – | – | 1648 ms | 0 s | 455 MB | 358 MB | 1.2 | 0/0 | 0 |

- 40 on one page failed: edit propagate p95 ms up to 1371 (limit 500); edit propagate p99 ms up to 2483 (limit 1500); wiki responsiveness p95 ms up to 2124 (limit 400); edit ack p95 ms up to 538 (limit 500)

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
| 10 people | ✅ 3/3 | – | 61.7 ms | 113 ms | 314 ms | 16 ms | – | 455 MB | 365 MB | 0.3 | 0/139 | 0 |
| 25 people | ✅ 3/3 | – | 53.7 ms | 79.1 ms | 751 ms | 16 ms | – | 459 MB | 367 MB | 0.4 | 0/345 | 0 |
| 50 people | ❌ 0/3 | – | 56.4 ms | 1402 ms | 1521 ms | 28.9 ms | – | 473 MB | 384 MB | 0.6 | 0/677 | 0 |

- 50 people failed: page open p95 ms up to 1434 (limit 1000); api.documents p95 ms up to 1533 (limit 800); api.search p95 ms up to 1503 (limit 1500); api.mentions p95 ms up to 1508 (limit 800); api.linkgraph p95 ms up to 1521 (limit 1500)

## S3 — Big wiki

| Level | Result | Edit seen p95 | Edit ack p95 | Page open p95 | Slowest API p95 | Wiki resp. p95 | Save to host p95 | Memory peak | Per wiki process | CPU p95 | Errors | Lost edits (worst run) |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1000 pages, 1000 commits | ✅ 3/3 | – | 44.7 ms | 90.8 ms | 547 ms | 3.8 ms | – | 463 MB | 206 MB | 0.2 | 0/138 | 0 |
| 5000 pages, 5000 commits | ❌ 0/3 | – | 717 ms | 1237 ms | 5268 ms | 132 ms | – | 612 MB | 441 MB | 1.8 | 0/136 | 0 |

- 5000 pages, 5000 commits failed: edit ack p95 ms up to 752 (limit 500); page open p95 ms up to 1420 (limit 1000); api.documents p95 ms up to 2022 (limit 800); api.search p95 ms up to 5637 (limit 1500); api.mentions p95 ms up to 975 (limit 800)
- 1000 pages, 1000 commits: first open of the wiki 3695 ms, backlinks ready 63.3 ms, rename of a page with 200+ backlinks 1012 ms
- 5000 pages, 5000 commits: first open of the wiki 8815 ms, backlinks ready 242 ms, rename of a page with 200+ backlinks 4698 ms

## S4 — Many wikis

| Level | Result | Edit seen p95 | Edit ack p95 | Page open p95 | Slowest API p95 | Wiki resp. p95 | Save to host p95 | Memory peak | Per wiki process | CPU p95 | Errors | Lost edits (worst run) |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 wiki open | ✅ 2/3 | – | 56 ms | 95 ms | 119 ms | 20.1 ms | – | 408 MB | 322 MB | 0.3 | 0/31 | 0 |
| 5 wikis open | ❌ 0/3 | – | 2068 ms | 1278 ms | 1784 ms | 289 ms | – | 1640 MB | 348 MB | 1.3 | 0/155 | 0 |
| 10 wikis open | ❌ 0/3 | – | 8774 ms | 4544 ms | 9475 ms | 935 ms | – | 3195 MB | 352 MB | 2 | 2/260 | 0 |
| 20 wikis open | ❌ 0/1 | – | 34703 ms | 20682 ms | 19192 ms | 26.3 ms | – | 4095 MB | 215 MB | 2 | 131/238 | 68 |
| error | ❌ documents 503 | | | | | | | | | | | |

- 5 wikis open failed: edit ack p95 ms up to 3167 (limit 500); page open p95 ms up to 2364 (limit 1000); doubled.server 26; api.documents p95 ms up to 1046 (limit 800); api.mentions p95 ms up to 2576 (limit 800); doubled.server 27; api.search p95 ms up to 1784 (limit 1500)
- 10 wikis open failed: edit ack p95 ms up to 9436 (limit 500); page open p95 ms up to 8118 (limit 1000); wiki responsiveness p95 ms up to 1106 (limit 400); api.mentions p95 ms up to 10030 (limit 800); api.search p95 ms up to 9475 (limit 1500); api.documents p95 ms up to 5244 (limit 800); api.linkgraph p95 ms up to 9564 (limit 1500); doubled.server 130; api.backlinks p95 ms up to 2170 (limit 1500); errors 2/336; errors 32/260; doubled.server 82; processes killed for memory: 2; memory 4051 MB > 3482 MB
- 20 wikis open failed: edit ack p95 ms up to 34703 (limit 500); page open p95 ms up to 20682 (limit 1000); cold open ms up to 64183 (limit 8000); api.backlinks p95 ms up to 15689 (limit 1500); api.search p95 ms up to 18250 (limit 1500); api.mentions p95 ms up to 1009 (limit 800); api.documents p95 ms up to 19192 (limit 800); api.linkgraph p95 ms up to 4528 (limit 1500); errors 131/238; lost.server 68; doubled.server 182; processes killed for memory: 8; wiki processes restarted: 9; memory 4095 MB > 3482 MB

## S5 — Drafts

| Level | Result | Edit seen p95 | Edit ack p95 | Page open p95 | Slowest API p95 | Wiki resp. p95 | Save to host p95 | Memory peak | Per wiki process | CPU p95 | Errors | Lost edits (worst run) |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 draft in use | ✅ 3/3 | – | 58.8 ms | 126 ms | 88.3 ms | 38.3 ms | – | 613 MB | 353 MB | 0.4 | 0/36 | 0 |
| 5 drafts in use | ❌ 0/3 | – | 58.6 ms | 127 ms | 81.5 ms | 41 ms | – | 1279 MB | 357 MB | 0.5 | 0/36 | 0 |
| 10 drafts in use | ❌ 0/3 | – | 69.2 ms | 103 ms | 423 ms | 78.5 ms | – | 2104 MB | 365 MB | 0.7 | 0/36 | 0 |
| 20 drafts in use | ❌ 0/3 | – | 96.2 ms | 526 ms | 94.9 ms | 282 ms | – | 3506 MB | 368 MB | 0.9 | 0/36 | 0 |

- 5 drafts in use failed: doubled.server 84; doubled.server 79; doubled.server 81
- 10 drafts in use failed: doubled.server 84; doubled.server 79; doubled.server 82
- 20 drafts in use failed: wiki responsiveness p95 ms up to 492 (limit 400); doubled.server 84; server answered busy: 19 drafts in use, no room for more; memory 3569 MB > 3482 MB; doubled.server 79; server answered busy: 18 drafts in use, no room for more; api.documents p95 ms up to 1415 (limit 800); doubled.server 81; server answered busy: 17 drafts in use, no room for more; memory 3506 MB > 3482 MB
- 1 draft in use: about 177 MB per draft process, a draft's first open 2610 ms (median)
- 5 drafts in use: about 198 MB per draft process, a draft's first open 2795 ms (median)
- 10 drafts in use: about 215 MB per draft process, a draft's first open 21.5 ms (median)
- 20 drafts in use: about 218 MB per draft process, a draft's first open 22.5 ms (median), publish 1764 ms

## S6 — Git under load

| Level | Result | Edit seen p95 | Edit ack p95 | Page open p95 | Slowest API p95 | Wiki resp. p95 | Save to host p95 | Memory peak | Per wiki process | CPU p95 | Errors | Lost edits (worst run) |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| delay-0 | ✅ 3/3 | – | 38 ms | 94.3 ms | 494 ms | 22.5 ms | 67.8 s | 455 MB | 358 MB | 0.3 | 0/345 | 0 |
| delay-500 | ❌ 0/3 | – | 36.3 ms | 506 ms | 506 ms | 7.7 ms | 122 s | 472 MB | 382 MB | 0.2 | 0/345 | 0 |
| delay-3000 | ❌ 0/3 | – | 37.6 ms | 40.2 ms | 274 ms | 9.8 ms | 125 s | 482 MB | 385 MB | 0.2 | 0/346 | 0 |
| down-120 | ❌ 0/3 | – | 38.3 ms | 85.8 ms | 322 ms | 12.2 ms | 176 s | 453 MB | 384 MB | 0.3 | 0/345 | 0 |

- delay-500 failed: doubled.server 133; doubled.server 131; save to host p95 s up to 125 (limit 120); doubled.server 137
- delay-3000 failed: doubled.server 133; save to host p95 s up to 139 (limit 120); doubled.server 131; doubled.server 138
- down-120 failed: doubled.server 133; doubled.server 131; doubled.server 138

