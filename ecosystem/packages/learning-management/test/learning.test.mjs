import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { openLearning, projectCourse } from "../src/learning.mjs";

const fixture = JSON.parse(await readFile(new URL("../examples/course.json", import.meta.url), "utf8"));
const spec = projectCourse({ ...fixture, id: 21, status: "published", meta_json: JSON.stringify(fixture.meta) });
const authored = JSON.parse(await readFile(new URL("../examples/quiz-lesson.json", import.meta.url), "utf8"));
const admin = { id: 1, permissions: ["learning.manage"] };
const student = { id: 2, display_name: "Fixture student", permissions: [] };
const other = { id: 3, display_name: "Second student", permissions: [] };

function fixtureStore(t) {
  const store = openLearning({ path: ":memory:" });
  t.after(() => store.close());
  store.author(admin, spec, "introduction", authored);
  store.author(admin, spec, "reflection", { expected_version: 0, body: "Example reflection." });
  return store;
}

test("public projection excludes lesson bodies and draft courses", () => {
  assert.equal(spec.modules[0].lessons[0].title, "Introduction");
  assert.equal(Object.hasOwn(spec, "body"), false);
  assert.equal(Object.hasOwn(spec.modules[0].lessons[0], "quiz"), false);
  assert.throws(() => projectCourse({ ...fixture, id: 21, meta_json: JSON.stringify(fixture.meta) }), { status: 404 });
});

test("enrollment, authored quiz and progress protect answer keys and versioned completion", (t) => {
  const store = fixtureStore(t);
  assert.throws(() => store.lesson(student, spec, "introduction"), { status: 403 });
  store.enroll(student, spec);
  assert.equal(store.enroll(student, spec).reused, true);
  assert.equal(store.progress(student, spec).next_lesson, "introduction");
  assert.equal(store.progress(student, spec).certificate_ready, false);
  const first = store.lesson(student, spec, "introduction");
  assert.equal(Object.hasOwn(first.quiz.questions[0], "answer"), false);
  assert.throws(() => store.mark(student, spec, "introduction", 1), { status: 409 });
  assert.equal(store.quiz(student, spec, "introduction", { expected_version: 1, answers: [1] }).passed, false);
  assert.equal(store.quiz(student, spec, "introduction", { expected_version: 1, answers: [0] }).passed, true);
  assert.equal(store.progress(student, spec).completed, 1);
  assert.throws(() => store.issue(student, spec), { status: 409 });
  assert.equal(store.progress(student, spec).next_lesson, "reflection");
  store.mark(student, spec, "reflection", 1);
  assert.equal(store.progress(student, spec).next_lesson, null);
  assert.equal(store.progress(student, spec).certificate_ready, true);
  const earned = store.issue(student, spec).certificate;
  assert.equal(store.issue(student, spec).reused, true);
  assert.throws(() => store.certificate(other, earned.id), { status: 404 });
  store.author(admin, spec, "reflection", { expected_version: 1, body: "Updated reflection." });
  assert.equal(store.progress(student, spec).next_lesson, "reflection");
  assert.equal(store.progress(student, spec).certificate_ready, false);
  assert.equal(store.progress(student, spec).completed, 1);
  assert.throws(() => store.issue(student, spec), { status: 409 });
  assert.equal(store.certificate(student, earned.id).recipient, "Fixture student");
});

test("a newly required quiz needs evidence even when the authored lesson version did not change", (t) => {
  const store = fixtureStore(t);
  const reflector = "reflection";
  store.author(admin, spec, reflector, { ...authored, expected_version: 1 });
  store.enroll(student, spec);
  store.quiz(student, spec, "introduction", { expected_version: 1, answers: [0] });
  store.mark(student, spec, reflector, 2);
  const original = store.issue(student, spec).certificate;
  const revised = structuredClone(spec);
  revised.modules[0].lessons[1].requires_quiz = true;
  assert.deepEqual(store.progress(student, revised).lessons[1],
    { key: reflector, version: 2, available: true, complete: false });
  assert.throws(() => store.issue(student, revised), { status: 409 });
  assert.equal(store.quiz(student, revised, reflector, { expected_version: 2, answers: [1] }).passed, false);
  assert.throws(() => store.issue(student, revised), { status: 409 });
  assert.equal(store.quiz(student, revised, reflector, { expected_version: 2, answers: [0] }).passed, true);
  const updated = store.issue(student, revised).certificate;
  assert.notEqual(updated.id, original.id);
  assert.equal(store.certificate(student, original.id).id, original.id);
});

test("learner progress separates modules, next action and filtered revision-aware attempt history", t => {
  const store=fixtureStore(t);
  store.enroll(student,spec);
  assert.equal(store.progress(student,spec).next_action,"quiz");
  store.quiz(student,spec,"introduction",{expected_version:1,answers:[1]});
  store.quiz(student,spec,"introduction",{expected_version:1,answers:[0]});
  assert.deepEqual(store.progress(student,spec).modules,[{key:"fundamentals",completed:1,unavailable:0,total:2}]);
  assert.equal(store.progress(student,spec).next_action,"lesson");
  assert.equal(store.progress(student,spec,{lessonKey:"reflection"}).attempts.length,0);
  assert.equal(store.progress(student,spec,{lessonKey:"introduction",result:"failed"}).attempts.length,1);
  const page=store.progress(student,spec,{limit:1});
  assert.equal(page.next_offset,1);
  assert.notEqual(store.progress(student,spec,{limit:1,offset:page.next_offset}).attempts[0].id,page.attempts[0].id);
  store.author(admin,spec,"introduction",{...authored,expected_version:1});
  assert.equal(store.progress(student,spec,{scope:"current"}).attempts.length,0);
  assert.equal(store.progress(student,spec).attempts.length,2);
  const revised = { ...spec, modules: spec.modules.map(module => ({
    ...module, lessons: module.lessons.filter(lesson => lesson.key !== "introduction"),
  })) };
  assert.equal(store.progress(student,revised,{lessonKey:"introduction"}).attempts.length,2);
  assert.throws(()=>store.progress(student,revised,{lessonKey:"introduction",scope:"current"}),{status:400});
  assert.throws(()=>store.progress(student,revised,{lessonKey:"nonexistent"}),{status:400});
  assert.throws(()=>store.progress(other,spec,{scope:"current"}),{status:403});
});
