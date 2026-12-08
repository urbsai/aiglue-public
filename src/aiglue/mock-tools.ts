import { runMockQuery } from "./mock-database";
import { SAMPLE_DATABASE, sampleArticles, sampleCustomers, sampleDatabases } from "./sample-data";
import { ToolError, type ToolRunner, type ToolServer } from "./tools";

/**
 * Simulated tool servers over the made-up sample data, so steps with tools can be built, tried
 * and tested locally. On the internal backend the servers are real (MCP servers or the backend's
 * own), configured there and listed by `GET /api/tools`.
 */

export const mockToolServers: ToolServer[] = [
  {
    name: "cases",
    label: "Case history (simulated)",
    description: "Customers' earlier cases and notes.",
    tools: [
      { name: "customer_history", description: "How long the customer has been with us, their plan, earlier cases and the latest note.", effect: "read", inputs: [{ name: "customer", description: "The customer's business name.", required: true }] },
      { name: "add_note", description: "Adds an internal note to a case.", effect: "write", inputs: [{ name: "case_id", description: "The case, such as CS-48211.", required: true }, { name: "note", description: "The note to add.", required: true }] },
    ],
  },
  {
    name: "help",
    label: "Help articles (simulated)",
    description: "Searches the help articles agents send to customers.",
    tools: [
      { name: "search", description: "The articles that best match the query, with their text.", effect: "read", inputs: [{ name: "query", description: "What to look for.", required: true }] },
    ],
  },
  {
    name: "warehouse",
    label: "Data warehouse (simulated)",
    description: "Read-only queries on the case and contact tables.",
    tools: [
      { name: "query", description: "Runs a read-only SQL query and returns the rows as CSV.", effect: "read", inputs: [{ name: "sql", description: "One SELECT query.", required: true }] },
    ],
  },
];

const words = (text: string) => new Set(text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 2));

function wait(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => { clearTimeout(timer); reject(new Error("Cancelled")); }, { once: true });
  });
}

const caseIds = new Set(sampleDatabases[SAMPLE_DATABASE].cases.rows.map((r) => r.case_id));

export function createMockTools(options: { delayScale?: number } = {}): ToolRunner {
  const delayScale = options.delayScale ?? 0;
  return {
    servers: mockToolServers,
    async call(ref, input, signal) {
      const durationMs = 120 + (ref.length * 37) % 180;
      await wait(durationMs * delayScale, signal);
      switch (ref) {
        case "cases/customer_history": {
          const name = Object.keys(sampleCustomers).find((n) => n.toLowerCase() === input.customer?.trim().toLowerCase());
          if (!name) throw new ToolError(`No customer called "${input.customer}".`);
          const c = sampleCustomers[name];
          return { output: `${name}. Customer since ${c.since}, ${c.plan} plan. Earlier cases: ${c.earlierCases} Latest note: ${c.lastNote}`, durationMs };
        }
        case "cases/add_note":
          if (!caseIds.has(input.case_id ?? "")) throw new ToolError(`No case ${input.case_id}.`);
          return { output: "Note added (simulated; nothing was stored).", durationMs };
        case "help/search": {
          const q = words(input.query ?? "");
          const ranked = sampleArticles.map((a) => ({ a, score: [...words(a.title + " " + a.text)].filter((w) => q.has(w)).length })).filter((x) => x.score > 0).sort((x, y) => y.score - x.score).slice(0, 2);
          return { output: ranked.length ? ranked.map(({ a }) => `${a.title}: ${a.text}`).join("\n\n") : "No articles matched.", durationMs };
        }
        case "warehouse/query": {
          try {
            const t = runMockQuery(input.sql ?? "", sampleDatabases[SAMPLE_DATABASE]);
            return { output: [t.columns.join(","), ...t.rows.slice(0, 50).map((r) => t.columns.map((c) => r[c]).join(","))].join("\n"), durationMs };
          } catch (e) { throw new ToolError(e instanceof Error ? e.message : "The query failed."); }
        }
        default: throw new ToolError(`"${ref}" is not available.`);
      }
    },
  };
}
