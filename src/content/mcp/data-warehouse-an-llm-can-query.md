---
title: "Giving an LLM a Data Warehouse It Can Actually Query"
description: "Point a language model at a raw database schema and it writes confident, wrong SQL. The fix isn't a bigger model: it's serving each table's documentation on demand. Including the detour where my protocol-correct design left the docs unread."
date: "2026-06-30"
readTime: "6 min read"
tags: ["MCP", "LLM", "Text-to-SQL", "Data Warehouse", "Context Engineering"]
---

# Giving an LLM a Data Warehouse It Can Actually Query

I built a server that lets a language model answer questions against a data warehouse — the "how many orders shipped late last quarter?" kind of question, turned into SQL and run for you. The naive version of this is a weekend project. The version that gives *correct* answers is mostly about one thing: what you tell the model about your data.

## Why dumping the schema doesn't work

The obvious first move is to hand the model your schema. Paste in the `CREATE TABLE` statements, or a list of tables and columns, and let it figure out the rest.

It writes SQL immediately. The SQL is confident. And it's often subtly wrong, because a schema tells the model the *shape* of your data but nothing about its *meaning*:

- It sees a column called `status` but not that `3` means "cancelled."
- It joins `orders` to `customers` on the wrong key because two plausible keys exist.
- It sums a `line_total` column without knowing there's one row per line item, not per order — so every total is inflated.
- It doesn't know that `orders_v2` is the real table and `orders` is a deprecated view nobody cleaned up.

None of that is in the DDL. It lives in the heads of the people who built the warehouse. If you don't write it down, the model guesses — and a plausible guess in analytics is worse than an error, because no one notices.

## Document every table like an onboarding note

The pattern that worked: **every table gets a hand-written data dictionary, and the model can pull in the one it needs, when it needs it.** I built it on the Model Context Protocol (MCP), but the idea is portable. What matters is that schema *documentation* is a first-class thing you serve, not an afterthought.

Each table's doc reads less like DDL and more like a note for a new analyst:

```markdown
# orders

One row per **customer order** (not per line item — see `order_lines` for that).

## Grain
One row per `order_id`.

## Key columns
- `order_id` — primary key
- `customer_id` — join to `customers.customer_id`
- `status` — 1=placed, 2=shipped, 3=cancelled, 4=returned
- `placed_at` — UTC. Use this for "when was the order made" questions.

## Gotchas
- Cancelled orders (`status = 3`) still appear here. Exclude them for revenue.
- `order_total` already includes tax; don't re-add it from `order_lines`.

## Example questions this table answers
- "How many orders were placed last month?"
- "What's the cancellation rate by week?"
```

That "Gotchas" section is the whole game. It's the tribal knowledge that turns a plausible query into a correct one, and it's exactly what a raw schema can never carry.

## On demand, not one giant prompt

You might ask: why not concatenate all of this into the system prompt and be done?

Because a real warehouse has dozens of tables, and stuffing every table's documentation into every request is wasteful and, past a point, counterproductive — the model's attention gets diluted across tables irrelevant to the question. Serving each table separately means the model pulls in only the handful relevant to the question. The docs for `orders` and `customers` show up when someone asks about orders; the other forty tables stay out of the way.

Adding a table to the warehouse should then mean adding one documentation file, not editing a 500-line prompt. That structure is what keeps it maintainable as the warehouse grows.

## The detour: resources the model never read

I started where the protocol points. MCP has a primitive for exactly this: [resources](https://modelcontextprotocol.io/specification/2025-06-18/server/resources), documents a server offers to a client by URI. A documentation file per table looked like a textbook resource, so that's what I built.

It didn't work, and not because of anything in my code. Resources are *application-driven*: the spec leaves it to the host application to decide whether and how they reach the model, whether through a picker the user clicks, a heuristic, or not at all. Tools are the opposite, *model-driven*: the model sees them and calls them when it decides it needs to. When I connected Claude, my tools were picked up and used; my resources weren't. They had to be added by hand with the + button, every time, and the model never reached for them on its own. The docs sat on the server, correct and unread unless someone remembered to attach them.

I wasn't the first to hit this. Some clients only support tools, and the usual workaround is to [put tools in front of your resources](https://gofastmcp.com/docs/servers/transforms/resources-as-tools). That's what I did. The same documentation now sits behind two tools: one that lists the tables, one that returns a table's doc.

```ts
// Representative sketch. The docs are the same; only how the model reaches them changed.
server.tool(
  "list_tables",
  "List the tables you can query, with one line on each.",
  {},
  async () => text(tables.map((t) => `${t.name}: ${t.summary}`).join("\n")),
);

server.tool(
  "get_schema",
  "Get the full documentation for one table: grain, key columns, gotchas.",
  { table: z.string() },
  async ({ table }) => text(docs[table] ?? "Unknown table. Call list_tables first."),
);
```

The list matters more than it looks. A model can't fetch what it doesn't know exists, so it needs an index it can call before it asks for anything.

The lesson I took: "supports MCP" doesn't mean "supports every part of MCP." A design that's correct on paper but that the model can't reach is worse than a plainer one it can. Now I design for the weakest client on the path, and check what the model actually *sees* before I trust anything the spec says should work.

## The honest tradeoff

This approach has a real cost: **the docs are only as good as you keep them.** A data dictionary that drifts from the actual schema is worse than none, because now the model is confidently wrong *and* citing documentation. So the discipline is that a schema change isn't done until its doc is updated — the same way you'd treat a public API.

I think that's the right cost to pay. In analytics, the failure mode isn't a crash you'll catch — it's a number that looks reasonable, ends up in a dashboard, and quietly informs a decision. The work of writing down what your tables actually mean is the work of making that failure mode rare.

The model was never the bottleneck. The context was.
