---
title: "When the Standard Meets the Identity Provider"
description: "Every piece of my MCP server's OAuth flow followed a standard, and it still didn't work. Field notes from the gaps between the spec and a real identity provider: a header that vanished, a parameter that got refused, and what PKCE does and doesn't do."
date: "2026-11-11"
readTime: "5 min read"
tags: ["MCP", "OAuth", "Cognito", "API Gateway", "Security"]
---

# When the Standard Meets the Identity Provider

Putting OAuth in front of an MCP server looks like a solved problem. There are specs for how a client discovers where to log in, how it proves who started the flow, and how it asks for a token. My server followed them. The identity provider claimed to. And it still didn't work, because every failure lived in the space *between* two systems that each followed the standard.

I only needed any of this because of a transport change. Run locally over stdio, an MCP server is a private pipe and needs no authentication. Expose it over HTTP so a hosted client can reach it, and it's a public endpoint, so OAuth becomes the price of going remote.

Three of those gaps taught me more than the specs did.

## The client that couldn't find its login

The symptom was blunt: the hosted client couldn't find my authorization server. Nothing logged an error, because nothing had technically failed.

Discovery works like a trail of breadcrumbs. The client calls the server without a token and gets a 401. That response carries a `WWW-Authenticate` header, which points at a metadata document, which names the server that handles logins. Break the first breadcrumb and the client has nowhere to go.

```mermaid
flowchart LR
    C[Client] -->|1. call, no token| S[Server]
    S -->|2. 401 + WWW-Authenticate| C
    C -->|3. read metadata| M[Resource metadata]
    M -->|4. names the login server| C
```

My code set that header correctly. The problem was that API Gateway renames a `WWW-Authenticate` header that comes back from a Lambda, so the client never saw it under the name it was looking for. The trail started with a breadcrumb nobody could read.

The fix was to stop setting the header in the Lambda at all. The authorizer simply denies the request, and the gateway's own "unauthorized" response carries the challenge:

```ts
// Invented names. The point: the gateway, not the Lambda, emits the challenge.
api.addGatewayResponse("UnauthorizedChallenge", {
  type: apigateway.ResponseType.UNAUTHORIZED,
  responseHeaders: {
    "WWW-Authenticate": `'Bearer resource_metadata="https://api.example.com/.well-known/oauth-protected-resource"'`,
  },
});
```

The lesson I took from it: when a client "can't find" something, check what actually *reaches* it, not what your code sends.

## Only ask for a login when a login could help

That same header taught me a distinction I'd been treating as pedantry. A 401 means "I don't know who you are, go and log in", so it carries the challenge. But a person can hold a perfectly valid token and still not belong to any group that's allowed in. That's a 403, and I deliberately send it with *no* challenge. A login wouldn't help, and a client that's told to log in again will do exactly that, over and over.

The check itself is small. A Lambda that runs before the handler verifies the token and requires membership of an allowed group. No group means no access, and it means a quiet 403, not a loop.

## The provider that doesn't speak the client's dialect

The second gap was the identity provider itself. Cognito's own metadata document leaves out things MCP clients look for, such as advertising PKCE support. And MCP clients send a `resource` parameter that Cognito refuses: a token exchange fails for a code that was issued with it.

I couldn't change the client, and swapping identity providers was a much bigger move than the problem deserved. So I made my server *present itself* as the authorization server. It publishes its own metadata, which advertises what clients need and points the login and token steps at two routes on my server. Those routes forward to Cognito with the one offending parameter removed. Logins and tokens still come from Cognito. As far as the client can tell, I'm the authorization server.

I kept the facade deliberately small, with three rules:

- **The destination is fixed.** Both routes forward to Cognito's own endpoints, never to anything taken from the request. Otherwise it's an open redirect, or a relay, with my name on it.
- **Everything else passes through untouched.** I change one parameter and return the provider's answer as it came.
- **Refusals get logged.** Cognito keeps no record of why it refused a token request, so my route is the only place that reason exists.

```ts
// Representative sketch.
async function tokenRoute(request: Request) {
  const form = new URLSearchParams(request.body);
  form.delete("resource");                       // the one thing the provider rejects

  const reply = await fetch(PROVIDER_TOKEN_URL, { // a constant, never from the request
    method: "POST",
    headers: forwardAuthHeader(request),
    body: form,
  });

  const body = await reply.text();
  if (!reply.ok) logRefusal(reply.status, errorCodeOf(body)); // nobody else keeps this
  return { status: reply.status, body };
}
```

## PKCE is not a client secret

I'd filed PKCE and the client secret in my head as two ways of doing the same job. They aren't. PKCE guarantees that whoever redeems the login code is the same party who started the login: the client commits to a challenge up front and proves it with the matching verifier at the end. A secret answers a different question: *which application* is asking. You can need both, and here the app client has a secret and the flow uses PKCE.

I didn't want to rely on documentation for how the provider enforces either, so I wrote a small script that tried the combinations against a test client: the right verifier, a wrong one, none at all, a login with no challenge, and the secret sent in the header, in the body, wrong, or not at all. Each case printed pass or fail against what I expected. One thing it settled was that the provider accepts the secret either way, so the metadata I publish says so too.

## What I'd keep

When two systems that each follow a standard won't talk to each other, I now assume the fault is in what passes *between* them, and I go and look at that, not at either side's documentation. And I'd keep the facade tiny: one parameter changed, a fixed destination, and a log line for the thing nobody else records. The less a shim does, the less there is to get wrong while it sits in the path of every login.
