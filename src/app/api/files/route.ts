import { NextResponse } from "next/server";
import { getTelegramClient } from "@/lib/telegram";
import { Api } from "telegram";

export async function GET(req: Request) {
  try {
    const { searchParams } = new URL(req.url);
    const targetPath = searchParams.get('path') || '/';
    
    const groupId = process.env.TELEGRAM_GROUP_ID;
    if (!groupId) {
      return NextResponse.json({ error: "Missing TELEGRAM_GROUP_ID" }, { status: 500 });
    }

    const client = await getTelegramClient();
    
    // Fetch deep history to discover all paths statelessly (GramJS paginates this under the hood)
    const messages = await client.getMessages(groupId, { limit: 1000 });
    const totalCount = (messages as any).total || messages.length;
    
    const items = messages.map((msg: any) => {
      let metadata: any = { type: 'file', filename: "Unknown", path: "/" };
      
      try {
        if (msg.message) {
          const parsed = JSON.parse(msg.message);
          // Allow override if valid JSON
          if (parsed && typeof parsed === 'object') {
            metadata = { ...metadata, ...parsed };
          }
        }
      } catch (e) {
        // Fallback for non-JSON captions
        metadata.filename = msg.message || "Unknown";
      }

      // If it's explicitly a folder (text msg)
      if (!msg.media && metadata.type === 'folder') {
        return {
          id: msg.id,
          type: 'folder',
          name: metadata.name,
          path: metadata.path,
          date: msg.date,
        };
      }

      // If it's a file or photo
      if (msg.media && (msg.media.document || msg.media.photo)) {
        const doc = msg.media.document;
        const photo = msg.media.photo;
        
        // ensure default path for old files
        if (!metadata.path) metadata.path = '/';
        
        if (metadata.filename === "Unknown") {
          if (doc) {
            const filenameAttr = doc.attributes?.find((attr: any) => attr.className === 'DocumentAttributeFilename');
            if (filenameAttr) metadata.filename = filenameAttr.fileName;
          } else if (photo) {
            metadata.filename = `Photo_${msg.id}.jpg`;
          }
        }

        return {
          id: msg.id,
          type: 'file',
          filename: metadata.filename,
          path: metadata.path,
          description: metadata.description,
          author: metadata.author,
          year: metadata.year,
          coverUrl: metadata.coverUrl,
          size: parseInt(doc?.size || '0'),
          date: msg.date,
          mimeType: doc?.mimeType || (photo ? 'image/jpeg' : 'application/octet-stream'),
        };
      }

      return null;
    }).filter(Boolean);

    // Filter items to only include those in the current targetPath
    const activeItems = items.filter((item: any) => item.path === targetPath);

    // Calculate all unique folder paths to return for the Move Modal
    const pathSet = new Set<string>();
    items.forEach((item: any) => {
      pathSet.add(item.path);
      if (item.type === 'folder') {
        pathSet.add(item.path === '/' ? `/${item.name}` : `${item.path}/${item.name}`);
      }
    });
    
    const allPaths = [...pathSet];
    if (!allPaths.includes('/')) allPaths.push('/');

    return NextResponse.json({ items: activeItems, totalCount, allPaths });
  } catch (error: any) {
    console.error("Error fetching files:", error);
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}
