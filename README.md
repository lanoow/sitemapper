# Sitemapper

Crawl any public website and generate a standards-compliant XML sitemap. Built with Next.js 16, TypeScript, and Tailwind CSS.

## Getting Started

```bash
bun install
bun dev
```

Open [http://localhost:3000](http://localhost:3000).

## Features

- Full-domain crawling with no page limit
- Respects robots.txt, canonical URLs, noindex meta tags
- E-commerce optimization mode (product/category priority)
- Livewire / SPA pagination detection and probing
- Regex-based URL extraction from entire HTML source
- JSON-LD structured data parsing
- Auto-splits sitemaps at 50k URLs with sitemap index
- Downloads as XML or ZIP
- Real-time progress streaming via SSE

## Tech Stack

- **Runtime**: Bun
- **Framework**: Next.js 16 (App Router)
- **Language**: TypeScript
- **Styling**: Tailwind CSS
- **UI**: shadcn/ui-style components
- **Crawling**: cheerio + native fetch
