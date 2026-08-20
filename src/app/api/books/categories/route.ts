import { NextResponse, type NextRequest } from 'next/server';
import { isAdminRequest } from '@/lib/auth/access';
import { addCustomCategory, loadCustomCategories, removeCustomCategory } from '@/lib/books/categoryStorage';

export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    return NextResponse.json({ categories: loadCustomCategories() });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : 'Unknown error' }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    // The category list is shared by everyone, so only an admin edits it.
    if (!await isAdminRequest(req)) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }

    const body = await req.json() as { name?: string; icon?: string; color?: string };
    const name = String(body.name || '').trim();
    if (!name) return NextResponse.json({ error: 'name required' }, { status: 400 });

    const input: { name: string; icon?: string; color?: string } = { name };
    if (body.icon) input.icon = body.icon;
    if (body.color) input.color = body.color;

    const { category, created } = addCustomCategory(input);
    return NextResponse.json({ category, created, categories: loadCustomCategories() });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : 'Unknown error' }, { status: 500 });
  }
}

export async function DELETE(req: NextRequest) {
  try {
    if (!await isAdminRequest(req)) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }

    const id = new URL(req.url).searchParams.get('id') || '';
    if (!id) return NextResponse.json({ error: 'id required' }, { status: 400 });
    // Books keep the id they were tagged with; the category simply stops being
    // offered in the form. The sidebar hides zero-count rows anyway.
    const removed = removeCustomCategory(id);
    return NextResponse.json({ removed, categories: loadCustomCategories() });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : 'Unknown error' }, { status: 500 });
  }
}
