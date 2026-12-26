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
    spoonacularConfigured: Boolean(process.env.SPOONACULAR_API_KEY) });
}
