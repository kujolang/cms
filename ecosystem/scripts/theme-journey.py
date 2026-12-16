"""Keyboard and accessibility tree checks against installed public themes."""
import json
from pathlib import Path
import sys
from time import sleep
from playwright.sync_api import sync_playwright

DESTINATIONS = json.loads(Path(__file__).with_name("theme-journeys.json").read_text())


def check_document(page, session):
    page.locator("main").wait_for()
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"), page.url
    nodes = session.send("Accessibility.getFullAXTree")["nodes"]
    roles = [(node["role"]["value"], node.get("name", {}).get("value"))
             for node in nodes if not node["ignored"]]
    assert sum(role == "main" for role, name in roles) == 1, page.url
    assert any(role == "heading" and name for role, name in roles), page.url
    assert not any(role in ("button", "link", "textbox") and not name for role, name in roles), page.url


def journey(browser, origin, destination, width):
    page = browser.new_page(viewport={"width": width, "height": 800})
    page.route("**/*", lambda route: route.continue_()
               if route.request.url.startswith(origin + "/") else route.abort())
    page.set_default_timeout(5000)
    session = page.context.new_cdp_session(page)
    # The isolated CMS may still be settling immediately after seeding.
    # Retry only transient unavailability and preserve the status trace.
    statuses = []
    for pause in (0, 0.15, 0.5):
        if pause:
            sleep(pause)
        statuses.append(page.goto(origin + "/").status)
        if statuses[-1] != 503:
            break
    assert statuses[-1] == 200, (origin, width, statuses)
    if len(statuses) > 1:
        print("Home readiness", width, statuses)
    check_document(page, session)
    for _ in range(100):
        page.keyboard.press("Tab")
        if page.evaluate("url => document.activeElement.href === url", origin + destination):
            break
    else:
        raise AssertionError("Keyboard could not reach " + destination)
    assert page.locator(":focus").is_visible()
    with page.expect_navigation() as navigation:
        page.keyboard.press("Enter")
    assert navigation.value.status == 200 and page.url == origin + destination, page.url
    check_document(page, session)
    page.go_back()
    assert page.url == origin + "/"
    page.close()


if __name__ == "__main__":
    chrome, site, key = sys.argv[1:]
    with sync_playwright() as client:
        browser = client.chromium.launch(executable_path=chrome)
        for width in (375, 1280):
            journey(browser, site, DESTINATIONS[key], width)
        browser.close()
