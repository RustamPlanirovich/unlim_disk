'use client';

import { useEffect, useRef } from 'react';
import { X, Loader2, Pause, Play, WifiOff } from 'lucide-react';
import { useBulkUpload } from '@/hooks/useBulkUpload';
import DropZone from './DropZone';
import FileListItem from './FileListItem';

interface BulkUploadModalProps {
  isOpen: boolean;
  onClose: () => void;
  currentPath: string;
  onUploadComplete: () => void;
}

export default function BulkUploadModal({ isOpen, onClose, currentPath, onUploadComplete }: BulkUploadModalProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);

  const {
    files, isDragging, setIsDragging, isUploading, isPaused, isOffline,
    stats, skippedFiles,
    addFiles, removeFile, startUpload, retryFailed, pauseUpload, resumeUpload,
    reset,
  } = useBulkUpload({ currentPath, isOpen, onUploadComplete });

  useEffect(() => {
    if (!isOpen) reset();
  }, [isOpen, reset]);

  if (!isOpen) return null;

  const handleDragOver = (e: React.DragEvent) => { e.preventDefault(); setIsDragging(true); };
  const handleDragLeave = () => setIsDragging(false);
  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    addFiles(Array.from(e.dataTransfer.files));
  };
  const handleFileSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files) addFiles(Array.from(e.target.files));
  };

  return (
    <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
      <div className="bg-white rounded-lg shadow-xl max-w-3xl w-full max-h-[80vh] flex flex-col">
        {/* Header */}
        <div className="flex items-center justify-between p-4 border-b">
          <h2 className="text-xl font-semibold">Массовая загрузка файлов</h2>
          <button onClick={onClose} className="p-1 hover:bg-gray-100 rounded" disabled={isUploading}>
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Stats */}
        {stats && (
          <div className="p-4 bg-gray-50 border-b grid grid-cols-4 gap-4 text-sm">
            <div><div className="text-gray-500">Ожидание</div><div className="font-semibold">{stats.pending}</div></div>
            <div><div className="text-gray-500">Загрузка</div><div className="font-semibold text-blue-600">{stats.processing}</div></div>
            <div><div className="text-gray-500">Завершено</div><div className="font-semibold text-green-600">{stats.completed}</div></div>
            <div><div className="text-gray-500">Ошибки</div><div className="font-semibold text-red-600">{stats.failed}</div></div>
          </div>
        )}

        {/* Skipped duplicates */}
        {skippedFiles.length > 0 && (
          <div className="mx-4 mt-3 p-3 bg-yellow-50 border border-yellow-200 rounded-lg text-sm text-yellow-800">
            Пропущено {skippedFiles.length} файл(ов) — уже существуют в папке:{' '}
            <span className="font-medium">{skippedFiles.join(', ')}</span>
          </div>
        )}

        {/* Drop zone */}
        {files.length === 0 && !isUploading && (
          <DropZone
            isDragging={isDragging}
            onDragOver={handleDragOver}
            onDragLeave={handleDragLeave}
            onDrop={handleDrop}
            onClick={() => fileInputRef.current?.click()}
            fileInputRef={fileInputRef}
            onFileSelect={handleFileSelect}
          />
        )}

        {/* File list */}
        {files.length > 0 && (
          <div className="flex-1 overflow-y-auto p-4 space-y-2">
            {files.map(fi => (
              <FileListItem key={fi.id} fileItem={fi} isUploading={isUploading} onRemove={removeFile} />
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
                <WifiOff className="w-4 h-4" /> Нет сети — загрузка отложена
              </div>
            )}
            {stats && stats.failed > 0 && (
              <button onClick={retryFailed} className="px-4 py-2 text-sm font-medium text-blue-600 hover:bg-blue-50 rounded">
                Повторить ошибки
              </button>
            )}
            {isUploading && !isPaused && (
              <button onClick={pauseUpload} className="flex items-center gap-1 px-4 py-2 text-sm font-medium text-yellow-700 hover:bg-yellow-50 rounded">
                <Pause className="w-4 h-4" /> Пауза
              </button>
            )}
            {isUploading && (isPaused || isOffline) && (
              <button onClick={resumeUpload} className="flex items-center gap-1 px-4 py-2 text-sm font-medium text-green-700 hover:bg-green-50 rounded">
                <Play className="w-4 h-4" /> Продолжить
              </button>
            )}
            {!isUploading && files.length > 0 && (
              <>
                <button onClick={() => fileInputRef.current?.click()} className="px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-100 rounded">
                  Добавить еще
                </button>
                <input ref={fileInputRef} type="file" multiple className="hidden" onChange={handleFileSelect} />
                <button onClick={startUpload} className="px-4 py-2 text-sm font-medium text-white bg-blue-600 hover:bg-blue-700 rounded">
                  Начать загрузку
                </button>
              </>
            )}
            {isUploading && !isPaused && !isOffline && (
              <div className="flex items-center gap-2 text-sm text-gray-600">
                <Loader2 className="w-4 h-4 animate-spin" /> Загрузка...
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
