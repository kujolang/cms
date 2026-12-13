"""Test native browser behavior in a local fixture using optional Playwright."""
import os
from datetime import datetime, timedelta
from pathlib import Path
import subprocess
from urllib.request import Request, urlopen
from playwright.sync_api import expect, sync_playwright

root = Path(__file__).resolve().parents[1]
fixture_env = os.environ.copy()
test_token = fixture_env.pop("POPUP_CMS_TEST_TOKEN", None)
test_plugin = fixture_env.pop("POPUP_CMS_TEST_PLUGIN", None)
fixture = subprocess.Popen(
    ["node", str(root / "scripts/browser-fixture.mjs")],
    stdout=subprocess.PIPE, text=True, env=fixture_env,
)
try:
    origin = fixture.stdout.readline().strip()
    assert origin.startswith("http://127.0.0.1:"), origin
    starts = datetime.fromisoformat(fixture.stdout.readline().strip().replace("Z", "+00:00"))
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(executable_path=os.environ.get("POPUP_CHROMIUM"), env=fixture_env, timeout=120_000)
        page = browser.new_page(viewport={"width": 390, "height": 844})
        page.set_default_timeout(30_000)

        def navigate(path):
            page.goto(origin + path, wait_until="domcontentloaded", timeout=90_000)
            expect(page.locator("body")).to_have_attribute("data-ready", "true", timeout=30_000)

        dialog = page.get_by_role("dialog")
        preview = page.get_by_role("button", name="Open preview")
        offer = page.get_by_role("button", name="Open offer")
        dismiss = page.get_by_role("button", name="Close promotion")

        navigate("/shopper")
        preview.click()
        expect(dialog).to_have_count(0)
        navigate("/shop/item")
        preview.focus()
        page.keyboard.press("Enter")
        expect(dialog).to_have_accessible_name("Featured <b>preview</b>")
        expect(dialog).to_have_attribute("data-campaign", "season-preview")
        expect(dialog.locator("b")).to_have_count(0)
        expect(dismiss).to_be_focused()
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        page.keyboard.press("Escape")
        expect(dialog).to_have_count(0)
        expect(preview).to_be_focused()
        preview.click()
        expect(dialog).to_have_count(0)
        assert page.evaluate("[storageReads, storageWrites]") == [0, 0]

        navigate("/offers")
        offer.click()
        expect(dialog).to_have_count(0)
        assert page.evaluate("[storageReads, storageWrites]") == [0, 0]
        page.evaluate("setPermission(true)")
        offer.click()
        expect(dialog).to_be_visible()
        assert page.evaluate("[storageReads, storageWrites]") == [1, 1]
        page.evaluate("setPermission(false)")
        expect(dialog).to_have_count(0)
        expect(offer).to_be_focused()
        navigate("/offers")
        page.evaluate("setPermission(true)")
        with page.expect_response("**/popup/v1/promotions"):
            offer.click()
        page.wait_for_function("window.storageReads === 1")
        expect(dialog).to_have_count(0)
        assert page.evaluate("[storageReads, storageWrites]") == [1, 0]

        navigate("/events")
        expect(dialog).to_have_accessible_name("Delayed preview")
        dismiss.click()
        expect(dialog).to_have_count(0)
        assert page.evaluate("[storageReads, storageWrites]") == [0, 0]
        scheduled = browser.new_page()
        scheduled.clock.install(time=starts - timedelta(seconds=10))
        scheduled.clock.pause_at(starts - timedelta(seconds=9))
        scheduled.goto(origin + "/upcoming", wait_until="domcontentloaded")
        expect(scheduled.locator("body")).to_have_attribute("data-ready", "true")
        upcoming = scheduled.get_by_role("dialog")
        expect(upcoming).to_have_count(0)
        scheduled.clock.run_for(9000)
        expect(upcoming).to_have_count(0)
        scheduled.clock.run_for(1500)
        expect(upcoming).to_have_accessible_name("Scheduled preview")
        scheduled.close()

        if test_plugin and test_token and os.environ.get("POPUP_CMS_ORIGIN"):
            navigate("/shop/item")
            request = Request(os.environ["POPUP_CMS_ORIGIN"] + test_plugin, b'{"status":"inactive"}',
                              {"Authorization": "Bearer " + test_token, "Content-Type": "application/json"}, method="PATCH")
            with urlopen(request, timeout=5) as response:
                assert response.status == 200
            with page.expect_response("**/popup/v1/promotions") as result:
                preview.click()
            assert result.value.json() == []
            expect(dialog).to_have_count(0)
        browser.close()
        print("Popup Builder native focus, Escape, targeting, delay, campaign and consent tests passed")
finally:
    fixture.terminate()
    try:
        fixture.wait(timeout=10)
    except subprocess.TimeoutExpired:
        fixture.kill()
