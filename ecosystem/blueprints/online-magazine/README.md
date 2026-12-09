# Online Magazine

The fictional brand for this blueprint is **Breakwater Quarterly**. See [blueprint.json](blueprint.json) for versioned extensions, public demo entries, configuration, setup, validation and recovery. The illustrated WebP is original fixture artwork included in this archive.

Run the bundled installer in `runtime/cli.mjs` with `blueprint.json`. Use a disposable CMS instance with the listed release versions active and fixture credentials in the environment.

```sh
node runtime/cli.mjs validate blueprint.json
node runtime/cli.mjs preview blueprint.json
node runtime/cli.mjs apply blueprint.json --publish-demo
```

Open the first issue and verify issue navigation, article search, newsletter signup and editorial review.
