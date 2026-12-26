/**
 * robots.txt parser — fetches and evaluates rules for the crawler.
 */

interface RobotsRule {
  path: string;
  allow: boolean;
}

interface RobotsData {
  rules: RobotsRule[];
  sitemaps: string[];
  crawlDelay: number | null;
}

export async function fetchRobotsTxt(baseUrl: string): Promise<RobotsData> {
  const result: RobotsData = { rules: [], sitemaps: [], crawlDelay: null };

  try {
    const url = new URL("/robots.txt", baseUrl);
    const response = await fetch(url.toString(), {
      signal: AbortSignal.timeout(10_000),
      headers: { "User-Agent": "SitemapperBot/1.0" },
    });

    if (!response.ok) return result;

    const text = await response.text();
    let inUserAgentBlock = false;
    let isRelevantBlock = false;

    for (const rawLine of text.split("\n")) {
      const line = rawLine.trim();
      if (!line || line.startsWith("#")) continue;

      const [directive, ...rest] = line.split(":");
      const value = rest.join(":").trim();
      const lowerDirective = directive.toLowerCase().trim();

      if (lowerDirective === "user-agent") {
        inUserAgentBlock = true;
        isRelevantBlock =
          value === "*" || value.toLowerCase().includes("sitemapper");
      } else if (inUserAgentBlock && isRelevantBlock) {
        if (lowerDirective === "disallow" && value) {
          result.rules.push({ path: value, allow: false });
        } else if (lowerDirective === "allow" && value) {
          result.rules.push({ path: value, allow: true });
        } else if (lowerDirective === "crawl-delay") {
          const delay = Number.parseFloat(value);
          if (!Number.isNaN(delay)) {
            result.crawlDelay = delay;
          }
        }
      }

      if (lowerDirective === "sitemap" && value) {
        result.sitemaps.push(value);
      }
    }
  } catch {
    // robots.txt unavailable — allow all
  }

  return result;
}

/**
 * Check if a path is allowed by robots.txt rules.
 * Allow rules take precedence over disallow for the same specificity.
 */
export function isPathAllowed(path: string, rules: RobotsRule[]): boolean {
  let bestMatch = { length: -1, allow: true };

  for (const rule of rules) {
    // Simple prefix matching (handles most robots.txt patterns)
    const pattern = rule.path.replace(/\*/g, ".*").replace(/\$/g, "$");

    try {
      const regex = new RegExp(`^${pattern}`);
      if (regex.test(path)) {
        if (rule.path.length > bestMatch.length) {
          bestMatch = { length: rule.path.length, allow: rule.allow };
        }
      }
    } catch {
      // Simple prefix fallback
      if (path.startsWith(rule.path) && rule.path.length > bestMatch.length) {
        bestMatch = { length: rule.path.length, allow: rule.allow };
      }
    }
  }

  return bestMatch.allow;
}
