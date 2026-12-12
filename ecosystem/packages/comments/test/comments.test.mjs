import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { commentsSection, openComments } from "../src/comments.mjs";

test("approval exposes only a full approved ancestry and escapes the comment and author", () => {
  const comments = openComments(":memory:");
  try {
    const actor = { id: 1, display_name: "<Sam>" };
    const root = { request_id: randomUUID(), body: "<em>hello</em>" };
    const pending = comments.submit(1, actor, root);
    assert.deepEqual(comments.publicComments(1), []);
    assert.equal(comments.submit(1, actor, root).reused, true);
    assert.throws(() => comments.submit(2, actor, root), /Conflicting request/u);
    comments.decide(pending.id, "approved", 1, 3);
    const reply = comments.submit(1, actor, { request_id: randomUUID(), parent: pending.id, body: "Reply" });
    assert.equal(comments.publicComments(1).length, 1);
    comments.decide(reply.id, "approved", 1, 3);
    const html = commentsSection(comments.publicComments(1));
    assert.match(html, /&lt;Sam&gt;/u);
    assert.match(html, /&lt;em&gt;hello&lt;\/em&gt;/u);
    assert.match(html, /<ol><li>.*<ol><li>/u);
    assert.throws(() => comments.decide(pending.id, "hidden", 1, 3), /changed/u);
    comments.decide(pending.id, "hidden", 2, 3);
    assert.equal(comments.publicComments(1).length, 0);
    assert.throws(() => comments.submit(1, actor, { request_id: randomUUID(), parent: reply.id, body: "Cannot reach" }), /unavailable/u);
    assert.equal(comments.queue("approved", 0).length, 1);
  } finally { comments.close(); }
});

test("submission rate is bounded per user and replays use the existing receipt", () => {
  let time = 1800000;
  const comments = openComments(":memory:", () => time);
  try {
    const payload = { request_id: randomUUID(), body: "Hello" };
    const actor = { id: 1 };
    for (let count = 0; count < 5; count++) comments.submit(1, actor, { ...payload, request_id: randomUUID() });
    assert.throws(() => comments.submit(1, actor, payload), /Please wait/u);
    assert.equal(comments.submit(1, { id: 2 }, payload).state, "pending");
    time += 1800001;
    assert.equal(comments.submit(1, actor, payload).state, "pending");
  } finally { comments.close(); }
});

test("reply eligibility follows approved ancestry beyond the bounded display", t => {
  let tick = 1_800_000;
  const comments = openComments(":memory:", () => ++tick);
  t.after(comments.close);
  let parent;
  for (let index = 1; index <= 201; index++) {
    parent = comments.submit(1, { id: index }, { request_id: randomUUID(), body: "Fixture post" });
    comments.decide(parent.id, "approved", 1, 500);
  }
  assert.equal(comments.publicComments(1).length, 200);
  assert.equal(comments.publicPage(1).truncated, true);
  assert.match(commentsSection(comments.publicPage(1).comments, comments.publicPage(1)), /Showing the first 200/u);
  assert.equal(comments.publicPage(2).truncated, false);
  assert.ok(!comments.publicComments(1).some(row => row.id === parent.id));
  const followup = { request_id: randomUUID(), parent: parent.id, body: "A legitimate reply" };
  assert.equal(comments.submit(1, { id: 800 }, followup).state, "pending");
  assert.throws(() => comments.submit(2, { id: 801 }, followup), { status: 404 });
  comments.decide(parent.id, "hidden", 2, 500);
  assert.throws(() => comments.submit(1, { id: 802 }, followup), { status: 404 });
});

test("moderation supports entry and age queues, pagination, totals and ancestry preview", t => {
  let tick=2000;
  const comments=openComments(":memory:",()=>++tick);
  t.after(comments.close);
  const submit=(entry,parent=null)=>comments.submit(entry,{id:1},{request_id:randomUUID(),body:"Fixture",parent});
  const root=submit(10);
  comments.decide(root.id,"approved",1,5);
  const reply=submit(10,root.id);
  const newer=submit(10);
  submit(20);
  const first=comments.moderationPage("pending",0,{entry:10,limit:1,summary:true,ancestry:true});
  assert.equal(first.comments[0].id,reply.id);
  assert.equal(first.comments[0].approval_visible,true);
  assert.deepEqual(first.states,{approved:1,pending:2});
  assert.equal(first.next_offset,1);
  assert.equal(comments.moderationPage("pending",first.next_offset,{entry:10,limit:1}).comments[0].id,newer.id);
  assert.deepEqual(comments.moderationPage("pending",0,{entry:10,before:first.comments[0].posted+1}).comments.map(row=>row.id),[reply.id]);
  comments.decide(root.id,"hidden",2,5);
  assert.equal(comments.moderationPage("pending",0,{entry:10,ancestry:true}).comments[0].approval_visible,false);
});
