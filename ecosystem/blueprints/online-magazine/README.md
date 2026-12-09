# Online Magazine

The fictional brand for this blueprint is **Breakwater Quarterly**. See [blueprint.json](blueprint.json) for versioned extensions, public demo entries, configuration, setup, validation and recovery. The illustrated WebP is original fixture artwork included in this archive.

Run the bundled installer in `runtime/cli.mjs` with `blueprint.json`. Use a disposable CMS instance with the listed release versions active and fixture credentials in the environment.

```sh
node runtime/cli.mjs validate blueprint.json
node runtime/cli.mjs preview blueprint.json
node runtime/cli.mjs apply blueprint.json --publish-demo
```

Run the bundled site beside the activated Editorial theme, the Search plugin
and Newsletter. Set the approved public origin consistently across the three
services and copy `magazine-site.example.json` to a local configuration.

```sh
node runtime/magazine-site.mjs ./magazine-site.local.json
```

Open the first issue, then search the archive. Keyword searches use the
Search connector and return only published article results. The original
archive remains available while the search index is starting or unavailable.
Newsletter signup, confirmation and unsubscribe stay on the same public
origin. Use the Editorial Workflow workspace for private review.
