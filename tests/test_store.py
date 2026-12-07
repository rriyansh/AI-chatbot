import sqlite3
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from uuid import uuid4

from app import create_app


def payload(product="noor-sand", variant="m", quantity=1):
    return {
        "request_id": str(uuid4()),
        "items": [{"product_id": product, "variant_id": variant, "quantity": quantity}],
        "customer": {
            "name": "Demo Shopper", "phone": "9000000000",
            "address": "10 Demo Lane", "city": "Mathura",
            "state": "Uttar Pradesh", "pin": "281001",
        },
    }


class StoreTests(TestCase):
    def setUp(self):
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.database = Path(directory.name) / "store.sqlite3"
        self.client = create_app(self.database).test_client()

    def stock(self, product, variant, client=None):
        response = (client or self.client).get("/api/products")
        products = response.json["products"]
        return next(option["stock"] for row in products if row["id"] == product
                    for option in row["variants"] if option["id"] == variant)

    def test_catalog_assets_and_pricing(self):
        products = self.client.get("/api/products").json["products"]
        self.assertEqual({item["category"] for item in products}, {"sarees", "suits"})
        for item in products:
            with self.client.get(item["image"]) as response:
                self.assertEqual(response.status_code, 200)
                self.assertEqual(response.mimetype, "image/svg+xml")
        raw = payload()
        raw["items"][0]["price"] = 1
        result = self.client.post("/api/orders", json=raw)
        self.assertEqual(result.status_code, 201)
        self.assertEqual(result.json["order"]["total"], 2389)
        with sqlite3.connect(self.database) as conn:
            self.assertNotIn("Demo Lane", conn.execute("SELECT receipt FROM orders").fetchone()[0])

    def test_duplicate_retry_does_not_decrement_inventory_again(self):
        start = self.stock("noor-sand", "m")
        raw = payload()
        first = self.client.post("/api/orders", json=raw)
        recreated = create_app(self.database).test_client()
        retry = recreated.post("/api/orders", json=raw)
        self.assertEqual(retry.status_code, 200)
        self.assertEqual(first.json, retry.json)
        self.assertEqual(self.stock("noor-sand", "m", recreated), start - 1)
        raw["items"][0]["quantity"] = 2
        self.assertEqual(recreated.post("/api/orders", json=raw).status_code, 409)

    def test_unavailable_stock_rolls_back_all_items(self):
        start = self.stock("gulabi-silk", "standard")
        raw = payload("gulabi-silk", "standard")
        raw["items"].append({"product_id": "noor-sand", "variant_id": "m", "quantity": 10})
        self.assertEqual(self.client.post("/api/orders", json=raw).status_code, 409)
        self.assertEqual(self.stock("gulabi-silk", "standard"), start)
        with sqlite3.connect(self.database) as conn:
            self.assertEqual(conn.execute("SELECT COUNT(*) FROM orders").fetchone()[0], 0)

    def test_validate_customer_variant_and_quantities(self):
        bad = payload()
        bad["customer"]["pin"] = "12345"
        self.assertEqual(self.client.post("/api/orders", json=bad).status_code, 400)
        self.assertEqual(self.client.post("/api/orders", json=payload(variant="none")).status_code, 409)
        self.assertEqual(self.client.post("/api/orders", json=payload(quantity=True)).status_code, 400)
        self.assertEqual(self.client.post("/api/orders", data={}).status_code, 415)

    def test_free_shipping_and_persisted_stock(self):
        first = self.client.post("/api/orders", json=payload("gulabi-silk", "standard", 6))
        self.assertEqual(first.status_code, 201)
        self.assertEqual(first.json["order"]["shipping"], 0)
        self.assertEqual(self.stock("gulabi-silk", "standard", create_app(self.database).test_client()), 0)
        self.assertEqual(self.client.post("/api/orders", json=payload("gulabi-silk", "standard")).status_code, 409)
