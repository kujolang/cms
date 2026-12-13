import assert from "node:assert/strict";
import { test } from "node:test";
import { auditDocument, contrastRatio, reconcileReviews, updateReview } from "../src/index.mjs";

test("measures WCAG contrast for opaque numeric colors", () => {
  assert.throws(() => contrastRatio(Array(3), [255,255,255]), /RGB triples/u);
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

test("explicit stable review IDs survive insertions without hiding recurring failures", () => {
  const hero = node("IMG", { "data-a11y-review-id": "homepage-hero" });
  const run = (images, origin = "https://cms.example") => auditDocument({ URL: origin + "/demo",
    querySelectorAll: selector => selector === "img" ? images : selector === "[data-a11y-review-id]" ? images.filter(item => item.hasAttribute("data-a11y-review-id")) : [] });
  const first = run([hero]);
  const next = run([node("IMG"), hero]);
  const reviewed = updateReview(first,"/demo","image-alt-img-1","reviewed");
  assert.deepEqual(reconcileReviews(reviewed, next).groups[0].findings.map(item => item.status), [undefined,"reviewed"]);
  const resolved = updateReview(first,"/demo","image-alt-img-1","resolved");
  assert.equal(reconcileReviews(resolved,next).groups[0].findings[1].status,undefined);
  const duplicate = run([hero,node("IMG", { "data-a11y-review-id": "homepage-hero" })]);
  assert.ok(reconcileReviews(reviewed,duplicate).groups[0].findings.every(item => item.status === undefined));
  assert.throws(() => reconcileReviews(reviewed,run([hero],"https://other.example")), /same site origin/u);
});

test("covers navigational names, frame titles, decorative images and bounded scan evidence", () => {
  const duplicate = () => node("DIV",{"data-a11y-review-id":"duplicate"});
  const nodes = {
    "img": [node("IMG",{role:"none"}),node("IMG",{role:"none",tabindex:"0"})],
    "a[href]": [node("A"),node("A",{"aria-label":"Overview"})],
    "area[href]": [node("AREA"),node("AREA",{alt:"Map details"})],
    "iframe": [node("IFRAME"),node("IFRAME",{title:"Map"})],
    "[data-a11y-review-id]": [duplicate(),duplicate()],
    "h1,h2,h3,h4,h5,h6": Array.from({length:1002},()=>node("H1")),
  };
  const result = auditDocument({URL:"https://cms.example/",querySelectorAll:selector=>nodes[selector]??[]});
  assert.deepEqual(result.groups[0].findings.map(item=>item.code),
    ["image-alt","link-name","area-name","frame-title","review-id-conflict","review-id-conflict"]);
  assert.equal(result.coverage.beyond_limit,2);
  assert.equal(result.coverage.contrast_enabled,false);
});

test("a control name excludes hidden descendants and honors a directly referenced hidden label", () => {
  const text = textContent => ({ nodeType: 3, textContent });
  const doc = {
    URL: "https://cms.example/",
    querySelectorAll: selector => selector.startsWith("input") ? [unlabelled, labelled] : [],
    getElementById: () => hiddenLabel,
    createTreeWalker(root, mask, filter) {
      const descendants = [];
      function visit(parent) {
        for (const child of parent.childNodes) {
          if (filter.acceptNode(child) === 2) continue;
          descendants.push(child);
          if (child.childNodes) visit(child);
        }
      }
      visit(root);
      return { nextNode: () => descendants.shift() };
    },
  };
  function element(tagName, attrs, children = []) {
    return node(tagName, attrs, {
      nodeType: 1, ownerDocument: doc, childNodes: children,
      textContent: children.map(child => child.textContent).join(""),
      closest: () => attrs.hidden || attrs["aria-hidden"] === "true" ? {} : null,
      matches: () => Boolean(attrs.hidden || attrs["aria-hidden"] === "true"),
    });
  }
  const hiddenText = element("SPAN", { "aria-hidden": "true" }, [text("Decorative text")]);
  const hiddenLabel = element("SPAN", { hidden: true }, [text("Explicit label")]);
  const unlabelled = element("BUTTON", {}, [hiddenText]);
  const labelled = element("BUTTON", { "aria-labelledby": "label" }, [hiddenText]);
  assert.deepEqual(auditDocument(doc).groups[0].findings.map(({ key }) => key), ["control-name-button-1"]);
});

test("review status changes require a unique page and finding key", () => {
  const question = { key: "image-alt-img-1", code: "image-alt" };
  const group = { path: "/sample", findings: [question] };
  const report = { schema: "kujo.cms.accessibility/v1", origin: "https://example.test", groups: [group] };
  assert.throws(() => updateReview({ ...report, groups: [group, group] }, "/sample", question.key, "reviewed"), /one review group/u);
  assert.throws(() => updateReview({ ...report, groups: [{ ...group, findings: [question, { ...question }] }] },
    "/sample", question.key, "reviewed"), /unique finding key/u);
  assert.equal(updateReview(report, "/sample", question.key, "reviewed").groups[0].findings[0].status, "reviewed");
});
