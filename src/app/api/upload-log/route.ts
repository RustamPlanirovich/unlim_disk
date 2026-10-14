import { NextRequest, NextResponse } from "next/server";
import fs from "fs";
import path from "path";
import { dataPath } from '@/lib/paths';
import { requireAdmin } from '@/lib/auth/access';

const LOG_FILE = dataPath("upload-errors.log");
const MAX_LINES = 200;

export async function GET(req: NextRequest) {
  const guard = await requireAdmin(req);
  if (!guard.ok) return guard.response;
  const { searchParams } = new URL(req.url);
  const level = searchParams.get("level"); // error | warn | info | null = all

  try {
    if (!fs.existsSync(LOG_FILE)) {
      return NextResponse.json({ entries: [] });
    }

    const raw = fs.readFileSync(LOG_FILE, "utf-8");
    const lines = raw.trim().split("\n").filter(Boolean);

    const entries = lines
      .slice(-MAX_LINES)
      .reverse()
      .map((line) => {
        try {
          return JSON.parse(line);
        } catch {
          return null;
        }
      })
      .filter(Boolean)
      .filter((e) => !level || e.level === level);

    return NextResponse.json({ entries });
  } catch {
    return NextResponse.json({ entries: [] });
  }
}
