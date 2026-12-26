/**
 * Core website crawler engine.
 *
 * Crawls a domain by following internal links, respecting robots.txt,
 * noindex meta tags, canonical URLs, and handling redirects gracefully.
 * Uses concurrent crawling with configurable rate limiting.
 *
 * Enhanced for e-commerce: follows pagination links (rel=next/prev, ?page=),
 * extracts product URLs from JSON-LD structured data, and discovers links
 * from alternate/hreflang tags.
 */

import * as cheerio from "cheerio";
import { fetchRobotsTxt, isPathAllowed } from "./robots";
import {
  calculatePriority,
  estimateChangeFreq,
  isCrawlableUrl,
  isSameDomain,
  normalizeUrl,
} from "./url-utils";

// ────────────────────────────────────────────────────────────────────────────
// Types
// ────────────────────────────────────────────────────────────────────────────

export interface CrawlResult {
  url: string;
  lastmod: string | null;
  changefreq: string;
  priority: number;
  statusCode: number;
}

export interface CrawlProgress {
  type: "progress" | "complete" | "error" | "log";
  crawled: number;
  queued: number;
  errors: number;
  currentUrl?: string;
  message?: string;
  results?: CrawlResult[];
  duration?: number;
}

export interface CrawlerOptions {
  maxConcurrency?: number;
  requestDelay?: number;
  timeout?: number;
  maxPages?: number;
  respectRobotsTxt?: boolean;
  userAgent?: string;
  ecommerceMode?: boolean;
  deprioritizeAccountPages?: boolean;
  stripSuffixes?: string[];
}

// ────────────────────────────────────────────────────────────────────────────
// Crawler
// ────────────────────────────────────────────────────────────────────────────

const DEFAULT_OPTIONS: Required<CrawlerOptions> = {
  maxConcurrency: 5,
  requestDelay: 200,
  timeout: 15_000,
  maxPages: 0, // 0 = no limit
  respectRobotsTxt: true,
  userAgent: "SitemapperBot/1.0 (+https://github.com/sitemapper)",
  ecommerceMode: false,
  deprioritizeAccountPages: false,
  stripSuffixes: [],
};

/**
 * Strip configured suffixes from a URL path.
 * E.g. if suffix is "order-one-click", a URL ending in /order-one-click
 * will have that segment removed.
 */
function stripUrlSuffixes(rawUrl: string, suffixes: string[]): string {
  if (suffixes.length === 0) return rawUrl;
  let cleaned = rawUrl;
  for (const suffix of suffixes) {
    if (!suffix) continue;
    // Remove the suffix from the end of the URL path (with optional leading /)
    const pattern = new RegExp(`/+${escapeRegex(suffix)}/*$`, "i");
    cleaned = cleaned.replace(pattern, "");
  }
  // Ensure we still have a valid URL (at least origin)
  try {
    const u = new URL(cleaned);
    return u.href.replace(/\/$/, "") || u.origin;
  } catch {
    return rawUrl;
  }
}

function escapeRegex(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export async function* crawl(
  startUrl: string,
  opts: CrawlerOptions = {},
): AsyncGenerator<CrawlProgress> {
  const options = { ...DEFAULT_OPTIONS, ...opts };
  const startTime = Date.now();

  // Normalise root
  const rootNormalized = normalizeUrl(startUrl);
  if (!rootNormalized) {
    yield {
      type: "error",
      crawled: 0,
      queued: 0,
      errors: 1,
      message: "Invalid URL",
    };
    return;
  }

  const baseOrigin = new URL(rootNormalized).origin;

  // ── Robots.txt ──────────────────────────────────────────────────────────
  let robotsRules: Awaited<ReturnType<typeof fetchRobotsTxt>>["rules"] = [];
  let robotsSitemaps: string[] = [];
  let crawlDelay = options.requestDelay;

  if (options.respectRobotsTxt) {
    yield {
      type: "log",
      crawled: 0,
      queued: 0,
      errors: 0,
      message: "Fetching robots.txt...",
    };
    const robots = await fetchRobotsTxt(baseOrigin);
    robotsRules = robots.rules;
    robotsSitemaps = robots.sitemaps;
    if (robots.crawlDelay) {
      crawlDelay = Math.max(crawlDelay, robots.crawlDelay * 1000);
    }
    yield {
      type: "log",
      crawled: 0,
      queued: 0,
      errors: 0,
      message: `robots.txt: ${robots.rules.length} rules, ${robots.sitemaps.length} sitemaps, delay ${crawlDelay}ms`,
    };
  }

  // ── Discover URLs from existing sitemaps ────────────────────────────────
  const visited = new Set<string>();
  const resultUrls = new Set<string>();
  const queue: string[] = [rootNormalized];
  const results: CrawlResult[] = [];
  let errorCount = 0;

  // Seed from discovered sitemaps
  if (robotsSitemaps.length > 0) {
    yield {
      type: "log",
      crawled: 0,
      queued: 0,
      errors: 0,
      message: "Parsing existing sitemaps...",
    };
    const sitemapUrls = await discoverFromSitemaps(robotsSitemaps, baseOrigin);
    for (const u of sitemapUrls) {
      if (!visited.has(u)) {
        visited.add(u);
        queue.push(u);
      }
    }
    yield {
      type: "log",
      crawled: 0,
      queued: queue.length,
      errors: 0,
      message: `Discovered ${sitemapUrls.length} URLs from existing sitemaps`,
    };
  }

  // ── Auto-discover common sitemap paths (even if not in robots.txt) ──────
  {
    const commonSitemapPaths = [
      "/sitemap.xml",
      "/sitemap_index.xml",
      "/sitemap-index.xml",
      "/wp-sitemap.xml",
      "/yoast-sitemap.xml",
    ];
    const extraSitemapUrls: string[] = [];
    for (const path of commonSitemapPaths) {
      const sitemapUrl = `${baseOrigin}${path}`;
      if (!robotsSitemaps.includes(sitemapUrl)) {
        extraSitemapUrls.push(sitemapUrl);
      }
    }
    if (extraSitemapUrls.length > 0) {
      yield {
        type: "log",
        crawled: 0,
        queued: queue.length,
        errors: 0,
        message: "Probing common sitemap paths...",
      };
      const extraUrls = await discoverFromSitemaps(
        extraSitemapUrls,
        baseOrigin,
      );
      let added = 0;
      for (const u of extraUrls) {
        if (!visited.has(u)) {
          visited.add(u);
          queue.push(u);
          added++;
        }
      }
      if (added > 0) {
        yield {
          type: "log",
          crawled: 0,
          queued: queue.length,
          errors: 0,
          message: `Discovered ${added} additional URLs from common sitemap paths`,
        };
      }
    }
  }

  visited.add(rootNormalized);

  // ── Concurrency helpers ─────────────────────────────────────────────────
  let inFlight = 0;
  const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));

  // ── Main crawl loop ─────────────────────────────────────────────────────
  while (queue.length > 0 || inFlight > 0) {
    // Check page limit
    if (options.maxPages > 0 && results.length >= options.maxPages) break;

    // Fill up concurrency slots
    const batch: string[] = [];
    while (
      queue.length > 0 &&
      batch.length < options.maxConcurrency &&
      (options.maxPages === 0 ||
        results.length + batch.length < options.maxPages)
    ) {
      const nextUrl = queue.shift()!;
      batch.push(nextUrl);
    }

    if (batch.length === 0) {
      // Wait for in-flight to finish
      await delay(100);
      continue;
    }

    inFlight += batch.length;

    const batchResults = await Promise.allSettled(
      batch.map(async (url) => {
        await delay(crawlDelay * Math.random()); // Jittered delay

        // Check robots.txt
        const urlObj = new URL(url);
        if (
          options.respectRobotsTxt &&
          !isPathAllowed(urlObj.pathname, robotsRules)
        ) {
          return { url, skipped: true as const, reason: "robots.txt" };
        }

        return crawlPage(url, baseOrigin, options);
      }),
    );

    for (const settled of batchResults) {
      inFlight--;

      if (settled.status === "rejected") {
        errorCount++;
        continue;
      }

      const result = settled.value;

      if ("skipped" in result) {
        continue;
      }

      if (result.error) {
        errorCount++;
        yield {
          type: "log",
          crawled: results.length,
          queued: queue.length,
          errors: errorCount,
          message: `Error: ${result.url} — ${result.error}`,
        };
        continue;
      }

      // Strip configured suffixes from the final URL
      const cleanedUrl = stripUrlSuffixes(result.url, options.stripSuffixes);

      // Add to results (skip if this final/canonical URL was already recorded)
      if (resultUrls.has(cleanedUrl)) {
        yield {
          type: "progress",
          crawled: visited.size,
          queued: queue.length,
          errors: errorCount,
          message: `Skipped (already in sitemap): ${cleanedUrl}`,
        };
        continue;
      }
      resultUrls.add(cleanedUrl);

      results.push({
        url: cleanedUrl,
        lastmod: result.lastmod,
        changefreq: estimateChangeFreq(cleanedUrl, {
          ecommerceMode: options.ecommerceMode,
        }),
        priority: calculatePriority(cleanedUrl, {
          ecommerceMode: options.ecommerceMode,
          deprioritizeAccountPages: options.deprioritizeAccountPages,
        }),
        statusCode: result.statusCode,
      });

      // Enqueue discovered links
      for (const link of result.links) {
        if (!visited.has(link)) {
          visited.add(link);
          queue.push(link);
        }
      }

      yield {
        type: "progress",
        crawled: results.length,
        queued: queue.length,
        errors: errorCount,
        currentUrl: result.url,
      };
    }
  }

  const duration = Date.now() - startTime;

  yield {
    type: "complete",
    crawled: results.length,
    queued: 0,
    errors: errorCount,
    results,
    duration,
    message: `Crawl complete: ${results.length} pages in ${(duration / 1000).toFixed(1)}s`,
  };
}

// ────────────────────────────────────────────────────────────────────────────
// Page fetcher
// ────────────────────────────────────────────────────────────────────────────

interface PageResult {
  url: string;
  links: string[];
  lastmod: string | null;
  statusCode: number;
  error?: string;
}

async function crawlPage(
  url: string,
  baseOrigin: string,
  options: Required<CrawlerOptions>,
): Promise<PageResult> {
  try {
    const response = await fetch(url, {
      signal: AbortSignal.timeout(options.timeout),
      headers: {
        "User-Agent": options.userAgent,
        Accept: "text/html,application/xhtml+xml",
      },
      redirect: "follow",
    });

    const contentType = response.headers.get("content-type") || "";
    if (!contentType.includes("text/html") && !contentType.includes("xhtml")) {
      return { url, links: [], lastmod: null, statusCode: response.status };
    }

    if (!response.ok) {
      return {
        url,
        links: [],
        lastmod: null,
        statusCode: response.status,
        error: `HTTP ${response.status}`,
      };
    }

    // Handle redirects — use final URL
    const finalUrl = normalizeUrl(response.url) || url;

    const html = await response.text();
    const $ = cheerio.load(html);

    // ── Check noindex ───────────────────────────────────────────────────
    const robotsMeta = $('meta[name="robots"]').attr("content") || "";
    if (robotsMeta.toLowerCase().includes("noindex")) {
      return {
        url: finalUrl,
        links: [],
        lastmod: null,
        statusCode: response.status,
      };
    }

    // ── Canonical URL ───────────────────────────────────────────────────
    const canonical = $('link[rel="canonical"]').attr("href");
    if (canonical) {
      const normalizedCanonical = normalizeUrl(canonical, finalUrl);
      if (
        normalizedCanonical &&
        normalizedCanonical !== finalUrl &&
        isSameDomain(normalizedCanonical, baseOrigin)
      ) {
        // Use canonical URL instead
        return {
          url: normalizedCanonical,
          links: extractLinks($, finalUrl, baseOrigin),
          lastmod: extractLastMod($, response),
          statusCode: response.status,
        };
      }
    }

    // ── Extract links ───────────────────────────────────────────────────
    const links = extractLinks($, finalUrl, baseOrigin);

    // ── Extract last modified ───────────────────────────────────────────
    const lastmod = extractLastMod($, response);

    return { url: finalUrl, links, lastmod, statusCode: response.status };
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unknown error";
    return { url, links: [], lastmod: null, statusCode: 0, error: message };
  }
}

function extractLinks(
  $: cheerio.CheerioAPI,
  pageUrl: string,
  baseOrigin: string,
): string[] {
  const links: string[] = [];
  const seen = new Set<string>();

  const addLink = (raw: string | undefined | null) => {
    if (!raw) return;
    if (/^(javascript|mailto|tel|data|ftp):/i.test(raw)) return;
    const normalized = normalizeUrl(raw, pageUrl);
    if (!normalized) return;
    if (!isSameDomain(normalized, baseOrigin)) return;
    if (!isCrawlableUrl(normalized)) return;
    if (seen.has(normalized)) return;
    seen.add(normalized);
    links.push(normalized);
  };

  // ── Standard <a> links ──────────────────────────────────────────────────
  $("a[href]").each((_, el) => {
    addLink($(el).attr("href"));
  });

  // ── Pagination: rel="next" / rel="prev" (link tags) ────────────────────
  $('link[rel="next"]').each((_, el) => addLink($(el).attr("href")));
  $('link[rel="prev"]').each((_, el) => addLink($(el).attr("href")));

  // ── Pagination: a[rel="next"] / a[rel="prev"] ──────────────────────────
  $('a[rel="next"]').each((_, el) => addLink($(el).attr("href")));
  $('a[rel="prev"]').each((_, el) => addLink($(el).attr("href")));

  // ── Alternate / hreflang links ──────────────────────────────────────────
  $('link[rel="alternate"]').each((_, el) => addLink($(el).attr("href")));

  // ── Pagination patterns in visible elements ─────────────────────────────
  // Look for common pagination selectors used by e-commerce frameworks
  const paginationSelectors = [
    'nav[aria-label*="pagination"] a',
    'nav[aria-label*="Pagination"] a',
    ".pagination a",
    ".pager a",
    ".page-numbers a",
    '[class*="pagination"] a',
    '[class*="Pagination"] a',
    "[data-pagination] a",
    "ul.pages a",
    ".paginator a",
  ];

  for (const selector of paginationSelectors) {
    try {
      $(selector).each((_, el) => addLink($(el).attr("href")));
    } catch {
      /* selector may not apply */
    }
  }

  // ── JSON-LD structured data ─────────────────────────────────────────────
  // Extract product, category, and breadcrumb URLs from structured data
  $('script[type="application/ld+json"]').each((_, el) => {
    try {
      const text = $(el).text();
      if (!text) return;
      const data = JSON.parse(text);
      extractUrlsFromJsonLd(data, addLink);
    } catch {
      /* malformed JSON-LD */
    }
  });

  // ── data-href / data-url attributes (SPA/AJAX pagination) ──────────────
  $("[data-href]").each((_, el) => addLink($(el).attr("data-href")));
  $("[data-url]").each((_, el) => addLink($(el).attr("data-url")));
  $("[data-link]").each((_, el) => addLink($(el).attr("data-link")));

  // ── Common "Load More" / "Show All" buttons/links ──────────────────────
  $('a[href*="page="], a[href*="p="], a[href*="offset="]').each((_, el) => {
    addLink($(el).attr("href"));
  });

  // ── ALL attributes that contain URLs ────────────────────────────────────
  // Scan every element for any attribute containing a same-domain URL
  const urlAttributes = [
    "href",
    "src",
    "action",
    "data-href",
    "data-url",
    "data-link",
    "data-src",
    "data-action",
    "data-target",
    "data-redirect",
    "data-page-url",
    "data-product-url",
    "data-category-url",
    "content", // meta tags
  ];
  $("*").each((_, el) => {
    const attribs = (el as unknown as { attribs?: Record<string, string> })
      .attribs;
    if (!attribs) return;
    for (const attr of urlAttributes) {
      const val = attribs[attr];
      if (val && (val.startsWith("/") || val.startsWith("http"))) {
        addLink(val);
      }
    }
  });

  // ── Full HTML source regex scan ─────────────────────────────────────────
  // Catches URLs inside scripts, Livewire snapshots, Alpine data, inline JS,
  // JSON blobs, comments, and anywhere else in the source code.
  const html = $.html();
  extractUrlsFromRawHtml(html, baseOrigin, addLink);

  // ── Livewire / SPA pagination probing ───────────────────────────────────
  // Detect paginated pages and generate sequential page URLs
  const paginationUrls = detectAndGeneratePaginationUrls(
    $,
    pageUrl,
    baseOrigin,
  );
  for (const pUrl of paginationUrls) {
    addLink(pUrl);
  }

  return links;
}

/**
 * Regex-scan raw HTML for any same-domain URLs.
 * This catches URLs in scripts, Livewire wire:snapshot data,
 * Alpine.js x-data, inline JSON, HTML comments, etc.
 */
function extractUrlsFromRawHtml(
  html: string,
  baseOrigin: string,
  addLink: (url: string | undefined | null) => void,
): void {
  const origin = new URL(baseOrigin);
  const hostname = origin.hostname.replace(/\./g, "\\.");

  // Match absolute URLs for this domain
  const absolutePattern = new RegExp(
    `https?://${hostname}[^"'\\s<>{}|\\\\^` +
      "`\\])*#]*[^\"'\\s<>{}|\\\\^`\\])*#.,;:!?)\"'\\s]",
    "gi",
  );

  // Match relative paths starting with /
  // Careful: only match things that look like real paths, not CSS/JS artifacts
  const relativePattern =
    /(?:["'`=]|\\u0022|\\u0027)\s*(\/[a-zA-Z0-9][a-zA-Z0-9_\-/.?&=%+@~]*)/g;

  // Absolute URLs
  let match: RegExpExecArray | null;
  // biome-ignore lint/suspicious/noAssignInExpressions: regex exec loop
  while ((match = absolutePattern.exec(html)) !== null) {
    let url = match[0];
    // Clean up escaped characters commonly found in JSON/JS
    url = url
      .replace(/\\u002F/gi, "/")
      .replace(/\\\//g, "/")
      .replace(/\\"/g, "");
    addLink(url);
  }

  // Relative paths
  // biome-ignore lint/suspicious/noAssignInExpressions: regex exec loop
  while ((match = relativePattern.exec(html)) !== null) {
    let path = match[1];
    // Clean up escaped characters
    path = path
      .replace(/\\u002F/gi, "/")
      .replace(/\\\//g, "/")
      .replace(/\\"/g, "");
    // Skip obvious non-page paths
    if (
      /^\/(assets|static|_next|_nuxt|vendor|build|dist|fonts|images?|img|css|js)\//i.test(
        path,
      )
    ) {
      continue;
    }
    if (
      /\.(css|js|map|woff2?|ttf|eot|svg|png|jpg|jpeg|gif|ico|webp)$/i.test(path)
    ) {
      continue;
    }
    addLink(path);
  }
}

/**
 * Detect pagination on the current page and generate page URLs to probe.
 * Handles Livewire, standard ?page=N, and other common patterns.
 */
function detectAndGeneratePaginationUrls(
  $: cheerio.CheerioAPI,
  pageUrl: string,
  baseOrigin: string,
): string[] {
  const urls: string[] = [];
  const MAX_PAGES_TO_PROBE = 100;

  try {
    const pageUrlObj = new URL(pageUrl);
    const html = $.html();

    // ── Detect Livewire pagination ──────────────────────────────────────
    const isLivewire =
      html.includes("wire:") ||
      html.includes("livewire") ||
      html.includes("Livewire");

    // ── Detect pagination indicators ────────────────────────────────────
    // Look for "last page" number, "total pages", page count in the HTML
    let maxPageDetected = 0;

    // Pattern 1: wire:click="gotoPage(N, ...)" — Livewire pagination
    const livewirePagePattern = /gotoPage\(\s*(\d+)/g;
    let lwMatch: RegExpExecArray | null;
    // biome-ignore lint/suspicious/noAssignInExpressions: regex exec loop
    while ((lwMatch = livewirePagePattern.exec(html)) !== null) {
      const pageNum = Number.parseInt(lwMatch[1], 10);
      if (pageNum > maxPageDetected && pageNum <= 500) {
        maxPageDetected = pageNum;
      }
    }

    // Pattern 2: ?page=N in any link or text
    const pageParamPattern = /[?&]page=(\d+)/g;
    let ppMatch: RegExpExecArray | null;
    // biome-ignore lint/suspicious/noAssignInExpressions: regex exec loop
    while ((ppMatch = pageParamPattern.exec(html)) !== null) {
      const pageNum = Number.parseInt(ppMatch[1], 10);
      if (pageNum > maxPageDetected && pageNum <= 500) {
        maxPageDetected = pageNum;
      }
    }

    // Pattern 3: Common "Page X of Y" text
    const pageOfPattern = /page\s+\d+\s+of\s+(\d+)/i;
    const pageOfMatch = pageOfPattern.exec(html);
    if (pageOfMatch) {
      const total = Number.parseInt(pageOfMatch[1], 10);
      if (total > maxPageDetected && total <= 500) {
        maxPageDetected = total;
      }
    }

    // Pattern 4: Livewire snapshot data may contain total pages
    const lastPagePattern = /"lastPage"\s*:\s*(\d+)/;
    const lastPageMatch = lastPagePattern.exec(html);
    if (lastPageMatch) {
      const total = Number.parseInt(lastPageMatch[1], 10);
      if (total > maxPageDetected && total <= 500) {
        maxPageDetected = total;
      }
    }

    // Pattern 5: data-last-page or similar attributes
    const dataLastPage = $("[data-last-page]").attr("data-last-page");
    if (dataLastPage) {
      const total = Number.parseInt(dataLastPage, 10);
      if (total > maxPageDetected && total <= 500) {
        maxPageDetected = total;
      }
    }

    // ── Generate page URLs if pagination detected ───────────────────────
    if (maxPageDetected > 1) {
      const limit = Math.min(maxPageDetected, MAX_PAGES_TO_PROBE);

      // Determine the base URL for pagination (strip existing page param)
      const basePathUrl = new URL(pageUrl);
      basePathUrl.searchParams.delete("page");
      basePathUrl.searchParams.delete("p");
      const cleanBase = basePathUrl.toString();

      for (let p = 1; p <= limit; p++) {
        const paginatedUrl = new URL(cleanBase);
        paginatedUrl.searchParams.set("page", String(p));
        urls.push(paginatedUrl.toString());
      }
    }

    // ── Even without detected max, if this looks like a paginated/category page,
    //    probe a few pages ahead to discover content ─────────────────────
    if (maxPageDetected === 0 && isLivewire) {
      // Check if current page itself has products / items
      const hasProducts =
        $(
          '[class*="product"], [class*="Product"], [data-product], [class*="item-card"], [class*="ItemCard"]',
        ).length > 0;
      const isCategoryLike =
        /\/(c|categor|collection|shop|browse|catalog)\b/i.test(
          pageUrlObj.pathname,
        );

      if (hasProducts || isCategoryLike) {
        const basePathUrl = new URL(pageUrl);
        basePathUrl.searchParams.delete("page");
        basePathUrl.searchParams.delete("p");
        const cleanBase = basePathUrl.toString();

        // Probe up to 20 pages — the crawler will naturally stop when pages 404
        for (let p = 2; p <= 20; p++) {
          const paginatedUrl = new URL(cleanBase);
          paginatedUrl.searchParams.set("page", String(p));
          urls.push(paginatedUrl.toString());
        }
      }
    }
  } catch {
    /* ignore errors during pagination detection */
  }

  return urls;
}

/**
 * Recursively extract URLs from JSON-LD structured data.
 * Handles Product, BreadcrumbList, ItemList, CollectionPage, etc.
 */
function extractUrlsFromJsonLd(
  data: unknown,
  addLink: (url: string | undefined | null) => void,
): void {
  if (!data || typeof data !== "object") return;

  if (Array.isArray(data)) {
    for (const item of data) {
      extractUrlsFromJsonLd(item, addLink);
    }
    return;
  }

  const obj = data as Record<string, unknown>;

  // Direct URL fields
  if (typeof obj.url === "string") addLink(obj.url);
  if (typeof obj.mainEntityOfPage === "string") addLink(obj.mainEntityOfPage);
  if (
    typeof obj.mainEntityOfPage === "object" &&
    obj.mainEntityOfPage !== null
  ) {
    const entity = obj.mainEntityOfPage as Record<string, unknown>;
    if (typeof entity["@id"] === "string") addLink(entity["@id"]);
    if (typeof entity.url === "string") addLink(entity.url);
  }

  // BreadcrumbList items
  if (obj["@type"] === "BreadcrumbList" && Array.isArray(obj.itemListElement)) {
    for (const item of obj.itemListElement) {
      if (item && typeof item === "object") {
        const crumb = item as Record<string, unknown>;
        if (typeof crumb.item === "string") addLink(crumb.item);
        if (typeof crumb.item === "object" && crumb.item !== null) {
          const inner = crumb.item as Record<string, unknown>;
          if (typeof inner["@id"] === "string") addLink(inner["@id"]);
          if (typeof inner.url === "string") addLink(inner.url);
        }
      }
    }
  }

  // ItemList (product listing pages)
  if (Array.isArray(obj.itemListElement)) {
    for (const item of obj.itemListElement) {
      extractUrlsFromJsonLd(item, addLink);
    }
  }

  // Offers within products
  if (obj.offers) {
    extractUrlsFromJsonLd(obj.offers, addLink);
  }

  // Nested @graph (common in Yoast SEO, etc.)
  if (Array.isArray(obj["@graph"])) {
    for (const node of obj["@graph"]) {
      extractUrlsFromJsonLd(node, addLink);
    }
  }
}

function extractLastMod(
  $: cheerio.CheerioAPI,
  response: Response,
): string | null {
  // Try Last-Modified header
  const lastModHeader = response.headers.get("last-modified");
  if (lastModHeader) {
    try {
      return new Date(lastModHeader).toISOString().split("T")[0];
    } catch {
      /* ignore */
    }
  }

  // Try meta tags
  const articleModified = $('meta[property="article:modified_time"]').attr(
    "content",
  );
  if (articleModified) {
    try {
      return new Date(articleModified).toISOString().split("T")[0];
    } catch {
      /* ignore */
    }
  }

  const datePublished = $('meta[property="article:published_time"]').attr(
    "content",
  );
  if (datePublished) {
    try {
      return new Date(datePublished).toISOString().split("T")[0];
    } catch {
      /* ignore */
    }
  }

  return null;
}

// ────────────────────────────────────────────────────────────────────────────
// Sitemap discovery
// ────────────────────────────────────────────────────────────────────────────

async function discoverFromSitemaps(
  sitemapUrls: string[],
  baseOrigin: string,
): Promise<string[]> {
  const urls: string[] = [];
  const visited = new Set<string>();

  async function parseSitemap(sitemapUrl: string): Promise<void> {
    if (visited.has(sitemapUrl)) return;
    visited.add(sitemapUrl);

    try {
      const response = await fetch(sitemapUrl, {
        signal: AbortSignal.timeout(15_000),
        headers: { "User-Agent": "SitemapperBot/1.0" },
      });

      if (!response.ok) return;

      const text = await response.text();
      const $ = cheerio.load(text, { xml: true });

      // Sitemap index — recurse
      const sitemapLocs = $("sitemap > loc");
      if (sitemapLocs.length > 0) {
        const nested: Promise<void>[] = [];
        sitemapLocs.each((_, el) => {
          const loc = $(el).text().trim();
          if (loc) nested.push(parseSitemap(loc));
        });
        await Promise.allSettled(nested);
        return;
      }

      // URL set
      $("url > loc").each((_, el) => {
        const loc = $(el).text().trim();
        if (!loc) return;
        const normalized = normalizeUrl(loc);
        if (normalized && isSameDomain(normalized, baseOrigin)) {
          urls.push(normalized);
        }
      });
    } catch {
      // Sitemap unavailable
    }
  }

  await Promise.allSettled(sitemapUrls.map(parseSitemap));
  return [...new Set(urls)];
}
