"""Keyboard and accessibility tree checks against installed public themes."""
import sys
from playwright.sync_api import sync_playwright

DESTINATIONS = {
    "academy": "/course/drawing-as-observation",
    "agency": "/case_study/museum-wayfinding",
    "archive": "/photo_collection/water-marks",
    "athletic": "/class_session/tuesday-starter",
    "backstage": "/event/signal-house-session",
    "blueprint": "/project/courtyard-reading-room",
    "byline": "/book/small-places",
    "cause": "/program/seed-starter-table",
    "collective": "/membership_tier/reading-circle",
    "counsel": "/practice_area/business-transitions",
    "digital-goods": "/product/signal-desk",
    "dispatch": "/article/dispatch-northbank-rail",
    "editorial": "/issue/the-public-life",
    "estate": "/property/ridge-view-cottage",
    "foundation": "/page/foundation-contact",
    "frequency": "/episode/walking-the-station",
    "index": "/document/getting-started-v1",
    "journal": "/article/journal-when-the-tide-goes-out",
    "launchpad": "/feature/incident-notes",
    "ledger": "/page/ledger-contact",
    "market": "/product_listing/brickhouse-ceramic-cup",
    "merchant": "/product/salt-jar",
    "practice": "/page/practice-appointments",
    "signal": "/issue/going-the-long-way",
    "studio": "/project/festival-reading-list",
    "supply": "/product/field-repair-case",
    "table": "/menu_item/pear-and-almond-cake",
    "thread": "/product/yard-trouser",
    "tradesman": "/page/request-a-quote",
    "venue": "/event/evening-in-the-small-room",
}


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
    assert page.goto(origin + "/").status == 200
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
