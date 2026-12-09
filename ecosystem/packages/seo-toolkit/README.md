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

The audit reads at most 200 public entries and probes at most 30 same-origin
article and page paths. It skips drafts and noindex entries. Markdown inline
links and simple HTML anchors are supported. Redirects, failures and links
outside the known page set stay unchecked. Apply recommended edits with the
normal Studio SEO workspace or CMS SEO CLI. Run again after changes.

Use the browser-compatible `renderMetadata` export for plain-text templates.
Tokens are `{title}`, `{excerpt}`, `{site}` and `{section}`. Escape results using
the theme's normal HTML renderer before using them as text or attributes.
Operators can create previews by calling the CLI `render` with a template
and a values JSON file.

Install the ZIP with the CMS plugin route. The runtime is an explicitly
imported browser/Node library and CLI with no server, secrets, or persisted
operational data. Deactivation leaves existing CMS metadata untouched.
