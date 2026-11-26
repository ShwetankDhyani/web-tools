import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { nanoid } from "nanoid";
import { parseHTML } from "linkedom";
import type { PriceUser, TrackedProduct } from "./price-types";

export type { PriceUser, TrackedProduct };

type OtpRecord = {
  username: string;
  code: string;
  createdAt: string;
};

type StoreShape = {
  products: TrackedProduct[];
  users: PriceUser[];
  otps: OtpRecord[];
  sessions: Record<string, { username: string; createdAt: string }>;
};

const DATA_DIR = join(process.cwd(), "data", "prices");
const STORE_PATH = join(DATA_DIR, "store.json");

function ensure() {
  mkdirSync(DATA_DIR, { recursive: true });
  if (!existsSync(STORE_PATH)) {
    const empty: StoreShape = { products: [], users: [], otps: [], sessions: {} };
    writeFileSync(STORE_PATH, JSON.stringify(empty, null, 2));
  }
}

function readStore(): StoreShape {
  ensure();
  try {
    return JSON.parse(readFileSync(STORE_PATH, "utf8")) as StoreShape;
  } catch {
    return { products: [], users: [], otps: [], sessions: {} };
  }
}

function writeStore(store: StoreShape) {
  ensure();
  const tmp = `${STORE_PATH}.tmp`;
  writeFileSync(tmp, JSON.stringify(store, null, 2));
  renameSync(tmp, STORE_PATH);
}

/** Demo OTP-on-screen only when explicitly enabled. Production default: Telegram. */
export function getDemoMode(): boolean {
  return process.env.PRICE_TRACKER_DEMO === "1";
}

export function listProducts(username: string): TrackedProduct[] {
  return readStore().products.filter((p) => p.username === username);
}

export function listAllProducts(): TrackedProduct[] {
  return readStore().products;
}

export function addProduct(
  username: string,
  input: {
    url: string;
    name: string;
    currentPrice: number | null;
    targetPrice: number;
    currency: string;
  },
): TrackedProduct {
  const store = readStore();
  const product: TrackedProduct = {
    id: nanoid(10),
    url: input.url,
    name: input.name,
    currentPrice: input.currentPrice,
    targetPrice: input.targetPrice,
    currency: input.currency,
    username,
    lastChecked: input.currentPrice != null ? new Date().toISOString() : null,
    notified: false,
    createdAt: new Date().toISOString(),
    priceHistory:
      input.currentPrice != null
        ? [{ at: new Date().toISOString(), price: input.currentPrice }]
        : [],
    errorCount: 0,
    lastError: "",
  };
  store.products.push(product);
  writeStore(store);
  return product;
}

export function deleteProduct(username: string, id: string): boolean {
  const store = readStore();
  const before = store.products.length;
  store.products = store.products.filter(
    (p) => !(p.id === id && p.username === username),
  );
  writeStore(store);
  return store.products.length < before;
}

export function updateProduct(
  username: string,
  id: string,
  patch: Partial<Pick<TrackedProduct, "targetPrice" | "name" | "currentPrice" | "lastChecked" | "priceHistory" | "notified" | "lastError" | "errorCount">>,
): TrackedProduct | null {
  const store = readStore();
  const idx = store.products.findIndex((p) => p.id === id && p.username === username);
  if (idx < 0) return null;
  store.products[idx] = { ...store.products[idx], ...patch };
  writeStore(store);
  return store.products[idx];
}

export function createOtp(username: string): { code: string; demo: boolean } {
  const store = readStore();
  const code = String(Math.floor(100000 + Math.random() * 900000));
  store.otps = store.otps.filter((o) => o.username !== username.toLowerCase());
  store.otps.push({
    username: username.toLowerCase(),
    code,
    createdAt: new Date().toISOString(),
  });
  writeStore(store);
  return { code, demo: getDemoMode() };
}

export function verifyOtp(username: string, code: string): string | null {
  const store = readStore();
  const record = store.otps.find((o) => o.username === username.toLowerCase());
  if (!record) return null;
  const age = Date.now() - new Date(record.createdAt).getTime();
  if (age > 10 * 60 * 1000) return null;
  if (record.code !== code.trim()) return null;

  const sessionId = nanoid(24);
  store.sessions[sessionId] = {
    username: username.toLowerCase(),
    createdAt: new Date().toISOString(),
  };
  store.otps = store.otps.filter((o) => o.username !== username.toLowerCase());

  if (!store.users.some((u) => u.username === username.toLowerCase())) {
    const isAdmin =
      store.users.length === 0 ||
      username.toLowerCase() === (process.env.ADMIN_USERNAME || "").toLowerCase();
    store.users.push({
      username: username.toLowerCase(),
      createdAt: new Date().toISOString(),
      isAdmin,
    });
  }
  writeStore(store);
  return sessionId;
}

export function sessionUser(sessionId: string | undefined): PriceUser | null {
  if (!sessionId) return null;
  const store = readStore();
  const session = store.sessions[sessionId];
  if (!session) return null;
  const user = store.users.find((u) => u.username === session.username);
  if (!user) return null;
  return { ...user, isAdmin: userIsAdmin(user, store) };
}

export function userIsAdmin(user: PriceUser, store?: StoreShape): boolean {
  const data = store ?? readStore();
  const envAdmin = (process.env.ADMIN_USERNAME || "").replace(/^@/, "").toLowerCase();
  if (envAdmin && user.username === envAdmin) return true;
  if (user.isAdmin) return true;
  if (data.users.length === 1) return true;
  return false;
}

export function listUsers(): PriceUser[] {
  const store = readStore();
  return store.users.map((u) => ({ ...u, isAdmin: userIsAdmin(u, store) }));
}

export function deleteProductAdmin(id: string): boolean {
  const store = readStore();
  const before = store.products.length;
  store.products = store.products.filter((p) => p.id !== id);
  writeStore(store);
  return store.products.length < before;
}

export function adminOverview() {
  const store = readStore();
  const products = store.products;
  return {
    totalProducts: products.length,
    active: products.filter((p) => !p.notified).length,
    notified: products.filter((p) => p.notified).length,
    erroring: products.filter((p) => p.errorCount >= 3).length,
    totalUsers: store.users.length,
  };
}

export function destroySession(sessionId: string | undefined) {
  if (!sessionId) return;
  const store = readStore();
  delete store.sessions[sessionId];
  writeStore(store);
}

export function currencyFromUrl(url: string): string {
  try {
    const host = new URL(url).hostname.toLowerCase();
    if (host.includes(".in") || host.endsWith("flipkart.com")) return "₹";
    if (host.includes(".co.uk")) return "£";
    if (host.includes(".de") || host.includes(".fr") || host.includes(".es")) return "€";
    return "$";
  } catch {
    return "$";
  }
}

/** Lightweight public-page price extraction via JSON-LD / meta tags. */
export async function scrapeProduct(url: string): Promise<{
  name: string;
  price: number | null;
  currency: string;
}> {
  const currency = currencyFromUrl(url);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: {
        "User-Agent":
          "Mozilla/5.0 (compatible; WebToolsWiki/2.0; +https://webtools.wiki)",
        Accept: "text/html",
      },
      redirect: "follow",
    });
    if (!res.ok) {
      return { name: guessName(url), price: null, currency };
    }
    return extractProduct(await res.text(), guessName(url), currency);
  } catch {
    return { name: guessName(url), price: null, currency };
  } finally {
    clearTimeout(timer);
  }
}

type StructuredProduct = {
  "@graph"?: StructuredProduct[];
  name?: unknown;
  offers?: unknown;
  Offers?: unknown;
};

export function extractProduct(html: string, fallbackName: string, fallbackCurrency: string) {
  const { document } = parseHTML(html);
  let name = (
    document.querySelector('meta[property="og:title"], meta[name="og:title"]')?.getAttribute("content") ||
    document.querySelector("title")?.textContent ||
    fallbackName
  ).trim().slice(0, 200);

  for (const script of document.querySelectorAll('script[type="application/ld+json"]')) {
    let data: StructuredProduct | StructuredProduct[];
    try {
      data = JSON.parse(script.textContent ?? "");
    } catch {
      continue;
    }
    const nodes = (Array.isArray(data) ? data : [data]).flatMap((node) =>
      Array.isArray(node?.["@graph"]) ? [node, ...node["@graph"]] : [node],
    );
    for (const node of nodes) {
      const offers = node?.offers ?? node?.Offers;
      for (const offer of Array.isArray(offers) ? offers : [offers]) {
        const amount = parsePrice(offer?.price);
        if (amount === null) continue;
        if (typeof node?.name === "string" && node.name.trim()) {
          name = node.name.trim().slice(0, 200);
        }
        const currency = typeof offer.priceCurrency === "string" && offer.priceCurrency.trim()
          ? symbolFor(offer.priceCurrency.trim())
          : fallbackCurrency;
        return { name, price: amount, currency };
      }
    }
  }

  const amount = document.querySelector(
    'meta[property="product:price:amount"], meta[name="product:price:amount"], meta[property="og:price:amount"], meta[name="og:price:amount"], [itemprop="price"]',
  );
  const currency = document.querySelector(
    'meta[property="product:price:currency"], meta[name="product:price:currency"], meta[property="og:price:currency"], meta[name="og:price:currency"], [itemprop="priceCurrency"]',
  );
  const currencyCode = (currency?.getAttribute("content") || currency?.textContent)?.trim();
  const price = parsePrice(amount?.getAttribute("content") || amount?.getAttribute("value") || amount?.textContent);
  if (price !== null) {
    return { name, price, currency: currencyCode ? symbolFor(currencyCode) : fallbackCurrency };
  }

  const product = document.querySelector(".product_main");
  const displayedPrice = product?.querySelector(".price_color")?.textContent?.trim();
  const match = displayedPrice?.match(/^([$£€₹¥])\s*(\d+(?:[.,]\d{2})?)$/);
  if (match) {
    const heading = product?.querySelector("h1")?.textContent?.trim();
    return {
      name: heading?.slice(0, 200) || name,
      price: parsePrice(match[2].replace(",", ".")),
      currency: match[1],
    };
  }
  return { name, price: null, currency: fallbackCurrency };
}

function parsePrice(value: unknown): number | null {
  if (typeof value !== "number" && (typeof value !== "string" || !value.trim())) {
    return null;
  }
  const price = Number(value);
  return Number.isFinite(price) && price >= 0 ? price : null;
}

function guessName(url: string): string {
  try {
    const u = new URL(url);
    const part = u.pathname.split("/").filter(Boolean).pop() || u.hostname;
    return decodeURIComponent(part).replace(/[-_]+/g, " ").slice(0, 80);
  } catch {
    return "Tracked product";
  }
}

function symbolFor(code: string): string {
  const map: Record<string, string> = {
    USD: "$",
    INR: "₹",
    EUR: "€",
    GBP: "£",
    JPY: "¥",
  };
  return map[code.toUpperCase()] ?? code;
}
