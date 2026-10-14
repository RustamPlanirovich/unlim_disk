import { NextResponse, type NextRequest } from 'next/server';
import { loadPromptSettings, savePromptSettings, resetPromptSettings, DEFAULT_PROMPTS, type PromptSettings } from '@/lib/books/promptSettings';
import { requireAdmin } from '@/lib/auth/access';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const guard = await requireAdmin(req);
  if (!guard.ok) return guard.response;
  try {
    const settings = loadPromptSettings();
    return NextResponse.json({ settings, defaults: DEFAULT_PROMPTS });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : 'Unknown error' }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  const guard = await requireAdmin(req);
  if (!guard.ok) return guard.response;
  try {
    const body = await req.json() as { settings?: PromptSettings; action?: string };

    if (body.action === 'reset') {
      const settings = resetPromptSettings();
      return NextResponse.json({ settings, defaults: DEFAULT_PROMPTS });
    }

    if (!body.settings) {
      return NextResponse.json({ error: 'settings required' }, { status: 400 });
    }

    savePromptSettings(body.settings);
    return NextResponse.json({ settings: body.settings, defaults: DEFAULT_PROMPTS });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : 'Unknown error' }, { status: 500 });
  }
}
