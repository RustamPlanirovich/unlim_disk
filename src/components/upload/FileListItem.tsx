'use client';

import { X, Loader2, CheckCircle2, XCircle, Clock, Pause, WifiOff } from 'lucide-react';
import type { FileItem } from '@/hooks/useBulkUpload';

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
  if (bytes < 1024 * 1024 * 1024) return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
  return (bytes / (1024 * 1024 * 1024)).toFixed(1) + ' GB';
}

function StatusIcon({ status }: { status: FileItem['status'] }) {
  switch (status) {
    case 'pending':   return <Clock className="w-4 h-4 text-gray-400" />;
    case 'uploading': return <Loader2 className="w-4 h-4 text-blue-500 animate-spin" />;
    case 'completed': return <CheckCircle2 className="w-4 h-4 text-green-500" />;
    case 'failed':    return <XCircle className="w-4 h-4 text-red-500" />;
    case 'paused':    return <Pause className="w-4 h-4 text-yellow-500" />;
    case 'deferred':  return <WifiOff className="w-4 h-4 text-orange-500" />;
  }
}

interface FileListItemProps {
  fileItem: FileItem;
  isUploading: boolean;
  onRemove: (id: string) => void;
}

export default function FileListItem({ fileItem, isUploading, onRemove }: FileListItemProps) {
  return (
    <div className="flex items-center gap-3 p-3 bg-gray-50 rounded-lg">
      <StatusIcon status={fileItem.status} />
      <div className="flex-1 min-w-0">
        <div className="font-medium truncate">{fileItem.file.name}</div>
        <div className="text-sm text-gray-500">
          {formatFileSize(fileItem.file.size)}
          {fileItem.error && <span className="text-red-500 ml-2">• {fileItem.error}</span>}
        </div>
      </div>
      {!isUploading && fileItem.status === 'pending' && (
        <button onClick={() => onRemove(fileItem.id)} className="p-1 hover:bg-gray-200 rounded">
          <X className="w-4 h-4" />
        </button>
      )}
    </div>
  );
}
