"""Optional real Chromium regressions.

Install playwright and its Chromium, then run the suite with RVB_TEST_BROWSER=1.
"""
import os
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Thread
from unittest import TestCase, skipUnless

from werkzeug.serving import make_server

from app import create_app

RUN_BROWSER = os.environ.get("RVB_TEST_BROWSER") == "1"
if RUN_BROWSER:
    from playwright.sync_api import expect, sync_playwright


@skipUnless(RUN_BROWSER, "set RVB_TEST_BROWSER=1 to run the browser tests")
class CartLoadingTests(TestCase):
    def setUp(self):
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        server = make_server("127.0.0.1", 0, create_app(Path(directory.name) / "store.sqlite3"))
        self.addCleanup(server.server_close)
        thread = Thread(target=server.serve_forever)
        thread.start()
        self.addCleanup(thread.join)
        self.addCleanup(server.shutdown)

        playwright = sync_playwright().start()
        self.addCleanup(playwright.stop)
        browser = playwright.chromium.launch(executable_path=os.environ.get("RVB_TEST_CHROMIUM"))
        self.addCleanup(browser.close)
        self.page = browser.new_page()
        self.pending = []
        self.page.add_init_script("""
            localStorage.setItem("ram-vastar-bag-v1", JSON.stringify([
                { product_id: "noor-sand", variant_id: "m", quantity: 1 }
            ]));
        """)
        self.page.route("**/api/products", self.pending.append)
        self.page.goto(f"http://127.0.0.1:{server.server_port}", wait_until="domcontentloaded")
        self.page.get_by_role("button", name="Open shopping bag, 1 item").click()
        self.bag = self.page.get_by_role("dialog")

    def test_open_bag_recovers_when_catalog_arrives(self):
        self.pending.pop().continue_()
        expect(self.bag.get_by_role("button", name="Continue to checkout")).to_be_enabled()

    def test_open_bag_reports_catalog_failure_without_discarding_items(self):
        expect(self.bag.get_by_text("Checking availability for your saved bag.")).to_be_visible()
        expect(self.bag.get_by_text("Unavailable piece")).to_have_count(0)
        self.pending.pop().abort()
        expect(self.bag.get_by_text("The collection couldn’t load. Your saved bag is unchanged.")).to_be_visible()
        self.bag.get_by_role("button", name="Keep browsing").click()
        expect(self.page.get_by_role("button", name="Open shopping bag, 1 item")).to_be_visible()
