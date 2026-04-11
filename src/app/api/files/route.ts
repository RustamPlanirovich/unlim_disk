import { NextResponse } from "next/server";
import { getTelegramClient } from "@/lib/telegram";
import { Api } from "telegram";
import { getCachedMessages, setCachedMessages } from "@/lib/messageCache";

export async function GET(req: Request) {
  try {
    const { searchParams } = new URL(req.url);
    const targetPath = searchParams.get('path') || '/';
    const searchQuery = searchParams.get('search')?.toLowerCase() || '';
    const bustCache = searchParams.get('bust') === 'true';
    
    const groupId = process.env.TELEGRAM_GROUP_ID;
    if (!groupId) {
      return NextResponse.json({ error: "Missing TELEGRAM_GROUP_ID" }, { status: 500 });
    }

    // Use cached messages if available and fresh
    let messages: any[];
    let totalCount: number;
    const cached = !bustCache ? getCachedMessages() : null;

    if (cached) {
      messages = cached.messages;
      totalCount = cached.totalCount;
    } else {
      const client = await getTelegramClient();
      const fetched = await client.getMessages(groupId, { limit: 1000 });
      totalCount = (fetched as any).total || fetched.length;
      messages = fetched as any[];
      setCachedMessages(messages, totalCount);
    }
    
    const items: any[] = [];
    const groupedFiles: Record<string, any> = {};

    for (const msg of messages as any) {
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
        items.push({
          id: msg.id,
          type: 'folder',
          name: metadata.name,
          path: metadata.path,
          date: msg.date,
        });
        continue;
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

        const size = parseInt(doc?.size || '0');
        const mimeType = doc?.mimeType || (photo ? 'image/jpeg' : 'application/octet-stream');

        if (metadata.uploadId) {
          // It's a file chunk
          if (!groupedFiles[metadata.uploadId]) {
            groupedFiles[metadata.uploadId] = {
               id: msg.id, // Primary UI ID is just the first seen msg chunk
               type: 'file',
               filename: metadata.originalFilename || metadata.filename,
               path: metadata.path,
               description: metadata.description,
               author: metadata.author,
               year: metadata.year,
               coverUrl: metadata.coverUrl,
               size: metadata.originalSize || size,
               date: msg.date,
               mimeType: metadata.mimeType || mimeType,
               isChunked: true,
               chunks: []
            };
          }
          groupedFiles[metadata.uploadId].chunks.push({
            index: metadata.chunkIndex !== undefined ? metadata.chunkIndex : 0,
            id: msg.id
          });
        } else {
          // Standard single file
          items.push({
            id: msg.id,
            type: 'file',
            filename: metadata.filename,
            path: metadata.path,
            description: metadata.description,
            author: metadata.author,
            year: metadata.year,
            coverUrl: metadata.coverUrl,
            size: size,
            date: msg.date,
            mimeType: mimeType,
          });
        }
      }
    }

    // Collapse groups
    Object.values(groupedFiles).forEach((group: any) => {
      group.chunks.sort((a: any, b: any) => a.index - b.index);
      group.chunkIds = group.chunks.map((c: any) => c.id);
      delete group.chunks;
      items.push(group);
    });

    // Filter items to only include those in the current targetPath, or global search
    let activeItems = items;
    if (searchQuery) {
      activeItems = items.filter((item: any) => {
        const matchesTitle = item.filename?.toLowerCase().includes(searchQuery) || item.name?.toLowerCase().includes(searchQuery);
        const matchesDescription = item.description?.toLowerCase().includes(searchQuery);
        const matchesAuthor = item.author?.toLowerCase().includes(searchQuery);
        const matchesYear = item.year?.toString().toLowerCase().includes(searchQuery);
        
        const formatSize = (bytes: number) => {
          if (bytes === 0) return '0 B';
          const k = 1024;
          const sizes = ['B', 'KB', 'MB', 'GB'];
          const i = Math.floor(Math.log(bytes) / Math.log(k));
          return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
        };
        const matchesSize = item.size ? formatSize(item.size).toLowerCase().includes(searchQuery) || item.size.toString().includes(searchQuery) : false;
        
        return matchesTitle || matchesDescription || matchesAuthor || matchesYear || matchesSize;
      });
    } else {
      activeItems = items.filter((item: any) => item.path === targetPath);
    }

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

    const totalSize = items.filter((item: any) => item.type === 'file').reduce((sum: number, item: any) => sum + (item.size || 0), 0);

    return NextResponse.json({ items: activeItems, totalCount, totalSize, allPaths });
  } catch (error: any) {
    console.error("Error fetching files:", error);
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}
