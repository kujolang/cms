import assert from "node:assert/strict";
import { test } from "node:test";
import { auditDocument, contrastRatio, updateReview } from "../src/index.mjs";

test("measures WCAG contrast for opaque numeric colors", () => {
  assert.equal(contrastRatio([0,0,0], [255,255,255]), 21);
  assert.equal(contrastRatio([255,255,255], [255,255,255]), 1);
  assert.ok(contrastRatio([118,118,118], [255,255,255]) >= 4.5);
  assert.throws(() => contrastRatio([0,0,256], [255,255,255]));
});

const node = (name, props = {}, overrides = {}) => ({
  tagName: name, getAttribute: key => props[key] ?? null, hasAttribute: key => Object.hasOwn(props, key),
  childNodes: [{ nodeType: 3, textContent: "Fixture" }], ...overrides,
});

test("reports missing labels and suspicious headings and skips unmeasurable contrast", () => {
  const image = node("IMG");
  const decorative = node("IMG", { alt: "" });
  const p = node("P");
  const unmeasurable = node("P");
  const fixture = {
    URL: "https://cms.example/page/demo?private=removed",
    getElementById: () => ({ textContent: "Visible label" }),
    querySelectorAll(selector) {
      if (selector === "img") return [image, decorative];
      if (selector === "h1,h2,h3,h4,h5,h6") return [node("H1"),node("H3")];
      if (selector.startsWith("input")) return [node("INPUT", { "aria-labelledby": "fixture" }), node("INPUT")];
      return [p, unmeasurable];
    },
  };
  const report = auditDocument(fixture, { styleOf: element => ({
    color: "rgb(180, 180, 180)", backgroundColor: "rgb(255, 255, 255)",
    backgroundImage: element === unmeasurable ? "linear-gradient(red, blue)" : "none", mixBlendMode: "normal",
    fontSize: "16px", fontWeight: "400", opacity: "1", display: "block", visibility: "visible",
  }) });
  assert.equal(report.groups[0].path, "/page/demo");
  assert.equal(report.unsupportedContrast, 1);
  assert.deepEqual(report.groups[0].findings.map(finding => finding.code), ["image-alt","heading-level","control-name","contrast"]);
  const reviewed = updateReview(report, "/page/demo", "image-alt-img-1", "resolved");
  assert.equal(report.groups[0].findings[0].status, undefined);
  assert.equal(reviewed.groups[0].findings[0].status, "resolved");
});

test("recognizes native action names and image labels but flags an empty associated label", () => {
  const icon = node("IMG", { alt: "Save changes" });
  const controls = [
    node("INPUT", {}, { type: "submit", value: "" }),
    node("INPUT", {}, { type: "reset", value: "" }),
    node("BUTTON", {}, { querySelectorAll: () => [icon] }),
    node("INPUT", {}, { labels: [{ textContent: " " }] }),
    node("INPUT", {}, { labels: [{ textContent: "Project title" }] }),
  ];
  const report = auditDocument({
    URL: "https://cms.example/",
    querySelectorAll: selector => selector.startsWith("input") ? controls : [],
  });
  assert.deepEqual(report.groups[0].findings.map(({key}) => key), ["control-name-input-4"]);
});

test("contrast is unsupported if an opaque child belongs to a translucent ancestor", () => {
  const parent = node("DIV");
  const masked = node("P", {}, { parentElement: parent });
  const normal = node("P");
  const report = auditDocument({
    URL: "https://cms.example/",
    querySelectorAll: selector => selector.includes(",p,") ? [normal, masked] : [],
  }, { styleOf: element => ({
    color: "rgb(119, 119, 119)", backgroundColor: "rgb(255, 255, 255)", backgroundImage: "none",
    mixBlendMode: "normal", opacity: element === parent ? "0.5" : "1",
    fontSize: "16px", fontWeight: "400", display: "block", visibility: "visible",
  }) });
  assert.equal(report.unsupportedContrast, 1);
  assert.deepEqual(report.groups[0].findings.map(({key}) => key), ["contrast-p-1"]);
});
