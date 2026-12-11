import { createHash, randomUUID } from "node:crypto";
import { closeSync, lstatSync, mkdirSync, openSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";

export class LearningError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const check = (value, status, message) => { if (!value) throw new LearningError(status, message); };
export const validKey = (value) => typeof value === "string" && /^[a-z][a-z0-9_-]{0,63}$/u.test(value);
const positive = (value) => Number.isSafeInteger(value) && value > 0;
export const permits = (actor, permission) => actor.permissions?.some((value) => value === "*" || value === permission ||
  (typeof value === "string" && value.endsWith(".*") && permission.startsWith(value.slice(0, -1))));

function bounded(value, limit, name, optional = false) {
  check(typeof value === "string" && value.length <= limit && (optional || value.trim().length > 0) &&
    !/\u0000/u.test(value), 422, "Invalid " + name + ".");
  return value.trim();
}

export function projectCourse(row, draft = false) {
  check(row?.content_type_key === "course" && (row.status === "published" || (draft && row.status === "draft")) &&
    positive(row.id) && validKey(row.slug), 404, "Course was not found.");
  check(typeof row.meta_json === "string" && row.meta_json.length <= 65_536, 422, "Invalid course projection.");
  let meta;
  try { meta = JSON.parse(row.meta_json)?.learning; } catch { throw new LearningError(422, "Invalid course metadata."); }
  check(meta?.schema === "kujo.cms.course/v1" && Array.isArray(meta.modules) && meta.modules.length > 0 &&
    meta.modules.length <= 12 && Array.isArray(meta.tiers) && meta.tiers.length <= 20 &&
    meta.tiers.every(validKey) && new Set(meta.tiers).size === meta.tiers.length, 422, "Invalid course outline or membership tiers.");
  const modules = new Set();
  const lessons = new Set();
  const projection = meta.modules.map((item) => {
    check(validKey(item?.key) && !modules.has(item.key) && Array.isArray(item.lessons) && item.lessons.length > 0 &&
      item.lessons.length <= 25, 422, "Invalid course module.");
    modules.add(item.key);
    return { key: item.key, title: bounded(item.title, 160, "module title"), lessons: item.lessons.map((lesson) => {
      check(validKey(lesson?.key) && !lessons.has(lesson.key) && lessons.size < 100 &&
        typeof lesson.requires_quiz === "boolean", 422, "Invalid or duplicate lesson.");
      lessons.add(lesson.key);
      return { key: lesson.key, title: bounded(lesson.title, 160, "lesson title"), requires_quiz: lesson.requires_quiz };
    }) };
  });
  return { id: row.id, slug: row.slug, title: bounded(row.title, 220, "course title"),
    description: bounded(row.excerpt ?? "", 600, "course summary", true), tiers: [...meta.tiers], modules: projection };
}

function lessonSpec(course, key) {
  const item = course.modules.flatMap((module) => module.lessons).find((lesson) => lesson.key === key);
  check(item, 404, "Lesson was not found.");
  return item;
}

function normalizedQuiz(input) {
  if (input === undefined || input === null) return null;
  check(input && typeof input === "object" && !Array.isArray(input) && Object.keys(input).length === 2 &&
    Number.isInteger(input.passing_percent) && input.passing_percent >= 1 && input.passing_percent <= 100 &&
    Array.isArray(input.questions) && input.questions.length >= 1 && input.questions.length <= 25, 422, "Invalid quiz.");
  const questions = input.questions.map((item) => {
    check(item && typeof item === "object" && Object.keys(item).length === 3 && Array.isArray(item.choices) &&
      item.choices.length >= 2 && item.choices.length <= 8 && Number.isInteger(item.answer) && item.answer >= 0 &&
      item.answer < item.choices.length, 422, "Invalid multiple-choice question.");
    const choices = item.choices.map((choice) => bounded(choice, 240, "quiz choice"));
    check(new Set(choices).size === choices.length, 422, "Quiz choices must be distinct.");
    return { prompt: bounded(item.prompt, 500, "quiz question"), choices, answer: item.answer };
  });
  return { passing_percent: input.passing_percent, questions };
}

function privateFile(path) {
  if (path === ":memory:") return;
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  try { closeSync(openSync(path, "wx", 0o600)); }
  catch (error) { if (error.code !== "EEXIST") throw error; }
  const info = lstatSync(path);
  if (!info.isFile() || (info.mode & 0o077)) throw new Error("Learning Management needs a private mode-0600 database file.");
}

export function openLearning({ path, now = Date.now }) {
  privateFile(path);
  const db = new DatabaseSync(path);
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=1000;
    CREATE TABLE IF NOT EXISTS lessons (course_id INTEGER NOT NULL, lesson TEXT NOT NULL, body TEXT NOT NULL,
      quiz TEXT, version INTEGER NOT NULL, updated_at INTEGER NOT NULL, PRIMARY KEY(course_id,lesson)) STRICT;
    CREATE TABLE IF NOT EXISTS enrollments (course_id INTEGER NOT NULL, learner INTEGER NOT NULL, created_at INTEGER NOT NULL,
      PRIMARY KEY(course_id,learner)) STRICT;
    CREATE TABLE IF NOT EXISTS progress (course_id INTEGER NOT NULL, learner INTEGER NOT NULL, lesson TEXT NOT NULL,
      lesson_version INTEGER NOT NULL, completed_at INTEGER NOT NULL, PRIMARY KEY(course_id,learner,lesson)) STRICT;
    CREATE TABLE IF NOT EXISTS attempts (id TEXT PRIMARY KEY, course_id INTEGER NOT NULL, learner INTEGER NOT NULL,
      lesson TEXT NOT NULL, lesson_version INTEGER NOT NULL, score INTEGER NOT NULL, passed INTEGER NOT NULL, created_at INTEGER NOT NULL) STRICT;
    CREATE INDEX IF NOT EXISTS attempt_lookup ON attempts(course_id,learner,lesson,created_at);
    CREATE INDEX IF NOT EXISTS passing_attempt_lookup ON attempts(course_id,learner,lesson,lesson_version) WHERE passed=1;
    CREATE TABLE IF NOT EXISTS certificates (id TEXT PRIMARY KEY, course_id INTEGER NOT NULL, enrollment INTEGER NOT NULL,
      course_title TEXT NOT NULL, recipient TEXT NOT NULL, proof TEXT NOT NULL, issued_at INTEGER NOT NULL,
      UNIQUE(course_id,enrollment,proof)) STRICT;
  `);
  const lesson = db.prepare("SELECT * FROM lessons WHERE course_id=? AND lesson=?");
  const enrollment = db.prepare("SELECT * FROM enrollments WHERE course_id=? AND learner=?");
  const passed = db.prepare("SELECT 1 FROM attempts WHERE course_id=? AND learner=? AND lesson=? AND lesson_version=? AND passed=1 LIMIT 1");
  const complete = db.prepare(`INSERT INTO progress VALUES(?,?,?,?,?) ON CONFLICT(course_id,learner,lesson) DO UPDATE SET
    lesson_version=excluded.lesson_version,completed_at=excluded.completed_at WHERE lesson_version<>excluded.lesson_version`);
  function tx(operation, write = true) {
    db.exec(write ? "BEGIN IMMEDIATE" : "BEGIN");
    try { const value = operation(); db.exec("COMMIT"); return value; }
    catch (error) { db.exec("ROLLBACK"); throw error; }
  }
  function enrolled(actor, course) {
    const row = enrollment.get(course.id, actor.id);
    check(row, 403, "Enroll before opening lessons or recording progress.");
    return row;
  }
  function authored(course, key) {
    const spec = lessonSpec(course, key);
    const row = lesson.get(course.id, key);
    check(row && (!spec.requires_quiz || row.quiz !== null), 409, "Lesson is unavailable.");
    return { spec, row };
  }
  function snapshot(actor, course) {
    enrolled(actor, course);
    const authored = new Map(db.prepare("SELECT lesson,version,quiz IS NOT NULL AS has_quiz FROM lessons WHERE course_id=?").all(course.id)
      .map((row) => [row.lesson, row]));
    const completed = new Map(db.prepare("SELECT * FROM progress WHERE course_id=? AND learner=?").all(course.id, actor.id)
      .map((row) => [row.lesson, row]));
    return course.modules.flatMap((module) => module.lessons.map((item) => {
      const active = authored.get(item.key);
      const finish = completed.get(item.key);
      const available = Boolean(active && (!item.requires_quiz || active.has_quiz));
      const complete = available && finish?.lesson_version === active.version &&
        (!item.requires_quiz || Boolean(passed.get(course.id, actor.id, item.key, active.version)));
      return { key: item.key, version: active?.version ?? null, available,
        complete };
    }));
  }
  function receipt(row) {
    const { enrollment: learner, ...result } = row;
    return result;
  }
  return {
    author(actor, course, key, input) {
      check(permits(actor, "learning.manage"), 403, "Learning manager permission is required.");
      const spec = lessonSpec(course, key);
      const body = bounded(input.body, 32_768, "lesson body");
      const quiz = normalizedQuiz(input.quiz);
      check(!spec.requires_quiz || quiz, 422, "Author a quiz before storing this required lesson.");
      return tx(() => {
        const known = lesson.get(course.id, key);
        check((known?.version ?? 0) === input.expected_version, 409, "Lesson changed.");
        const updated = db.prepare(`INSERT INTO lessons VALUES(?,?,?,?,1,?) ON CONFLICT(course_id,lesson) DO UPDATE SET
          body=excluded.body,quiz=excluded.quiz,version=version+1,updated_at=excluded.updated_at RETURNING lesson,version`)
          .get(course.id, key, body, quiz ? JSON.stringify(quiz) : null, now());
        return updated;
      });
    },
    inspect(actor, course, key) {
      check(permits(actor, "learning.manage"), 403, "Learning manager permission is required.");
      const { row } = authored(course, key);
      return { ...row, quiz: row.quiz ? JSON.parse(row.quiz) : null };
    },
    enroll(actor, course) {
      return tx(() => {
        const known = enrollment.get(course.id, actor.id);
        if (known) return { course_id: course.id, enrolled_at: known.created_at, reused: true };
        const created = now();
        db.prepare("INSERT INTO enrollments VALUES(?,?,?)").run(course.id, actor.id, created);
        return { course_id: course.id, enrolled_at: created, reused: false };
      });
    },
    lesson(actor, course, key) {
      return tx(() => {
        enrolled(actor, course);
        const { row, spec } = authored(course, key);
        const quiz = row.quiz ? JSON.parse(row.quiz) : null;
        return { key: spec.key, title: spec.title, body: row.body, version: row.version, requires_quiz: spec.requires_quiz,
          quiz: quiz && { passing_percent: quiz.passing_percent, questions: quiz.questions.map(({ prompt, choices }) => ({ prompt, choices })) } };
      }, false);
    },
    quiz(actor, course, key, { expected_version, answers }) {
      return tx(() => {
        enrolled(actor, course);
        const { row } = authored(course, key);
        check(row.version === expected_version && row.quiz, 409, "Refresh the authored quiz.");
        const quiz = JSON.parse(row.quiz);
        check(Array.isArray(answers) && answers.length === quiz.questions.length &&
          answers.every((answer, index) => Number.isInteger(answer) && answer >= 0 && answer < quiz.questions[index].choices.length), 422,
        "Choose one answer per question.");
        const time = now();
        const recent = db.prepare("SELECT count(*) AS n FROM attempts WHERE course_id=? AND learner=? AND lesson=? AND created_at>?")
          .get(course.id, actor.id, key, time - 86_400_000).n;
        check(recent < 50, 429, "Daily quiz attempt limit reached.");
        const correct = answers.filter((answer, index) => answer === quiz.questions[index].answer).length;
        const percent = Math.floor(100 * correct / answers.length);
        const passed = percent >= quiz.passing_percent;
        const id = randomUUID();
        db.prepare("INSERT INTO attempts VALUES(?,?,?,?,?,?,?,?)").run(id, course.id, actor.id, key, row.version, percent, Number(passed), time);
        if (passed) complete.run(course.id, actor.id, key, row.version, time);
        return { id, score: percent, passed };
      });
    },
    mark(actor, course, key, expected) {
      return tx(() => {
        enrolled(actor, course);
        const { row, spec } = authored(course, key);
        check(row.version === expected, 409, "Refresh the authored lesson.");
        check(!spec.requires_quiz, 409, "Complete the required quiz before marking this lesson.");
        const changed = complete.run(course.id, actor.id, key, row.version, now()).changes === 1;
        return { complete: true, reused: !changed };
      });
    },
    progress(actor, course, { lessonKey = "", result = "", scope = "all", limit = 100, offset = 0 } = {}) {
      return tx(() => {
        const lessons = snapshot(actor, course);
        const byKey = new Map(lessons.map(item => [item.key,item]));
        const archivedLesson = scope === "all" && validKey(lessonKey) && !byKey.has(lessonKey) &&
          db.prepare("SELECT 1 FROM attempts WHERE course_id=? AND learner=? AND lesson=? LIMIT 1")
            .get(course.id, actor.id, lessonKey);
        check((lessonKey === "" || byKey.has(lessonKey) || archivedLesson) && ["","passed","failed"].includes(result) &&
          ["all","current"].includes(scope) && positive(limit) && limit<=100 && Number.isSafeInteger(offset) && offset>=0 && offset<=50_000,
          400,"Invalid attempt filters.");
        const passedValue = result === "" ? null : Number(result === "passed");
        const revisions = scope === "current" ? JSON.stringify(lessons.filter(item => item.available)) : null;
        const rows = db.prepare(`SELECT id,lesson,lesson_version,score,passed,created_at FROM attempts a WHERE course_id=? AND learner=?
          AND (?='' OR lesson=?) AND (? IS NULL OR passed=?)
          AND (? IS NULL OR EXISTS(SELECT 1 FROM json_each(?) current WHERE json_extract(current.value,'$.key')=a.lesson
            AND json_extract(current.value,'$.version')=a.lesson_version))
          ORDER BY created_at DESC,rowid DESC LIMIT ? OFFSET ?`).all(course.id,actor.id,lessonKey,lessonKey,passedValue,passedValue,
          revisions,revisions,limit+1,offset);
        const attempts = rows.slice(0,limit).map(item=>({...item,passed:item.passed===1}));
        const completed = lessons.filter(item => item.complete).length;
        const modules = course.modules.map(module => {
          const items = module.lessons.map(item => byKey.get(item.key));
          return { key: module.key, completed:items.filter(item=>item.complete).length,
            unavailable:items.filter(item=>!item.available).length, total:items.length };
        });
        const next = lessons.find(item => item.available && !item.complete);
        const certificateReady = lessons.length > 0 && completed === lessons.length;
        const nextAction = next ? (lessonSpec(course,next.key).requires_quiz ? "quiz" : "lesson") : certificateReady ? "certificate" : "waiting";
        return { lessons,attempts,completed,total:lessons.length,modules,next_lesson:next?.key ?? null,
          next_action:nextAction,certificate_ready:certificateReady,
          next_offset:rows.length>limit && offset+limit<=50_000 ? offset+limit : null,
          ...(rows.length > limit && offset + limit > 50_000 && { truncated: true }) };
      }, false);
    },
    issue(actor, course) {
      return tx(() => {
        const lessons = snapshot(actor, course);
        check(lessons.length > 0 && lessons.every((item) => item.complete), 409, "Complete the current course before requesting a certificate.");
        const proof = createHash("sha256").update(JSON.stringify([course.id, course.title, course.modules, lessons.map((item) => item.version)])).digest("hex");
        const known = db.prepare("SELECT * FROM certificates WHERE course_id=? AND enrollment=? AND proof=?").get(course.id, actor.id, proof);
        if (known) return { certificate: receipt(known), reused: true };
        const saved = db.prepare("INSERT INTO certificates VALUES(?,?,?,?,?,?,?) RETURNING *")
          .get(randomUUID(), course.id, actor.id, course.title, String(actor.display_name || actor.username || "Learner").slice(0, 120), proof, now());
        return { certificate: receipt(saved), reused: false };
      });
    },
    certificate(actor, id) {
      const row = db.prepare("SELECT * FROM certificates WHERE id=? AND enrollment=?").get(id, actor.id);
      check(row, 404, "Certificate was not found.");
      return receipt(row);
    },
    stats() {
      return { enrollments: db.prepare("SELECT count(*) AS n FROM enrollments").get().n,
        certificates: db.prepare("SELECT count(*) AS n FROM certificates").get().n };
    },
    close() { db.close(); },
  };
}
