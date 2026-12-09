# Software Company

The fictional brand for this blueprint is **Switchyard Metrics**. See [blueprint.json](blueprint.json) for versioned extensions, public demo entries, configuration, setup, validation and recovery. The illustrated WebP is original fixture artwork included in this archive.

Run the bundled installer in `runtime/cli.mjs` with `blueprint.json`. Use a disposable CMS instance with the listed release versions active and fixture credentials in the environment.

```sh
node runtime/cli.mjs validate blueprint.json
node runtime/cli.mjs preview blueprint.json
node runtime/cli.mjs apply blueprint.json --publish-demo
```

Visit the attributed landing URL and choose **Allow campaign measurement**
before requesting a demo. The gateway records only a configured campaign
event after that explicit choice, and it respects Global Privacy Control and
Do Not Track. A normal landing visit or demo submission works without
measurement. Validate the rendered metadata and template-based release notes.

## Serve demo requests and measure the campaign

Publish [`demo-form.example.json`](demo-form.example.json) through Forms
Builder's protected `POST /v1/admin/forms` endpoint. Set Forms Builder and
Analytics to the public origin in
[`software-site.example.json`](software-site.example.json). Configure the
Analytics allowlists for path `/page/software-company-about`, events
`page_view,demo_request`, and campaign `spring-launch`. Start the theme and
services, then start the bundled gateway with a fresh secret of at least 32
characters in `SOFTWARE_ATTRIBUTION_SECRET`.

```sh
node runtime/software-company-site.mjs software-site.example.json
```

Use Campaign Manager to make a link from the sample campaign configuration.
An eligible visit records an aggregate page view. The site uses a signed,
first-party campaign cookie scoped to the demo submission endpoint for
15 minutes. It has no visitor identifier and the site clears it after an
accepted demo request. Browsers that send Global Privacy Control or Do Not
Track receive no campaign cookie and produce no tracked events. Analytics
receives only the allowlisted campaign key, landing path, and event name.
Check counts using the private Analytics report and Campaign Manager.

Create the sample release announcement through Content Templates' preview
and draft workflow. Review the draft in CMS before publishing. Use fictional
contact details for demo requests and test without external analytics
providers.
