import { NextResponse } from "next/server";
import { dbConfigured, sql } from "@/lib/db";
export const dynamic = "force-dynamic";
export async function GET() {
  let database = "not-connected (local profiles)";
  if (dbConfigured()) {
    try { await sql()`SELECT 1`; database = "neon-connected"; }
    catch { database = "neon-configured-but-unreachable"; }
  }
  return NextResponse.json({ ok: true, stack: "Next.js + TypeScript + React", database,
    auth: "baker accounts with scrypt password hashes + httpOnly session cookie",
    // Whether password-reset email can be sent (RESEND_API_KEY set).
    // Boolean only — never the value.
    emailConfigured: Boolean(process.env.RESEND_API_KEY),
    spoonacularConfigured: Boolean(process.env.SPOONACULAR_API_KEY), profileSync: "versioned-ack-v1" });
}
