/**
 * Download API Route — generates sitemap XML files and returns them.
 *
 * POST /api/download
 * Body: { results: CrawlResult[] }
 *
 * Returns: XML file (single sitemap) or ZIP (multiple sitemaps)
 */

import { PassThrough } from "node:stream";
import archiver from "archiver";
import { type NextRequest, NextResponse } from "next/server";
import type { CrawlResult } from "@/lib/crawler";
import { generateSitemapFiles } from "@/lib/sitemap";

export const runtime = "nodejs";

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const { results } = body as { results: CrawlResult[] };

    if (!results || !Array.isArray(results) || results.length === 0) {
      return NextResponse.json(
        { error: "No crawl results provided" },
        { status: 400 },
      );
    }

    const files = generateSitemapFiles(results);

    // Single sitemap — return XML directly
    if (files.length === 1) {
      return new Response(files[0].content, {
        headers: {
          "Content-Type": "application/xml",
          "Content-Disposition": `attachment; filename="${files[0].name}"`,
        },
      });
    }

    // Multiple sitemaps — bundle as ZIP
    const zipBuffer = await createZipBuffer(files);

    return new Response(new Uint8Array(zipBuffer), {
      headers: {
        "Content-Type": "application/zip",
        "Content-Disposition": 'attachment; filename="sitemaps.zip"',
      },
    });
  } catch {
    return NextResponse.json(
      { error: "Failed to generate sitemap" },
      { status: 500 },
    );
  }
}

async function createZipBuffer(
  files: { name: string; content: string }[],
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const archive = archiver("zip", { zlib: { level: 9 } });
    const chunks: Buffer[] = [];

    // Collect output chunks
    const passthrough = new PassThrough();
    archive.pipe(passthrough);

    passthrough.on("data", (chunk: Buffer) => chunks.push(chunk));
    passthrough.on("end", () => resolve(Buffer.concat(chunks)));
    passthrough.on("error", reject);
    archive.on("error", reject);

    for (const file of files) {
      archive.append(file.content, { name: file.name });
    }

    archive.finalize();
  });
}
