/**
 * URL normalization and validation utilities for the crawler.
 */

/**
 * Normalize a URL by removing fragments, sorting query params,
 * and handling trailing slashes consistently.
 */
export function normalizeUrl(rawUrl: string, baseUrl?: string): string | null {
  try {
    const url = baseUrl ? new URL(rawUrl, baseUrl) : new URL(rawUrl);

    // Only crawl http/https
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      return null;
    }

    // Remove fragment
    url.hash = "";

    // Sort query parameters for consistency
    url.searchParams.sort();

    // Normalize path: remove trailing slash except for root
    if (url.pathname !== "/" && url.pathname.endsWith("/")) {
      url.pathname = url.pathname.replace(/\/+$/, "");
    }

    // Lowercase hostname
    url.hostname = url.hostname.toLowerCase();

    return url.toString();
  } catch {
    return null;
  }
}

/**
 * Check if a URL belongs to the same domain as the base URL.
 */
export function isSameDomain(urlStr: string, baseOrigin: string): boolean {
  try {
    const url = new URL(urlStr);
    const base = new URL(baseOrigin);
    return url.hostname === base.hostname;
  } catch {
    return false;
  }
}

/**
 * Check if a URL points to a crawlable resource (not a binary file, etc.)
 */
export function isCrawlableUrl(urlStr: string): boolean {
  const skipExtensions = new Set([
    ".pdf",
    ".jpg",
    ".jpeg",
    ".png",
    ".gif",
    ".svg",
    ".webp",
    ".avif",
    ".ico",
    ".bmp",
    ".tiff",
    ".mp3",
    ".mp4",
    ".avi",
    ".mov",
    ".wmv",
    ".flv",
    ".webm",
    ".ogg",
    ".wav",
    ".zip",
    ".rar",
    ".tar",
    ".gz",
    ".7z",
    ".exe",
    ".dmg",
    ".iso",
    ".doc",
    ".docx",
    ".xls",
    ".xlsx",
    ".ppt",
    ".pptx",
    ".csv",
    ".woff",
    ".woff2",
    ".ttf",
    ".eot",
    ".css",
    ".js",
    ".map",
    ".json",
    ".xml",
  ]);

  try {
    const url = new URL(urlStr);
    const ext = url.pathname.split(".").pop()?.toLowerCase();
    if (ext && skipExtensions.has(`.${ext}`)) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Extract the depth of a URL path (number of path segments).
 */
export function getUrlDepth(urlStr: string): number {
  try {
    const url = new URL(urlStr);
    const segments = url.pathname.split("/").filter(Boolean);
    return segments.length;
  } catch {
    return 0;
  }
}

// ── Account / auth page patterns ────────────────────────────────────────────

const ACCOUNT_PATH_PATTERNS = [
  /\/(login|signin|sign-in)/i,
  /\/(register|signup|sign-up|create-account)/i,
  /\/(account|my-account|myaccount|profile|dashboard)/i,
  /\/(logout|signout|sign-out)/i,
  /\/(forgot-password|reset-password|password-reset)/i,
  /\/(settings|preferences)/i,
  /\/(orders|order-history)/i,
  /\/(wishlist|favorites|saved-items)/i,
  /\/(cart|basket|checkout)/i,
  /\/(auth)\//i,
];

export function isAccountPage(urlStr: string): boolean {
  try {
    const url = new URL(urlStr);
    return ACCOUNT_PATH_PATTERNS.some((p) => p.test(url.pathname));
  } catch {
    return false;
  }
}

// ── E-commerce page patterns ────────────────────────────────────────────────

const ECOMMERCE_PRODUCT_PATTERNS = [
  /\/product[s]?\//i,
  /\/p\//i,
  /\/item[s]?\//i,
  /\/dp\//i, // Amazon-style
  /\/pd\//i,
  /\/-p-/i, // Trendyol-style
  /\/shop\/.+\/.+/i, // /shop/category/product
];

const ECOMMERCE_CATEGORY_PATTERNS = [
  /\/categor(y|ies)\//i,
  /\/collections?\//i,
  /\/shop(\/[^/]+)?$/i,
  /\/department[s]?\//i,
  /\/browse\//i,
  /\/catalog\//i,
];

export function isProductPage(urlStr: string): boolean {
  try {
    const url = new URL(urlStr);
    return ECOMMERCE_PRODUCT_PATTERNS.some((p) => p.test(url.pathname));
  } catch {
    return false;
  }
}

export function isCategoryPage(urlStr: string): boolean {
  try {
    const url = new URL(urlStr);
    return ECOMMERCE_CATEGORY_PATTERNS.some((p) => p.test(url.pathname));
  } catch {
    return false;
  }
}

// ── Priority calculation ────────────────────────────────────────────────────

interface PriorityOptions {
  ecommerceMode?: boolean;
  deprioritizeAccountPages?: boolean;
}

/**
 * Calculate priority based on URL depth and optional modes.
 */
export function calculatePriority(
  urlStr: string,
  opts: PriorityOptions = {},
): number {
  // Account pages get lowest priority when toggle is on
  if (opts.deprioritizeAccountPages && isAccountPage(urlStr)) {
    return 0.1;
  }

  if (opts.ecommerceMode) {
    return calculateEcommercePriority(urlStr);
  }

  const depth = getUrlDepth(urlStr);
  if (depth === 0) return 1.0;
  if (depth === 1) return 0.8;
  if (depth === 2) return 0.6;
  if (depth === 3) return 0.5;
  if (depth === 4) return 0.4;
  return 0.3;
}

function calculateEcommercePriority(urlStr: string): number {
  // Product pages are high value
  if (isProductPage(urlStr)) return 0.9;
  // Category / collection pages are very high value (index pages)
  if (isCategoryPage(urlStr)) return 0.8;

  const depth = getUrlDepth(urlStr);
  try {
    const url = new URL(urlStr);
    const path = url.pathname.toLowerCase();

    // Homepage
    if (depth === 0) return 1.0;
    // Sale, new arrivals, best sellers
    if (/\/(sale|deals|offers|new-arrivals|best-sellers|popular)/i.test(path))
      return 0.8;
    // Brand pages
    if (/\/brands?\//i.test(path)) return 0.7;
    // Blog / content
    if (/\/(blog|articles?|news|guides?|faq)/i.test(path)) return 0.4;
    // Info pages
    if (/\/(about|contact|privacy|terms|shipping|returns)/i.test(path))
      return 0.3;
  } catch {
    /* fall through */
  }

  // Generic depth-based fallback
  const depth2 = getUrlDepth(urlStr);
  if (depth2 <= 1) return 0.7;
  if (depth2 <= 2) return 0.6;
  return 0.5;
}

// ── Change frequency estimation ─────────────────────────────────────────────

type ChangeFreq =
  | "always"
  | "hourly"
  | "daily"
  | "weekly"
  | "monthly"
  | "yearly"
  | "never";

interface ChangeFreqOptions {
  ecommerceMode?: boolean;
}

/**
 * Estimate change frequency based on URL patterns and depth.
 */
export function estimateChangeFreq(
  urlStr: string,
  opts: ChangeFreqOptions = {},
): ChangeFreq {
  if (opts.ecommerceMode) {
    return estimateEcommerceChangeFreq(urlStr);
  }

  const depth = getUrlDepth(urlStr);

  try {
    const url = new URL(urlStr);
    const path = url.pathname.toLowerCase();

    if (
      path.includes("/blog") ||
      path.includes("/news") ||
      path.includes("/articles")
    ) {
      return depth <= 1 ? "daily" : "weekly";
    }

    if (depth === 0) return "daily";
    if (depth === 1) return "weekly";
    if (depth === 2) return "weekly";

    return "monthly";
  } catch {
    return "monthly";
  }
}

function estimateEcommerceChangeFreq(urlStr: string): ChangeFreq {
  try {
    const url = new URL(urlStr);
    const path = url.pathname.toLowerCase();
    const depth = getUrlDepth(urlStr);

    // Homepage — changes frequently with promotions
    if (depth === 0) return "daily";

    // Category pages — stock changes, new products
    if (isCategoryPage(urlStr)) return "daily";

    // Sale / deals pages — change very frequently
    if (/\/(sale|deals|offers|clearance)/i.test(path)) return "daily";

    // Product pages — prices change
    if (isProductPage(urlStr)) return "weekly";

    // Brand pages
    if (/\/brands?\//i.test(path)) return "weekly";

    // Blog / content
    if (/\/(blog|articles?|news)/i.test(path)) return "weekly";

    // Static info pages
    if (/\/(about|contact|privacy|terms|shipping|returns|faq)/i.test(path))
      return "monthly";

    return "weekly";
  } catch {
    return "weekly";
  }
}
