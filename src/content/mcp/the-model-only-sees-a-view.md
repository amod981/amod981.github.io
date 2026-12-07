---
title: "The Model Only Ever Sees a View"
description: "I set out to make an LLM safe around a warehouse and ended up doing the opposite: making the model's world small enough that safety didn't depend on the model. Notes on views, identity groups, a revoke that couldn't work, and a deliberately dumb query check."
date: "2026-11-11"
readTime: "5 min read"
tags: ["MCP", "Security", "Redshift", "Least Privilege", "LLM"]
---

# The Model Only Ever Sees a View

When I started on letting an LLM query a warehouse, I framed the security problem as *how do I make the model behave?* That was the wrong question. The model is the least controllable part of the system: I can't audit its intentions or promise it won't write a query I didn't expect. What I *can* control is what exists from its point of view. So I stopped constraining the caller and started shrinking the world it could reach.

## Assume it will try the table

If the real table is reachable, the model will eventually query it. Not out of malice, but because a plausible query against a table it saw in an error message is just what language models do. So the goal wasn't "discourage direct access". It was "make direct access *fail*, and be able to prove it."

```mermaid
flowchart LR
    M[LLM-generated SQL] --> V[Views: the only door]
    V --> T[(Base tables)]
    M -. direct access .-> X[permission denied]
```

## Why a view, and not something cleverer

There are native options for row- and column-level control, and I weighed them. I chose plain views, mostly for the sake of everyone *else*:

- **They're additive.** A view is a new surface. The base tables, and every user and job that depends on them, are untouched.
- **I choose exactly what's exposed.** A column missing from the select list doesn't exist for the model. It's an allowlist, so a column added next month stays invisible until someone adds it on purpose.
- **They can compute.** Derived values live in the view, so the model gets the clean metric, not the raw ingredients and a chance to combine them wrongly.

Rows work the same way: a small mapping table says which slice each database user may see, and every view filters against it using the current user.

```sql
-- Invented names. The pattern is what matters.
CREATE VIEW analytics_safe.orders AS
SELECT
    order_id,
    customer_ref,                          -- no email, no name: not listed, not exposed
    placed_at,
    status,
    total_amount - discount_amount AS net_amount
FROM public.orders
WHERE region_id IN (
    SELECT region_id FROM analytics_safe.access_map WHERE db_user = CURRENT_USER
)
WITH NO SCHEMA BINDING;
```

Each access tier gets its own database user, so "which rows can this caller see" becomes "which rows does this database user map to", a question the database answers itself.

## Who is asking

The views answer "what can this database user see." They don't answer "which database user is this person", and I wanted that to default to nothing.

Login is federated, so in principle anyone who can authenticate can reach the server, but authenticating only gets you to the door. Access comes from membership of an identity group, and each group maps to exactly one database user, which is one access tier. No group, no database user, no query. Identity, then group, then database user, then the rows the view returns: each link is a place to say no.

## The fix that can't work

With the views in place, the next gap was the default schema. In a stock Redshift setup it grants usage and *create* to everyone through the built-in `PUBLIC` group, including the user the model's queries run as. I wanted that gone.

The obvious move is to revoke from the model's users. It can't work: a privilege that came from `PUBLIC` can only be taken away from `PUBLIC`. And revoking from `PUBLIC` changes the cluster for everyone: every ETL job, dashboard and user who quietly relied on those defaults.

## The one step I wouldn't take in one go

Everything so far had been additive, which is why it was safe to move quickly. This step changed something shared, so I slowed down on purpose.

The pattern that works is to invert it: give the rights to a *named group* of the users who genuinely need them, then revoke from `PUBLIC`, leaving the model's users out of the group.

```sql
-- 1. Who depends on today's behaviour? Find out before touching anything.
-- 2. Give them the same access, explicitly.
CREATE GROUP legacy_schema_users WITH USER etl_job, bi_tool;
GRANT USAGE, CREATE ON SCHEMA public TO GROUP legacy_schema_users;

-- 3. Only now take it from everyone else.
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
```

I ran it as separate steps, not one script, testing from the model's side after each and asking the owners of existing jobs to confirm theirs still ran. I wrote the undo before I needed it, so "roll it back" was a command, not a research project.

## A view you can read but can't reach

Testing turned up one surprise. My views are late-binding, so a caller needs `USAGE` on the schema holding the base tables, even with no right to read from it. That sounds like it undoes the lockdown. It doesn't: `USAGE` lets a user *name* the schema, not read it, and the test shows the difference.

```sql
SELECT COUNT(*) FROM orders;          -- through the view: works
SELECT COUNT(*) FROM public.orders;   -- directly: permission denied
```

If I hadn't tested the direct path, I'd have believed the lockdown worked.

## A check that's allowed to be dumb

One more control, and the least clever on purpose: before any query runs, a plain deterministic check decides whether it's a single read-only statement. No model is involved.

It blanks out string literals and comments first, so a semicolon or keyword inside a string can neither smuggle in a second statement nor cause a false alarm. It requires one statement starting with `SELECT` or `WITH`. And since a `WITH` can front a write, it scans the rest for write keywords as whole words, so `update_date` passes and `UPDATE` doesn't.

```ts
// Representative sketch, not the production check.
function whyRefused(sql: string): string | undefined {
  const text = blankOutStringsAndComments(sql).trim().replace(/;\s*$/, "");

  if (text.includes(";"))                 return "Send one statement at a time.";
  if (!/^(select|with)\b/i.test(text))    return "Only SELECT queries are allowed.";
  if (/\b(insert|update|delete|drop|create|grant)\b/i.test(text))
    return "Write keywords are not allowed.";

  return undefined; // fine to run
}
```

I don't treat it as the security boundary. The database user has no write grants, so anything that slipped past would still be refused where it counts. It earns its place by failing fast, with a reason: "Send one statement at a time" is something a model can act on, while a raw permission error tells it far less. It's also deterministic, so it's cheap to test and behaves the same on the thousandth call as the first. I'll accept the occasional false alarm for that.

Behind it sits a second, cheap step: asking the database to `EXPLAIN` the query. `EXPLAIN` parses it and resolves every table and column against the real schema, then stops without reading a row. It runs as the caller's own database user, so a column the view doesn't expose is just a column that doesn't exist. When it fails, the database's own message goes back to the model, which is usually enough for it to repair the query. I'm careful about what goes back, though: errors about the query do, and anything about my own infrastructure stays in the logs.

## What I'd keep

I'd keep the order: views first, because they cost nobody anything, then the single invasive change, done slowly. The risky part of a security project is rarely the idea. It's the one step that touches people who didn't ask for it.

And I'd keep treating "who are you" and "what may you do" as separate questions. Logging in told me who someone was. The group, the database user and the view decided what that meant, and the dumb check made sure the way they asked was one I allowed.
