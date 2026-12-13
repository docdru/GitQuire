# GitQuire load test

Machine: GitQuire container limited to **2 CPUs / 4GB** (docker) on a host with 4 CPUs (AMD EPYC 7763 64-Core Processor); commit `d0df359`. Hold per level: 180 s, repeats: 3.

**Tested scale (2 vCPU / 4GB):** 20 people typing in one page, 25 people signed in to one wiki, a wiki of 1000 pages, 1 wiki open at once — each on its own, with no edit lost.

**Regressions against the last run:**
- s1 40 on one page: editPropagateP95 5397 → 8244
- s3 1000 pages, 1000 commits: pageOpenP95 88.3 → 150
- s3 1000 pages, 1000 commits: apiWorstP95 625 → 982
- s3 5000 pages, 5000 commits: editAckP95 463 → 1006
- s3 5000 pages, 5000 commits: pageOpenP95 822 → 1264
- s3 5000 pages, 5000 commits: apiWorstP95 3735 → 8446
- s4 5 wikis open: editAckP95 1174 → 1881
- s4 5 wikis open: pageOpenP95 594 → 1122
- s4 5 wikis open: apiWorstP95 587 → 1133
- s4 10 wikis open: pageOpenP95 1385 → 2767
- s4 20 wikis open: editAckP95 5358 → 8465
- s4 20 wikis open: pageOpenP95 6184 → 8120
- s5 1 draft in use: passed before, fails now
- s5 10 drafts in use: pageOpenP95 54.1 → 1274
- s5 10 drafts in use: apiWorstP95 54.1 → 198
- s5 20 drafts in use: apiWorstP95 166 → 256

## S0 — Idle footprint

| Level | Result | Edit seen p95 | Edit ack p95 | Page open p95 | Slowest API p95 | Wiki resp. p95 | Save to host p95 | Memory peak | Per wiki process | CPU p95 | Errors | Lost edits (worst run) |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 100 pages | ✅ 3/3 | – | – | – | – | – | – | 291 MB | 220 MB | 0 | 0/0 | 0 |
| 5000 pages | ✅ 3/3 | – | – | – | – | – | – | 531 MB | 447 MB | 1.4 | 0/0 | 0 |

- 100 pages: server start 760 ms, front door alone 122 MB, first open of the wiki 3236 ms, wake after sleep 1864 ms
- 5000 pages: server start 759 ms, front door alone 122 MB, first open of the wiki 11334 ms, wake after sleep 5883 ms

## S1 — One page, many editors

| Level | Result | Edit seen p95 | Edit ack p95 | Page open p95 | Slowest API p95 | Wiki resp. p95 | Save to host p95 | Memory peak | Per wiki process | CPU p95 | Errors | Lost edits (worst run) |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 2 on one page | ✅ 3/3 | 1.9 ms | 7.8 ms | – | – | 4.5 ms | 2 s | 301 MB | 227 MB | 0.1 | 0/0 | 0 |
| 5 on one page | ✅ 3/3 | 3.3 ms | 9.5 ms | – | – | 6.2 ms | 0 s | 360 MB | 285 MB | 0.1 | 0/0 | 0 |
| 10 on one page | ✅ 3/3 | 4.6 ms | 12.6 ms | – | – | 7.8 ms | 2 s | 387 MB | 307 MB | 0.2 | 0/0 | 0 |
| 20 on one page | ✅ 3/3 | 15.7 ms | 28.1 ms | – | – | 17.6 ms | 2 s | 400 MB | 318 MB | 0.5 | 0/0 | 0 |
| 40 on one page | ❌ 0/3 | 8244 ms | 1380 ms | – | – | 5252 ms | 2 s | 505 MB | 384 MB | 1.2 | 0/0 | 0 |

- 40 on one page failed: edit propagate p95 ms up to 10815 (limit 500); edit propagate p99 ms up to 15863 (limit 1500); edit ack p95 ms up to 2039 (limit 500); wiki responsiveness p95 ms up to 7658 (limit 400); edits not seen within 30 s: 12; edits not seen within 30 s: 4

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
| 10 people | ✅ 3/3 | – | 46.8 ms | 71.8 ms | 151 ms | 7.6 ms | – | 453 MB | 368 MB | 0.3 | 0/139 | 0 |
| 25 people | ✅ 3/3 | – | 39.3 ms | 65.7 ms | 542 ms | 12.3 ms | – | 464 MB | 373 MB | 0.3 | 0/345 | 0 |
| 50 people | ❌ 0/3 | – | 41.6 ms | 1073 ms | 1143 ms | 16.2 ms | – | 487 MB | 390 MB | 0.5 | 0/678 | 0 |

- 50 people failed: page open p95 ms up to 1176 (limit 1000); api.documents p95 ms up to 1256 (limit 800); api.mentions p95 ms up to 1254 (limit 800)

## S3 — Big wiki

| Level | Result | Edit seen p95 | Edit ack p95 | Page open p95 | Slowest API p95 | Wiki resp. p95 | Save to host p95 | Memory peak | Per wiki process | CPU p95 | Errors | Lost edits (worst run) |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1000 pages, 1000 commits | ✅ 3/3 | – | 64.9 ms | 150 ms | 982 ms | 14.5 ms | – | 462 MB | 370 MB | 0.3 | 0/138 | 0 |
| 5000 pages, 5000 commits | ❌ 0/3 | – | 1006 ms | 1264 ms | 8446 ms | 391 ms | – | 620 MB | 502 MB | 1.8 | 0/134 | 0 |

- 5000 pages, 5000 commits failed: edit ack p95 ms up to 1256 (limit 500); page open p95 ms up to 2386 (limit 1000); api.documents p95 ms up to 1768 (limit 800); api.search p95 ms up to 10785 (limit 1500); wiki responsiveness p95 ms up to 615 (limit 400); api.mentions p95 ms up to 1734 (limit 800); api.linkgraph p95 ms up to 2092 (limit 1500)
- 1000 pages, 1000 commits: first open of the wiki 4729 ms, backlinks ready 80.6 ms, rename of a page with 200+ backlinks 1515 ms
- 5000 pages, 5000 commits: first open of the wiki 11875 ms, backlinks ready 329 ms, rename of a page with 200+ backlinks 7777 ms

## S4 — Many wikis

| Level | Result | Edit seen p95 | Edit ack p95 | Page open p95 | Slowest API p95 | Wiki resp. p95 | Save to host p95 | Memory peak | Per wiki process | CPU p95 | Errors | Lost edits (worst run) |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 wiki open | ✅ 3/3 | – | 44.4 ms | 68.9 ms | 55.1 ms | 5.4 ms | – | 403 MB | 349 MB | 0.2 | 0/32 | 0 |
| 5 wikis open | ❌ 0/3 | – | 1881 ms | 1122 ms | 1133 ms | 72.6 ms | – | 1643 MB | 350 MB | 1.1 | 0/156 | 0 |
| 10 wikis open | ❌ 0/3 | – | 3404 ms | 2767 ms | 1558 ms | 366 ms | – | 3209 MB | 354 MB | 1.9 | 0/307 | 0 |
| 20 wikis open | ❌ 0/2 | – | 8465 ms | 8120 ms | 5293 ms | 275 ms | – | 3639 MB | 364 MB | 2 | 3/386 | 0 |
| error | ❌ documents 503 | | | | | | | | | | | |

- 5 wikis open failed: edit ack p95 ms up to 2087 (limit 500); page open p95 ms up to 1684 (limit 1000); doubled.server 26; api.documents p95 ms up to 1433 (limit 800); api.mentions p95 ms up to 1775 (limit 800); doubled.server 27; doubled.server 28
- 10 wikis open failed: edit ack p95 ms up to 4112 (limit 500); page open p95 ms up to 6391 (limit 1000); doubled.server 130; wiki responsiveness p95 ms up to 503 (limit 400); api.documents p95 ms up to 2623 (limit 800); api.mentions p95 ms up to 3707 (limit 800); api.search p95 ms up to 2900 (limit 1500); api.linkgraph p95 ms up to 4709 (limit 1500); doubled.server 140
- 20 wikis open failed: edit ack p95 ms up to 8465 (limit 500); page open p95 ms up to 8120 (limit 1000); api.search p95 ms up to 5019 (limit 1500); api.documents p95 ms up to 3641 (limit 800); api.linkgraph p95 ms up to 4974 (limit 1500); errors 2/277; doubled.server 260; server answered busy: 11 wikis open, no room for more; memory 3575 MB > 3482 MB; api.mentions p95 ms up to 5293 (limit 800); errors 3/386; memory 3639 MB > 3482 MB

## S5 — Drafts

| Level | Result | Edit seen p95 | Edit ack p95 | Page open p95 | Slowest API p95 | Wiki resp. p95 | Save to host p95 | Memory peak | Per wiki process | CPU p95 | Errors | Lost edits (worst run) |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 draft in use | ❌ 1/3 | – | 53.2 ms | 91.8 ms | 67 ms | 11.6 ms | – | 625 MB | 360 MB | 0.3 | 0/36 | 0 |
| 5 drafts in use | ❌ 0/3 | – | 47 ms | 65.3 ms | 47.6 ms | 34 ms | – | 1360 MB | 364 MB | 0.5 | 0/36 | 0 |
| 10 drafts in use | ❌ 0/3 | – | 45.1 ms | 1274 ms | 198 ms | 33.4 ms | – | 2279 MB | 366 MB | 0.6 | 0/36 | 0 |
| error | ❌ sync timeout area-4/Topic 00194 | | | | | | | | | | | |
| 20 drafts in use | ❌ 0/2 | – | 58.5 ms | 768 ms | 256 ms | 183 ms | – | 3601 MB | 402 MB | 0.9 | 0/36 | 0 |

- 1 draft in use failed: page open p95 ms up to 1091 (limit 1000); doubled.server 78; doubled.server 79
- 5 drafts in use failed: doubled.server 84; doubled.server 79; doubled.server 82
- 10 drafts in use failed: page open p95 ms up to 2970 (limit 1000); doubled.server 84; doubled.server 79; doubled.server 82
- 20 drafts in use failed: doubled.server 79; server answered busy: 18 drafts in use, no room for more; memory 3601 MB > 3482 MB; doubled.server 81; server answered busy: 17 drafts in use, no room for more; memory 3516 MB > 3482 MB
- 1 draft in use: about 233 MB per draft process, a draft's first open 2644 ms (median)
- 5 drafts in use: about 224 MB per draft process, a draft's first open 2484 ms (median)
- 10 drafts in use: about 231 MB per draft process, a draft's first open 10.2 ms (median)
- 20 drafts in use: about 228 MB per draft process, a draft's first open 14.9 ms (median), publish 6916 ms

## S6 — Git under load

| Level | Result | Edit seen p95 | Edit ack p95 | Page open p95 | Slowest API p95 | Wiki resp. p95 | Save to host p95 | Memory peak | Per wiki process | CPU p95 | Errors | Lost edits (worst run) |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| delay-0 | ✅ 3/3 | – | 36.4 ms | 71.6 ms | 497 ms | 8.3 ms | 63.5 s | 452 MB | 363 MB | 0.3 | 0/345 | 0 |
| delay-500 | ❌ 0/3 | – | 35.7 ms | 506 ms | 505 ms | 10.8 ms | 65.2 s | 471 MB | 374 MB | 0.2 | 0/345 | 0 |
| delay-3000 | ❌ 0/3 | – | 36.3 ms | 35.7 ms | 197 ms | 5.8 ms | 131 s | 479 MB | 379 MB | 0.2 | 0/345 | 0 |
| down-120 | ❌ 0/3 | – | 38 ms | 47 ms | 398 ms | 7.2 ms | 190 s | 486 MB | 380 MB | 0.2 | 0/345 | 0 |

- delay-500 failed: doubled.server 133; doubled.server 131; doubled.server 137
- delay-3000 failed: doubled.server 133; save to host p95 s up to 133 (limit 120); doubled.server 131; doubled.server 138
- down-120 failed: doubled.server 133; doubled.server 131; doubled.server 138

