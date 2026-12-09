"""Check the portable audit against Chromium's DOM and accessible names."""
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import os
from pathlib import Path
from threading import Thread

from playwright.sync_api import expect, sync_playwright

root = Path(__file__).resolve().parents[1]
handler = partial(SimpleHTTPRequestHandler, directory=root)
audit = """async () => {
  const { auditDocument } = await import("/src/index.mjs");
  return auditDocument(document, { styleOf: getComputedStyle });
}"""

with ThreadingHTTPServer(("127.0.0.1", 0), handler) as server:
    thread = Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        with sync_playwright() as playwright:
            browser = playwright.chromium.launch(executable_path=os.getenv("ACCESSIBILITY_CHROMIUM"))
            page = browser.new_page()
            page.goto(f"http://127.0.0.1:{server.server_port}/examples/audit-fixture.html?fixture=ignored")
            for name in ["Submit", "Reset", "Save changes"]:
                expect(page.get_by_role("button", name=name, exact=True)).to_be_visible()

            report = page.evaluate(audit)
            group = report["groups"][0]
            assert group["path"] == "/examples/audit-fixture.html"
            assert report["unsupportedContrast"] == 2, report
            assert [item["key"] for item in group["findings"] if item["code"] == "control-name"] == [
                "control-name-input-1", "control-name-input-5",
            ]
            assert {item["code"] for item in group["findings"]} == {
                "image-alt", "heading-level", "control-name", "contrast",
            }
            assert [item["ratio"] for item in group["findings"] if item["code"] == "contrast"] == [4.48]

            page.evaluate("""() => {
              document.querySelector("#missing-alt").alt = "Project cover";
              document.querySelector("#unlabelled").setAttribute("aria-label", "Project name");
              document.querySelector("#empty-label").labels[0].textContent = "Project number";
              const heading = document.createElement("h2");
              heading.textContent = "Projects";
              document.querySelector("#skipped-heading").replaceWith(heading);
              document.querySelector("#poor-contrast").style.color = "#111";
            }""")
            updated = page.evaluate(audit)
            assert updated["groups"][0]["findings"] == [], updated
            assert updated["unsupportedContrast"] == 2, updated
            browser.close()
            print("Chromium control names, contrast and DOM remediation passed")
    finally:
        server.shutdown()
        thread.join()
