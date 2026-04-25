'use client';

import { useState, useEffect, useRef } from 'react';
import { X, Upload, Loader2, CheckCircle2, XCircle, Clock, AlertCircle, Pause, Play, WifiOff } from 'lucide-react';

interface FileItem {
  id: string;
  file: File;
  status: 'pending' | 'uploading' | 'completed' | 'failed' | 'paused' | 'deferred';
  progress?: number;
  error?: string;
}

interface UploadStats {
  pending: number;
  processing: number;
  completed: number;
  failed: number;
  total: number;
}

interface BulkUploadModalProps {
  isOpen: boolean;
  onClose: () => void;
  currentPath: string;
  onUploadComplete: () => void;
}

export default function BulkUploadModal({ isOpen, onClose, currentPath, onUploadComplete }: BulkUploadModalProps) {
  const [files, setFiles] = useState<FileItem[]>([]);
  const [isDragging, setIsDragging] = useState(false);
  const [isUploading, setIsUploading] = useState(false);
  const [isPaused, setIsPaused] = useState(false);
  const [isOffline, setIsOffline] = useState(false);
  const [batchId, setBatchId] = useState<string | null>(null);
  const [stats, setStats] = useState<UploadStats | null>(null);
  const [skippedFiles, setSkippedFiles] = useState<string[]>([]);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const pollIntervalRef = useRef<NodeJS.Timeout | null>(null);

  useEffect(() => {
    if (isUploading && batchId) {
      pollIntervalRef.current = setInterval(async () => {
        try {
          const res = await fetch(`/api/upload-status?batchId=${batchId}`);
          const data = await res.json();

          setStats(data.stats);
          setIsPaused(data.worker?.isPaused ?? false);
          setIsOffline(data.worker?.isOffline ?? false);

          if (data.batchItems) {
            setFiles(prev => prev.map(f => {
              const item = data.batchItems.find((bi: any) => bi.filename === f.file.name);
              if (item) {
                let status: FileItem['status'] = f.status;
                if (item.status === 'processing') status = 'uploading';
                else if (item.status === 'paused') status = 'paused';
                else if (item.status === 'deferred') status = 'deferred';
                else status = item.status;
                return { ...f, status, error: item.errorMessage };
              }
              return f;
            }));
          }

          if (data.stats.pending === 0 && data.stats.processing === 0 && !data.worker?.isPaused) {
            setIsUploading(false);
            if (pollIntervalRef.current) clearInterval(pollIntervalRef.current);
            onUploadComplete();
          }
        } catch (err) {
          console.error('Failed to poll status:', err);
        }
      }, 2000);
    }

    return () => {
      if (pollIntervalRef.current) clearInterval(pollIntervalRef.current);
    };
  }, [isUploading, batchId, onUploadComplete]);

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(true);
  };

  const handleDragLeave = () => {
    setIsDragging(false);
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);

    const droppedFiles = Array.from(e.dataTransfer.files);
    addFiles(droppedFiles);
  };

  const handleFileSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files) {
      const selectedFiles = Array.from(e.target.files);
      addFiles(selectedFiles);
    }
  };

  const addFiles = async (newFiles: File[]) => {
    try {
      const res = await fetch(`/api/files?path=${encodeURIComponent(currentPath)}`);
      const data = await res.json();
      const existingNames = new Set<string>(
        (data.items || [])
          .filter((item: any) => item.type === 'file')
          .map((item: any) => item.filename as string)
      );

      const skipped: string[] = [];
      const toAdd: File[] = [];

      for (const file of newFiles) {
        if (existingNames.has(file.name)) {
          skipped.push(file.name);
        } else {
          toAdd.push(file);
        }
      }

      if (skipped.length > 0) {
        setSkippedFiles(prev => [...prev, ...skipped]);
      }

      if (toAdd.length === 0) return;

      const fileItems: FileItem[] = toAdd.map(file => ({
        id: crypto.randomUUID(),
        file,
        status: 'pending',
      }));

      setFiles(prev => [...prev, ...fileItems]);
    } catch {
      // If check fails, add all files anyway
      const fileItems: FileItem[] = newFiles.map(file => ({
        id: crypto.randomUUID(),
        file,
        status: 'pending',
      }));
      setFiles(prev => [...prev, ...fileItems]);
    }
  };

  const removeFile = (id: string) => {
    setFiles(prev => prev.filter(f => f.id !== id));
  };

  const startUpload = async () => {
    if (files.length === 0) return;

    setIsUploading(true);

    try {
      const formData = new FormData();
      formData.append('path', currentPath);

      files.forEach((fileItem, index) => {
        formData.append(`file${index}`, fileItem.file);
      });

      const res = await fetch('/api/bulk-upload', {
        method: 'POST',
        body: formData,
      });

      if (!res.ok) {
        throw new Error('Upload failed');
      }

      const data = await res.json();
      setBatchId(data.batchId);

      // Start polling for status
    } catch (err: any) {
      console.error('Upload error:', err);
      alert('Failed to start upload: ' + err.message);
      setIsUploading(false);
    }
  };

  const retryFailed = async () => {
    try {
      await fetch('/api/upload-status', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'retry-failed' }),
      });
    } catch (err) {
      console.error('Retry failed:', err);
    }
  };

  const pauseUpload = async () => {
    try {
      await fetch('/api/upload-status', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'pause', batchId }),
      });
      setIsPaused(true);
    } catch (err) {
      console.error('Pause failed:', err);
    }
  };

  const resumeUpload = async () => {
    try {
      await fetch('/api/upload-status', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'resume', batchId }),
      });
      setIsPaused(false);
      setIsOffline(false);
    } catch (err) {
      console.error('Resume failed:', err);
    }
  };

  const formatFileSize = (bytes: number): string => {
    if (bytes < 1024) return bytes + ' B';
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
    if (bytes < 1024 * 1024 * 1024) return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
    return (bytes / (1024 * 1024 * 1024)).toFixed(1) + ' GB';
  };

  const getStatusIcon = (status: FileItem['status']) => {
    switch (status) {
      case 'pending':
        return <Clock className="w-4 h-4 text-gray-400" />;
      case 'uploading':
        return <Loader2 className="w-4 h-4 text-blue-500 animate-spin" />;
      case 'completed':
        return <CheckCircle2 className="w-4 h-4 text-green-500" />;
      case 'failed':
        return <XCircle className="w-4 h-4 text-red-500" />;
      case 'paused':
        return <Pause className="w-4 h-4 text-yellow-500" />;
      case 'deferred':
        return <WifiOff className="w-4 h-4 text-orange-500" />;
    }
  };

  useEffect(() => {
    if (!isOpen) {
      setFiles([]);
      setSkippedFiles([]);
      setBatchId(null);
      setStats(null);
      setIsUploading(false);
      setIsPaused(false);
      setIsOffline(false);
    }
  }, [isOpen]);

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
      <div className="bg-white rounded-lg shadow-xl max-w-3xl w-full max-h-[80vh] flex flex-col">
        {/* Header */}
        <div className="flex items-center justify-between p-4 border-b">
          <h2 className="text-xl font-semibold">Массовая загрузка файлов</h2>
          <button
            onClick={onClose}
            className="p-1 hover:bg-gray-100 rounded"
            disabled={isUploading}
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Stats */}
        {stats && (
          <div className="p-4 bg-gray-50 border-b grid grid-cols-4 gap-4 text-sm">
            <div>
              <div className="text-gray-500">Ожидание</div>
              <div className="font-semibold">{stats.pending}</div>
            </div>
            <div>
              <div className="text-gray-500">Загрузка</div>
              <div className="font-semibold text-blue-600">{stats.processing}</div>
            </div>
            <div>
              <div className="text-gray-500">Завершено</div>
              <div className="font-semibold text-green-600">{stats.completed}</div>
            </div>
            <div>
              <div className="text-gray-500">Ошибки</div>
              <div className="font-semibold text-red-600">{stats.failed}</div>
            </div>
          </div>
        )}

        {/* Skipped duplicates notice */}
        {skippedFiles.length > 0 && (
          <div className="mx-4 mt-3 p-3 bg-yellow-50 border border-yellow-200 rounded-lg text-sm text-yellow-800">
            Пропущено {skippedFiles.length} файл(ов) — уже существуют в папке:{' '}
            <span className="font-medium">{skippedFiles.join(', ')}</span>
          </div>
        )}

        {/* Drop zone */}
        {files.length === 0 && !isUploading && (
          <div
            className={`m-4 p-12 border-2 border-dashed rounded-lg text-center cursor-pointer transition-colors ${
              isDragging ? 'border-blue-500 bg-blue-50' : 'border-gray-300 hover:border-gray-400'
            }`}
            onDragOver={handleDragOver}
            onDragLeave={handleDragLeave}
            onDrop={handleDrop}
            onClick={() => fileInputRef.current?.click()}
          >
            <Upload className="w-12 h-12 mx-auto mb-4 text-gray-400" />
            <p className="text-lg font-medium mb-2">Перетащите файлы сюда</p>
            <p className="text-sm text-gray-500">или нажмите для выбора</p>
            <input
              ref={fileInputRef}
              type="file"
              multiple
              className="hidden"
              onChange={handleFileSelect}
            />
          </div>
        )}

        {/* File list */}
        {files.length > 0 && (
          <div className="flex-1 overflow-y-auto p-4 space-y-2">
            {files.map(fileItem => (
              <div
                key={fileItem.id}
                className="flex items-center gap-3 p-3 bg-gray-50 rounded-lg"
              >
                {getStatusIcon(fileItem.status)}
                <div className="flex-1 min-w-0">
                  <div className="font-medium truncate">{fileItem.file.name}</div>
                  <div className="text-sm text-gray-500">
                    {formatFileSize(fileItem.file.size)}
                    {fileItem.error && (
                      <span className="text-red-500 ml-2">• {fileItem.error}</span>
                    )}
                  </div>
                </div>
                {!isUploading && fileItem.status === 'pending' && (
                  <button
                    onClick={() => removeFile(fileItem.id)}
                    className="p-1 hover:bg-gray-200 rounded"
                  >
                    <X className="w-4 h-4" />
                  </button>
                )}
              </div>
            ))}
          </div>
        )}

        {/* Footer */}
        <div className="p-4 border-t flex items-center justify-between">
          <div className="text-sm text-gray-500">
            {files.length > 0 && `${files.length} файлов выбрано`}
          </div>
          <div className="flex gap-2 items-center">
            {isOffline && (
              <div className="flex items-center gap-1 text-sm text-orange-600 mr-2">
                <WifiOff className="w-4 h-4" />
                Нет сети — загрузка отложена
              </div>
            )}
            {stats && stats.failed > 0 && (
              <button
                onClick={retryFailed}
                className="px-4 py-2 text-sm font-medium text-blue-600 hover:bg-blue-50 rounded"
              >
                Повторить ошибки
              </button>
            )}
            {isUploading && !isPaused && (
              <button
                onClick={pauseUpload}
                className="flex items-center gap-1 px-4 py-2 text-sm font-medium text-yellow-700 hover:bg-yellow-50 rounded"
              >
                <Pause className="w-4 h-4" />
                Пауза
              </button>
            )}
            {isUploading && (isPaused || isOffline) && (
              <button
                onClick={resumeUpload}
                className="flex items-center gap-1 px-4 py-2 text-sm font-medium text-green-700 hover:bg-green-50 rounded"
              >
                <Play className="w-4 h-4" />
                Продолжить
              </button>
            )}
            {!isUploading && files.length > 0 && (
              <>
                <button
                  onClick={() => fileInputRef.current?.click()}
                  className="px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-100 rounded"
                >
                  Добавить еще
                </button>
                <input
                  ref={fileInputRef}
                  type="file"
                  multiple
                  className="hidden"
                  onChange={handleFileSelect}
                />
                <button
                  onClick={startUpload}
                  className="px-4 py-2 text-sm font-medium text-white bg-blue-600 hover:bg-blue-700 rounded"
                >
                  Начать загрузку
                </button>
              </>
            )}
            {isUploading && !isPaused && !isOffline && (
              <div className="flex items-center gap-2 text-sm text-gray-600">
                <Loader2 className="w-4 h-4 animate-spin" />
                Загрузка...
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
