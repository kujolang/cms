import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { activityPage, openAudit, summarizePage } from "../src/audit.mjs";

test("activity pages with cursor and exact filters, omitting raw audit data", async t => {
  const dir = await mkdtemp(join(tmpdir(), "cms-activity-unit-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, "fixture.sqlite");
  const writer = new DatabaseSync(path);
  writer.exec(`CREATE TABLE audit_log(id INTEGER PRIMARY KEY, created_at TEXT, ip TEXT, method TEXT, path TEXT,
    actor TEXT, action TEXT, status_code INTEGER, target_type TEXT, target_id TEXT, details_json TEXT);
    INSERT INTO audit_log VALUES
      (1,'today','address','POST','/secret','token:012345abcdef','entry.create',201,'entry','9','private details'),
      (2,'today','address','GET','/secret','anonymous','entry.create',401,'entry','8','private details'),
      (3,'<script>','address','POST','/secret','unknown email@example.test','media.remove',200,'media','very-private@example.test','private details');
  `);
  writer.close();
  const reader = openAudit(path);
  t.after(() => reader.close());
  const first = reader.list(new URLSearchParams({ action: "entry.create", limit: "1" }));
  assert.equal(first.records[0].id, 2);
  const next = reader.list(new URLSearchParams({ action: "entry.create", before: first.next_before }));
  assert.equal(next.records[0].id, 1);
  assert.equal(next.records[0].actor, "token:012345abcdef");
  const all = reader.list(new URLSearchParams());
  assert.equal(all.records[0].target_id, null);
  assert.match(all.records[0].actor, /^actor:/u);
  assert.doesNotMatch(JSON.stringify(all), /private|@example|secret/u);
  assert.match(activityPage(all, new URLSearchParams()), /&lt;script&gt;/u);
  assert.throws(() => reader.list(new URLSearchParams({ action: "' OR 1=1" })), /Invalid action/u);
  assert.deepEqual(reader.list(new URLSearchParams({ status: "4xx" })).records.map(({id}) => id),[2]);
  assert.deepEqual(reader.list(new URLSearchParams({ status: "201", action: "entry.create" })).records.map(({id}) => id),[1]);
  assert.throws(() => reader.list(new URLSearchParams("status=4xx&status=2xx")), {status:400});
  assert.throws(() => reader.list(new URLSearchParams({ status: "6xx" })), {status:400});
  assert.deepEqual(reader.list(new URLSearchParams({target_id:"8",method:"GET"})).records.map(({id,method})=>[id,method]),[[2,"GET"]]);
  assert.deepEqual(reader.list(new URLSearchParams({target_id:"8",method:"POST"})).records,[]);
  assert.deepEqual(reader.list(new URLSearchParams({through:"2"})).records.map(({id})=>id),[2,1]);
  const forward=reader.list(new URLSearchParams({after:"0",limit:"1"}));
  assert.equal(forward.checkpoint,1);
  assert.equal(forward.has_more,true);
  const html = activityPage(forward, new URLSearchParams({ after: "0", limit: "1", through: "3" }));
  assert.match(html, /after=1&amp;limit=1&amp;through=3.*Newer activity/u);
  assert.equal(summarizePage(reader.list(new URLSearchParams({ after: "2" }))).truncated, false);
  assert.deepEqual(reader.list(new URLSearchParams({after:forward.checkpoint})).records.map(({id})=>id),[2,3]);
  const aggregate=summarizePage(reader.list(new URLSearchParams({limit:"2"})));
  assert.equal(aggregate.truncated,true);
  assert.equal(aggregate.status_counts["4xx"],1);
  assert.doesNotMatch(JSON.stringify(aggregate),/private|@example|secret/u);
});
