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

The ZIP upgrade path preserves configured settings and activation. Schema
migration, typed compatibility checks, deployment promotion, and automatic
rollback require separate contracts and remain open in the mission ledger.

## Blueprint dependency direction

A blueprint depends on portable CMS models, its theme and its plugins.
Extensions have no dependency on a blueprint. The catalog can list compatible
versions once an integration check has exercised the site. Blueprint preview
and application must share validation rules and detect conflicts before writing
any data.
