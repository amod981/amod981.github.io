import { Button } from "@/components/ui/button"
import { Link } from "react-router-dom";

import {
    Card,
    CardDescription,
    CardHeader,
    CardTitle,
  } from "@/components/ui/card"

const projects = [
  {
    title: "Messaging & Scheduling Systems",
    description:
      "Backend of a high-throughput messaging platform — a multi-provider SMS router, idempotent scheduled jobs across horizontally-scaled instances, and a durable message log that reconciles asynchronous delivery receipts.",
    to: "/blogs/systems",
  },
  {
    title: "Data Lakehouse & Warehouse Pipeline",
    description:
      "A multi-region ETL pipeline — orchestrated with Step Functions, incremental ingestion via Apache Hudi, and a Redshift warehouse tuned through deliberate distribution and sort key design.",
    to: "/blogs/bigdata",
  },
  {
    title: "Healthcare AI Assistant",
    description:
      "A production LLM assistant for patient messaging — hierarchical intent classification, retrieval-augmented answers, and safe escalation to a human when confidence is low.",
    to: "/blogs/floai",
  },
  {
    title: "MCP Analytics Server",
    description:
      "A production MCP server that lets an LLM answer natural-language questions over a data warehouse — per-table documentation served on demand, access limited to purpose-built views, and layered guardrails on generated SQL.",
    to: "/blogs/mcp",
  },
];

export default function Project() {
  return (
    <div className="min-h-screen bg-zinc-950 py-16 px-4">
      <h1 className="text-3xl font-bold text-zinc-100 mb-10 text-center">My Projects</h1>
      <div className="grid grid-cols-1 md:grid-cols-3 gap-6 max-w-6xl mx-auto">
        {projects.map((p) => (
          <Card
            key={p.to}
            className="bg-zinc-900 rounded-xl p-6 border border-zinc-800 hover:border-zinc-700 transition-colors flex flex-col h-full justify-between"
          >
            <CardHeader className="p-0 mb-2">
              <CardTitle className="text-zinc-100 text-xl font-semibold mb-2 leading-tight text-left">
                {p.title}
              </CardTitle>
              <CardDescription className="text-zinc-400 text-sm text-left leading-relaxed">
                {p.description}
              </CardDescription>
            </CardHeader>
            <Link to={p.to}>
              <Button className="mt-5 w-full bg-blue-600 hover:bg-blue-500 text-white font-medium text-base px-6 py-2.5 rounded-lg transition-colors">
                Know More
              </Button>
            </Link>
          </Card>
        ))}
      </div>
    </div>
  );
}
