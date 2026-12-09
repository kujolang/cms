# Schema Builder

Validate and render portable JSON-LD for Article, Organization, Product, Event,
Course and LocalBusiness. The input is a structured configuration. Raw HTML
and arbitrary schema properties are outside the contract. Product prices
are exact decimal strings and event dates require calendar-valid ISO values.

```sh
npm test
npm run cli -- validate examples/article.json https://publication.example
npm run cli -- render examples/article.json https://publication.example
npm run package
```

Keep the configuration in published entry metadata under `structured_data`
or supply it from your reviewed theme configuration. Pass it to
`structuredData(configuration, siteOrigin)` for a plain object or
`jsonLdScript(configuration, siteOrigin)` for escaped script markup. Use
an HTTPS origin when generating production metadata. Integrate the renderer
as trusted theme code and map it only to records already eligible for public
delivery. The package contains no administration credentials, external
connections, stored state or network service.

Register the ZIP with the CMS plugin upload route or extension CLI. This
package only renders when a trusted adapter imports it. Keep your prior
renderer or disable the adapter to roll back. Configuration remains ordinary
entry metadata when the plugin is inactive.
