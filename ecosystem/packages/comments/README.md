# Comments

Install the digest-pinned plugin ZIP, configure its service URL and activate
it in CMS. Run `npm start` with a trusted `CMS_ORIGIN`, a private
`COMMENTS_DB`, and a loopback `COMMENTS_PORT` (4328 by default).
`COMMENTS_PARTICIPATION` accepts `signed_in` by default, `closed`, or a
specific `comments.*` permission from a CMS role. Use `comments.moderate`
for the protected moderation queue and decisions.

| Method and route | Operation |
| --- | --- |
| GET `/v1/comments/TYPE/SLUG` | Read the latest bounded approved thread for a published CMS entry |
| GET `/v1/comments/TYPE/SLUG/html` | Read an escaped nested HTML fragment |
| POST `/v1/comments/TYPE/SLUG` | Submit for moderation with a UUID request ID, text body and optional approved parent |
| GET `/v1/moderation?state=pending` | Read the private moderation queue |
| POST `/v1/moderation/COMMENT_ID` | Approve or hide with the latest version number |

The trusted site server uses Authorization with the current CMS user session
for submission and moderation. The protected endpoints require server-to-server
traffic. Pass the received HTML through your theme's trusted adapter, or fetch
the JSON and render the text as escaped text nodes. A published thread displays
the CMS display name. Email, account IDs and session tokens stay out of the
public response. Make the public display name clear before submission.

The connector checks published status at read and submission time, caps replies
at four levels and admissions at five comments per user per thirty minutes, and
rejects a filled `website` honeypot. An unapproved ancestor hides the full branch.
A repeated UUID and identical body return the existing receipt. Keep the
operator's private SQLite data with the same CMS instance for comment
ownership and moderation history.

Run `npm test` and `npm run package` under a supported Node version.

Reply eligibility checks the target comment's full approved ancestry directly. Replies stay available when a valid parent falls outside the bounded public thread projection, while hidden ancestors and comments belonging to another post are rejected.

The protected moderation list can target a CMS `entry` ID or comments posted before an epoch-millisecond `before` cutoff. Set `limit` and follow `next_offset`. Use `summary=true` for per-state counts within that entry/time scope and `ancestry=true` to identify whether each comment would be publicly eligible if approved.

The public JSON projection includes `truncated` when the oldest 200 approved comments and replies cannot represent the whole thread. The HTML fragment also displays the coverage limit.
