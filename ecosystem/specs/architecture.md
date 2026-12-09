# CMS extension architecture decisions

## Catalog and installed state

The distribution catalog is a static versioned document. CMS installation
state remains in the authenticated management API. Studio may read a catalog
configured by its operator and join entries to installed packages by kind and
key. Browse requests do not install packages or execute extension code.

A catalog entry identifies one package release. The artifact digest is stored
in the catalog or in detached release metadata. A ZIP can be checked before
extraction and its kind before registration. Trust starts at the configured
catalog or the independently verified release record. A calculated digest
alone identifies bytes and supplies no publisher authentication.

## Package boundaries

The expansion workstream uses independent package directories in
`ecosystem/packages`, with their own versions, dependencies, tests, licenses
and distributable ZIPs. This allows a review branch on the existing CMS
repository while preserving a clean path to standalone distribution.
Field Notes and Contact Form keep their independent repositories. Studio
remains in CMS Example. A release can be prepared without creating public
repositories, tags, deployments or release assets.

## Registration and runtime

ZIP installation verifies and registers a distribution. Activation records
selection or enables integration. Runtime health, preview, serving and rollback
belong to separately verified operators or controllers. A theme must run in a
frontend process that reads published content through the delivery API.
A plugin runtime keeps its credentials outside the package and delegates
privileged operations to protected APIs. Shared bootstrap credentials remain
server-side.

Guarded plugin replacement pins the installed revision and both archive
digests. It checks candidate schema and connector readiness before an atomic
switch. Studio uses the guarded path for updates and offers replay of the
prior approved archive and settings for rollback. Runtime services and their
persistent data are deployed independently. The isolated theme controller
keeps preview, promotion and serving rollback separate from CMS activation.

## Blueprint dependency direction

A blueprint depends on portable CMS models, its theme and its plugins.
Extensions have no dependency on a blueprint. The catalog can list compatible
versions once an integration check has exercised the site. Blueprint preview
and application must share validation rules and detect conflicts before writing
any data.
