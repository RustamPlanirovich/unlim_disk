'use client';

import { Upload } from 'lucide-react';

interface DropZoneProps {
  isDragging: boolean;
  onDragOver: (e: React.DragEvent) => void;
  onDragLeave: () => void;
  onDrop: (e: React.DragEvent) => void;
  onClick: () => void;
  fileInputRef: React.RefObject<HTMLInputElement | null>;
  onFileSelect: (e: React.ChangeEvent<HTMLInputElement>) => void;
}

export default function DropZone({ isDragging, onDragOver, onDragLeave, onDrop, onClick, fileInputRef, onFileSelect }: DropZoneProps) {
  return (
    <div
      className={`m-4 p-12 border-2 border-dashed rounded-lg text-center cursor-pointer transition-colors ${
        isDragging ? 'border-blue-500 bg-blue-50' : 'border-gray-300 hover:border-gray-400'
      }`}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
      onClick={onClick}
    >
      <Upload className="w-12 h-12 mx-auto mb-4 text-gray-400" />
      <p className="text-lg font-medium mb-2">Перетащите файлы сюда</p>
      <p className="text-sm text-gray-500">или нажмите для выбора</p>
      <input ref={fileInputRef} type="file" multiple className="hidden" onChange={onFileSelect} />
    </div>
  );
}
