# SEO Toolkit

Analyze published site copy, metadata and Markdown links using the CMS delivery
API. The toolkit reports recommendations, repeated titles, copy flags and
related links based on shared terms. Optional checks use short, bounded HEAD
requests to common public content routes on the configured site origin.

```sh
npm test
npm run cli -- audit http://127.0.0.1:4200 http://127.0.0.1:4310 --probe
npm run package
```

The audit reads at most 200 public entries and probes at most 30 eligible
same-origin paths. It skips drafts and noindex entries. Markdown inline
links and simple HTML anchors are supported. Redirects, failures and links
outside the known page set stay unchecked. Apply recommended edits with the
normal Studio SEO workspace or CMS SEO CLI. Run again after changes.

Pass `--discovery` to include the site's CMS header and footer links and
compare audited entries with the public sitemap. The check reads at most 200
links per chosen menu, eight child sitemap documents, and 1,000 locations
per document. Incomplete discovery suppresses orphan or sitemap conclusions
that depend on missing data. With `--probe`, the audit can confirm broken
same-origin navigation links and other safe public routes. It skips
administration, accounts, checkout, downloads, and external origins.

Pass `--localization LOCALIZATION_ORIGIN` to audit canonical translated pages
when a Localization connector uses the same CMS and public site. The audit
uses the connector's published and indexable route projection. It excludes
ambiguous or unavailable translations and continues to audit nontranslated
entries at their usual paths. With `--probe`, the audit can check localized
article and page links if the site's gateway forwards `HEAD` to Localization.

Use the browser-compatible `renderMetadata` export for plain-text templates.
Tokens are `{title}`, `{excerpt}`, `{site}` and `{section}`. Escape results using
the theme's normal HTML renderer before using them as text or attributes.
Use `--max-entries LIMIT` to choose a sample size from 1 to 200. The live audit reports its limit, rows collected, largest reported CMS total and whether totals stayed stable under `entry_coverage`. A truncated inventory suppresses orphan findings because unread pages could link to the sampled pages.

Operators can create previews by calling the CLI `render` with a template
and a values JSON file.

Install the ZIP with the CMS plugin route. The runtime is an explicitly
imported browser/Node library and CLI with no server, secrets, or persisted
operational data. Deactivation leaves existing CMS metadata untouched.

The audit flags duplicate descriptions and ignores self-links when checking
for orphans. If link extraction reaches its body or link limit, orphan advice
is suppressed and the report identifies the affected source count. Probing
reports redirects separately and shows eligible, attempted and unavailable
checks without following redirects.

Unavailable probe counts include network failures and inconclusive HTTP
results such as rate limits or service errors. Those links stay unchecked.
