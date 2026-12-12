import assert from "node:assert/strict";
import test from "node:test";
import { openCommunity } from "../src/community.mjs";

const manager = { id: 1, permissions: ["community.manage"] };
const moderator = { id: 2, permissions: ["community.moderate"] };
const alice = { id: 3, username: "fixture-alice", permissions: [] };
const ben = { id: 4, display_name: "Fixture Ben", permissions: [] };
const groups = [
  { key: "common", name: "Common room", enabled: true, expected_version: 0, tiers: [] },
  { key: "gold-room", name: "Gold room", enabled: true, expected_version: 0, tiers: ["gold"] },
];

function fixture(t) {
  const store = openCommunity({ path: ":memory:" });
  t.after(() => store.close());
  for (const group of groups) store.setGroup(manager, group);
  return store;
}

test("group access requires an active qualifying membership and hides private identities", (t) => {
  const store = fixture(t);
  assert.deepEqual(store.groups([]), []);
  assert.equal(store.groups(["bronze"]).length, 1);
  assert.throws(() => store.create(alice, ["bronze"], "gold-room", { title: "A protected discussion", body: "Example text." }), { status: 404 });
  const topic = store.create(alice, ["gold"], "gold-room", { title: "A protected discussion", body: "Example text." });
  const detail = store.read(topic.id, ["gold"], 0);
  assert.equal(detail.posts[0].author, "fixture-alice");
  assert.equal(Object.hasOwn(detail.posts[0], "author_id"), false);
  assert.throws(() => store.read(topic.id, ["silver"], 0), { status: 404 });
  assert.throws(() => store.setGroup(moderator, { ...groups[1], expected_version: 1, enabled: false }), { status: 403 });
  store.setGroup(manager, { ...groups[1], expected_version: 1, enabled: false });
  assert.throws(() => store.read(topic.id, ["gold"], 0), { status: 404 });
});

test("reports are deduplicated and moderator actions are versioned and audited", (t) => {
  const store = fixture(t);
  const topic = store.create(alice, ["gold"], "common", { title: "Fixture discussion", body: "Original post." });
  const reply = store.reply(ben, ["bronze"], topic.id, { body: "Example reply." });
  const report = store.submitReport(alice, ["gold"], topic.id, { post_id: reply.id, reason: "off_topic" });
  assert.equal(store.submitReport(alice, ["gold"], topic.id, { post_id: reply.id, reason: "off_topic" }).id, report.id);
  assert.throws(() => store.moderatorQueue(ben, 0), { status: 403 });
  const issue = store.moderatorQueue(moderator, 0).at(0);
  assert.equal(issue.body, reply.body);
  store.moderate(moderator, "post", reply.id, { action: "hide", expected_version: issue.post_version });
  assert.equal(store.read(topic.id, ["gold"], 0).posts.length, 1);
  assert.throws(() => store.moderate(moderator, "post", reply.id, { action: "restore", expected_version: 1 }), { status: 409 });
  store.moderate(moderator, "thread", topic.id, { action: "lock", expected_version: issue.thread_version });
  assert.throws(() => store.reply(ben, ["bronze"], topic.id, { body: "Late reply." }), { status: 409 });
  store.moderate(moderator, "report", report.id, { action: "resolve", expected_version: issue.version });
  assert.equal(store.stats().open_reports, 0);
  assert.equal(store.audit(moderator, 0).at(0).action, "report.resolve");
});

test("only explicitly shared profiles appear on visible posts and stale edits cannot restore visibility", (t) => {
  const store = fixture(t);
  const topic = store.create(alice, ["gold"], "gold-room", { title: "Workshop", body: "A protected post." });
  const draft = { name: "Alice", bio: "Paper maker", shared: false, expected_version: 0 };
  assert.equal(store.profile(alice).version, 0);
  store.saveProfile(alice, draft);
  assert.equal(store.profile(alice).bio, draft.bio);
  assert.equal(store.profile(ben).bio, "");
  assert.equal(store.read(topic.id, ["gold"], 0).posts[0].profile, undefined);
  const publish = { ...draft, shared: true, expected_version: 1 };
  store.saveProfile(alice, publish);
  assert.deepEqual(store.read(topic.id, ["gold"], 0).posts[0].profile, { name: "Alice", bio: "Paper maker" });
  assert.throws(() => store.read(topic.id, ["bronze"], 0), { status: 404 });
  const hidden = store.saveProfile(alice, { ...draft, shared: false, expected_version: 2 });
  assert.equal(hidden.shared, false);
  assert.throws(() => store.saveProfile(alice, publish), { status: 409 });
  assert.equal(store.read(topic.id, ["gold"], 0).posts[0].profile, undefined);
  assert.doesNotMatch(JSON.stringify(store.audit(moderator, 0)), /Paper maker/);
});

test("title search is literal and excludes hidden topics and inaccessible groups", t => {
  const store = fixture(t);
  const visible = store.create(alice, ["gold"], "gold-room", { title: "Été 100% Plans", body: "Example post" });
  const hidden = store.create(alice, ["gold"], "gold-room", { title: "April 100% Plans", body: "Hidden post" });
  store.create(alice, ["gold"], "gold-room", { title: "July planning", body: "Example post" });
  store.moderate(moderator, "thread", hidden.id, { action: "hide", expected_version: 1 });
  assert.deepEqual(store.threads("gold-room", ["gold"], 0, "100% plans").map(row => row.id), [visible.id]);
  assert.deepEqual(store.threads("gold-room", ["gold"], 1, "100% plans"), []);
  assert.deepEqual(store.threads("gold-room", ["gold"], 0, "E\u0301TE\u0301 100%").map(row => row.id), [visible.id]);
  assert.throws(() => store.threads("gold-room", ["bronze"], 0, "plans"), { status: 404 });
});

test("discussion controls and moderation filters preserve group eligibility and hidden post boundaries", t => {
  let time = 0;
  const store=openCommunity({path:":memory:",now:()=>++time});
  t.after(()=>store.close());
  for (const group of groups) store.setGroup(manager,group);
  const first=store.create(alice,["gold"],"gold-room",{title:"First",body:"Original"});
  const second=store.create(alice,["gold"],"gold-room",{title:"Second",body:"Original"});
  const reply=store.reply(ben,["gold"],first.id,{body:"Unwelcome reply"});
  const report=store.submitReport(alice,["gold"],first.id,{post_id:reply.id,reason:"off_topic"});
  store.moderate(moderator,"thread",first.id,{action:"lock",expected_version:1});
  assert.deepEqual(store.threadPage("gold-room",["gold"],0,{state:"locked"}).threads.map(row=>row.id),[first.id]);
  assert.equal(store.threadPage("gold-room",["gold"],0,{order:"created"}).threads[0].id,second.id);
  assert.equal(store.threadPage("gold-room",["gold"],0,{order:"activity"}).threads[0].id,first.id);
  const page=store.threadPage("gold-room",["gold"],0,{limit:1,counts:true});
  assert.equal(page.next_offset,1);
  assert.equal(page.threads[0].visible_posts,2);
  store.moderate(moderator,"post",reply.id,{action:"hide",expected_version:1});
  assert.equal(store.threadPage("gold-room",["gold"],0,{limit:1,counts:true}).threads[0].visible_posts,1);
  assert.equal(store.moderatorQueue(moderator,0,{group:"gold-room",reason:"off_topic",state:"open"})[0].id,report.id);
  assert.deepEqual(store.moderatorQueue(moderator,0,{group:"common"}),[]);
  assert.deepEqual(store.moderatorQueue(moderator,0,{reason:"spam"}),[]);
  assert.deepEqual(store.moderatorQueue(moderator,0,{state:"resolved"}),[]);
  assert.throws(()=>store.moderatorQueue(ben,0,{group:"gold-room"}),{status:403});
});
