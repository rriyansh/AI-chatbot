# Ram Vastar Bhandar

A local demo storefront for sarees and suits. Catalogue products, prices, stock and illustrations are samples, not verified store inventory. Checkout creates a demo cash-on-delivery receipt and updates inventory; it does not take payments, initiate delivery, or send messages. Use fictional checkout details.

## Run locally

From the repository root:

```bash
python3 -m venv .venv
source .venv/bin/activate
python -m pip install -r requirements.txt
python app.py
```

Open <http://127.0.0.1:8000>. Flask serves the UI and API on the same port; there is no separate frontend build.

## Storefront walkthrough

1. Browse the **Sarees** or **Suits** collection, or search by name.
2. Open a piece, pick a variant, and add it to the bag. The bag stays available after a refresh.
3. Continue to checkout with fictional details and choose **Place demo order**.
4. The server validates stock and prices and returns a receipt number.

The illustrated hero uses layered CSS perspective and responds to a desktop pointer. The layout works on mobile and respects reduced-motion preferences.

## Commerce backend

- `GET /api/products`: sample catalogue, available variants, and current stock.
- `POST /api/orders`: validates the bag and demo checkout fields, recalculates prices server-side, and reserves stock and saves a receipt in one SQLite transaction. Safe retries reuse the same request ID and do not reserve stock twice.
- Delivery is a sample INR 99 below INR 3,000 and free at or above that value.
- Orders and inventory live in `instance/store.sqlite3` by default; `RAM_STORE_DB` can select another file. Receipts do not contain customer contact or address fields. The prototype does not provide real order fulfilment, authentication, or a public admin interface. Keep it on localhost.
- Product illustrations are original placeholder artwork. Replace them with the store's approved product photography before accepting customer orders.

Run the API tests with `python -m unittest discover -s tests -v`.
