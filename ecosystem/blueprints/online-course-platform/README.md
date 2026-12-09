# Online Course Platform

The fictional brand for this blueprint is **Signal School**. See [blueprint.json](blueprint.json) for versioned extensions, public demo entries, configuration, setup, validation and recovery. The illustrated WebP is original fixture artwork included in this archive.

Run the bundled installer in `runtime/cli.mjs` with `blueprint.json`. Use a disposable CMS instance with the listed release versions active and fixture credentials in the environment.

```sh
node runtime/cli.mjs validate blueprint.json
node runtime/cli.mjs preview blueprint.json
node runtime/cli.mjs apply blueprint.json --publish-demo
```

Copy `course-site.example.json` and configure the Academy, Memberships,
Subscriptions, and Learning Management origins. Create the `silver`
Memberships tier and the matching sandbox billing plan before joining.
Set the same public site origin in Subscriptions, whose hosted checkout
returns to `/checkout/return`. Set `B04_SUBSCRIPTION_BEARER` to the
Subscriptions operator credential and `B04_REFERENCE_SECRET` to a
distinct private value of at least 32 URL-safe characters. Keep the
reference secret stable for this site. Configure the Learning Management
connector to use the same Memberships service. Run the bundled adapter
with Node 24 or later.

```sh
node runtime/course-site.mjs course-site.example.json
```

Issue a CMS session for a fixture learner through the existing identity
API and continue at `/member/sign-in`. Use `/member/join` to start
checkout for the configured plan and the verified learner. A verified
test settlement grants the tier. At `/learn`, enroll, complete the
listening lesson, pass the quiz, and open the private completion
certificate. Course access and progress stay behind current membership.
An issued certificate remains available to its owner when the plan ends.
The same learner can start a new checkout after the previous subscription
ends and its revocation is recorded. Use the matching Subscriptions package
with this archive.

The course workspace links to the optional Field Audio Fundamentals
workbook. This is a separate one-time sandbox purchase. Configure the
`materials` origins in `course-site.example.json` and set
`B04_PAYMENTS_BEARER` to the dedicated Payments integration credential.
Run Commerce in simple pricing mode, configure the workbook SKU's stock,
and point Payments at that Commerce instance. Use the same public origin
for hosted return links. Install the included fictional workbook in
Digital Downloads' private file directory and configure
`download-files.example.json` as its file map. Keep the directory and files
private. Use the package's direct order delivery mode for this assembly.

The return page links to private order history. A payment verified by
Payments enables the buyer's receipt link, with the exact product and SKU
checked again by Digital Downloads. Course membership expiry does not
affect a separate workbook purchase. A confirmed full refund revokes the
download.

Store complete lessons and quiz answers in Learning Management. The
public CMS entries contain course outlines and safe lesson previews. The
acceptance fixture uses only a local Stripe protocol simulation.
Production identity provisioning remains deployment configuration.
