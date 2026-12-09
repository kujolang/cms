import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createMemberSite, escape, form, origin, send, SiteError, upstream } from "./member-site.mjs";
import { createCheckoutGateway } from "./checkout-gateway.mjs";

const key = /^[a-z][a-z0-9_-]{0,63}$/u;
const lessonRoute = /^\/learn\/lesson\/([a-z][a-z0-9_-]{0,63})(?:\/(complete|quiz))?$/u;
const certificatePath = /^\/learn\/certificate\/([a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12})$/u;
const back = '<p><a href="/learn">Learning workspace</a></p>';

function action(path, label, fields = "") {
  return '<form method="post" action="' + path + '">' + fields + "<button>" + label + "</button></form>";
}
const hidden = (name, value) => '<input type="hidden" name="' + name + '" value="' + escape(value) + '">';

function versionFrom(data) {
  const raw = data.get("version");
  const value = Number(raw);
  if (data.getAll("version").length !== 1 || !/^[1-9]\d{0,14}$/u.test(raw ?? "") || !Number.isSafeInteger(value)) {
    throw new SiteError(422, "Refresh the authored lesson.");
  }
  return value;
}
async function empty(request) {
  if ((await form(request)).size !== 0) throw new SiteError(400, "This course action does not accept form fields.");
}

function outlineOf(outline, progress) {
  const results = new Map((progress?.lessons ?? []).map(item => [item.key, item]));
  return outline.modules.map(module => "<section><h2>" + escape(module.title) + "</h2><ol>" + module.lessons.map(lesson => {
    const result = results.get(lesson.key);
    const title = escape(lesson.title);
    return "<li>" + (result?.available ? '<a href="/learn/lesson/' + escape(lesson.key) + '">' + title + "</a>" : title) +
      (result?.complete ? " · Complete" : result && !result.available ? " · Not yet available" : "") + "</li>";
  }).join("") + "</ol></section>").join("");
}

function lessonPage(lesson, path) {
  const body = String(lesson.body).split(/\n\s*\n/u).map(part => "<p>" + escape(part) + "</p>").join("");
  const version = hidden("version", lesson.version);
  const complete = lesson.requires_quiz ? "" : action(path + "/complete", "Mark lesson complete", version);
  if (!lesson.quiz) return back + body + complete;
  const questions = lesson.quiz.questions.map((item, index) => "<fieldset><legend>" + escape(item.prompt) + "</legend>" +
    item.choices.map((choice, choiceIndex) => '<p><label><input type="radio" required name="answer' + index + '" value="' +
      choiceIndex + '"> ' + escape(choice) + "</label></p>").join("") + "</fieldset>").join("");
  return back + body + complete + "<h2>Lesson quiz</h2><p>Pass mark " + escape(lesson.quiz.passing_percent) + "%.</p>" +
    action(path + "/quiz", "Submit quiz", version + questions);
}

export function createCourseSite({ learningOrigin, course, materials, paymentsBearer, ...configuration }) {
  if (!key.test(course ?? "")) throw new Error("Configure one published course slug");
  const learningOriginUrl = origin(learningOrigin);
  const nativeCourse = "/v1/courses/" + course;
  const workbook = materials?.workbook;
  let materialsLink = "";
  let checkout;
  if (materials !== undefined) {
    if (![workbook?.product, workbook?.sku, workbook?.key].every(value => key.test(value ?? "")) ||
        typeof workbook.label !== "string" || paymentsBearer === configuration.subscriptionBearer ||
        !/^[A-Za-z0-9_-]{32,128}$/u.test(paymentsBearer ?? "")) throw new Error("Configure a fixed course workbook and its separate Payments credential");
    const query = new URLSearchParams({ product: workbook.product, sku: workbook.sku });
    materialsLink = '<p><a href="/checkout?' + escape(query.toString()) + '">Buy the course workbook</a></p>';
    checkout = authenticate => {
      const gateway = createCheckoutGateway({ siteOrigin: configuration.siteOrigin, theme: configuration.theme,
        commerce: materials.commerce, payments: materials.payments, downloads: materials.downloads,
        paymentsBearer, authenticate, pricingMode: "simple", downloadLinks: [workbook] }).listeners("request")[0];
      return (request, response) => request.method === "GET" && request.url === "/cart" ?
        send(response, 303, "", { Location: "/learn" }) : gateway(request, response);
    };
  }

  async function learning({ request, response, path, token, entitled, render }) {
    const method = request.method;
    const api = (suffix, body) => upstream(learningOriginUrl, nativeCourse + suffix, { credential: token, body });
    if (method === "GET" && path === "/learn") {
      const outline = await upstream(learningOriginUrl, nativeCourse);
      if (!await entitled()) {
        return send(response, 200, render(outline.title, "<p>" + escape(outline.description) + "</p>" +
          '<p>Course access requires a current enrollment plan. <a href="/member/join">Start test checkout</a>.</p>' + outlineOf(outline)));
      }
      let progress;
      try { progress = await api("/progress"); }
      catch (error) {
        if (!(error instanceof SiteError && error.status === 403)) throw error;
        return send(response, 200, render(outline.title, "<p>Your plan is active. Enroll to open the lessons.</p>" +
          action("/learn/enroll", "Enroll in this course") + outlineOf(outline)));
      }
      const counts = "<p>" + escape(progress.completed) + " of " + escape(progress.total) + " lessons complete.</p>";
      const certificate = progress.completed === progress.total && progress.total > 0
        ? action("/learn/certificate", "View completion certificate") : "";
      return send(response, 200, render(outline.title, counts + outlineOf(outline, progress) + materialsLink + certificate));
    }
    const certificate = certificatePath.exec(path);
    if (method === "GET" && certificate) {
      const record = await upstream(learningOriginUrl, "/v1/certificates/" + certificate[1], { credential: token });
      return send(response, 200, render("Course completion certificate", back + "<p>" + escape(record.recipient) + " completed " +
        escape(record.course_title) + ".</p><p>Certificate ID: " + escape(record.id) + "</p>"));
    }
    const lesson = lessonRoute.exec(path);
    const enroll = method === "POST" && path === "/learn/enroll";
    const issue = method === "POST" && path === "/learn/certificate";
    const readLesson = method === "GET" && lesson && !lesson[2];
    const updateLesson = method === "POST" && lesson?.[2];
    if (!enroll && !issue && !readLesson && !updateLesson) throw new SiteError(404, "Learning page was not found.");
    if (!await entitled()) throw new SiteError(403, "An active course plan is required.");
    if (enroll || issue) {
      await empty(request);
      if (enroll) {
        await api("/enroll", {});
        return send(response, 303, "", { Location: "/learn" });
      }
      const record = await api("/certificate", {});
      const location = "/learn/certificate/" + record.certificate?.id;
      if (!certificatePath.test(location)) throw new SiteError(503, "Certificate is unavailable.");
      return send(response, 303, "", { Location: location });
    }
    const suffix = "/lessons/" + lesson[1];
    const pathToLesson = "/learn/lesson/" + lesson[1];
    if (readLesson) {
      const item = await api(suffix);
      return send(response, 200, render(item.title, lessonPage(item, pathToLesson)));
    }
    const data = await form(request);
    const version = versionFrom(data);
    if (lesson[2] === "complete") {
      if (data.size !== 1) throw new SiteError(400, "Remove unexpected lesson fields.");
      await api(suffix + "/complete", { expected_version: version });
      return send(response, 303, "", { Location: "/learn" });
    }
    const item = await api(suffix);
    const questions = item.quiz?.questions;
    if (!Array.isArray(questions) || data.size !== questions.length + 1) throw new SiteError(422, "Choose one answer per question.");
    const answers = questions.map((question, index) => {
      const raw = data.getAll("answer" + index);
      const answer = Number(raw[0]);
      if (raw.length !== 1 || !/^[0-7]$/u.test(raw[0]) || answer >= question.choices.length) {
        throw new SiteError(422, "Choose one answer per question.");
      }
      return answer;
    });
    const result = await api(suffix + "/quiz", { expected_version: version, answers });
    return send(response, 200, render(result.passed ? "Quiz passed" : "Quiz needs another attempt", back +
      "<p>Score " + escape(result.score) + '%.</p><p><a href="' + pathToLesson + '">Return to lesson</a></p>'));
  }

  return createMemberSite({ ...configuration, learning, checkout });
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const config = JSON.parse(await readFile(process.argv[2], "utf8"));
  const port = Number(config.port ?? 4384);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error("Configure a valid course site port");
  const server = createCourseSite({ ...config, subscriptionBearer: process.env.B04_SUBSCRIPTION_BEARER,
    referenceSecret: process.env.B04_REFERENCE_SECRET, paymentsBearer: process.env.B04_PAYMENTS_BEARER });
  server.listen(port, "127.0.0.1", () => console.log("Course site listening on loopback port " + port));
  for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => server.close());
}
