/**
 * XML Sitemap generation utilities.
 *
 * Generates valid XML sitemaps compliant with sitemaps.org protocol.
 * Supports automatic splitting into multiple sitemap files with
 * sitemap index when URLs exceed 50,000.
 */

import type { CrawlResult } from "@/lib/crawler";

const MAX_URLS_PER_SITEMAP = 50_000;

const XML_HEADER = '<?xml version="1.0" encoding="UTF-8"?>';

function escapeXml(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/**
 * Generate a single sitemap XML string from crawl results.
 */
export function generateSitemapXml(results: CrawlResult[]): string {
  const lines: string[] = [
    XML_HEADER,
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
  ];

  for (const page of results) {
    lines.push("  <url>");
    lines.push(`    <loc>${escapeXml(page.url)}</loc>`);

    if (page.lastmod) {
      lines.push(`    <lastmod>${escapeXml(page.lastmod)}</lastmod>`);
    }

    lines.push(`    <changefreq>${page.changefreq}</changefreq>`);
    lines.push(`    <priority>${page.priority.toFixed(1)}</priority>`);
    lines.push("  </url>");
  }

  lines.push("</urlset>");
  return lines.join("\n");
}

/**
 * Generate a sitemap index XML string pointing to multiple sitemap files.
 */
export function generateSitemapIndex(
  sitemapUrls: string[],
  lastmod?: string,
): string {
  const mod = lastmod || new Date().toISOString().split("T")[0];
  const lines: string[] = [
    XML_HEADER,
    '<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
  ];

  for (const url of sitemapUrls) {
    lines.push("  <sitemap>");
    lines.push(`    <loc>${escapeXml(url)}</loc>`);
    lines.push(`    <lastmod>${mod}</lastmod>`);
    lines.push("  </sitemap>");
  }

  lines.push("</sitemapindex>");
  return lines.join("\n");
}

/**
 * Holds named files for download (single sitemap or multiple + index).
 */
export interface SitemapFile {
  name: string;
  content: string;
}

/**
 * Generate sitemap files from crawl results.
 * Automatically splits into multiple files if necessary.
 */
export function generateSitemapFiles(
  results: CrawlResult[],
  baseUrl?: string,
): SitemapFile[] {
  if (results.length === 0) {
    return [{ name: "sitemap.xml", content: generateSitemapXml([]) }];
  }

  // Deduplicate by URL (keep highest priority entry for each URL)
  const urlMap = new Map<string, CrawlResult>();
  for (const r of results) {
    const existing = urlMap.get(r.url);
    if (!existing || r.priority > existing.priority) {
      urlMap.set(r.url, r);
    }
  }
  const deduplicated = Array.from(urlMap.values());

  // Sort by priority (highest first), then alphabetically
  const sorted = deduplicated.sort((a, b) => {
    if (b.priority !== a.priority) return b.priority - a.priority;
    return a.url.localeCompare(b.url);
  });

  if (sorted.length <= MAX_URLS_PER_SITEMAP) {
    return [{ name: "sitemap.xml", content: generateSitemapXml(sorted) }];
  }

  // Split into chunks
  const files: SitemapFile[] = [];
  const chunks = chunkArray(sorted, MAX_URLS_PER_SITEMAP);
  const sitemapUrls: string[] = [];

  for (let i = 0; i < chunks.length; i++) {
    const name = `sitemap-${i + 1}.xml`;
    files.push({ name, content: generateSitemapXml(chunks[i]) });

    if (baseUrl) {
      sitemapUrls.push(`${baseUrl}/${name}`);
    } else {
      sitemapUrls.push(name);
    }
  }

  // Add sitemap index
  files.unshift({
    name: "sitemap-index.xml",
    content: generateSitemapIndex(sitemapUrls),
  });

  return files;
}

function chunkArray<T>(arr: T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < arr.length; i += size) {
    chunks.push(arr.slice(i, i + size));
  }
  return chunks;
}
