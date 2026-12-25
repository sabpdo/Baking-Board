import { NextResponse } from "next/server";
import { dbConfigured } from "@/lib/db";
export const dynamic = "force-dynamic";
export function GET() {
  return NextResponse.json({
    ok: true, stack: "Next.js + TypeScript + React",
    database: dbConfigured() ? "neon-connected" : "not-connected (local profiles)",
    auth: dbConfigured() ? "ready to enable (Neon Better Auth / Clerk)" : "local profiles only — not secure auth",
  });
}
