"""Exercise the installed portal through an authenticated host on loopback."""
import os
from pathlib import Path
from playwright.sync_api import expect, sync_playwright

origin = os.environ["PORTAL_TEST_ORIGIN"]
project = origin + "/portal/projects/client-project"
with sync_playwright() as playwright:
    browser = playwright.chromium.launch(executable_path=os.environ.get("PORTAL_CHROMIUM"))
    def account(name, width):
        context = browser.new_context(viewport={"width": width, "height": 844}, accept_downloads=True)
        context.add_cookies([{"name": "fixture_session", "value": os.environ["PORTAL_TEST_" + name],
                              "url": origin, "httpOnly": True, "sameSite": "Lax"}])
        return context.new_page()

    client = account("CLIENT", 390)
    client.goto(origin + "/portal")
    expect(client.get_by_role("heading", name="Your projects")).to_be_visible()
    expect(client.get_by_role("link", name="Outside Project")).to_have_count(0)
    client.get_by_role("link", name="Client Project").click()
    expect(client.get_by_role("heading", name="Private project update")).to_be_visible()
    expect(client.get_by_role("button", name="Post update")).to_have_count(0)
    assert client.evaluate("document.documentElement.scrollWidth <= innerWidth")
    client.get_by_role("textbox", name="Message").fill("A browser client message.")
    with client.expect_response(lambda response: response.request.method == "POST") as submitted:
        client.get_by_role("button", name="Send message").click()
    assert submitted.value.status == 303, str(submitted.value.status) + " " + client.locator("main").inner_text()
    expect(client.get_by_text("A browser client message.")).to_be_visible()
    assert not client.locator("main img").count()
    with client.expect_download() as transfer:
        client.get_by_role("link", name="Project outline").click()
    assert transfer.value.suggested_filename == "outline.txt"
    assert Path(transfer.value.path()).read_text() == "Fictional client portal fixture.\n"

    staff = account("STAFF", 1200)
    staff.goto(project)
    expect(staff.get_by_text("A browser client message.")).to_be_visible()
    staff.get_by_role("textbox", name="Update title").fill("Browser staff update")
    staff.get_by_role("textbox", name="Update", exact=True).fill("Visible to both assigned accounts.")
    staff.get_by_role("button", name="Post update").click()
    expect(staff.get_by_role("heading", name="Browser staff update")).to_be_visible()
    client.reload()
    expect(client.get_by_role("heading", name="Browser staff update")).to_be_visible()

    outsider = account("OUTSIDER", 860)
    outsider.goto(origin + "/portal")
    expect(outsider.get_by_role("link", name="Outside Project")).to_be_visible()
    expect(outsider.get_by_role("link", name="Client Project")).to_have_count(0)
    assert outsider.goto(project).status == 404
    assert outsider.request.get(project + "/files/outline").status == 404
    expect(outsider.get_by_text("A browser client message.")).to_have_count(0)
    browser.close()
