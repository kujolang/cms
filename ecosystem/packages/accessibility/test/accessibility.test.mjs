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
