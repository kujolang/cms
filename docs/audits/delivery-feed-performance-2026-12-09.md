# Sitemap and feed rendering performance

CMS now joins the formatted lines in each discovery document once. The renderer retains the same escaping, line order, blank lines and final newline.

Three alternating samples produced a sitemap and RSS feed from 1,400 synthetic content rows on Kujo 1.10.0 and Intel macOS. Against baseline 2be6ff651f3c5d40b8cbbc2f8af033e0bede8484, median rendering fell from 2,292.24 ms to 592.79 ms, a 74.1% reduction. All six results produced the same 751,694 bytes and matching sitemap and RSS SHA-256 hashes. Timing starts with rows already in memory.

All 40 contract checks and the full release gate passed, including sitemap and feed integrations, operational load, migration, backup and restore. The separate optional performance phase was disabled because the paired renderer workload measures this change directly.
