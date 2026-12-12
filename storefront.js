"use strict";

const $ = selector => document.querySelector(selector);
const productsEl = $("#products");
const catalogState = $("#catalog-state");
const panel = $("#panel");
const panelContent = $("#panel-content");
const bagButton = $("#bag-btn");
const currency = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 0 });
const keyFor = (product, variant) => JSON.stringify([product, variant]);
const categoryLabel = value => value === "sarees" ? "Saree" : "Suit set";
const readBag = () => {
  try {
    const stored = JSON.parse(localStorage.getItem("ram-vastar-bag-v1") || "[]");
    if (!Array.isArray(stored)) return [];
    const unique = new Map();
    for (const line of stored.slice(0, 20)) {
      if (line && typeof line.product_id === "string" && typeof line.variant_id === "string" &&
          Number.isSafeInteger(line.quantity) && line.quantity >= 1 && line.quantity <= 10) {
        unique.set(keyFor(line.product_id, line.variant_id), line);
      }
    }
    return [...unique.values()];
  } catch { return []; }
};
let bag = readBag();
let products = new Map();
let catalogStatus = "loading";
let category = "all";
let busy = false;
let retryOrder = null;
let previousFocus;
let noticeTimer;

function node(tag, attrs = {}, children = []) {
  const element = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (key === "text") element.textContent = value;
    else if (key === "onClick") element.addEventListener("click", value);
    else if (value != null) element.setAttribute(key, String(value));
  }
  element.append(...children.filter(Boolean));
  return element;
}
function button(label, onClick, className = "button", attrs = {}) {
  return node("button", { type: "button", class: className, text: label, onClick, ...attrs });
}
function money(value) { return currency.format(value); }
function notify(message) {
  const el = $("#notice");
  el.textContent = message;
  el.hidden = false;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => { el.hidden = true; }, 3600);
}
function writeBag() {
  try { localStorage.setItem("ram-vastar-bag-v1", JSON.stringify(bag)); } catch { /* Session bag still works. */ }
  const count = bag.reduce((sum, line) => sum + line.quantity, 0);
  $("#bag-count").textContent = count;
  bagButton.setAttribute("aria-label", `Open shopping bag, ${count} ${count === 1 ? "item" : "items"}`);
}
function image(product) {
  return node("img", { src: product.image, alt: `Illustration of ${product.name}`, loading: "lazy", width: 520, height: 640 });
}

function renderProducts() {
  const term = $("#search").value.trim().toLocaleLowerCase("en-IN");
  const visible = [...products.values()].filter(item =>
    (category === "all" || item.category === category) &&
    (!term || [item.name, item.description, categoryLabel(item.category), item.category].join(" ").toLocaleLowerCase("en-IN").includes(term)));
  productsEl.replaceChildren(...visible.map(product => {
    const available = product.variants.some(variant => variant.stock > 0);
    return node("article", { class: "card" }, [
      node("div", { class: "card-art" }, [image(product)]),
      node("div", { class: "card-details" }, [
        node("p", { class: "label", text: categoryLabel(product.category) }),
        node("h3", { text: product.name }),
        node("p", { class: "price", text: money(product.price) }),
        button(available ? "View piece" : "Sold out", () => productPanel(product.id), "button ghost", {
          "aria-label": available ? `View ${product.name}` : `${product.name} sold out`,
          disabled: available ? null : "",
        }),
      ]),
    ]);
  }));
  catalogState.textContent = visible.length ? `${visible.length} ${visible.length === 1 ? "piece" : "pieces"}` : "No pieces match your search.";
}
function setCategory(value) {
  category = value;
  for (const filter of document.querySelectorAll(".filter button")) {
    filter.setAttribute("aria-pressed", String(filter.dataset.category === value));
  }
  if (products.size) renderProducts();
}
document.querySelectorAll("[data-category]").forEach(control => control.addEventListener("click", () => setCategory(control.dataset.category)));
$("#search").addEventListener("input", () => { if (products.size) renderProducts(); });

async function loadProducts() {
  const response = await fetch("/api/products", { headers: { Accept: "application/json" }, cache: "no-store" });
  if (!response.ok) throw new Error("The collection couldn’t load.");
  const data = await response.json();
  if (!Array.isArray(data.products)) throw new Error("The collection couldn’t load.");
  products = new Map(data.products.map(product => [product.id, product]));
  catalogStatus = "ready";
  renderProducts();
  refreshWaitingBag();
}

function showPanel(title, content, focusSelector = "#panel-title") {
  if (!panel.open) previousFocus = document.activeElement;
  $("#panel-title").textContent = title;
  $("#panel-title").tabIndex = -1;
  panelContent.replaceChildren(...content);
  if (!panel.open) panel.showModal();
  panel.scrollTop = 0;
  panel.querySelector(focusSelector)?.focus();
}
function closePanel() { if (!busy && panel.open) panel.close(); }
$("#close-panel").addEventListener("click", closePanel);
panel.addEventListener("cancel", event => { if (busy) event.preventDefault(); });
panel.addEventListener("click", event => { if (event.target === panel) closePanel(); });
panel.addEventListener("close", () => {
  if (previousFocus?.isConnected) previousFocus.focus();
  else bagButton.focus();
});

function productPanel(id) {
  const product = products.get(id);
  if (!product) return;
  const select = node("select", { id: "variant", required: "" },
    product.variants.map(variant => node("option", {
      value: variant.id,
      text: variant.stock ? variant.label : `${variant.label} — sold out`,
      disabled: variant.stock ? null : "",
    })));
  const stock = node("p", { class: "muted", role: "status" });
  const add = button("Add to bag", () => {
    const variant = product.variants.find(value => value.id === select.value);
    if (!variant) return;
    const have = bag.find(line => keyFor(line.product_id,line.variant_id) === keyFor(id,variant.id));
    if ((have?.quantity || 0) >= Math.min(10, variant.stock)) return;
    if (!have && bag.length >= 20) { stock.textContent = "Your bag can hold up to 20 distinct options."; return; }
    if (have) have.quantity++;
    else bag.push({ product_id: id, variant_id: variant.id, quantity: 1 });
    writeBag();
    cartPanel();
  });
  function update() {
    const variant = product.variants.find(value => value.id === select.value);
    const inBag = bag.find(line => line.product_id === id && line.variant_id === select.value)?.quantity || 0;
    const available = Math.min(10, variant?.stock || 0) - inBag;
    stock.textContent = available > 0 ? `${available} available${inBag ? ` · ${inBag} already in bag` : ""}` :
      inBag ? "All available pieces of this option are already in your bag." : "Currently sold out.";
    add.disabled = available <= 0;
  }
  select.addEventListener("change", update);
  update();
  showPanel(product.name, [node("div", { class: "detail-grid" }, [
    image(product),
    node("div", {}, [
      node("p", { class: "label", text: categoryLabel(product.category) }),
      node("p", { class: "price", text: money(product.price) }),
      node("p", { text: product.description }),
      node("label", { class: "field", text: "Choose an option" }, [select]),
      stock,
      add,
    ]),
  ])]);
}

function bagLines() {
  return bag.map(line => {
    const product = products.get(line.product_id);
    const variant = product?.variants.find(item => item.id === line.variant_id);
    return { line, product, variant, valid: Boolean(variant && variant.stock >= line.quantity) };
  });
}
function totalsFor(lines) {
  const subtotal = lines.reduce((sum, row) => sum + (row.product?.price || 0) * row.line.quantity, 0);
  const shipping = !subtotal || subtotal >= 3000 ? 0 : 99;
  return { subtotal, shipping, total: subtotal + shipping };
}
function totalsView(totals) {
  return node("dl", { class: "totals" }, [
    ["Subtotal", money(totals.subtotal)], ["Delivery", totals.shipping ? money(totals.shipping) : "Free"], ["Total", money(totals.total)],
  ].map(([label, value]) => node("div", {}, [node("dt", { text: label }), node("dd", { text: value })])));
}
function changeQty(line, quantity, focusId) {
  if (quantity <= 0) bag = bag.filter(item => item !== line);
  else line.quantity = quantity;
  writeBag();
  cartPanel(focusId);
}
function cartPanel(focusId) {
  if (!bag.length) {
    showPanel("Your bag", [node("p", { text: "Your bag is empty." }), button("Keep browsing", closePanel)]);
    return;
  }
  if (catalogStatus !== "ready") {
    const waiting = catalogStatus === "loading";
    showPanel("Your bag", [
      node("p", {
        id: "bag-catalog-status", class: "muted", role: "status",
        text: waiting ? "Checking availability for your saved bag." :
          "The collection couldn’t load. Your saved bag is unchanged. Refresh the page to try again.",
      }),
      button("Keep browsing", closePanel),
    ]);
    return;
  }
  const lines = bagLines();
  const rows = lines.map(({ line, product, variant, valid }, i) => {
    const name = product?.name || "Unavailable piece";
    return node("div", { class: "bag-row" }, [
      node("div", {}, [
        node("strong", { text: name }),
        node("p", { text: variant ? variant.label : "Option no longer available" }),
        !valid ? node("p", { class: "error", text: variant?.stock ? `Only ${variant.stock} in stock. Reduce the quantity or remove this piece.` : "Remove this unavailable piece to continue." }) : null,
        product ? node("p", { class: "price", text: money(product.price * line.quantity) }) : null,
      ]),
      node("div", { class: "bag-controls" }, [
        button("−", () => changeQty(line, line.quantity - 1, `qty-minus-${i}`), "icon-button", { id: `qty-minus-${i}`, "aria-label": `Decrease quantity of ${name}` }),
        node("span", { text: String(line.quantity), "aria-label": "Quantity" }),
        button("+", () => changeQty(line, line.quantity + 1, `qty-plus-${i}`), "icon-button", {
          id: `qty-plus-${i}`, "aria-label": `Increase quantity of ${name}`,
          disabled: line.quantity >= Math.min(10, variant?.stock || 0) ? "" : null,
        }),
        button("Remove", () => changeQty(line, 0), "link-button", { "aria-label": `Remove ${name}` }),
      ]),
    ]);
  });
  const canCheckout = lines.every(({ valid }) => valid);
  showPanel("Your bag", [
    ...rows, totalsView(totalsFor(lines)),
    node("p", { class: "muted", text: "Free delivery on ₹3,000 or more; otherwise ₹99." }),
    button("Continue to checkout", checkoutPanel, "button", { disabled: canCheckout ? null : "" }),
  ]);
  const focus = focusId ? document.getElementById(focusId) : null;
  if (focus && !focus.disabled) focus.focus();
}
function refreshWaitingBag() {
  if (panel.open && panelContent.querySelector("#bag-catalog-status")) cartPanel();
}
bagButton.addEventListener("click", () => cartPanel());

function field(label, name, attrs, isWide) {
  const input = node(name === "address" ? "textarea" : "input", { name, id: `checkout-${name}`, required: "", ...attrs });
  return node("label", { class: `field${isWide ? " wide" : ""}`, text: label }, [input]);
}
function checkoutPanel() {
  const lines = bagLines();
  if (!lines.length || lines.some(({valid}) => !valid)) { cartPanel(); return; }
  const form = node("form", { id: "checkout-form" }, [
    node("p", { class: "muted", text: "Demo checkout. Use sample details. Cash on delivery is simulated; no payment or dispatch takes place." }),
    node("div", { class: "fields" }, [
      field("Full name", "name", { autocomplete: "name", minlength: 2, maxlength: 100 }, false),
      field("10-digit mobile number", "phone", { type: "tel", autocomplete: "tel-national", inputmode: "numeric", pattern: "[6-9][0-9]{9}", maxlength: 10 }, false),
      field("Street address", "address", { autocomplete: "street-address", minlength: 5, maxlength: 240, rows: 2 }, true),
      field("City", "city", { autocomplete: "address-level2", minlength: 2, maxlength: 80 }, false),
      field("State", "state", { autocomplete: "address-level1", minlength: 2, maxlength: 80 }, false),
      field("PIN code", "pin", { autocomplete: "postal-code", inputmode: "numeric", pattern: "[1-9][0-9]{5}", maxlength: 6 }, false),
    ]),
    totalsView(totalsFor(lines)),
    node("p", { id: "checkout-error", class: "error", role: "alert", hidden: "" }),
    node("div", { class: "panel-actions" }, [
      node("button", { type: "submit", class: "button", id: "order-btn", text: "Place demo order" }),
      button("Back to bag", () => cartPanel(), "button ghost", { id: "back-bag" }),
    ]),
  ]);
  form.addEventListener("submit", sendOrder);
  showPanel("Checkout", [form], "#checkout-name");
}

async function sendOrder(event) {
  event.preventDefault();
  if (busy) return;
  const form = event.currentTarget;
  const submit = $("#order-btn");
  const back = $("#back-bag");
  const close = $("#close-panel");
  const errorEl = $("#checkout-error");
  const customer = Object.fromEntries([...new FormData(form)].map(([name, value]) => [name, value.trim()]));
  const items = bag.map(({product_id, variant_id, quantity}) => ({ product_id, variant_id, quantity }));
  const fingerprint = JSON.stringify({ items, customer });
  busy = true;
  submit.disabled = back.disabled = close.disabled = true;
  form.setAttribute("aria-busy", "true");
  submit.textContent = "Placing order…";
  errorEl.hidden = true;
  try {
    if (!retryOrder || retryOrder.fingerprint !== fingerprint) retryOrder = { fingerprint, id: crypto.randomUUID() };
    const response = await fetch("/api/orders", {
      method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ items, customer, request_id: retryOrder.id }),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || !data.order) {
      if (response.status === 409) await loadProducts().catch(() => {});
      throw new Error(data.error || "We couldn’t confirm the order. Try again.");
    }
    const order = data.order;
    if (order.id == null || !Number.isFinite(order.total)) throw new Error("We couldn’t confirm the order. Try again.");
    bag = [];
    retryOrder = null;
    writeBag();
    showPanel("Order received", [
      node("p", { class: "label", text: `Order ${order.id}` }),
      node("p", { text: `Total: ${money(order.total)} · Cash on delivery (demo)` }),
      node("p", { class: "muted", text: "The demo order was recorded. No payment was taken, and nothing will be dispatched." }),
      button("Continue browsing", closePanel),
    ]);
    loadProducts().catch(() => {});
  } catch (error) {
    errorEl.textContent = error.message || "Couldn’t place the order.";
    errorEl.hidden = false;
  } finally {
    busy = false;
    submit.disabled = back.disabled = close.disabled = false;
    form.removeAttribute("aria-busy");
    submit.textContent = "Place demo order";
  }
}

const frame = $("#hero-frame");
const tilt = $("#hero-tilt");
const still = window.matchMedia("(prefers-reduced-motion: reduce)");
frame.addEventListener("pointermove", event => {
  if (still.matches || event.pointerType !== "mouse") return;
  const area = frame.getBoundingClientRect();
  tilt.style.setProperty("--rx", `${(-(event.clientY - area.top) / area.height + .5) * 16}deg`);
  tilt.style.setProperty("--ry", `${((event.clientX - area.left) / area.width - .5) * 18}deg`);
});
frame.addEventListener("pointerleave", () => {
  tilt.style.removeProperty("--rx");
  tilt.style.removeProperty("--ry");
});

writeBag();
loadProducts().catch(() => {
  catalogStatus = "failed";
  refreshWaitingBag();
  catalogState.textContent = "The collection couldn’t load. Refresh the page to try again.";
  notify("Couldn’t load products.");
});
