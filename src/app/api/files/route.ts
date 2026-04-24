import { NextResponse } from "next/server";
import { getTelegramClient } from "@/lib/telegram/client";
import { Api } from "telegram";
import { getCachedMessages, setCachedMessages } from "@/lib/telegram/messageCache";
import { validatePath, validateSearchQuery, ValidationError } from "@/lib/core/validation";

export async function GET(req: Request) {
  try {
    const { searchParams } = new URL(req.url);
    const targetPath = validatePath(searchParams.get('path') || '/');
    const searchQuery = validateSearchQuery(searchParams.get('search') || '').toLowerCase();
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
               category: metadata.category,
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
            category: metadata.category,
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
      // Direct children files/folders whose stored path === targetPath
      const directItems = items.filter((item: any) => item.path === targetPath);

      // Also synthesize virtual folder entries for any item whose path is a descendant
      // of targetPath but whose immediate parent segment isn't covered by an explicit folder.
      // This makes browsing work even when folders were never explicitly created as messages.
      const normalizedTarget = targetPath === '/' ? '' : targetPath;
      const virtualFolderNames = new Set<string>();

      // Collect names of folders already present in directItems
      directItems.forEach((item: any) => {
        if (item.type === 'folder') virtualFolderNames.add(item.name);
      });

      items.forEach((item: any) => {
        const itemPath: string = item.path || '/';
        // Check that this item lives somewhere inside targetPath
        if (itemPath === targetPath) return; // already a direct item
        const prefix = normalizedTarget + '/';
        if (normalizedTarget === '' ? !itemPath.startsWith('/') : !itemPath.startsWith(prefix)) return;

        // The remainder after the target prefix
        const remainder = normalizedTarget === ''
          ? itemPath.slice(1)            // strip leading /
          : itemPath.slice(prefix.length);
        
        if (!remainder) return;
        // First segment is the immediate child folder name
        const childName = remainder.split('/')[0];
        if (!childName || virtualFolderNames.has(childName)) return;

        virtualFolderNames.add(childName);
        // Synthesize a virtual folder entry
        directItems.push({
          id: `virtual:${targetPath}:${childName}`,
          type: 'folder',
          name: childName,
          path: targetPath,
          date: 0,
        });
      });

      activeItems = directItems;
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
  } catch (error) {
    if (error instanceof ValidationError) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    console.error("Error fetching files:", error);
    const message = error instanceof Error ? error.message : 'Unknown error';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
