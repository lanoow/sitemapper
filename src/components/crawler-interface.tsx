"use client";

import {
  AlertCircle,
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  Clock,
  Download,
  FileText,
  Globe,
  Loader2,
  Plus,
  ShoppingCart,
  Trash2,
  UserX,
  Zap,
} from "lucide-react";
import { useCallback, useRef, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Progress } from "@/components/ui/progress";
import { ScrollArea } from "@/components/ui/scroll-area";
import type { CrawlProgress, CrawlResult } from "@/lib/crawler";

type CrawlState = "idle" | "crawling" | "complete" | "error";

interface LogEntry {
  id: number;
  message: string;
  timestamp: Date;
  type: "info" | "error" | "success";
}

export default function CrawlerInterface() {
  const [url, setUrl] = useState("");
  const [state, setState] = useState<CrawlState>("idle");
  const [progress, setProgress] = useState<CrawlProgress | null>(null);
  const [results, setResults] = useState<CrawlResult[]>([]);
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [duration, setDuration] = useState<number>(0);
  const [errorCount, setErrorCount] = useState(0);
  const [isDownloading, setIsDownloading] = useState(false);
  const [ecommerceMode, setEcommerceMode] = useState(false);
  const [deprioritizeAccountPages, setDeprioritizeAccountPages] =
    useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [stripSuffixes, setStripSuffixes] = useState<string[]>([""]);

  const logIdRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);

  const addLog = useCallback(
    (message: string, type: LogEntry["type"] = "info") => {
      const id = ++logIdRef.current;
      setLogs((prev) => [
        { id, message, timestamp: new Date(), type },
        ...prev.slice(0, 200),
      ]);
    },
    [],
  );

  const handleCrawl = useCallback(async () => {
    if (!url.trim()) return;

    // Reset state
    setState("crawling");
    setResults([]);
    setLogs([]);
    setProgress(null);
    setDuration(0);
    setErrorCount(0);
    logIdRef.current = 0;

    const controller = new AbortController();
    abortRef.current = controller;

    addLog(`Starting crawl of ${url}...`, "info");

    try {
      const response = await fetch("/api/crawl", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          url: url.trim(),
          ecommerceMode,
          deprioritizeAccountPages,
          stripSuffixes: stripSuffixes.filter((s) => s.trim()),
        }),
        signal: controller.signal,
      });

      if (!response.ok) {
        const err = await response.json();
        throw new Error(err.error || "Failed to start crawl");
      }

      const reader = response.body?.getReader();
      if (!reader) throw new Error("No response stream");

      const decoder = new TextDecoder();
      let buffer = "";

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n\n");
        buffer = lines.pop() || "";

        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed.startsWith("data: ")) continue;
          const data = trimmed.slice(6);

          if (data === "[DONE]") continue;

          try {
            const event = JSON.parse(data) as CrawlProgress;
            setProgress(event);

            if (event.type === "log" && event.message) {
              addLog(event.message, "info");
            } else if (event.type === "progress") {
              // Update periodically
              if (event.crawled % 5 === 0 || event.crawled <= 10) {
                addLog(
                  `Crawled ${event.crawled} pages (${event.queued} in queue)${event.currentUrl ? ` — ${event.currentUrl}` : ""}`,
                  "info",
                );
              }
            } else if (event.type === "error" && event.message) {
              addLog(event.message, "error");
            } else if (event.type === "complete") {
              if (event.results) {
                setResults(event.results);
              }
              if (event.duration) {
                setDuration(event.duration);
              }
              setErrorCount(event.errors);
              addLog(event.message || "Crawl complete!", "success");
              setState("complete");
            }
          } catch {
            // Ignore malformed events
          }
        }
      }

      // If we reach here without setting complete, something went wrong
      setState((prev) => (prev === "crawling" ? "complete" : prev));
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") {
        addLog("Crawl cancelled by user.", "info");
        setState("idle");
      } else {
        const message = err instanceof Error ? err.message : "Unknown error";
        addLog(`Crawl failed: ${message}`, "error");
        setState("error");
      }
    }
  }, [url, addLog, ecommerceMode, deprioritizeAccountPages, stripSuffixes]);

  const handleCancel = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
  }, []);

  const handleDownload = useCallback(async () => {
    if (results.length === 0) return;

    setIsDownloading(true);
    try {
      const response = await fetch("/api/download", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ results }),
      });

      if (!response.ok) throw new Error("Download failed");

      const blob = await response.blob();
      const contentType = response.headers.get("content-type") || "";
      const isZip = contentType.includes("zip");

      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = isZip ? "sitemaps.zip" : "sitemap.xml";
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(a.href);
    } catch (err) {
      const message = err instanceof Error ? err.message : "Download failed";
      addLog(`Download error: ${message}`, "error");
    } finally {
      setIsDownloading(false);
    }
  }, [results, addLog]);

  const formatDuration = (ms: number): string => {
    if (ms < 1000) return `${ms}ms`;
    const seconds = Math.floor(ms / 1000);
    const minutes = Math.floor(seconds / 60);
    if (minutes > 0) {
      return `${minutes}m ${seconds % 60}s`;
    }
    return `${seconds}s`;
  };

  return (
    <div className="min-h-dvh flex flex-col items-center justify-center px-4 py-16 relative overflow-hidden">
      {/* Background gradient effects */}
      <div className="pointer-events-none absolute inset-0 overflow-hidden">
        <div className="absolute -top-[40%] left-1/2 -translate-x-1/2 h-[800px] w-[800px] rounded-full bg-purple-500/10 blur-[120px]" />
        <div className="absolute -bottom-[20%] -left-[10%] h-[600px] w-[600px] rounded-full bg-blue-500/8 blur-[100px]" />
        <div className="absolute -bottom-[20%] -right-[10%] h-[600px] w-[600px] rounded-full bg-indigo-500/8 blur-[100px]" />
      </div>

      <div className="relative z-10 w-full max-w-2xl space-y-8">
        {/* Header */}
        <div className="text-center space-y-3 animate-fade-in">
          <div className="inline-flex items-center gap-2 rounded-full border border-white/10 bg-white/5 px-4 py-1.5 text-xs text-zinc-400 backdrop-blur-sm">
            <Zap className="h-3 w-3 text-purple-400" />
            XML Sitemap Generator
          </div>
          <h1 className="text-4xl sm:text-5xl font-bold tracking-tight bg-gradient-to-b from-white to-zinc-400 bg-clip-text text-transparent">
            Sitemapper
          </h1>
          <p className="text-zinc-500 text-sm sm:text-base max-w-md mx-auto">
            Crawl any public website and generate a standards-compliant XML
            sitemap. No page limit.
          </p>
        </div>

        {/* URL Input */}
        <Card className="animate-slide-up">
          <CardContent className="p-6 space-y-4">
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (
                  state === "idle" ||
                  state === "complete" ||
                  state === "error"
                ) {
                  handleCrawl();
                }
              }}
              className="flex gap-3"
            >
              <div className="relative flex-1">
                <Globe className="absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-zinc-500" />
                <Input
                  type="text"
                  placeholder="https://example.com"
                  value={url}
                  onChange={(e) => setUrl(e.target.value)}
                  className="pl-10"
                  disabled={state === "crawling"}
                />
              </div>
              {state === "crawling" ? (
                <Button
                  type="button"
                  variant="destructive"
                  onClick={handleCancel}
                  className="shrink-0"
                >
                  Cancel
                </Button>
              ) : (
                <Button
                  type="submit"
                  disabled={!url.trim()}
                  className="shrink-0 bg-gradient-to-r from-purple-600 to-blue-600 hover:from-purple-500 hover:to-blue-500 shadow-lg shadow-purple-500/20"
                >
                  {state === "complete" || state === "error" ? (
                    "Re-crawl"
                  ) : (
                    <>
                      Crawl <ArrowRight className="h-4 w-4" />
                    </>
                  )}
                </Button>
              )}
            </form>

            {/* Toggle options */}
            <div className="flex flex-wrap gap-3">
              <div className="relative group">
                <button
                  type="button"
                  onClick={() => setEcommerceMode((v) => !v)}
                  disabled={state === "crawling"}
                  className={`inline-flex items-center gap-2 rounded-xl border px-3.5 py-2 text-xs font-medium transition-all duration-200 cursor-pointer ${
                    ecommerceMode
                      ? "border-purple-500/50 bg-purple-500/15 text-purple-300 shadow-sm shadow-purple-500/10"
                      : "border-white/10 bg-white/5 text-zinc-400 hover:border-white/20 hover:bg-white/8"
                  } disabled:opacity-50 disabled:cursor-not-allowed`}
                >
                  <ShoppingCart className="h-3.5 w-3.5" />
                  E-commerce Optimization
                  <span
                    className={`ml-0.5 inline-block h-1.5 w-1.5 rounded-full ${
                      ecommerceMode ? "bg-purple-400" : "bg-zinc-600"
                    }`}
                  />
                </button>
                <div className="pointer-events-none absolute left-1/2 -translate-x-1/2 bottom-full mb-2 w-64 rounded-lg border border-white/10 bg-zinc-900 px-3 py-2 text-xs text-zinc-300 opacity-0 transition-opacity duration-200 group-hover:opacity-100 shadow-xl z-50">
                  Boosts priority for product and category pages. Gives daily
                  change frequency to categories and sale pages. Lowers priority
                  for blog and info pages.
                  <div className="absolute left-1/2 -translate-x-1/2 top-full -mt-px border-4 border-transparent border-t-zinc-900" />
                </div>
              </div>
              <div className="relative group">
                <button
                  type="button"
                  onClick={() => setDeprioritizeAccountPages((v) => !v)}
                  disabled={state === "crawling"}
                  className={`inline-flex items-center gap-2 rounded-xl border px-3.5 py-2 text-xs font-medium transition-all duration-200 cursor-pointer ${
                    deprioritizeAccountPages
                      ? "border-orange-500/50 bg-orange-500/15 text-orange-300 shadow-sm shadow-orange-500/10"
                      : "border-white/10 bg-white/5 text-zinc-400 hover:border-white/20 hover:bg-white/8"
                  } disabled:opacity-50 disabled:cursor-not-allowed`}
                >
                  <UserX className="h-3.5 w-3.5" />
                  Deprioritize Account Pages
                  <span
                    className={`ml-0.5 inline-block h-1.5 w-1.5 rounded-full ${
                      deprioritizeAccountPages ? "bg-orange-400" : "bg-zinc-600"
                    }`}
                  />
                </button>
                <div className="pointer-events-none absolute left-1/2 -translate-x-1/2 bottom-full mb-2 w-64 rounded-lg border border-white/10 bg-zinc-900 px-3 py-2 text-xs text-zinc-300 opacity-0 transition-opacity duration-200 group-hover:opacity-100 shadow-xl z-50">
                  Sets priority to 0.1 for login, register, account, cart,
                  checkout, wishlist, and other auth-related pages.
                  <div className="absolute left-1/2 -translate-x-1/2 top-full -mt-px border-4 border-transparent border-t-zinc-900" />
                </div>
              </div>
            </div>

            {/* Advanced Options Accordion */}
            <div className="rounded-xl border border-white/10 overflow-hidden">
              <button
                type="button"
                onClick={() => setAdvancedOpen((v) => !v)}
                disabled={state === "crawling"}
                className="flex w-full items-center justify-between px-4 py-2.5 text-xs font-medium text-zinc-400 hover:text-zinc-300 hover:bg-white/5 transition-all duration-200 disabled:opacity-50 disabled:cursor-not-allowed"
              >
                Advanced Options
                <ChevronDown
                  className={`h-3.5 w-3.5 transition-transform duration-200 ${
                    advancedOpen ? "rotate-180" : ""
                  }`}
                />
              </button>
              {advancedOpen && (
                <div className="border-t border-white/5 px-4 py-3 space-y-3 animate-fade-in">
                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <label className="text-xs font-medium text-zinc-400">
                        Strip URL Suffixes
                      </label>
                      <span className="text-[10px] text-zinc-600">
                        Remove matching path segments from crawled URLs
                      </span>
                    </div>
                    {stripSuffixes.map((suffix, index) => (
                      <div key={index} className="flex gap-2">
                        <Input
                          type="text"
                          placeholder="e.g. order-one-click"
                          value={suffix}
                          onChange={(e) => {
                            const updated = [...stripSuffixes];
                            updated[index] = e.target.value;
                            setStripSuffixes(updated);
                          }}
                          disabled={state === "crawling"}
                          className="flex-1 text-xs h-8"
                        />
                        {stripSuffixes.length > 1 && (
                          <button
                            type="button"
                            onClick={() =>
                              setStripSuffixes((prev) =>
                                prev.filter((_, i) => i !== index),
                              )
                            }
                            disabled={state === "crawling"}
                            className="shrink-0 inline-flex items-center justify-center h-8 w-8 rounded-lg border border-white/10 bg-white/5 text-zinc-500 hover:text-red-400 hover:border-red-500/30 hover:bg-red-500/10 transition-all duration-200 disabled:opacity-50 disabled:cursor-not-allowed"
                          >
                            <Trash2 className="h-3 w-3" />
                          </button>
                        )}
                      </div>
                    ))}
                    <button
                      type="button"
                      onClick={() => setStripSuffixes((prev) => [...prev, ""])}
                      disabled={state === "crawling"}
                      className="inline-flex items-center gap-1.5 text-[11px] text-zinc-500 hover:text-purple-400 transition-colors duration-200 disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                      <Plus className="h-3 w-3" />
                      Add another suffix
                    </button>
                  </div>
                </div>
              )}
            </div>
          </CardContent>
        </Card>

        {/* Progress section */}
        {state === "crawling" && progress && (
          <Card className="animate-fade-in">
            <CardHeader className="pb-3">
              <div className="flex items-center justify-between">
                <CardTitle className="flex items-center gap-2 text-base">
                  <Loader2 className="h-4 w-4 animate-spin text-purple-400" />
                  Crawling...
                </CardTitle>
                <Badge className="bg-purple-500/20 text-purple-300 border-purple-500/30 font-mono text-xs">
                  {progress.crawled} pages
                </Badge>
              </div>
              <CardDescription>
                {progress.queued} URLs in queue · {progress.errors} errors
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <Progress indeterminate />
              {progress.currentUrl && (
                <p className="text-xs text-zinc-500 font-mono truncate">
                  {progress.currentUrl}
                </p>
              )}
            </CardContent>
          </Card>
        )}

        {/* Results section */}
        {state === "complete" && results.length > 0 && (
          <Card className="animate-slide-up border-green-500/20">
            <CardHeader>
              <div className="flex items-center justify-between">
                <CardTitle className="flex items-center gap-2 text-base">
                  <CheckCircle2 className="h-4 w-4 text-green-400" />
                  Crawl Complete
                </CardTitle>
                <Badge className="bg-green-500/20 text-green-300 border-green-500/30">
                  Success
                </Badge>
              </div>
            </CardHeader>
            <CardContent className="space-y-4">
              {/* Stats grid */}
              <div className="grid grid-cols-3 gap-3">
                <div className="rounded-xl bg-white/5 border border-white/5 p-4 text-center">
                  <FileText className="h-4 w-4 text-purple-400 mx-auto mb-1.5" />
                  <p className="text-2xl font-bold text-white">
                    {results.length.toLocaleString()}
                  </p>
                  <p className="text-xs text-zinc-500">Pages indexed</p>
                </div>
                <div className="rounded-xl bg-white/5 border border-white/5 p-4 text-center">
                  <Clock className="h-4 w-4 text-blue-400 mx-auto mb-1.5" />
                  <p className="text-2xl font-bold text-white">
                    {formatDuration(duration)}
                  </p>
                  <p className="text-xs text-zinc-500">Duration</p>
                </div>
                <div className="rounded-xl bg-white/5 border border-white/5 p-4 text-center">
                  <AlertCircle className="h-4 w-4 text-orange-400 mx-auto mb-1.5" />
                  <p className="text-2xl font-bold text-white">{errorCount}</p>
                  <p className="text-xs text-zinc-500">Errors</p>
                </div>
              </div>

              {/* Download button */}
              <Button
                onClick={handleDownload}
                disabled={isDownloading}
                className="w-full h-12 bg-gradient-to-r from-purple-600 to-blue-600 hover:from-purple-500 hover:to-blue-500 shadow-lg shadow-purple-500/20 text-base"
                size="lg"
              >
                {isDownloading ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    Generating...
                  </>
                ) : (
                  <>
                    <Download className="h-4 w-4" />
                    Download Sitemap
                    {results.length > 50_000 && " (ZIP)"}
                  </>
                )}
              </Button>
            </CardContent>
          </Card>
        )}

        {/* Error state */}
        {state === "error" && (
          <Card className="animate-fade-in border-red-500/20">
            <CardContent className="p-6 flex items-center gap-3">
              <AlertCircle className="h-5 w-5 text-red-400 shrink-0" />
              <div>
                <p className="text-sm font-medium text-red-300">Crawl Failed</p>
                <p className="text-xs text-zinc-500 mt-0.5">
                  Check the logs below for details. Verify the URL is correct
                  and accessible.
                </p>
              </div>
            </CardContent>
          </Card>
        )}

        {/* Logs */}
        {logs.length > 0 && (
          <Card className="animate-fade-in">
            <CardHeader className="pb-2">
              <CardTitle className="text-sm text-zinc-400 font-medium">
                Activity Log
              </CardTitle>
            </CardHeader>
            <CardContent>
              <ScrollArea className="h-48 rounded-lg bg-black/40 border border-white/5 p-3 font-mono text-xs">
                {logs.map((log) => (
                  <div
                    key={log.id}
                    className={`py-0.5 ${
                      log.type === "error"
                        ? "text-red-400/90"
                        : log.type === "success"
                          ? "text-zinc-400"
                          : "text-zinc-500"
                    }`}
                  >
                    <span
                      className={`mr-2 ${
                        log.type === "error"
                          ? "text-red-500/60"
                          : "text-zinc-600"
                      }`}
                    >
                      {log.timestamp.toLocaleTimeString()}
                    </span>
                    {log.type === "error" && (
                      <span className="text-red-500 mr-1">✕</span>
                    )}
                    {log.message}
                  </div>
                ))}
              </ScrollArea>
            </CardContent>
          </Card>
        )}

        {/* Footer */}
        <p className="text-center text-xs text-zinc-600">
          Respects robots.txt · Handles canonical URLs · Supports sitemap index
          for 50k+ pages
        </p>
      </div>
    </div>
  );
}
