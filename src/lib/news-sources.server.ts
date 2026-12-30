// Outside services for the news fetch: Perplexity search (through the connector gateway) and Lovable AI.
import { GatewayError, PaymentRequiredError, streamResponse } from "@lovable.dev/ai-gateway";
import type { SearchResult } from "./news-core";
import {
  NEWS_INSTRUCTIONS,
  newsInput,
  newsSchema,
  type NewsRace,
  type NewsTeam,
} from "./news-prompt";

const PERPLEXITY_GATEWAY = "https://connector-gateway.lovable.dev/perplexity";

/** Thrown when the workspace has no credits left for search or AI. */
export class OutOfCreditsError extends Error {}

/** Asks Perplexity for this team's news from the last 7 days. Every result is a citation with its URL. */
export async function searchTeamNews(team: NewsTeam, race: NewsRace): Promise<SearchResult[]> {
  const lovableKey = process.env["LOVABLE_API_KEY"];
  const perplexityKey = process.env["PERPLEXITY_API_KEY"];
  if (!lovableKey || !perplexityKey) throw new Error("Perplexity is not connected");
  const subject = `${team.name} Formula 1 team`;
  const response = await fetch(`${PERPLEXITY_GATEWAY}/search`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${lovableKey}`,
      "X-Connection-Api-Key": perplexityKey,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      query: [
        `${subject} car upgrade or new parts news ahead of the ${race.name}`,
        `${subject} grid penalty news ahead of the ${race.name}`,
        `${subject} reliability problem or failure news`,
        `${subject} driver change, replacement or stand-in news`,
      ],
      max_results: 8,
      search_recency_filter: "week",
    }),
  });
  if (!response.ok) {
    const body = await response.text();
    console.error(`[news] Perplexity search failed [${response.status}]: ${body}`);
    if (response.status === 402) throw new OutOfCreditsError("Out of credits");
    throw new Error(`Perplexity search failed [${response.status}]: ${body}`);
  }
  const json = (await response.json()) as { results?: unknown };
  const out: SearchResult[] = [];
  const seen = new Set<string>();
  for (const r of Array.isArray(json.results) ? json.results.flat() : []) {
    if (typeof r !== "object" || r === null) continue;
    const rec = r as Record<string, unknown>;
    const url = typeof rec["url"] === "string" ? rec["url"] : "";
    if (!url || seen.has(url)) continue;
    seen.add(url);
    out.push({
      url,
      title: typeof rec["title"] === "string" ? rec["title"] : "",
      snippet: typeof rec["snippet"] === "string" ? rec["snippet"].slice(0, 1500) : "",
      date: typeof rec["date"] === "string" ? rec["date"] : null,
    });
  }
  return out;
}

/** Asks Lovable AI to turn the cited results into labelled items. Returns raw items; news-core checks them. */
export async function classifyTeamNews(
  team: NewsTeam,
  race: NewsRace,
  results: SearchResult[],
): Promise<unknown[]> {
  if (results.length === 0) return [];
  let text = "";
  try {
    const stream = await streamResponse({
      model: "openai/gpt-6-astra",
      instructions: NEWS_INSTRUCTIONS,
      input: newsInput(team, race, results),
      reasoning: { effort: "low" },
      text: {
        format: {
          type: "json_schema",
          name: "team_news",
          schema: newsSchema(team),
          strict: true,
        },
      },
    });
    for await (const event of stream) {
      if (event.type === "response.output_text.delta") text += event.delta;
    }
  } catch (error) {
    if (error instanceof PaymentRequiredError) throw new OutOfCreditsError("Out of credits");
    if (error instanceof GatewayError) {
      console.error(`[news] AI call failed: ${error.code} ${error.message}`, error.ids);
    }
    throw error;
  }
  try {
    const parsed = JSON.parse(text) as { items?: unknown };
    return Array.isArray(parsed.items) ? parsed.items : [];
  } catch {
    console.error("[news] AI returned text that is not JSON");
    throw new Error("AI returned an unreadable answer");
  }
}
