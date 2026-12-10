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
  assert.ok(!comments.publicComments(1).some(row => row.id === parent.id));
  const followup = { request_id: randomUUID(), parent: parent.id, body: "A legitimate reply" };
  assert.equal(comments.submit(1, { id: 800 }, followup).state, "pending");
  assert.throws(() => comments.submit(2, { id: 801 }, followup), { status: 404 });
  comments.decide(parent.id, "hidden", 2, 500);
  assert.throws(() => comments.submit(1, { id: 802 }, followup), { status: 404 });
});
