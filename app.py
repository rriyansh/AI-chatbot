"""Local sample storefront for Ram Vastar Bhandar."""
import hashlib
import json
import os
import re
import sqlite3
from contextlib import closing
from pathlib import Path
from uuid import UUID, uuid4

from flask import Flask, jsonify, request, send_from_directory

ROOT = Path(__file__).resolve().parent
FREE_DELIVERY = 3000
DELIVERY = 99


class OrderError(Exception):
    def __init__(self, message, status=400):
        super().__init__(message)
        self.status = status


def create_app(db_path=None):
    app = Flask(__name__, static_folder=None)
    app.config["MAX_CONTENT_LENGTH"] = 32 * 1024
    store_path = Path(db_path or os.environ.get("RAM_STORE_DB") or (ROOT / "instance" / "store.sqlite3"))
    store_path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    if not store_path.exists():
        store_path.touch(mode=0o600, exist_ok=True)
    catalog = json.loads((ROOT / "catalog.json").read_text(encoding="utf-8"))
    products = {entry["id"]: entry for entry in catalog}

    def connect():
        connection = sqlite3.connect(store_path, timeout=5)
        connection.row_factory = sqlite3.Row
        return closing(connection)

    with connect() as db, db:
        db.executescript("""
            CREATE TABLE IF NOT EXISTS inventory (
                product TEXT NOT NULL, variant TEXT NOT NULL,
                stock INTEGER NOT NULL CHECK (stock >= 0),
                PRIMARY KEY (product, variant)
            );
            CREATE TABLE IF NOT EXISTS orders (
                request_id TEXT PRIMARY KEY,
                digest TEXT NOT NULL,
                receipt TEXT NOT NULL
            );
        """)
        db.executemany("INSERT OR IGNORE INTO inventory VALUES (?, ?, ?)", [
            (entry["id"], option["id"], option["stock"])
            for entry in catalog for option in entry["variants"]
        ])

    @app.after_request
    def headers(response):
        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["Referrer-Policy"] = "same-origin"
        response.headers["Content-Security-Policy"] = (
            "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; "
            "img-src 'self' data:; font-src 'self'; "
            "base-uri 'none'; frame-ancestors 'none'; form-action 'self'"
        )
        if request.path.startswith("/api/"):
            response.headers["Cache-Control"] = "no-store"
        return response

    @app.errorhandler(OrderError)
    def order_error(error):
        return jsonify(error=str(error)), error.status

    @app.errorhandler(413)
    def too_large(_error):
        return jsonify(error="This request is too large."), 413

    @app.get("/")
    def home():
        return send_from_directory(ROOT, "index.html")

    @app.get("/styles.css")
    def styles():
        return send_from_directory(ROOT, "styles.css")

    @app.get("/storefront.js")
    def storefront():
        return send_from_directory(ROOT, "storefront.js")

    @app.get("/assets/<path:name>")
    def assets(name):
        return send_from_directory(ROOT / "assets", name)

    @app.get("/api/products")
    def product_catalog():
        with connect() as db:
            inventory = {
                (row["product"], row["variant"]): row["stock"]
                for row in db.execute("SELECT product, variant, stock FROM inventory")
            }
        return jsonify(products=[
            {**entry, "variants": [
                {**option, "stock": inventory.get((entry["id"], option["id"]), 0)}
                for option in entry["variants"]
            ]}
            for entry in catalog
        ])

    @app.post("/api/orders")
    def place_order():
        if not request.is_json:
            raise OrderError("Send the checkout details as JSON.", 415)
        request_id, lines, customer = validate(request.get_json(silent=True))
        # Prototype orders do not retain contact or address details. The
        # normalized request is compared through a digest, not a PII log.
        digest = hashlib.sha256(
            json.dumps([lines, customer], ensure_ascii=False, sort_keys=True).encode("utf-8")
        ).hexdigest()
        with connect() as db, db:
            db.execute("BEGIN IMMEDIATE")
            original = db.execute(
                "SELECT digest, receipt FROM orders WHERE request_id = ?", (request_id,)
            ).fetchone()
            if original:
                if original["digest"] != digest:
                    raise OrderError("This checkout ID was already used for a different order.", 409)
                return jsonify(order=json.loads(original["receipt"]))

            final_lines = []
            for product_id, variant_id, quantity in lines:
                product = products.get(product_id)
                if not product:
                    raise OrderError("A product in the bag is no longer available.", 409)
                option = next((v for v in product["variants"] if v["id"] == variant_id), None)
                if not option:
                    raise OrderError("A selected option is no longer available.", 409)
                changed = db.execute(
                    "UPDATE inventory SET stock = stock - ? "
                    "WHERE product = ? AND variant = ? AND stock >= ?",
                    (quantity, product_id, variant_id, quantity),
                )
                if changed.rowcount != 1:
                    raise OrderError(f"Not enough stock for {product['name']} ({option['label']}).", 409)
                final_lines.append({
                    "product_id": product_id, "variant_id": variant_id, "quantity": quantity,
                    "name": product["name"], "variant": option["label"],
                    "price": product["price"], "line_total": product["price"] * quantity,
                })
            subtotal = sum(line["line_total"] for line in final_lines)
            shipping = 0 if subtotal >= FREE_DELIVERY else DELIVERY
            order = {
                "id": f"RVB-{uuid4().hex[:12].upper()}",
                "items": final_lines, "subtotal": subtotal, "shipping": shipping,
                "total": subtotal + shipping, "payment": "cod",
            }
            db.execute("INSERT INTO orders VALUES (?, ?, ?)", (request_id, digest, json.dumps(order)))
            return jsonify(order=order), 201

    return app


def validate(data):
    if not isinstance(data, dict):
        raise OrderError("Check your checkout details and try again.")
    try:
        request_id = str(UUID(data.get("request_id", "")))
    except (TypeError, ValueError, AttributeError):
        raise OrderError("The checkout ID is missing or invalid.") from None

    raw_items = data.get("items")
    if not isinstance(raw_items, list) or not 1 <= len(raw_items) <= 20:
        raise OrderError("Add between 1 and 20 items to your bag.")
    items = {}
    for line in raw_items:
        if not isinstance(line, dict):
            raise OrderError("An item in the bag is invalid.")
        product, variant, quantity = (line.get(key) for key in ("product_id", "variant_id", "quantity"))
        if (
            not isinstance(product, str) or not 1 <= len(product) <= 60
            or not isinstance(variant, str) or not 1 <= len(variant) <= 30
            or type(quantity) is not int or not 1 <= quantity <= 10
        ):
            raise OrderError("Choose a valid product, option, and quantity.")
        key = (product, variant)
        items[key] = items.get(key, 0) + quantity
        if items[key] > 10:
            raise OrderError("A product option is limited to 10 units per order.")
    lines = [(product, variant, quantity) for (product, variant), quantity in sorted(items.items())]

    raw_customer = data.get("customer")
    if not isinstance(raw_customer, dict):
        raise OrderError("Enter the checkout details.")
    customer = {}
    for key, minimum, maximum in (
        ("name", 2, 100), ("phone", 10, 18), ("address", 5, 240),
        ("city", 2, 80), ("state", 2, 80), ("pin", 6, 6),
    ):
        value = raw_customer.get(key)
        if not isinstance(value, str) or not minimum <= len(value.strip()) <= maximum:
            raise OrderError(f"Enter a valid {key}.")
        customer[key] = value.strip()
    phone = re.sub(r"[ ()-]", "", customer["phone"])
    if not re.fullmatch(r"(?:\+91)?[6-9][0-9]{9}", phone):
        raise OrderError("Enter a valid Indian mobile number.")
    if not re.fullmatch(r"[1-9][0-9]{5}", customer["pin"]):
        raise OrderError("Enter a six-digit Indian PIN code.")
    customer["phone"] = phone.removeprefix("+91")
    return request_id, lines, customer


if __name__ == "__main__":
    create_app().run(host="127.0.0.1", port=8000)
