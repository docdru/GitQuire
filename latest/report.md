# GitQuire load test

Machine: GitQuire container limited to **2 CPUs / 4GB** (docker) on a host with 4 CPUs (AMD EPYC 7763 64-Core Processor); commit `ab874d9`. Hold per level: 180 s, repeats: 3.

**Tested scale (2 vCPU / 4GB):** 20 people typing in one page, 25 people signed in to one wiki, a wiki of 1000 pages, 1 wiki open at once, 1 draft in use — each on its own, with no edit lost.

**Regressions against the last run:**
- s1 40 on one page: editPropagateP95 310 → 5397
- s1 40 on one page: editAckP95 87.7 → 1122
- s1 40 on one page: passed before, fails now
- s3 1000 pages, 1000 commits: perWikiMb 211 → 377
- s4 5 wikis open: editAckP95 782 → 1174
- s4 20 wikis open: editAckP95 3947 → 5358
- s4 20 wikis open: pageOpenP95 2456 → 6184
- s4 20 wikis open: perWikiMb 254 → 367
- s5 5 drafts in use: apiWorstP95 37.7 → 479
- s5 20 drafts in use: pageOpenP95 592 → 1083
- s5 20 drafts in use: apiWorstP95 76.1 → 166
- s6 delay-0: apiWorstP95 343 → 620
- s6 delay-3000: apiWorstP95 86.1 → 243
- s6 down-120: apiWorstP95 139 → 311

## S0 — Idle footprint

| Level | Result | Edit seen p95 | Edit ack p95 | Page open p95 | Slowest API p95 | Wiki resp. p95 | Save to host p95 | Memory peak | Per wiki process | CPU p95 | Errors | Lost edits (worst run) |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 100 pages | ✅ 3/3 | – | – | – | – | – | – | 314 MB | 229 MB | 0.1 | 0/0 | 0 |
| 5000 pages | ✅ 3/3 | – | – | – | – | – | – | 544 MB | 447 MB | 1.4 | 0/0 | 0 |

- 100 pages: server start 760 ms, front door alone 133 MB, first open of the wiki 3429 ms, wake after sleep 1992 ms
- 5000 pages: server start 759 ms, front door alone 133 MB, first open of the wiki 12187 ms, wake after sleep 6255 ms

## S1 — One page, many editors

| Level | Result | Edit seen p95 | Edit ack p95 | Page open p95 | Slowest API p95 | Wiki resp. p95 | Save to host p95 | Memory peak | Per wiki process | CPU p95 | Errors | Lost edits (worst run) |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 2 on one page | ✅ 3/3 | 1.9 ms | 7 ms | – | – | 4.3 ms | 2 s | 325 MB | 237 MB | 0.1 | 0/0 | 0 |
| 5 on one page | ✅ 3/3 | 2 ms | 8.2 ms | – | – | 4.6 ms | 2 s | 386 MB | 289 MB | 0.1 | 0/0 | 0 |
| 10 on one page | ✅ 3/3 | 3.9 ms | 11.6 ms | – | – | 6.4 ms | 2 s | 407 MB | 308 MB | 0.2 | 0/0 | 0 |
| 20 on one page | ✅ 3/3 | 14.2 ms | 26 ms | – | – | 12.5 ms | 2 s | 425 MB | 326 MB | 0.4 | 0/0 | 0 |
| 40 on one page | ❌ 0/3 | 5397 ms | 1122 ms | – | – | 2254 ms | 2.1 s | 484 MB | 384 MB | 1.1 | 0/0 | 0 |

- 40 on one page failed: edit propagate p95 ms up to 5441 (limit 500); edit propagate p99 ms up to 9866 (limit 1500); edit ack p95 ms up to 1464 (limit 500); wiki responsiveness p95 ms up to 3651 (limit 400)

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
| 10 people | ✅ 3/3 | – | 45.3 ms | 73.7 ms | 198 ms | 9.7 ms | – | 470 MB | 366 MB | 0.3 | 0/139 | 0 |
| 25 people | ✅ 3/3 | – | 39.1 ms | 64.7 ms | 504 ms | 15.2 ms | – | 480 MB | 375 MB | 0.3 | 0/345 | 0 |
| 50 people | ❌ 0/3 | – | 46 ms | 1035 ms | 1195 ms | 23.7 ms | – | 498 MB | 392 MB | 0.5 | 0/678 | 0 |

- 50 people failed: page open p95 ms up to 1113 (limit 1000); api.documents p95 ms up to 1201 (limit 800); api.mentions p95 ms up to 1192 (limit 800)

## S3 — Big wiki

| Level | Result | Edit seen p95 | Edit ack p95 | Page open p95 | Slowest API p95 | Wiki resp. p95 | Save to host p95 | Memory peak | Per wiki process | CPU p95 | Errors | Lost edits (worst run) |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1000 pages, 1000 commits | ✅ 3/3 | – | 40.4 ms | 88.3 ms | 625 ms | 7.7 ms | – | 492 MB | 377 MB | 0.2 | 0/138 | 0 |
| 5000 pages, 5000 commits | ❌ 0/3 | – | 463 ms | 822 ms | 3735 ms | 116 ms | – | 628 MB | 434 MB | 1.8 | 0/137 | 0 |

- 5000 pages, 5000 commits failed: api.documents p95 ms up to 2099 (limit 800); api.search p95 ms up to 7596 (limit 1500); edit ack p95 ms up to 502 (limit 500); page open p95 ms up to 1497 (limit 1000); api.mentions p95 ms up to 1544 (limit 800)
- 1000 pages, 1000 commits: first open of the wiki 3277 ms, backlinks ready 61.5 ms, rename of a page with 200+ backlinks 827 ms
- 5000 pages, 5000 commits: first open of the wiki 7272 ms, backlinks ready 220 ms, rename of a page with 200+ backlinks 6965 ms

## S4 — Many wikis

| Level | Result | Edit seen p95 | Edit ack p95 | Page open p95 | Slowest API p95 | Wiki resp. p95 | Save to host p95 | Memory peak | Per wiki process | CPU p95 | Errors | Lost edits (worst run) |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 wiki open | ✅ 3/3 | – | 37.2 ms | 57.7 ms | 43.2 ms | 5.6 ms | – | 428 MB | 329 MB | 0.2 | 0/32 | 0 |
| 5 wikis open | ❌ 0/3 | – | 1174 ms | 594 ms | 587 ms | 58.1 ms | – | 1678 MB | 357 MB | 1.1 | 0/156 | 0 |
| 10 wikis open | ❌ 0/3 | – | 3259 ms | 1385 ms | 1459 ms | 192 ms | – | 3281 MB | 362 MB | 1.8 | 0/310 | 0 |
| 20 wikis open | ❌ 0/2 | – | 5358 ms | 6184 ms | 4296 ms | 210 ms | – | 3652 MB | 367 MB | 2 | 0/385 | 0 |
| error | ❌ documents 503 | | | | | | | | | | | |

- 5 wikis open failed: edit ack p95 ms up to 1300 (limit 500); doubled.server 26; api.mentions p95 ms up to 1113 (limit 800); doubled.server 27; doubled.server 28
- 10 wikis open failed: edit ack p95 ms up to 3458 (limit 500); page open p95 ms up to 3683 (limit 1000); api.mentions p95 ms up to 3095 (limit 800); doubled.server 130; api.documents p95 ms up to 1265 (limit 800); api.linkgraph p95 ms up to 3576 (limit 1500); doubled.server 140
- 20 wikis open failed: edit ack p95 ms up to 5358 (limit 500); page open p95 ms up to 6184 (limit 1000); doubled.server 260; server answered busy: 10 wikis open, no room for more; api.documents p95 ms up to 2525 (limit 800); api.mentions p95 ms up to 4093 (limit 800); api.search p95 ms up to 3462 (limit 1500); api.linkgraph p95 ms up to 4296 (limit 1500); server answered busy: 11 wikis open, no room for more; memory 3652 MB > 3482 MB

## S5 — Drafts

| Level | Result | Edit seen p95 | Edit ack p95 | Page open p95 | Slowest API p95 | Wiki resp. p95 | Save to host p95 | Memory peak | Per wiki process | CPU p95 | Errors | Lost edits (worst run) |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 draft in use | ✅ 3/3 | – | 36.1 ms | 61.1 ms | 66.5 ms | 11.1 ms | – | 642 MB | 364 MB | 0.3 | 0/36 | 0 |
| 5 drafts in use | ❌ 0/3 | – | 33.1 ms | 44 ms | 479 ms | 14.4 ms | – | 1298 MB | 367 MB | 0.4 | 0/36 | 0 |
| 10 drafts in use | ❌ 0/3 | – | 33.6 ms | 54.1 ms | 54.1 ms | 23.9 ms | – | 2333 MB | 369 MB | 0.5 | 0/36 | 0 |
| 20 drafts in use | ❌ 0/2 | – | 45.5 ms | 1083 ms | 166 ms | 134 ms | – | 3432 MB | 380 MB | 0.7 | 0/36 | 0 |
| error | ❌ sync timeout area-6/Topic 00106 | | | | | | | | | | | |

- 5 drafts in use failed: doubled.server 84; doubled.server 79; doubled.server 82
- 10 drafts in use failed: doubled.server 84; doubled.server 79; doubled.server 82
- 20 drafts in use failed: page open p95 ms up to 1083 (limit 1000); doubled.server 84; server answered busy: 17 drafts in use, no room for more; doubled.server 79; server answered busy: 16 drafts in use, no room for more
- 1 draft in use: about 240 MB per draft process, a draft's first open 2069 ms (median)
- 5 drafts in use: about 228 MB per draft process, a draft's first open 2125 ms (median)
- 10 drafts in use: about 222 MB per draft process, a draft's first open 13.7 ms (median)
- 20 drafts in use: about 229 MB per draft process, a draft's first open 48.4 ms (median), publish 1679 ms

## S6 — Git under load

| Level | Result | Edit seen p95 | Edit ack p95 | Page open p95 | Slowest API p95 | Wiki resp. p95 | Save to host p95 | Memory peak | Per wiki process | CPU p95 | Errors | Lost edits (worst run) |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| delay-0 | ✅ 3/3 | – | 44.3 ms | 75.8 ms | 620 ms | 9.1 ms | 62.7 s | 477 MB | 372 MB | 0.3 | 0/345 | 0 |
| delay-500 | ❌ 0/3 | – | 43.1 ms | 506 ms | 507 ms | 34.2 ms | 71 s | 491 MB | 380 MB | 0.3 | 0/345 | 0 |
| delay-3000 | ❌ 0/3 | – | 47.5 ms | 50.3 ms | 243 ms | 10.8 ms | 81.7 s | 498 MB | 381 MB | 0.3 | 0/345 | 0 |
| down-120 | ❌ 0/3 | – | 45.7 ms | 79.8 ms | 311 ms | 20.1 ms | 184 s | 489 MB | 383 MB | 0.3 | 0/345 | 0 |

- delay-500 failed: doubled.server 133; save to host p95 s up to 121 (limit 120); doubled.server 131; doubled.server 137
- delay-3000 failed: doubled.server 133; doubled.server 131; save to host p95 s up to 130 (limit 120); doubled.server 138
- down-120 failed: doubled.server 133; doubled.server 131; doubled.server 138

