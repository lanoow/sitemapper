/**
 * Crawl API Route — streams crawl progress events over Server-Sent Events.
 *
 * POST /api/crawl
 * Body: { url: string }
 *
 * Returns: text/event-stream with JSON-encoded CrawlProgress events
 */

import { type NextRequest, NextResponse } from "next/server";
import { crawl } from "@/lib/crawler";

export const runtime = "nodejs";
export const maxDuration = 300; // 5 minutes

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const { url, ecommerceMode, deprioritizeAccountPages, stripSuffixes } = body;

    if (!url || typeof url !== "string") {
      return NextResponse.json(
        { error: "Missing or invalid 'url' parameter" },
        { status: 400 },
      );
    }

    // Validate URL format
    try {
      const parsed = new URL(url.startsWith("http") ? url : `https://${url}`);
      if (!["http:", "https:"].includes(parsed.protocol)) {
        return NextResponse.json(
          { error: "URL must use http or https protocol" },
          { status: 400 },
        );
      }
    } catch {
      return NextResponse.json(
        { error: "Invalid URL format" },
        { status: 400 },
      );
    }

    const normalizedUrl = url.startsWith("http") ? url : `https://${url}`;

    const encoder = new TextEncoder();

    const stream = new ReadableStream({
      async start(controller) {
        try {
          for await (const progress of crawl(normalizedUrl, {
            ecommerceMode: !!ecommerceMode,
            deprioritizeAccountPages: !!deprioritizeAccountPages,
            stripSuffixes: Array.isArray(stripSuffixes)
              ? stripSuffixes.filter((s: unknown) => typeof s === "string" && s.trim())
              : [],
          })) {
            const data = JSON.stringify(progress);
            controller.enqueue(encoder.encode(`data: ${data}\n\n`));
          }
          controller.enqueue(encoder.encode("data: [DONE]\n\n"));
        } catch (err) {
          const message = err instanceof Error ? err.message : "Crawl failed";
          const errorEvent = JSON.stringify({
            type: "error",
            crawled: 0,
            queued: 0,
            errors: 1,
            message,
          });
          controller.enqueue(encoder.encode(`data: ${errorEvent}\n\n`));
          controller.enqueue(encoder.encode("data: [DONE]\n\n"));
        } finally {
          controller.close();
        }
      },
    });

    return new Response(stream, {
      headers: {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
        "X-Accel-Buffering": "no",
      },
    });
  } catch {
    return NextResponse.json(
      { error: "Internal server error" },
      { status: 500 },
    );
  }
}
