import { NextResponse } from 'next/server';
import { loadDiskIndex, rebuildDiskIndex } from '@/lib/diskIndex/storage';

export async function GET() {
  try {
    const index = await loadDiskIndex();
    return NextResponse.json(index);
  } catch (error: any) {
    console.error('[disk-index] GET error:', error);
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}

export async function POST(req: Request) {
  try {
    const { searchParams } = new URL(req.url);
    if (searchParams.get('action') === 'rebuild') {
      const index = await rebuildDiskIndex();
      return NextResponse.json({ success: true, buckets: Object.keys(index.items).length });
    }
    return NextResponse.json({ error: 'Unknown action' }, { status: 400 });
  } catch (error: any) {
    console.error('[disk-index] POST error:', error);
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}
