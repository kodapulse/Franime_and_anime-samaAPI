import { NextResponse } from "next/server";
import { desc } from "drizzle-orm";
import { db } from "@/db";
import { watchEvents } from "@/db/schema";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const rows = await db
      .select()
      .from(watchEvents)
      .orderBy(desc(watchEvents.createdAt))
      .limit(12);
    return NextResponse.json({ ok: true, history: rows });
  } catch {
    return NextResponse.json({ ok: true, history: [] });
  }
}
