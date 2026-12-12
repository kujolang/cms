# Learning Management

Publish a course outline through Kujo CMS and keep the authored lesson bodies, quiz answers, progress and completion certificates in a private connector. Enrollment uses current CMS identity sessions. A course can be free or require an active entitlement from the Memberships connector.

## Install

Run `npm test` and `npm run package`. Verify the versioned ZIP and detached receipt from the CMS repository with `node ecosystem/scripts/package-release.mjs verify <archive> <release.json>`. Upload the ZIP in Studio or through `scripts/cms-extensions.sh plugin:install-zip`.

Set `LEARNING_CMS_ORIGIN` and a distinct status credential `LEARNING_STATUS_BEARER` of at least 32 characters. Configure `LEARNING_MEMBERSHIPS_ORIGIN` only when supporting membership-gated courses. Use the same CMS instance for both services. Start the connector with `npm start`; the local port is 4333. Use protected HTTPS ingress and rate limits for production. Configure the connector origin as plugin `settings.service_url` and give CMS the matching `CMS_PLUGIN_LEARNING_MANAGEMENT_BEARER`. Activate after checking readiness.

## Author a course

Create the `course` content type if needed, then use [the example](examples/course.json) to create a draft through the CMS entry API. Keep only public metadata in `meta.learning`. It declares ordered modules and lesson titles and whether each lesson requires a quiz. Empty `tiers` permits free enrollment. A nonempty list requires any configured active tier from Memberships. The connector rechecks eligibility before serving private lessons or accepting progress.

A CMS operator with `learning.manage` authors a lesson under its module's lesson key using `POST /v1/admin/courses/:slug/lessons/:key` and `{expected_version,body,quiz}`. Use version 0 initially and the latest version for an edit. An authored quiz uses a passing percentage and multiple-choice questions with option lists and a zero-based correct index. [The example quiz](examples/quiz-lesson.json) is fictitious. Publish the course through the normal CMS workflow once its lessons are ready.

## Enroll and complete

Set `LEARNING_URL` and `CMS_SESSION_TOKEN` for the CLI. Anonymous readers can see the current published outline but cannot enroll or read lesson bodies. Learners enroll using their own CMS sessions and submit one zero-based answer per question. Answers are graded on the server. A passing quiz or explicit completion of a lesson without a quiz requirement records progress against that authored lesson version. If a previously optional quiz becomes required, only a recorded pass for the current authored version satisfies the new outline. Certificates already earned remain tied to their original snapshot.

```sh
npm run --silent cli -- GET /v1/courses
npm run --silent cli -- POST /v1/courses/harbor-woodworking/enroll
npm run --silent cli -- GET /v1/courses/harbor-woodworking/lessons/introduction
npm run --silent cli -- POST /v1/courses/harbor-woodworking/lessons/introduction/quiz answers.json
npm run --silent cli -- POST /v1/courses/harbor-woodworking/certificate
```

| Route | Operation |
| --- | --- |
| GET `/v1/courses`, GET `/v1/courses/:slug` | Public published course outline |
| POST `/v1/courses/:slug/enroll` | Enroll the authenticated member or free-course learner |
| GET `/v1/courses/:slug/lessons/:key` | Read an authorized lesson and quiz without answer keys |
| POST `/v1/courses/:slug/lessons/:key/quiz` | Submit `{expected_version,answers}` |
| POST `/v1/courses/:slug/lessons/:key/complete` | Complete a non-quiz lesson with `{expected_version}` |
| GET `/v1/courses/:slug/progress` | Read versioned progress and recent attempts |
| POST `/v1/courses/:slug/certificate` | Issue or retrieve the learner's current completion certificate |
| GET `/v1/certificates/:id` | Read the account's earned certificate. Add `format=html` for printable HTML |
| GET or POST `/v1/admin/courses/:slug/lessons/:key` | Inspect or update a protected authored lesson |
| GET `/health`, GET `/v1/status` | Public readiness and protected aggregate status |

Earned certificates are private and remain available to their authenticated recipient after access to lessons expires. A certificate represents completion of the stored course snapshot. There is no public certificate lookup or accreditation claim.

The aggregate CMS Ability `plugin-learning_management/learning-status` requires `admin.settings`. Use a trusted server adapter to connect a frontend and keep learner session tokens out of browser artifacts. Render lesson text safely and keep member responses uncached. This connector provides JSON workflows and printable certificates. A visual course editor, instructor dashboard, payment capture and graded assignments other than multiple-choice quizzes are outside this release.

Back up the private SQLite database with SQLite's backup facility. Deactivation stops new enrollment and delivery. Read access to earned certificates and authorized lesson administration remains available. After building both the Memberships and Learning Management ZIPs, run `CMS_REPO=/path/to/cms npm run test:cms` to verify a disposable CMS instance with fictitious learners.

Authorized learner progress includes `next_lesson`, the first available incomplete lesson in course order, and `certificate_ready` for the current lesson revisions. A newly revised lesson can reappear as the next action without deleting an earlier issued certificate.

Learner progress includes per-module completion and unavailable lesson counts, plus `next_action` for the next lesson, required quiz, certificate or unavailable material. Attempt history accepts a course `lesson` and `result=passed|failed`. The default scope can filter attempts for lessons the learner previously took that have since left the outline. Use `scope=current` to show only attempts for lessons and revisions in the current outline. Use `limit`, `offset` and `next_offset` to page through attempts.

A paged operator response includes `truncated: true` when matches remain beyond the supported offset and `next_offset` is null. Narrow the filters to continue.

Certificate reads accept one `format` parameter. Choose `html` for a printable view or `json` for the structured receipt. JSON is the default.
