# GitQuire load test

Machine: GitQuire container limited to **2 CPUs / 4GB** (docker) on a host with 4 CPUs (INTEL(R) XEON(R) PLATINUM 8573C); commit `b4c99a1`. Hold per level: 180 s, repeats: 3.

**Tested scale (2 vCPU / 4GB):** 20 people typing in one page, 25 people signed in to one wiki, a wiki of 1000 pages, 1 wiki open at once — each on its own, with no edit lost.

**Regressions against the last run:**
- s1 40 on one page: editPropagateP95 1308 → 10583
- s1 40 on one page: editAckP95 485 → 1590
- s2 25 people: pageOpenP95 79.1 → 140
- s3 1000 pages, 1000 commits: apiWorstP95 547 → 871
- s3 5000 pages, 5000 commits: apiWorstP95 5268 → 7678
- s4 20 wikis open: perWikiMb 215 → 362
- s5 1 draft in use: passed before, fails now
- s5 10 drafts in use: pageOpenP95 103 → 431
- s5 10 drafts in use: apiWorstP95 423 → 1067
- s5 20 drafts in use: pageOpenP95 526 → 2983
- s5 20 drafts in use: apiWorstP95 94.9 → 3189

## S0 — Idle footprint

| Level | Result | Edit seen p95 | Edit ack p95 | Page open p95 | Slowest API p95 | Wiki resp. p95 | Save to host p95 | Memory peak | Per wiki process | CPU p95 | Errors | Lost edits (worst run) |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 100 pages | ✅ 3/3 | – | – | – | – | – | – | 309 MB | 220 MB | 0 | 0/0 | 0 |
| 5000 pages | ✅ 3/3 | – | – | – | – | – | – | 543 MB | 459 MB | 1.3 | 0/0 | 0 |

- 100 pages: server start 758 ms, front door alone 121 MB, first open of the wiki 2782 ms, wake after sleep 1836 ms
- 5000 pages: server start 758 ms, front door alone 122 MB, first open of the wiki 10165 ms, wake after sleep 4987 ms

## S1 — One page, many editors

| Level | Result | Edit seen p95 | Edit ack p95 | Page open p95 | Slowest API p95 | Wiki resp. p95 | Save to host p95 | Memory peak | Per wiki process | CPU p95 | Errors | Lost edits (worst run) |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 2 on one page | ✅ 3/3 | 1.8 ms | 6.9 ms | – | – | 5 ms | 2 s | 301 MB | 227 MB | 0.1 | 0/0 | 0 |
| 5 on one page | ✅ 3/3 | 1.9 ms | 9 ms | – | – | 5.4 ms | 2 s | 362 MB | 287 MB | 0.1 | 0/0 | 0 |
| 10 on one page | ✅ 3/3 | 4.4 ms | 12.3 ms | – | – | 7.8 ms | 2 s | 383 MB | 303 MB | 0.2 | 0/0 | 0 |
| 20 on one page | ✅ 3/3 | 17.3 ms | 28.7 ms | – | – | 13.6 ms | 2 s | 400 MB | 306 MB | 0.5 | 0/0 | 0 |
| 40 on one page | ❌ 0/3 | 10583 ms | 1590 ms | – | – | 4818 ms | 13.4 s | 478 MB | 389 MB | 1.2 | 0/0 | 0 |

- 40 on one page failed: edit propagate p95 ms up to 11219 (limit 500); edit propagate p99 ms up to 15761 (limit 1500); edit ack p95 ms up to 2351 (limit 500); wiki responsiveness p95 ms up to 6221 (limit 400); edits not seen within 30 s: 7; edits not seen within 30 s: 8; edits not seen within 30 s: 4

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
| 10 people | ✅ 3/3 | – | 61.1 ms | 83.1 ms | 334 ms | 24.3 ms | – | 446 MB | 362 MB | 0.3 | 0/138 | 0 |
| 25 people | ✅ 3/3 | – | 51.3 ms | 140 ms | 714 ms | 11.5 ms | – | 462 MB | 374 MB | 0.4 | 0/345 | 0 |
| 50 people | ❌ 0/3 | – | 56.9 ms | 1517 ms | 1570 ms | 38.5 ms | – | 477 MB | 387 MB | 0.6 | 0/676 | 0 |

- 50 people failed: page open p95 ms up to 1607 (limit 1000); api.linkgraph p95 ms up to 1668 (limit 1500); api.documents p95 ms up to 1716 (limit 800); api.search p95 ms up to 1555 (limit 1500); api.mentions p95 ms up to 1570 (limit 800)

## S3 — Big wiki

| Level | Result | Edit seen p95 | Edit ack p95 | Page open p95 | Slowest API p95 | Wiki resp. p95 | Save to host p95 | Memory peak | Per wiki process | CPU p95 | Errors | Lost edits (worst run) |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1000 pages, 1000 commits | ✅ 3/3 | – | 69.3 ms | 140 ms | 871 ms | 9.3 ms | – | 459 MB | 206 MB | 0.3 | 0/138 | 0 |
| 5000 pages, 5000 commits | ❌ 0/3 | – | 784 ms | 1523 ms | 7678 ms | 311 ms | – | 617 MB | 502 MB | 1.8 | 0/136 | 0 |

- 5000 pages, 5000 commits failed: edit ack p95 ms up to 1025 (limit 500); api.documents p95 ms up to 2270 (limit 800); api.search p95 ms up to 8042 (limit 1500); page open p95 ms up to 2211 (limit 1000); api.mentions p95 ms up to 2091 (limit 800); api.linkgraph p95 ms up to 1971 (limit 1500)
- 1000 pages, 1000 commits: first open of the wiki 4675 ms, backlinks ready 78.7 ms, rename of a page with 200+ backlinks 1258 ms
- 5000 pages, 5000 commits: first open of the wiki 11623 ms, backlinks ready 309 ms, rename of a page with 200+ backlinks 7688 ms

## S4 — Many wikis

| Level | Result | Edit seen p95 | Edit ack p95 | Page open p95 | Slowest API p95 | Wiki resp. p95 | Save to host p95 | Memory peak | Per wiki process | CPU p95 | Errors | Lost edits (worst run) |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 wiki open | ✅ 2/3 | – | 38.6 ms | 38.6 ms | 29.3 ms | 5.3 ms | – | 409 MB | 339 MB | 0.2 | 0/30 | 0 |
| 5 wikis open | ❌ 0/3 | – | 1157 ms | 1192 ms | 786 ms | 129 ms | – | 1640 MB | 349 MB | 1.1 | 0/155 | 0 |
| 10 wikis open | ❌ 0/3 | – | 2794 ms | 2545 ms | 2964 ms | 178 ms | – | 3234 MB | 357 MB | 1.8 | 0/270 | 0 |
| 20 wikis open | ❌ 0/1 | – | 4550 ms | 6320 ms | 1755 ms | 173 ms | – | 3597 MB | 362 MB | 1.9 | 0/286 | 0 |
| error | ❌ documents 503 | | | | | | | | | | | |

- 5 wikis open failed: edit ack p95 ms up to 2030 (limit 500); page open p95 ms up to 1595 (limit 1000); doubled.server 26; api.mentions p95 ms up to 1444 (limit 800); doubled.server 27; memory 3499 MB > 3482 MB
- 10 wikis open failed: edit ack p95 ms up to 3259 (limit 500); page open p95 ms up to 5607 (limit 1000); api.mentions p95 ms up to 3003 (limit 800); doubled.server 130; api.documents p95 ms up to 1621 (limit 800); api.linkgraph p95 ms up to 3189 (limit 1500); api.search p95 ms up to 2964 (limit 1500); errors 48/250; doubled.server 84; processes killed for memory: 3; wiki processes restarted: 2; memory 3935 MB > 3482 MB
- 20 wikis open failed: edit ack p95 ms up to 4550 (limit 500); page open p95 ms up to 6320 (limit 1000); api.backlinks p95 ms up to 1526 (limit 1500); api.mentions p95 ms up to 1740 (limit 800); api.linkgraph p95 ms up to 1755 (limit 1500); doubled.server 260; server answered busy: 11 wikis open, no room for more; memory 3597 MB > 3482 MB

## S5 — Drafts

| Level | Result | Edit seen p95 | Edit ack p95 | Page open p95 | Slowest API p95 | Wiki resp. p95 | Save to host p95 | Memory peak | Per wiki process | CPU p95 | Errors | Lost edits (worst run) |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 draft in use | ❌ 1/3 | – | 75.7 ms | 105 ms | 78.2 ms | 33.7 ms | – | 638 MB | 361 MB | 0.4 | 0/36 | 0 |
| 5 drafts in use | ❌ 0/3 | – | 62.2 ms | 129 ms | 125 ms | 52.8 ms | – | 1356 MB | 363 MB | 0.5 | 0/36 | 0 |
| 10 drafts in use | ❌ 0/3 | – | 70 ms | 431 ms | 1067 ms | 84.1 ms | – | 2244 MB | 364 MB | 0.8 | 0/36 | 0 |
| error | ❌ sync timeout area-6/Topic 00106 | | | | | | | | | | | |
| 20 drafts in use | ❌ 0/2 | – | 93.1 ms | 2983 ms | 3189 ms | 408 ms | – | 3533 MB | 396 MB | 1 | 0/36 | 0 |

- 1 draft in use failed: doubled.server 78; doubled.server 79
- 5 drafts in use failed: doubled.server 84; doubled.server 78; api.search p95 ms up to 1611 (limit 1500); doubled.server 82
- 10 drafts in use failed: doubled.server 84; page open p95 ms up to 2777 (limit 1000); doubled.server 78; api.documents p95 ms up to 1767 (limit 800); api.search p95 ms up to 2080 (limit 1500); doubled.server 81
- 20 drafts in use failed: page open p95 ms up to 2983 (limit 1000); wiki responsiveness p95 ms up to 408 (limit 400); api.linkgraph p95 ms up to 2757 (limit 1500); doubled.server 77; server answered busy: 19 drafts in use, no room for more; memory 3533 MB > 3482 MB; draft first open ms up to 12202 (limit 8000); api.search p95 ms up to 3189 (limit 1500); api.mentions p95 ms up to 1056 (limit 800); doubled.server 80; server answered busy: 17 drafts in use, no room for more; memory 3519 MB > 3482 MB
- 1 draft in use: about 230 MB per draft process, a draft's first open 2618 ms (median)
- 5 drafts in use: about 230 MB per draft process, a draft's first open 2716 ms (median)
- 10 drafts in use: about 233 MB per draft process, a draft's first open 18.7 ms (median)
- 20 drafts in use: about 226 MB per draft process, a draft's first open 27.6 ms (median), publish 6956 ms

## S6 — Git under load

| Level | Result | Edit seen p95 | Edit ack p95 | Page open p95 | Slowest API p95 | Wiki resp. p95 | Save to host p95 | Memory peak | Per wiki process | CPU p95 | Errors | Lost edits (worst run) |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| delay-0 | ✅ 3/3 | – | 41.2 ms | 75.4 ms | 594 ms | 9.6 ms | 68.8 s | 440 MB | 353 MB | 0.3 | 0/345 | 0 |
| delay-500 | ❌ 0/3 | – | 41 ms | 507 ms | 506 ms | 14.4 ms | 69 s | 459 MB | 363 MB | 0.2 | 0/345 | 0 |
| delay-3000 | ❌ 0/3 | – | 41.2 ms | 53.2 ms | 307 ms | 8.7 ms | 78.8 s | 462 MB | 367 MB | 0.2 | 0/345 | 0 |
| down-120 | ❌ 0/3 | – | 43 ms | 60.2 ms | 391 ms | 15.7 ms | 184 s | 463 MB | 374 MB | 0.3 | 0/345 | 0 |

- delay-500 failed: doubled.server 133; doubled.server 131; doubled.server 137
- delay-3000 failed: doubled.server 133; doubled.server 131; save to host p95 s up to 127 (limit 120); doubled.server 138
- down-120 failed: doubled.server 133; doubled.server 131; doubled.server 136

