# Journal deployment controller

The CLI deploys the independently distributed Journal theme on a local Linux
Docker host. It retains the running prior frontend and leaves CMS content and
Studio available throughout a switch. The controller runs outside both CMS and
the theme. CMS registration, selection, and the public serving target have
separate state. Only a local operator with access to the private deployment
directory and Docker daemon can promote or roll back a frontend.

## Configure a local site

Install Node.js 22+, Python 3.9+, and Docker on a Linux host that can directly
reach its Docker bridge interfaces. Select a reviewed Node OCI image by
publisher digest, install it locally, and use its full local image ID
(`docker image inspect --format '{{.Id}}' IMAGE_REFERENCE`). The controller
never pulls an image. The Journal profile uses that image's Node, npm and shell,
the package's version 3 lockfile, and a zero-dependency source artifact.

Provision one internal Docker bridge for the theme and the intended CMS public
delivery origin. Use a dedicated bridge and the normal host-accessible bridge
gateway. Configure host firewall and ingress so the theme sees only services
it needs on that bridge. CMS administration stays firewalled and authenticated.
Provide the CMS delivery origin in `cms_url`, including the appropriate DNS name
or bridge address. Theme processes receive no CMS credentials.

Copy [the example configuration](config.example.json) to a private file.
Configure `state_dir` on the local Docker host filesystem. The CLI creates a
private `0700` state directory and refuses to share it with another site. Set
`site_url` to the canonical public frontend origin. The gateway listens on
`127.0.0.1` at `port` and can sit behind the operator's existing public ingress.
Set `preflight_text` to unique visible text from a published entry on the site's
home page. This verifies that the candidate renders actual content from the
intended CMS.

The Linux host connects to the container over the internal bridge. Docker can
leave host port publishing unavailable on a container attached solely to an
internal bridge. This adapter keeps that network boundary and does not publish
container ports or attach a second egress network. See the Docker Engine
[bridge gateway behavior](https://docs.docker.com/engine/network/port-publishing/#gateway-modes)
and [the host port failure case](https://github.com/moby/moby/discussions/53256).

## Prepare and promote a release

Obtain a Journal ZIP and detached metadata from the approved publisher or build
them from reviewed source. Confirm the digest against a trusted release record.
Use the same pinned ZIP when registering the package in Studio or with the CMS
[extension CLI](../../docs/extensions.md). Register it inactive until you have
reviewed the preview. Follow the
[Journal package instructions](../packages/journal-theme/README.md) for demo
content and CMS settings.

Run the following commands from the CMS checkout:

```sh
node ecosystem/deployment/deploy.mjs ./journal.local.json prepare ./journal-1.0.0.zip ./journal-1.0.0.release.json
node ecosystem/deployment/deploy.mjs ./journal.local.json preview "$RELEASE_SHA256"
node ecosystem/deployment/deploy.mjs ./journal.local.json status
```

The release tool matches the archived bytes against the detached record, validates
one portable theme manifest, and enforces compressed and expanded limits. The
extractor rejects unsafe paths, duplicate paths and non-regular files. The build
runs a clean offline install with lifecycle scripts disabled, then the package
tests and build, inside an OCI container with no network. The mounted source and
container root are read-only. Only temporary build files can be written. The
controller records the archive SHA-256, extracted tree SHA-256, builder image
and successful build timestamp. Files created by the build stay inside the
container because Journal serves its validated portable source directly.

The preview command creates a separate non-root, resource-bounded runtime on the
internal bridge. It verifies the homepage against the published content marker
and prints the preview URL. Review that URL from the Linux host. Remote operators
can use their authorized SSH tunnel. A preview receives no public gateway traffic.

Run the gateway in a separate local process. Its stable origin continues to serve
the current release until an operator explicitly promotes a digest:

```sh
node ecosystem/deployment/deploy.mjs ./journal.local.json serve
node ecosystem/deployment/deploy.mjs ./journal.local.json promote "$RELEASE_SHA256"
```

Promotion repeats preflight and atomically updates the routing record. Activate
the selected package in Studio at the same change window to apply that theme's
settings. Confirm the gateway renders the expected site. Studio keeps running on
its existing origin. Gateway requests support GET and HEAD. The gateway retains
the theme’s content security policy and keeps responses out of shared caches so
promotion and rollback take effect immediately.

## Recover or roll back

```sh
node ecosystem/deployment/deploy.mjs ./journal.local.json rollback "$PREVIOUS_SHA256"
node ecosystem/deployment/deploy.mjs ./journal.local.json discard
node ecosystem/deployment/deploy.mjs ./journal.local.json prune
```

Rollback requires the exact previous digest and repeats preflight. It swaps the
two serving candidates and preserves both ZIPs. Restore CMS theme selection
separately when necessary. Discard removes a preview without changing the active
route. Prune removes a superseded runtime before opening a further preview.
Inactive receipts and archives remain available locally. If the CLI stops
unexpectedly during a mutation, verify the recorded PID in `mutation.lock/pid`
is no longer active before removing that lock directory. Retain the state
directory and recover the labeled Docker runtimes before serving archived
artifacts after a host migration.

Docker owns persistent serving containers, while single-job isolated runners
such as Workcell terminate their workloads at the end of a run. This controller
uses Docker directly for that long-lived lifecycle. Workcell can independently
verify theme sources as a disposable build job.

## Verification scope

```sh
node --test ecosystem/deployment/*.test.mjs
```

The fixture tests use a replaceable engine and real HTTP listeners to verify the
routing switch, rollback, failure preservation, archive digest, mutated-tree
rejection, and private state. Docker command fixtures check the image pin,
network policy and label-scoped runtime cleanup. For live qualification on a Linux Docker host, run
the preparation, preview, promotion and rollback procedure with two distinct
approved Journal artifacts and the same seeded CMS. Record each preview URL,
published marker, build receipt, and stable gateway response. Live Docker
isolation and network connectivity require that host verification.
