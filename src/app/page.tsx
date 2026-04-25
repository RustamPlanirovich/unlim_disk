"use client";

import { useEffect, useState, useRef, useCallback } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import dynamic from "next/dynamic";
import styles from "./page.module.css";
import {
  Upload,
  File as FileIcon,
  Folder,
  Trash2,
  FolderPlus,
  ChevronRight,
  CornerUpRight,
  Info,
  Image as ImageIcon,
  BookOpen,
  X,
  HardDrive,
  LayoutGrid,
  List,
  Download,
  FileText,
  FileAudio,
  FileVideo,
  FileArchive,
  FileCode,
  FileSpreadsheet,
  FileJson,
  FileIcon as LucideFileIcon,
  Play,
  Pause,
  Volume2,
  VolumeX,
  SkipBack,
  SkipForward,
  Music,
  ChevronLeft,
  ChevronRight as ChevronRightIcon,
  Menu,
  Share2,
  Plus,
  Copy,
  Save,
  Minimize2,
  CheckCircle2,
  XCircle,
  Clock,
  Loader2,
  Shield,
  ChevronDown,
} from "lucide-react";
import type { GroupConfig } from "@/lib/groups/types";
import Sidebar from "@/components/Sidebar";
import { useBackupStatus } from "@/hooks/useBackupStatus";
import EpubViewer from "@/components/viewers/EpubViewer";
import ThemeToggle from "@/components/theme/ThemeToggle";
import { uploadWithProgress } from "@/lib/http/uploadWithProgress";
import {
  DriveItem,
  BulkMoveContext,
  MoveContext,
  FileSystemEntry,
  FileSystemFileEntry,
  FileSystemDirectoryEntry,
  FileSystemEntryWithChildren,
  isFileSystemFileEntry,
  isBulkMoveContext,
  getItemIds,
  getItemStreamUrl,
} from "@/lib/drive/types";

// Dynamically import PdfViewer to avoid SSR issues
const PdfViewer = dynamic(() => import("@/components/viewers/PdfViewer"), {
  ssr: false,
  loading: () => <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '100%', color: 'var(--md-sys-color-on-surface)' }}>Loading PDF viewer...</div>
});

export default function Dashboard() {
  const router = useRouter();
  const [items, setItems] = useState<DriveItem[]>([]);
  const [currentPath, setCurrentPath] = useState('/');
  const [loading, setLoading] = useState(true);

  // New State variables
  const [searchQuery, setSearchQuery] = useState('');
  const [totalCount, setTotalCount] = useState(0);
  const [totalSize, setTotalSize] = useState(0);
  const [allPaths, setAllPaths] = useState<string[]>(['/']);
  const [viewMode, setViewMode] = useState<'grid' | 'list'>('grid');

  // Upload queue — persists across folders, processed sequentially to respect rate limits
  type UploadQueueItem = {
    id: string;
    file: File;
    targetPath: string;
    status: 'pending' | 'uploading' | 'completed' | 'failed';
    progressPercent: number;
    loadedBytes: number;
    totalBytes: number;
    speedBps: number;
    timeRemainingSec: number;
    error?: string;
  };
  const [uploadQueue, setUploadQueue] = useState<UploadQueueItem[]>([]);
  const [uploadPanelMinimized, setUploadPanelMinimized] = useState(false);
  const [uploadPanelHidden, setUploadPanelHidden] = useState(true); // hidden until first upload
  const uploadQueueRef = useRef<UploadQueueItem[]>([]);
  const uploadWorkerRunningRef = useRef(false);
  const foldersToRefreshRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    uploadQueueRef.current = uploadQueue;
  }, [uploadQueue]);
  
  // Modals
  const [moveContext, setMoveContext] = useState<MoveContext | null>(null);
  const [metadataContext, setMetadataContext] = useState<DriveItem | null>(null);
  const [viewerContext, setViewerContext] = useState<DriveItem | null>(null);
  const [textEditorOpen, setTextEditorOpen] = useState(false);
  const [textEditorSaving, setTextEditorSaving] = useState(false);
  const [textEditorError, setTextEditorError] = useState<string | null>(null);
  const [savedTextFileId, setSavedTextFileId] = useState<number | null>(null);
  const [editingTextFile, setEditingTextFile] = useState<DriveItem | null>(null);
  const [textEditorLoading, setTextEditorLoading] = useState(false);
  const [textForm, setTextForm] = useState({ filename: '', content: '' });

  // Audio Player State
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [audioPlaying, setAudioPlaying] = useState(false);
  const [audioDuration, setAudioDuration] = useState(0);
  const [audioCurrentTime, setAudioCurrentTime] = useState(0);
  const [audioVolume, setAudioVolume] = useState(1);
  const [audioMuted, setAudioMuted] = useState(false);
  const [audioLoading, setAudioLoading] = useState(false);

  // Drag and Drop State
  const [isDragging, setIsDragging] = useState(false);
  const dragCounterRef = useRef(0);

  // Sidebar State
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  // Groups state
  const [groups, setGroups] = useState<GroupConfig[]>([]);
  const [groupsOpen, setGroupsOpen] = useState(false);
  const [selectedGroupId, setSelectedGroupId] = useState<string>('');

  useEffect(() => {
    fetch('/api/groups').then(r => r.json()).then(d => {
      const g: GroupConfig[] = d.groups || [];
      setGroups(g);
      if (!selectedGroupId) {
        const active = g.find(x => x.role === 'active');
        if (active) setSelectedGroupId(active.id);
      }
    });
  }, []);

  const switchActiveGroup = (groupId: string) => {
    setSelectedGroupId(groupId);
    setGroupsOpen(false);
    setCurrentPath('/');
    fetchItems('/', '', true, groupId);
  };

  const activeGroup = groups.find(g => g.id === selectedGroupId) ?? groups.find(g => g.role === 'active');

  // Backup status for blocking uploads
  const backupStatus = useBackupStatus(5000);
  const backupRunning = backupStatus.status === 'running';

  // Selection State
  const [selectedIds, setSelectedIds] = useState<Set<number>>(new Set());
  const [selectionMode, setSelectionMode] = useState(false);
  const longPressTimerRef = useRef<NodeJS.Timeout | null>(null);

  // Share folder modal
  const [shareFolderContext, setShareFolderContext] = useState<DriveItem | null>(null);
  const [shareFolderTtl, setShareFolderTtl] = useState('1d');
  const [shareFolderUrl, setShareFolderUrl] = useState<string | null>(null);
  const [shareFolderLoading, setShareFolderLoading] = useState(false);
  const [shareFolderCopied, setShareFolderCopied] = useState(false);

  // FAB speed dial state
  const [fabOpen, setFabOpen] = useState(false);

  // Forms
  const [metaForm, setMetaForm] = useState({ description: '', author: '', year: '', coverUrl: '', filename: '' });

  const fileInputRef = useRef<HTMLInputElement>(null);

  const getNormalizedTextFilename = useCallback((filename: string) => {
    const trimmed = filename.trim();
    if (!trimmed) return '';
    return trimmed.toLowerCase().endsWith('.txt') ? trimmed : `${trimmed}.txt`;
  }, []);

  const resetTextEditor = useCallback(() => {
    setTextEditorOpen(false);
    setTextEditorSaving(false);
    setTextEditorLoading(false);
    setTextEditorError(null);
    setSavedTextFileId(null);
    setEditingTextFile(null);
    setTextForm({ filename: '', content: '' });
  }, []);

  const openTextEditor = useCallback(() => {
    setTextEditorError(null);
    setSavedTextFileId(null);
    setEditingTextFile(null);
    setTextForm({ filename: '', content: '' });
    setTextEditorOpen(true);
  }, []);

  const downloadTextDraft = useCallback(() => {
    const filename = getNormalizedTextFilename(textForm.filename) || 'untitled.txt';
    const blob = new Blob([textForm.content], { type: 'text/plain;charset=utf-8' });
    const objectUrl = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = objectUrl;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(objectUrl);
  }, [getNormalizedTextFilename, textForm.content, textForm.filename]);

  const getTextShareUrl = useCallback((id?: number | null) => {
    if (!id || typeof window === 'undefined') return null;
    return `${window.location.origin}/api/share/text/${id}`;
  }, []);

  const shareTextFile = useCallback(async () => {
    if (!savedTextFileId) {
      setTextEditorError('Сначала сохраните файл, чтобы поделиться ссылкой.');
      return;
    }

    const shareUrl = getTextShareUrl(savedTextFileId);
    if (!shareUrl) return;

    const title = getNormalizedTextFilename(textForm.filename) || 'untitled.txt';

    try {
      if (navigator.share) {
        await navigator.share({
          title,
          text: textForm.content.slice(0, 2000) || title,
          url: shareUrl,
        });
        return;
      }
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') {
        return;
      }
    }

    try {
      await navigator.clipboard.writeText(shareUrl);
      alert('Публичная ссылка скопирована в буфер обмена.');
    } catch {
      prompt('Скопируйте публичную ссылку:', shareUrl);
    }
  }, [getNormalizedTextFilename, getTextShareUrl, savedTextFileId, textForm.content, textForm.filename]);

  const copyShareLink = useCallback(async () => {
    const shareUrl = getTextShareUrl(savedTextFileId);
    if (!shareUrl) {
      setTextEditorError('Сначала сохраните файл, чтобы получить ссылку.');
      return;
    }

    try {
      await navigator.clipboard.writeText(shareUrl);
      alert('Ссылка скопирована.');
    } catch {
      prompt('Скопируйте ссылку:', shareUrl);
    }
  }, [getTextShareUrl, savedTextFileId]);

  const shareFolderLink = useCallback((item: DriveItem) => {
    setShareFolderContext(item);
    setShareFolderTtl('1d');
    setShareFolderUrl(null);
    setShareFolderCopied(false);
  }, []);

  const generateFolderShareLink = useCallback(async () => {
    if (!shareFolderContext) return;
    setShareFolderLoading(true);
    setShareFolderUrl(null);
    try {
      const folderPath = shareFolderContext.path === '/' ? `/${shareFolderContext.name}` : `${shareFolderContext.path}/${shareFolderContext.name}`;
      const res = await fetch('/api/share/folder', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ folderPath, groupId: selectedGroupId, ttl: shareFolderTtl }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Ошибка');
      const segments = folderPath.replace(/^\//, '');
      const url = `${window.location.origin}/api/share/folder/${segments}?token=${data.token}`;
      setShareFolderUrl(url);
    } catch (e) {
      alert(e instanceof Error ? e.message : 'Ошибка генерации ссылки');
    } finally {
      setShareFolderLoading(false);
    }
  }, [shareFolderContext, shareFolderTtl, selectedGroupId]);

  const copyFolderShareUrl = useCallback(async () => {
    if (!shareFolderUrl) return;
    try {
      await navigator.clipboard.writeText(shareFolderUrl);
      setShareFolderCopied(true);
      setTimeout(() => setShareFolderCopied(false), 2000);
    } catch {
      prompt('Скопируйте ссылку:', shareFolderUrl);
    }
  }, [shareFolderUrl]);

  // Returns true for any audio MIME type or audio file extension
  const isAudioFile = useCallback((item: DriveItem): boolean => {
    if (item.mimeType?.startsWith('audio/')) return true;
    const ext = (item.filename || '').split('.').pop()?.toLowerCase();
    return ['mp3','wav','ogg','flac','aac','m4a','opus','weba','wma','aiff','aif','au','ra','mid','midi'].includes(ext || '');
  }, []);

  // Audio player helpers
  const formatAudioTime = (secs: number) => {
    if (!isFinite(secs) || secs < 0) return '0:00';
    const m = Math.floor(secs / 60);
    const s = Math.floor(secs % 60);
    return `${m}:${s.toString().padStart(2, '0')}`;
  };

  const handleAudioTimeUpdate = () => {
    if (audioRef.current) setAudioCurrentTime(audioRef.current.currentTime);
  };
  const handleAudioLoadedMetadata = () => {
    if (audioRef.current) {
      setAudioDuration(audioRef.current.duration);
      setAudioLoading(false);
    }
  };
  const handleAudioEnded = () => setAudioPlaying(false);

  const togglePlayPause = () => {
    const audio = audioRef.current;
    if (!audio) return;
    if (audioPlaying) { audio.pause(); setAudioPlaying(false); }
    else { audio.play(); setAudioPlaying(true); }
  };

  const handleAudioSeek = (e: React.ChangeEvent<HTMLInputElement>) => {
    const t = parseFloat(e.target.value);
    setAudioCurrentTime(t);
    if (audioRef.current) audioRef.current.currentTime = t;
  };

  const handleVolumeChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const v = parseFloat(e.target.value);
    setAudioVolume(v);
    if (audioRef.current) { audioRef.current.volume = v; audioRef.current.muted = v === 0; }
    setAudioMuted(v === 0);
  };

  const toggleMute = () => {
    const audio = audioRef.current;
    if (!audio) return;
    const next = !audioMuted;
    audio.muted = next;
    setAudioMuted(next);
  };

  const skipBy = (seconds: number) => {
    const audio = audioRef.current;
    if (!audio) return;
    audio.currentTime = Math.max(0, Math.min(audio.duration || 0, audio.currentTime + seconds));
  };


  const openTextFileEditor = useCallback(async (item: DriveItem) => {
    setTextEditorOpen(true);
    setTextEditorLoading(true);
    setTextEditorSaving(false);
    setTextEditorError(null);
    setSavedTextFileId(item.id);
    setEditingTextFile(item);

    try {
      const response = await fetch(getItemStreamUrl(item));
      if (!response.ok) {
        throw new Error('Не удалось загрузить текстовый файл.');
      }

      const text = await response.text();
      setTextForm({
        filename: item.filename || 'untitled.txt',
        content: text,
      });
    } catch (error) {
      setTextEditorError(error instanceof Error ? error.message : 'Не удалось загрузить текстовый файл.');
    } finally {
      setTextEditorLoading(false);
    }
  }, []);

  // Reset audio state when viewer closes
  const closeViewer = () => {
    if (audioRef.current) { audioRef.current.pause(); audioRef.current.src = ''; }
    setAudioPlaying(false);
    setAudioCurrentTime(0);
    setAudioDuration(0);
    setViewerContext(null);
  };

  // Keyboard shortcuts
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (viewerContext) {
          closeViewer();
        } else if (selectionMode) {
          clearSelection();
        } else if (mobileMenuOpen) {
          setMobileMenuOpen(false);
        }
      }

      if ((e.ctrlKey || e.metaKey) && e.key === 'a' && !searchQuery) {
        e.preventDefault();
        selectAll();
      }

      if (e.key === 'Delete' && selectedIds.size > 0) {
        e.preventDefault();
        handleBulkDelete();
      }
    };

    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [viewerContext, closeViewer, mobileMenuOpen, selectionMode, selectedIds, searchQuery]);

  const selectedGroupIdRef = useRef(selectedGroupId);
  useEffect(() => { selectedGroupIdRef.current = selectedGroupId; }, [selectedGroupId]);

  const fetchItems = useCallback(async (targetPath: string, search: string = '', bustCache: boolean = false, groupId?: string) => {
    setLoading(true);
    try {
      const bustParam = bustCache ? '&bust=true' : '';
      const gid = groupId ?? selectedGroupIdRef.current;
      const groupParam = gid ? `&groupId=${encodeURIComponent(gid)}` : '';
      const res = await fetch(`/api/files?path=${encodeURIComponent(targetPath)}&search=${encodeURIComponent(search)}${bustParam}${groupParam}`);
      if (res.status === 401) {
        router.push('/setup');
        return;
      }
      const data = await res.json();
      if (data.items) {
        setItems(data.items);
        if (data.totalCount !== undefined) setTotalCount(data.totalCount);
        if (data.totalSize !== undefined) setTotalSize(data.totalSize);
        if (data.allPaths) setAllPaths(data.allPaths);
      }
    } catch (e) {
      console.error("Failed to load files", e);
    }
    setLoading(false);
    clearSelection();
  }, [router]);

  const saveTextFile = useCallback(async () => {
    const normalizedFilename = getNormalizedTextFilename(textForm.filename);
    if (!normalizedFilename) {
      setTextEditorError('Введите имя файла.');
      return;
    }

    setTextEditorSaving(true);
    setTextEditorError(null);

    try {
      const response = await fetch(editingTextFile ? '/api/update-text' : '/api/create-text', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: editingTextFile?.id,
          filename: normalizedFilename,
          path: editingTextFile?.path || currentPath,
          content: textForm.content,
        }),
      });

      const data = await response.json();
      if (!response.ok) {
        throw new Error(data.error || 'Не удалось сохранить текстовый файл.');
      }

      setSavedTextFileId(data.file?.id ?? null);
      setEditingTextFile(data.file ?? editingTextFile);
      await fetchItems(currentPath, '', true);
    } catch (error) {
      setTextEditorError(error instanceof Error ? error.message : 'Не удалось сохранить текстовый файл.');
    } finally {
      setTextEditorSaving(false);
    }
  }, [currentPath, editingTextFile, fetchItems, getNormalizedTextFilename, textForm]);

  useEffect(() => {
    const delayDebounceFn = setTimeout(() => {
      fetchItems(currentPath, searchQuery);
    }, 300);

    return () => clearTimeout(delayDebounceFn);
  }, [currentPath, searchQuery, fetchItems]);

  // Ref to current path so the upload worker can detect folder changes without stale closures
  const currentPathRef = useRef(currentPath);
  useEffect(() => { currentPathRef.current = currentPath; }, [currentPath]);

  // Ref to items so drag handlers don't need items in their dependency arrays
  const itemsRef = useRef(items);
  useEffect(() => { itemsRef.current = items; }, [items]);

  const getDynamicDelay = useCallback((size: number) => {
    const baseDelay = 1500;
    const sizeDelay = Math.floor((size / (1024 * 1024)) * 300); // 300ms per MB
    return Math.min(baseDelay + sizeDelay, 5000);
  }, []);

  const updateQueueItem = useCallback((id: string, patch: Partial<UploadQueueItem>) => {
    setUploadQueue(prev => prev.map(it => it.id === id ? { ...it, ...patch } : it));
  }, []);

  const runUploadWorker = useCallback(async () => {
    if (uploadWorkerRunningRef.current) return;
    uploadWorkerRunningRef.current = true;

    const CHUNK_SIZE = 400 * 1024 * 1024;

    try {
      while (true) {
        const next = uploadQueueRef.current.find(it => it.status === 'pending');
        if (!next) break;

        updateQueueItem(next.id, { status: 'uploading', progressPercent: 0 });

        const { file, targetPath, id } = next;

        try {
          if (file.size > CHUNK_SIZE) {
            const uploadId = crypto.randomUUID();
            const totalChunks = Math.ceil(file.size / CHUNK_SIZE);
            const fileStartTime = Date.now();
            let previousChunksLoaded = 0;

            for (let chunkIndex = 0; chunkIndex < totalChunks; chunkIndex++) {
              const start = chunkIndex * CHUNK_SIZE;
              const end = Math.min(start + CHUNK_SIZE, file.size);
              const chunkBlob = file.slice(start, end);

              const formData = new FormData();
              const chunkFile = new File([chunkBlob], `${file.name}.part${chunkIndex}`);
              formData.append("file", chunkFile);
              formData.append("path", targetPath);
              if (selectedGroupIdRef.current) formData.append("groupId", selectedGroupIdRef.current);

              const chunkMetadata = {
                filename: file.name,
                path: targetPath,
                uploadId,
                chunkIndex,
                totalChunks,
                originalSize: file.size,
                mimeType: file.type || 'application/octet-stream'
              };
              formData.append("chunkMetadata", JSON.stringify(chunkMetadata));

              await uploadWithProgress("/api/upload", formData, (loaded) => {
                const overallLoaded = previousChunksLoaded + loaded;
                const elapsedSec = (Date.now() - fileStartTime) / 1000;
                const speedBps = elapsedSec > 0 ? overallLoaded / elapsedSec : 0;
                const timeRemainingSec = speedBps > 0 ? (file.size - overallLoaded) / speedBps : 0;
                updateQueueItem(id, {
                  progressPercent: Math.min(100, Math.max(0, (overallLoaded / file.size) * 100)),
                  loadedBytes: overallLoaded,
                  totalBytes: file.size,
                  speedBps,
                  timeRemainingSec,
                });
              });

              previousChunksLoaded += chunkBlob.size;

              if (chunkIndex < totalChunks - 1) {
                await new Promise(res => setTimeout(res, getDynamicDelay(chunkBlob.size)));
              }
            }
          } else {
            const fileStartTime = Date.now();
            const formData = new FormData();
            formData.append("file", file);
            formData.append("path", targetPath);
            if (selectedGroupIdRef.current) formData.append("groupId", selectedGroupIdRef.current);

            await uploadWithProgress("/api/upload", formData, (loaded, total) => {
              const elapsedSec = (Date.now() - fileStartTime) / 1000;
              const speedBps = elapsedSec > 0 ? loaded / elapsedSec : 0;
              const timeRemainingSec = speedBps > 0 ? (total - loaded) / speedBps : 0;
              updateQueueItem(id, {
                progressPercent: Math.min(100, Math.max(0, (loaded / total) * 100)),
                loadedBytes: loaded,
                totalBytes: total,
                speedBps,
                timeRemainingSec,
              });
            });
          }

          updateQueueItem(id, { status: 'completed', progressPercent: 100 });
          foldersToRefreshRef.current.add(targetPath);

          // Refresh the current view if the file landed in the folder user is looking at
          if (targetPath === currentPathRef.current) {
            fetchItems(currentPathRef.current, '', true);
            foldersToRefreshRef.current.delete(targetPath);
          }

          // Rate-limit delay before the next file in the queue
          const stillPending = uploadQueueRef.current.some(it => it.status === 'pending');
          if (stillPending) {
            await new Promise(res => setTimeout(res, getDynamicDelay(file.size)));
          }
        } catch (err) {
          console.error(`Upload failed for ${file.name}`, err);
          updateQueueItem(id, { status: 'failed', error: err instanceof Error ? err.message : 'Upload failed' });
        }
      }
    } finally {
      uploadWorkerRunningRef.current = false;

      // Final refresh for the current folder in case something finished in it
      if (foldersToRefreshRef.current.has(currentPathRef.current)) {
        foldersToRefreshRef.current.delete(currentPathRef.current);
        fetchItems(currentPathRef.current, '', true);
      }
    }
  }, [fetchItems, getDynamicDelay, updateQueueItem]);

  // When user navigates to a folder that has pending refreshes, fetch fresh data
  useEffect(() => {
    if (foldersToRefreshRef.current.has(currentPath)) {
      foldersToRefreshRef.current.delete(currentPath);
      fetchItems(currentPath, '', true);
    }
  }, [currentPath, fetchItems]);

  const enqueueFiles = useCallback((files: File[], targetPath: string) => {
    if (files.length === 0) return;
    if (backupRunning) return; // block uploads during backup
    const newItems: UploadQueueItem[] = files.map(file => ({
      id: crypto.randomUUID(),
      file,
      targetPath,
      status: 'pending',
      progressPercent: 0,
      loadedBytes: 0,
      totalBytes: file.size,
      speedBps: 0,
      timeRemainingSec: 0,
    }));
    // Update ref synchronously so worker sees the new items immediately
    uploadQueueRef.current = [...uploadQueueRef.current, ...newItems];
    setUploadQueue(uploadQueueRef.current);
    setUploadPanelHidden(false);
    // Only auto-expand the panel if the user wasn't already in a minimized session
    setUploadPanelMinimized(prev => (uploadWorkerRunningRef.current ? prev : false));
    runUploadWorker();
  }, [runUploadWorker]);

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;
    enqueueFiles(Array.from(files), currentPath);
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
  };

  const hasActiveUploads = uploadQueue.some(it => it.status === 'pending' || it.status === 'uploading');

  const uploadStats = {
    total: uploadQueue.length,
    pending: uploadQueue.filter(it => it.status === 'pending').length,
    uploading: uploadQueue.filter(it => it.status === 'uploading').length,
    completed: uploadQueue.filter(it => it.status === 'completed').length,
    failed: uploadQueue.filter(it => it.status === 'failed').length,
  };

  const currentUploadingItem = uploadQueue.find(it => it.status === 'uploading');

  const overallProgressPercent = uploadQueue.length === 0
    ? 0
    : Math.round(
        uploadQueue.reduce((sum, it) => {
          if (it.status === 'completed') return sum + 100;
          if (it.status === 'failed') return sum + 100;
          return sum + (it.progressPercent || 0);
        }, 0) / uploadQueue.length
      );

  const closeUploadPanel = () => {
    // Can only close when nothing active
    if (hasActiveUploads) return;
    setUploadQueue([]);
    setUploadPanelHidden(true);
    setUploadPanelMinimized(false);
  };

  const clearCompletedUploads = () => {
    setUploadQueue(prev => prev.filter(it => it.status === 'pending' || it.status === 'uploading'));
  };

  // Drag and Drop handlers
  const handleDragEnter = useCallback((e: DragEvent) => {
    e.preventDefault();
    dragCounterRef.current++;
    if (dragCounterRef.current === 1 && e.dataTransfer?.items && e.dataTransfer.items.length > 0) {
      setIsDragging(true);
    }
  }, []);

  const handleDragOver = useCallback((e: DragEvent) => {
    e.preventDefault();
  }, []);

  const handleDragLeave = useCallback((e: DragEvent) => {
    e.preventDefault();
    dragCounterRef.current--;
    if (dragCounterRef.current <= 0) {
      dragCounterRef.current = 0;
      setIsDragging(false);
    }
  }, []);

  const handleDrop = useCallback(async (e: DragEvent) => {
    e.preventDefault();
    e.stopPropagation();

    setIsDragging(false);
    dragCounterRef.current = 0;

    const dataTransferItems = e.dataTransfer?.items;
    if (!dataTransferItems || dataTransferItems.length === 0) return;

    // Extract all entries synchronously — dataTransfer.items is cleared after the event
    const entries: FileSystemEntryWithChildren[] = [];
    for (let i = 0; i < dataTransferItems.length; i++) {
      const entry = dataTransferItems[i].webkitGetAsEntry?.() as FileSystemEntryWithChildren | null;
      if (entry) entries.push(entry);
    }
    if (entries.length === 0) return;

    // readEntries only returns up to 100 items per call; must loop until empty
    type DirReader = ReturnType<FileSystemDirectoryEntry['createReader']>;
    const readAllEntries = (reader: DirReader): Promise<FileSystemEntryWithChildren[]> =>
      new Promise((resolve) => {
        const all: FileSystemEntryWithChildren[] = [];
        const readBatch = () => {
          reader.readEntries((batch) => {
            if (batch.length === 0) {
              resolve(all);
            } else {
              all.push(...batch);
              readBatch();
            }
          });
        };
        readBatch();
      });

    const traverseFileTree = async (item: FileSystemEntryWithChildren, path = ''): Promise<File[]> => {
      if (isFileSystemFileEntry(item)) {
        return new Promise((resolve, reject) => {
          item.file((file: File) => {
            resolve([new File([file], path + file.name, { type: file.type })]);
          }, reject);
        });
      } else {
        const dirReader = (item as FileSystemDirectoryEntry).createReader();
        const childEntries = await readAllEntries(dirReader);
        const childPath = path + item.name + '/';
        const nested = await Promise.all(childEntries.map(child => traverseFileTree(child, childPath)));
        return nested.flat();
      }
    };

    const firstEntry = entries[0];

    if (firstEntry.isDirectory && entries.length === 1) {
      let folderName = firstEntry.name;

      const existingFolder = itemsRef.current.find(item =>
        item.type === 'folder' && item.name === folderName
      );

      if (existingFolder) {
        const newName = prompt(
          `Папка "${folderName}" уже существует. Введите новое имя:`,
          folderName
        );
        if (!newName) return;
        folderName = newName;
      }

      // Traverse with the (possibly renamed) folder name as root
      const traverseWithRename = async (item: FileSystemEntryWithChildren, path = ''): Promise<File[]> => {
        if (isFileSystemFileEntry(item)) {
          return new Promise((resolve, reject) => {
            item.file((file: File) => {
              resolve([new File([file], path + file.name, { type: file.type })]);
            }, reject);
          });
        } else {
          const dirReader = (item as FileSystemDirectoryEntry).createReader();
          const childEntries = await readAllEntries(dirReader);
          const isRoot = item === firstEntry;
          const childPath = isRoot ? folderName + '/' : path + item.name + '/';
          const nested = await Promise.all(childEntries.map(child => traverseWithRename(child, childPath)));
          return nested.flat();
        }
      };

      const allFiles = await traverseWithRename(firstEntry);
      if (allFiles.length === 0) return;
      enqueueFiles(allFiles, currentPathRef.current);
      return;
    }

    const nested = await Promise.all(entries.map(entry => traverseFileTree(entry, '')));
    const allFiles = nested.flat();

    if (allFiles.length === 0) return;
    enqueueFiles(allFiles, currentPathRef.current);
  }, [enqueueFiles]);

  // Register global drag-and-drop event listeners
  useEffect(() => {
    document.addEventListener('dragenter', handleDragEnter);
    document.addEventListener('dragover', handleDragOver);
    document.addEventListener('dragleave', handleDragLeave);
    document.addEventListener('drop', handleDrop);

    return () => {
      document.removeEventListener('dragenter', handleDragEnter);
      document.removeEventListener('dragover', handleDragOver);
      document.removeEventListener('dragleave', handleDragLeave);
      document.removeEventListener('drop', handleDrop);
    };
  }, [handleDragEnter, handleDragOver, handleDragLeave, handleDrop]);

  const handleCreateFolder = async () => {
    const folderName = prompt("Enter new folder name:");
    if (!folderName) return;

    try {
      await fetch("/api/create-folder", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: folderName, path: currentPath }),
      });
      await fetchItems(currentPath, '', true);
    } catch (e) {
      console.error("Folder creation failed", e);
    }
  };

  const handleDelete = async (item: DriveItem) => {
    if (!confirm("Are you sure you want to delete this?")) return;
    try {
      const idsToDelete = getItemIds(item);
      await fetch("/api/delete", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ids: idsToDelete }),
      });
      setItems((prev) => prev.filter((i) => i.id !== item.id));
    } catch (e) {
      console.error("Delete failed", e);
    }
  };

  const openMoveModal = (item: DriveItem) => {
    setMoveContext(item);
  };

  const executeMove = async (newPath: string) => {
    if (!moveContext) return;

    if (isBulkMoveContext(moveContext)) {
      await executeBulkMove(moveContext.ids, newPath);
      setMoveContext(null);
      return;
    }

    const currentName = moveContext.type === 'folder' ? moveContext.name : moveContext.filename;

    try {
      const idsToMove = getItemIds(moveContext);
      await fetch("/api/move", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ids: idsToMove, filename: currentName, newPath }),
      });
      const movedItemId = moveContext.id;
      setMoveContext(null);
      setItems(prev => prev.filter(i => i.id !== movedItemId));
    } catch (e) {
      console.error("Move failed", e);
    }
  };

  const openMetadataModal = (item: DriveItem) => {
    setMetadataContext(item);
    setMetaForm({
      filename: item.filename || item.name || '',
      description: item.description || '',
      author: item.author || '',
      year: item.year || '',
      coverUrl: item.coverUrl || '',
    });
  };

  const saveMetadata = async () => {
    if (!metadataContext) return;
    try {
      const idsToUpdate = getItemIds(metadataContext);
      await fetch("/api/metadata", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ 
          ids: idsToUpdate, 
          path: metadataContext.path,
          ...metaForm
        }),
      });
      setMetadataContext(null);
      await fetchItems(currentPath, '', true);
    } catch (e) {
      console.error("Metadata save failed", e);
    }
  };

  const navigateTo = (folderName: string) => {
    setSearchQuery(''); // exit search mode tracking
    const newPath = currentPath === '/' ? `/${folderName}` : `${currentPath}/${folderName}`;
    setCurrentPath(newPath);
  };

  const navigateUp = (steps: number) => {
    setSearchQuery(''); // exit search mode
    const parts = currentPath.split('/').filter(Boolean);
    const newParts = parts.slice(0, parts.length - steps);
    setCurrentPath('/' + newParts.join('/'));
  };

  const handleDownload = (item: DriveItem) => {
    if (item.type === 'folder') return;
    const filename = item.filename || item.name || 'download';
    const link = document.createElement('a');

    const streamUrl = getItemStreamUrl(item, true);

    link.href = streamUrl;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  const formatSize = (bytes: number) => {
    if (bytes === 0) return '0 B';
    const k = 1024;
    const sizes = ['B', 'KB', 'MB', 'GB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
  };

  // Selection helper functions
  const toggleSelection = (id: number) => {
    setSelectedIds(prev => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      if (next.size === 0) {
        setSelectionMode(false);
      }
      return next;
    });
  };

  const selectAll = () => {
    setSelectedIds(new Set(items.map(item => item.id)));
    setSelectionMode(true);
  };

  const clearSelection = () => {
    setSelectedIds(new Set());
    setSelectionMode(false);
  };

  // Long-press handlers for mobile
  const handleLongPressStart = (id: number) => {
    if (selectionMode) return;
    longPressTimerRef.current = setTimeout(() => {
      if (navigator.vibrate) {
        navigator.vibrate(50);
      }
      setSelectionMode(true);
      setSelectedIds(new Set([id]));
    }, 500);
  };

  const handleLongPressCancel = () => {
    if (longPressTimerRef.current) {
      clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
  };

  // Drag & drop handlers for moving files
  const handleDragStart = (e: React.DragEvent, item: DriveItem) => {
    const itemsToDrag = selectedIds.has(item.id)
      ? items.filter(i => selectedIds.has(i.id))
      : [item];

    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('application/x-unlimidrive-items', JSON.stringify({
      ids: itemsToDrag.map(i => i.id),
      type: 'internal-move'
    }));

    const dragImage = document.createElement('div');
    dragImage.className = styles.dragPreview;
    dragImage.textContent = itemsToDrag.length > 1
      ? `${itemsToDrag.length} элементов`
      : (item.filename || item.name || 'Элемент');
    document.body.appendChild(dragImage);
    e.dataTransfer.setDragImage(dragImage, 0, 0);
    setTimeout(() => document.body.removeChild(dragImage), 0);
  };

  const handleDragEnd = () => {};

  const handleFolderDragOver = (e: React.DragEvent, targetFolder: DriveItem) => {
    if (targetFolder.type !== 'folder') return;

    const dragData = e.dataTransfer.types.includes('application/x-unlimidrive-items');
    if (!dragData) return;

    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = 'move';
  };

  const handleFolderDrop = async (e: React.DragEvent, targetFolder: DriveItem) => {
    e.preventDefault();
    e.stopPropagation();

    const dataStr = e.dataTransfer.getData('application/x-unlimidrive-items');
    if (!dataStr) return;

    const { ids, type } = JSON.parse(dataStr);
    if (type !== 'internal-move') return;

    const targetPath = targetFolder.path === '/'
      ? `/${targetFolder.name}`
      : `${targetFolder.path}/${targetFolder.name}`;

    const itemsToMove = items.filter(i => ids.includes(i.id));
    const hasInvalidMove = itemsToMove.some(item => {
      if (item.type === 'folder') {
        const folderPath = item.path === '/' ? `/${item.name}` : `${item.path}/${item.name}`;
        return targetPath.startsWith(folderPath);
      }
      return false;
    });

    if (hasInvalidMove) {
      alert("Невозможно переместить папку в саму себя или в подпапку");
      return;
    }

    await executeBulkMove(ids, targetPath);
    clearSelection();
  };

  // Bulk operations
  const executeBulkMove = async (ids: number[], newPath: string) => {
    try {
      const itemsToMove = items.filter(i => ids.includes(i.id));

      for (const item of itemsToMove) {
        const filename = item.type === 'folder' ? item.name : item.filename;
        const itemIds = getItemIds(item);

        await fetch("/api/move", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            ids: itemIds,
            filename,
            newPath
          }),
        });
      }

      // Удаляем перемещенные элементы из текущего списка без перезагрузки
      setItems(prev => prev.filter(i => !ids.includes(i.id)));
    } catch (e) {
      console.error("Bulk move failed", e);
      alert("Не удалось переместить некоторые элементы. Попробуйте снова.");
    }
  };

  const handleBulkDelete = async () => {
    const count = selectedIds.size;
    if (!confirm(`Вы уверены, что хотите удалить ${count} элемент${count > 1 ? 'ов' : ''}?`)) return;

    try {
      const itemsToDelete = items.filter(i => selectedIds.has(i.id));
      const allIds: number[] = [];

      for (const item of itemsToDelete) {
        allIds.push(...getItemIds(item));
      }

      await fetch("/api/delete", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ids: allIds }),
      });

      setItems(prev => prev.filter(i => !selectedIds.has(i.id)));
      clearSelection();
    } catch (e) {
      console.error("Bulk delete failed", e);
      alert("Не удалось удалить некоторые элементы. Попробуйте снова.");
    }
  };

  const handleBulkDownload = async () => {
    const itemsToDownload = items.filter(i => selectedIds.has(i.id) && i.type === 'file');

    if (itemsToDownload.length === 0) {
      alert("Не выбрано файлов для скачивания");
      return;
    }

    for (let i = 0; i < itemsToDownload.length; i++) {
      const item = itemsToDownload[i];
      handleDownload(item);

      if (i < itemsToDownload.length - 1) {
        await new Promise(resolve => setTimeout(resolve, 500));
      }
    }

    clearSelection();
  };

  const openBulkMoveModal = () => {
    setMoveContext({ type: 'bulk', ids: Array.from(selectedIds) });
  };

  const formatSpeed = (bps: number) => {
    if (bps === 0) return '0 B/s';
    const k = 1024;
    const sizes = ['B/s', 'KB/s', 'MB/s', 'GB/s'];
    const i = Math.floor(Math.log(bps) / Math.log(k));
    return parseFloat((bps / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
  };

  const formatTime = (seconds: number) => {
    if (!isFinite(seconds) || seconds < 0) return 'calculating...';
    if (seconds < 60) return `${Math.ceil(seconds)}s`;
    const m = Math.floor(seconds / 60);
    const s = Math.ceil(seconds % 60);
    return `${m}m ${s}s`;
  };

  const formatDate = (timestamp: number) => {
    if (!timestamp) return 'Unknown date';
    const date = new Date(timestamp * 1000);
    return date.toLocaleDateString() + ' ' + date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  };

  // Resolves the proper icon based on mimeType and metadata
  const getFileIcon = (item: DriveItem) => {
    const iconSize = viewMode === 'grid' ? 64 : 24;
    
    if (item.type === 'folder') return <Folder size={iconSize} fill="currentColor" />;
    if (item.coverUrl) return <img src={item.coverUrl} className={styles.fileCover} alt="Cover" />;
    
    if (item.mimeType?.startsWith('image/')) return <ImageIcon size={iconSize} />;
    if (item.mimeType?.startsWith('video/')) return <FileVideo size={iconSize} />;
    if (item.mimeType?.startsWith('audio/')) return <FileAudio size={iconSize} />;
    
    if (item.mimeType === 'application/pdf') return <FileText size={iconSize} />;
    if (item.mimeType === 'application/epub+zip') return <BookOpen size={iconSize} />;
    
    if (item.mimeType === 'application/zip' || item.mimeType === 'application/x-rar-compressed') return <FileArchive size={iconSize} />;
    if (item.mimeType === 'application/json') return <FileJson size={iconSize} />;
    if (item.mimeType?.includes('spreadsheet') || item.mimeType?.includes('excel')) return <FileSpreadsheet size={iconSize} />;
    if (item.mimeType === 'text/html' || item.mimeType === 'text/css' || item.mimeType === 'application/javascript') return <FileCode size={iconSize} />;
    if (item.mimeType?.startsWith('text/')) return <FileText size={iconSize} />;
    
    // Check filename extension for fallback
    if (item.filename) {
      const ext = item.filename.split('.').pop()?.toLowerCase();
      if (['pdf', 'doc', 'docx', 'txt'].includes(ext || '')) return <FileText size={iconSize} />;
      if (['jpg', 'jpeg', 'png', 'gif', 'webp'].includes(ext || '')) return <ImageIcon size={iconSize} />;
      if (['epub', 'mobi'].includes(ext || '')) return <BookOpen size={iconSize} />;
      if (['xls', 'xlsx', 'csv'].includes(ext || '')) return <FileSpreadsheet size={iconSize} />;
      if (['zip', 'rar', '7z', 'tar', 'gz'].includes(ext || '')) return <FileArchive size={iconSize} />;
      if (['mp4', 'mkv', 'avi', 'mov'].includes(ext || '')) return <FileVideo size={iconSize} />;
      if (['mp3', 'wav', 'ogg', 'flac'].includes(ext || '')) return <FileAudio size={iconSize} />;
      if (['html', 'css', 'js', 'ts', 'jsx', 'tsx'].includes(ext || '')) return <FileCode size={iconSize} />;
    }
    
    return <LucideFileIcon size={iconSize} />;
  };

  const breadcrumbs = currentPath.split('/').filter(Boolean);

  return (
    <div className={styles.container}>
      {/* Mobile Menu Overlay */}
      {mobileMenuOpen && (
        <div className={styles.mobileMenuOverlay} onClick={() => setMobileMenuOpen(false)} />
      )}

      {/* Sidebar */}
      <Sidebar
        collapsed={sidebarCollapsed}
        onCollapse={setSidebarCollapsed}
        mobileOpen={mobileMenuOpen}
        onMobileClose={() => setMobileMenuOpen(false)}
        groups={groups}
        activeGroupId={selectedGroupId}
        groupsOpen={groupsOpen}
        onGroupsOpen={setGroupsOpen}
        onSwitchGroup={switchActiveGroup}
        activePage="drive"
      />

      <div className={`${styles.main} ${sidebarCollapsed ? styles.mainExpanded : ''}`}>
        <div className={styles.header}>
          {/* Mobile Hamburger Menu */}
          <button 
            className={styles.hamburgerBtn}
            onClick={() => setMobileMenuOpen(!mobileMenuOpen)}
            title="Open menu"
          >
            <Menu size={24} />
          </button>
          
          <div className={styles.searchBar}>
            <input 
              type="text" 
              placeholder="Search files by title, author, year, size..." 
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
            />
          </div>
          <div className={styles.headerActions}>
            <div className={styles.viewToggle}>
              <button 
                className={`${styles.viewBtn} ${viewMode === 'grid' ? styles.active : ''}`}
                onClick={() => setViewMode('grid')}
                title="Grid View"
              ><LayoutGrid size={18} /></button>
              <button 
                className={`${styles.viewBtn} ${viewMode === 'list' ? styles.active : ''}`}
                onClick={() => setViewMode('list')}
                title="List View"
              ><List size={18} /></button>
            </div>
            
            <div className={styles.totalCount}>
              Total Media: {totalCount} items · {formatSize(totalSize)}
            </div>
            <ThemeToggle />
            <button className={styles.newTextBtn} onClick={openTextEditor} disabled={backupRunning} title={backupRunning ? 'Backup in progress — uploads disabled' : undefined}>
              <Plus size={18} /> New Text
            </button>
            <button className={styles.newFolderBtn} onClick={handleCreateFolder} disabled={backupRunning} title={backupRunning ? 'Backup in progress — uploads disabled' : undefined}>
              <FolderPlus size={18} /> New Folder
            </button>
            <input
              type="file"
              multiple
              ref={fileInputRef}
              onChange={handleFileUpload}
              className={styles.uploadInput}
              disabled={backupRunning}
            />
            <button
              className={styles.uploadBtn}
              onClick={() => fileInputRef.current?.click()}
              disabled={backupRunning}
              title={backupRunning ? 'Backup in progress — uploads disabled' : undefined}
            >
              <Upload size={18} />
              Upload Files
            </button>
            {!uploadPanelHidden && uploadPanelMinimized && (
              <button
                className={styles.uploadIndicator}
                onClick={() => setUploadPanelMinimized(false)}
                title="Показать очередь загрузки"
              >
                {hasActiveUploads ? (
                  <Loader2 size={18} className={styles.uploadIndicatorSpin} />
                ) : uploadStats.failed > 0 ? (
                  <XCircle size={18} />
                ) : (
                  <CheckCircle2 size={18} />
                )}
                <span className={styles.uploadIndicatorText}>
                  {hasActiveUploads
                    ? `${uploadStats.completed + uploadStats.failed}/${uploadStats.total}`
                    : `${uploadStats.total}`}
                </span>
                {hasActiveUploads && (
                  <span className={styles.uploadIndicatorPct}>{overallProgressPercent}%</span>
                )}
              </button>
            )}
          </div>
        </div>

        <div className={styles.content}>
          {backupRunning && (
            <div className={styles.backupBanner}>
              <Loader2 size={16} className={styles.spin} />
              Backup in progress — uploads are disabled until it completes
            </div>
          )}
          <div className={styles.contentHeader}>
            <div className={styles.breadcrumb}>
              <span onClick={() => { setCurrentPath('/'); setSearchQuery(''); }} className={currentPath === '/' && !searchQuery ? styles.active : ''}>
                My Drive
              </span>
              {searchQuery ? (
                <div style={{ display: 'flex', alignItems: 'center' }}>
                  <ChevronRight size={20} style={{ margin: '0 8px', color: 'var(--md-sys-color-outline)' }} />
                  <span className={styles.active}>Search Results</span>
                </div>
              ) : (
                breadcrumbs.map((crumb, idx) => (
                  <div key={idx} style={{ display: 'flex', alignItems: 'center' }}>
                    <ChevronRight size={20} style={{ margin: '0 8px', color: 'var(--md-sys-color-outline)' }} />
                    <span 
                      onClick={() => navigateUp(breadcrumbs.length - 1 - idx)}
                      className={idx === breadcrumbs.length - 1 ? styles.active : ''}
                    >
                      {crumb}
                    </span>
                  </div>
                ))
              )}
            </div>
          </div>

          {loading ? (
            <div style={{ padding: '40px', color: 'var(--md-sys-color-on-surface-variant)' }}>Loading files...</div>
          ) : items.length === 0 ? (
            <div style={{ padding: '40px', color: 'var(--md-sys-color-on-surface-variant)' }}>
              {searchQuery ? "No matching files found." : "This folder is empty."}
            </div>
          ) : (
            <div className={viewMode === 'grid' ? styles.fileGrid : styles.fileList}>
              {items.map((item) => (
                <div
                  key={item.id}
                  className={(viewMode === 'grid' ? styles.fileCard : styles.fileListRow) + ` ${styles['animate-fade-in']}`}
                  onClick={(e) => {
                    if (selectionMode) {
                      e.stopPropagation();
                      toggleSelection(item.id);
                    } else {
                      if (item.type === 'folder') navigateTo(item.name!);
                      else if (item.mimeType?.startsWith('text/')) openTextFileEditor(item);
                      else setViewerContext(item);
                    }
                  }}
                  onTouchStart={() => handleLongPressStart(item.id)}
                  onTouchMove={handleLongPressCancel}
                  onTouchEnd={handleLongPressCancel}
                  onTouchCancel={handleLongPressCancel}
                  draggable={selectedIds.has(item.id) || selectionMode}
                  onDragStart={(e) => handleDragStart(e, item)}
                  onDragEnd={handleDragEnd}
                  onDragOver={(e) => item.type === 'folder' && handleFolderDragOver(e, item)}
                  onDrop={(e) => item.type === 'folder' && handleFolderDrop(e, item)}
                  data-selected={selectedIds.has(item.id)}
                  style={item.type === 'folder' ? { cursor: 'pointer' } : { cursor: selectionMode ? 'pointer' : 'zoom-in' }}
                >
                  {selectionMode && (
                    <div
                      className={styles.selectionCheckbox}
                      onClick={(e) => {
                        e.stopPropagation();
                        toggleSelection(item.id);
                      }}
                    >
                      <input
                        type="checkbox"
                        checked={selectedIds.has(item.id)}
                        onChange={() => {}}
                        className={styles.checkbox}
                      />
                    </div>
                  )}

                  <div className={item.type === 'folder' ? styles.folderIcon : styles.fileIcon}>
                    {getFileIcon(item)}
                  </div>

                  <div className={styles.fileInfo}>
                    <div className={styles.fileName}>{item.type === 'folder' ? item.name : item.filename}</div>
                    <div className={styles.fileDate}>{formatDate(item.date)}</div>
                    {item.type === 'file' && <div className={styles.fileSize}>{formatSize(item.size || 0)}</div>}
                    {item.type === 'folder' && (
                      <div className={styles.fileSize}>
                        {item.fileCount ?? 0} файл{(item.fileCount ?? 0) === 1 ? '' : (item.fileCount ?? 0) >= 2 && (item.fileCount ?? 0) <= 4 ? 'а' : 'ов'} · {formatSize(item.folderSize ?? 0)}
                      </div>
                    )}
                    {item.author && <div className={styles.fileAuthor}>{item.author} {item.year ? `(${item.year})` : ''}</div>}
                  </div>

                  {!selectionMode && (
                    <div className={styles.actions} onClick={e => e.stopPropagation()}>
                      {item.type === 'file' && (
                        <button className={styles.actionBtn} onClick={() => handleDownload(item)} title="Download">
                          <Download size={16} />
                        </button>
                      )}
                      {item.type === 'folder' && (
                        <button className={styles.actionBtn} onClick={() => shareFolderLink(item)} title="Share Folder">
                          <Share2 size={16} />
                        </button>
                      )}
                      <button className={styles.actionBtn} onClick={() => openMetadataModal(item)} title="Edit Info">
                        <Info size={16} />
                      </button>
                      <button className={styles.actionBtn} onClick={() => openMoveModal(item)} title="Move To">
                        <CornerUpRight size={16} />
                      </button>
                      <button className={styles.actionBtn} onClick={() => handleDelete(item)} title="Delete">
                        <Trash2 size={16} />
                      </button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Bulk Action Toolbar */}
      {selectionMode && selectedIds.size > 0 && (
        <div className={styles.bulkActionToolbar}>
          <div className={styles.toolbarContent}>
            <div className={styles.toolbarInfo}>
              <span className={styles.selectedCount}>
                {selectedIds.size} выбрано
              </span>
              <button
                className={styles.toolbarBtn}
                onClick={selectAll}
                title="Выбрать все"
              >
                Все ({items.length})
              </button>
            </div>

            <div className={styles.toolbarActions}>
              <button
                className={styles.toolbarActionBtn}
                onClick={openBulkMoveModal}
                title="Переместить выбранные"
              >
                <CornerUpRight size={18} />
                <span>Переместить</span>
              </button>

              <button
                className={styles.toolbarActionBtn}
                onClick={handleBulkDelete}
                title="Удалить выбранные"
              >
                <Trash2 size={18} />
                <span>Удалить</span>
              </button>

              <button
                className={styles.toolbarActionBtn}
                onClick={handleBulkDownload}
                title="Скачать выбранные"
              >
                <Download size={18} />
                <span>Скачать</span>
              </button>
            </div>

            <button
              className={styles.toolbarCloseBtn}
              onClick={clearSelection}
              title="Отменить выбор"
            >
              <X size={20} />
            </button>
          </div>
        </div>
      )}

      {isDragging && (
        <div className={styles.dropZoneOverlay} onClick={() => setIsDragging(false)}>
          <div className={styles.dropZoneContent}>
            <Upload size={64} />
            <h2>Drop files here to upload</h2>
            <p>Files will be uploaded to the current folder</p>
          </div>
        </div>
      )}

      {!uploadPanelHidden && !uploadPanelMinimized && (
        <div className={styles.uploadPanel} role="dialog" aria-label="Очередь загрузки">
          <div className={styles.uploadPanelHeader}>
            <div className={styles.uploadPanelTitle}>
              {hasActiveUploads ? (
                <Loader2 size={18} className={styles.uploadIndicatorSpin} />
              ) : uploadStats.failed > 0 ? (
                <XCircle size={18} />
              ) : (
                <CheckCircle2 size={18} />
              )}
              <span>
                {hasActiveUploads
                  ? `Загрузка: ${uploadStats.completed + uploadStats.failed}/${uploadStats.total}`
                  : `Загрузка завершена · ${uploadStats.completed} из ${uploadStats.total}`}
              </span>
            </div>
            <div className={styles.uploadPanelControls}>
              <button
                className={styles.uploadPanelIconBtn}
                onClick={() => setUploadPanelMinimized(true)}
                title="Свернуть"
                aria-label="Свернуть окно загрузки"
              >
                <Minimize2 size={16} />
              </button>
              <button
                className={styles.uploadPanelIconBtn}
                onClick={closeUploadPanel}
                disabled={hasActiveUploads}
                title={hasActiveUploads ? 'Дождитесь завершения загрузки' : 'Закрыть'}
                aria-label="Закрыть окно загрузки"
              >
                <X size={16} />
              </button>
            </div>
          </div>

          <div className={styles.uploadPanelSummary}>
            <div className={styles.uploadPanelProgressBg}>
              <div
                className={styles.uploadPanelProgressFill}
                style={{ width: `${overallProgressPercent}%` }}
              />
            </div>
            <div className={styles.uploadPanelStatsRow}>
              <span>Всего: {uploadStats.total}</span>
              <span>Ожидает: {uploadStats.pending}</span>
              <span>Загружается: {uploadStats.uploading}</span>
              <span>Готово: {uploadStats.completed}</span>
              {uploadStats.failed > 0 && <span className={styles.uploadPanelFailed}>Ошибок: {uploadStats.failed}</span>}
            </div>
            {currentUploadingItem && (
              <div className={styles.uploadPanelCurrent}>
                <span className={styles.uploadPanelCurrentName}>{currentUploadingItem.file.name}</span>
                <span className={styles.uploadPanelCurrentMeta}>
                  {formatSize(currentUploadingItem.loadedBytes)} / {formatSize(currentUploadingItem.totalBytes)} · {formatSpeed(currentUploadingItem.speedBps)} · {formatTime(currentUploadingItem.timeRemainingSec)}
                </span>
              </div>
            )}
          </div>

          <div className={styles.uploadPanelList}>
            {uploadQueue.map(item => (
              <div key={item.id} className={styles.uploadPanelItem} data-status={item.status}>
                <div className={styles.uploadPanelItemIcon}>
                  {item.status === 'pending' && <Clock size={16} />}
                  {item.status === 'uploading' && <Loader2 size={16} className={styles.uploadIndicatorSpin} />}
                  {item.status === 'completed' && <CheckCircle2 size={16} />}
                  {item.status === 'failed' && <XCircle size={16} />}
                </div>
                <div className={styles.uploadPanelItemInfo}>
                  <div className={styles.uploadPanelItemName}>{item.file.name}</div>
                  <div className={styles.uploadPanelItemMeta}>
                    {formatSize(item.file.size)} · {item.targetPath === '/' ? 'My Drive' : item.targetPath}
                    {item.error && <span className={styles.uploadPanelItemError}> · {item.error}</span>}
                  </div>
                  {item.status === 'uploading' && (
                    <div className={styles.uploadPanelItemBar}>
                      <div
                        className={styles.uploadPanelItemBarFill}
                        style={{ width: `${item.progressPercent}%` }}
                      />
                    </div>
                  )}
                </div>
              </div>
            ))}
          </div>

          {!hasActiveUploads && uploadStats.completed + uploadStats.failed > 0 && (
            <div className={styles.uploadPanelFooter}>
              <button className={styles.uploadPanelFooterBtn} onClick={clearCompletedUploads}>
                Очистить завершённые
              </button>
            </div>
          )}
        </div>
      )}

      {/* Move Modal */}
      {moveContext && (
        <div className={styles.uploadOverlay} onClick={() => setMoveContext(null)}>
          <div className={styles.moveModal} onClick={e => e.stopPropagation()}>
            <div style={{ borderBottom: '1px solid #333', paddingBottom: '16px', marginBottom: '16px', textAlign: 'left' }}>
              <h2 style={{ fontSize: '1.5rem', fontWeight: 'bold' }}>
                {isBulkMoveContext(moveContext) ? 'Переместить элементы' : 'Переместить элемент'}
              </h2>
              <p style={{ color: '#888', fontSize: '0.9rem', marginTop: '4px' }}>
                {isBulkMoveContext(moveContext)
                  ? `Перемещение ${moveContext.ids.length} элементов`
                  : `Выберите папку назначения для ${moveContext.type === 'folder' ? moveContext.name : moveContext.filename}`
                }
              </p>
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', maxHeight: '300px', overflowY: 'auto', paddingRight: '8px' }}>
              {allPaths.map(path => {
                let isInvalid = false;
                if (isBulkMoveContext(moveContext)) {
                  const itemsToMove = items.filter(i => moveContext.ids.includes(i.id) && i.type === 'folder');
                  isInvalid = itemsToMove.some(folder => {
                    const folderPath = folder.path === '/' ? `/${folder.name}` : `${folder.path}/${folder.name}`;
                    return path.startsWith(folderPath);
                  });
                } else if (moveContext.type === 'folder') {
                  const folderPath = moveContext.path === '/' ? `/${moveContext.name}` : `${moveContext.path}/${moveContext.name}`;
                  isInvalid = path.startsWith(folderPath);
                }

                return (
                  <div
                    key={path}
                    className={`${styles.movePathItem} ${isInvalid ? styles.movePathDisabled : ''}`}
                    onClick={() => !isInvalid && executeMove(path)}
                    style={{ cursor: isInvalid ? 'not-allowed' : 'pointer', opacity: isInvalid ? 0.5 : 1 }}
                  >
                    <Folder size={18} style={{ display: 'inline', marginRight: '12px', verticalAlign: 'text-bottom', color: '#3b82f6' }} />
                    <span style={{ fontWeight: 500 }}>{path === '/' ? 'My Drive (Root)' : path}</span>
                    {isInvalid && <span style={{ marginLeft: 'auto', color: '#ef4444', fontSize: '0.85rem' }}>Недопустимо</span>}
                  </div>
                );
              })}
            </div>
            <div style={{ display: 'flex', gap: '12px', justifyContent: 'flex-end', marginTop: '24px', paddingTop: '16px', borderTop: '1px solid #333' }}>
              <button className={styles.modalBtnSecondary} onClick={() => setMoveContext(null)}>Cancel</button>
            </div>
          </div>
        </div>
      )}

      {textEditorOpen && (
        <div className={styles.uploadOverlay} onClick={resetTextEditor}>
          <div className={styles.textEditorModal} onClick={e => e.stopPropagation()}>
            <div className={styles.textEditorHeader}>
              <div>
                <h2 style={{ fontSize: '1.5rem', fontWeight: 'bold' }}>{editingTextFile ? 'Edit Text File' : 'New Text File'}</h2>
                <p style={{ color: '#888', fontSize: '0.9rem', marginTop: '4px' }}>
                  {editingTextFile
                    ? `Editing ${editingTextFile.filename || 'text file'}`
                    : `Create a simple .txt file in ${currentPath === '/' ? 'root' : currentPath}`}
                </p>
              </div>
              <button className={styles.viewerCloseBtn} onClick={resetTextEditor}><X size={20} /></button>
            </div>

            <div className={styles.textEditorBody}>
              <div>
                <label style={{ display: 'block', marginBottom: '8px', color: '#ccc', fontSize: '0.9rem', fontWeight: 500 }}>File name</label>
                <input
                  className={styles.inputField}
                  placeholder="note.txt"
                  value={textForm.filename}
                  onChange={(e) => setTextForm({ ...textForm, filename: e.target.value })}
                />
              </div>

              <div className={styles.textEditorMetaRow}>
                <div className={styles.textEditorMetaChip}>Path: {editingTextFile?.path || currentPath}</div>
                <div className={styles.textEditorMetaChip}>Size: {new Blob([textForm.content]).size} B</div>
                {savedTextFileId && <div className={styles.textEditorMetaChip}>Saved</div>}
              </div>

              {textEditorLoading ? (
                <div className={styles.textPreviewStatus}>Loading text file...</div>
              ) : (
                <textarea
                  className={styles.textEditorTextarea}
                  placeholder="Start typing..."
                  value={textForm.content}
                  onChange={(e) => {
                    setSavedTextFileId(null);
                    setTextEditorError(null);
                    setTextForm({ ...textForm, content: e.target.value });
                  }}
                />
              )}

              {textEditorError && (
                <div className={styles.textEditorError}>{textEditorError}</div>
              )}

              {savedTextFileId && (
                <div className={styles.textEditorShareRow}>
                  <span className={styles.textEditorShareLabel}>Public link ready</span>
                  <button className={styles.modalBtnSecondary} onClick={copyShareLink}>
                    <Copy size={16} /> Copy Link
                  </button>
                </div>
              )}
            </div>

            <div className={styles.textEditorActions}>
              <button className={styles.modalBtnSecondary} onClick={downloadTextDraft}>
                <Download size={16} /> Download
              </button>
              <button className={styles.modalBtnSecondary} onClick={shareTextFile}>
                <Share2 size={16} /> Share
              </button>
              <button className={styles.modalBtnSecondary} onClick={resetTextEditor}>Cancel</button>
              <button className={styles.modalBtn} onClick={saveTextFile} disabled={textEditorSaving}>
                <Save size={16} /> {textEditorSaving ? 'Saving...' : 'Save'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Metadata Editor Modal */}
      {metadataContext && (
        <div className={styles.uploadOverlay} onClick={() => setMetadataContext(null)}>
          <div className={styles.metadataModal} onClick={e => e.stopPropagation()}>
            <div style={{ borderBottom: '1px solid #333', paddingBottom: '16px', marginBottom: '16px' }}>
              <h2 style={{ fontSize: '1.5rem', fontWeight: 'bold' }}>File Information</h2>
              <p style={{ color: '#888', fontSize: '0.9rem', marginTop: '4px' }}>Customize the metadata for this file.</p>
            </div>
            
            <div style={{ display: 'flex', flexDirection: 'column', gap: '16px', textAlign: 'left' }}>
              <div>
                <label style={{ display: 'block', marginBottom: '8px', color: '#ccc', fontSize: '0.9rem', fontWeight: 500 }}>File Name / Title</label>
                <input 
                  className={styles.inputField} placeholder="e.g., Foundation.pdf" 
                  value={metaForm.filename} onChange={e => setMetaForm({...metaForm, filename: e.target.value})} 
                />
              </div>
              
              {metadataContext.type === 'file' && (
                <div className={styles.metadataGrid}>
                  <div>
                    <label style={{ display: 'block', marginBottom: '8px', color: '#ccc', fontSize: '0.9rem', fontWeight: 500 }}>Author</label>
                    <input 
                      className={styles.inputField} placeholder="e.g., Isaac Asimov" 
                      value={metaForm.author} onChange={e => setMetaForm({...metaForm, author: e.target.value})} 
                    />
                  </div>
                  <div>
                    <label style={{ display: 'block', marginBottom: '8px', color: '#ccc', fontSize: '0.9rem', fontWeight: 500 }}>Publication Year</label>
                    <input 
                      className={styles.inputField} placeholder="e.g., 1951" 
                      value={metaForm.year} onChange={e => setMetaForm({...metaForm, year: e.target.value})} 
                    />
                  </div>
                  <div style={{ gridColumn: 'span 2' }}>
                    <label style={{ display: 'block', marginBottom: '8px', color: '#ccc', fontSize: '0.9rem', fontWeight: 500 }}>Cover Image URL</label>
                    <input 
                      className={styles.inputField} placeholder="https://..." 
                      value={metaForm.coverUrl} onChange={e => setMetaForm({...metaForm, coverUrl: e.target.value})} 
                    />
                  </div>
                  <div style={{ gridColumn: 'span 2' }}>
                    <label style={{ display: 'block', marginBottom: '8px', color: '#ccc', fontSize: '0.9rem', fontWeight: 500 }}>Description / Synopsis</label>
                    <textarea 
                      className={styles.inputField} placeholder="Write a summary..." rows={4}
                      style={{ resize: 'vertical' }}
                      value={metaForm.description} onChange={e => setMetaForm({...metaForm, description: e.target.value})} 
                    />
                  </div>
                </div>
              )}
            </div>
            
            <div style={{ display: 'flex', gap: '12px', justifyContent: 'flex-end', marginTop: '24px', paddingTop: '16px', borderTop: '1px solid #333' }}>
              <button className={styles.modalBtnSecondary} onClick={() => setMetadataContext(null)}>Cancel</button>
              <button className={styles.modalBtn} onClick={saveMetadata}>Save Changes</button>
            </div>
          </div>
        </div>
      )}

      {/* File Viewer Modal */}
      {viewerContext && (
        <div className={styles.uploadOverlay} onClick={closeViewer}>
          <div className={isAudioFile(viewerContext) ? styles.audioPlayerModal : styles.viewerModal} onClick={e => e.stopPropagation()}>
            <div className={styles.viewerHeader}>
              <h3>{viewerContext.filename}</h3>
              <button className={styles.viewerCloseBtn} onClick={closeViewer}><X size={24} /></button>
            </div>
            {isAudioFile(viewerContext) ? (
              /* ====== AUDIO PLAYER ====== */
              <div className={styles.audioPlayerBody}>
                {/* Hidden native audio element */}
                <audio
                  ref={audioRef}
                  src={getItemStreamUrl(viewerContext)}
                  onTimeUpdate={handleAudioTimeUpdate}
                  onLoadedMetadata={handleAudioLoadedMetadata}
                  onEnded={handleAudioEnded}
                  onWaiting={() => setAudioLoading(true)}
                  onCanPlay={() => setAudioLoading(false)}
                  preload="metadata"
                />

                {/* Album art / waveform visualiser orb */}
                <div className={styles.audioOrb}>
                  <div className={`${styles.audioOrbInner} ${audioPlaying ? styles.audioOrbPulse : ''}`}>
                    <Music size={40} className={styles.audioMusicIcon} />
                  </div>
                </div>

                {/* Track name */}
                <div className={styles.audioTrackTitle}>
                  {viewerContext.filename}
                </div>
                {viewerContext.author && (
                  <div className={styles.audioTrackArtist}>{viewerContext.author}{viewerContext.year ? ` · ${viewerContext.year}` : ''}</div>
                )}

                {/* Seek bar */}
                <div className={styles.audioSeekRow}>
                  <span className={styles.audioTime}>{formatAudioTime(audioCurrentTime)}</span>
                  <input
                    type="range"
                    className={styles.audioSeekBar}
                    min={0}
                    max={audioDuration || 0}
                    step={0.5}
                    value={audioCurrentTime}
                    onChange={handleAudioSeek}
                  />
                  <span className={styles.audioTime}>{formatAudioTime(audioDuration)}</span>
                </div>

                {/* Controls */}
                <div className={styles.audioControls}>
                  <button className={styles.audioSkipBtn} onClick={() => skipBy(-10)} title="Back 10s">
                    <SkipBack size={22} />
                    <span className={styles.audioSkipLabel}>10</span>
                  </button>
                  <button className={styles.audioPlayBtn} onClick={togglePlayPause} title={audioPlaying ? 'Pause' : 'Play'}>
                    {audioLoading
                      ? <span className={styles.audioSpinner} />
                      : audioPlaying ? <Pause size={28} fill="currentColor" /> : <Play size={28} fill="currentColor" />
                    }
                  </button>
                  <button className={styles.audioSkipBtn} onClick={() => skipBy(10)} title="Forward 10s">
                    <SkipForward size={22} />
                    <span className={styles.audioSkipLabel}>10</span>
                  </button>
                </div>

                {/* Volume */}
                <div className={styles.audioVolumeRow}>
                  <button className={styles.audioMuteBtn} onClick={toggleMute}>
                    {audioMuted || audioVolume === 0 ? <VolumeX size={18} /> : <Volume2 size={18} />}
                  </button>
                  <input
                    type="range"
                    className={styles.audioVolumeBar}
                    min={0}
                    max={1}
                    step={0.01}
                    value={audioMuted ? 0 : audioVolume}
                    onChange={handleVolumeChange}
                  />
                </div>

                {/* Download link */}
                <a
                  href={getItemStreamUrl(viewerContext, true)}
                  download={viewerContext.filename}
                  className={styles.audioDownloadLink}
                >
                  <Download size={14} /> Download
                </a>
              </div>
            ) : (
              /* ====== REGULAR FILE VIEWER ====== */
              <div className={styles.viewerBody}>
                {viewerContext.mimeType?.startsWith('image/') ? (
                  <img src={getItemStreamUrl(viewerContext)} alt={viewerContext.filename || ''} style={{ maxWidth: '100%', maxHeight: '100%', objectFit: 'contain' }} />
                ) : viewerContext.mimeType === 'application/epub+zip' ? (
                  <div style={{ width: '100%', height: '100%', background: 'white' }}>
                    <EpubViewer url={getItemStreamUrl(viewerContext)} />
                  </div>
                ) : viewerContext.mimeType === 'application/pdf' ? (
                  <PdfViewer url={getItemStreamUrl(viewerContext)} />
                ) : (
                  <div style={{ textAlign: 'center', color: '#888' }}>
                    <FileIcon size={64} style={{ marginBottom: '16px', opacity: 0.5 }} />
                    <p>No preview available for this file type.</p>
                    <a href={getItemStreamUrl(viewerContext, true)} download={viewerContext.filename} style={{ color: '#3b82f6', textDecoration: 'none', marginTop: '8px', display: 'inline-block' }}>Download File Instead</a>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Share Folder Modal */}
      {shareFolderContext && (
        <div className={styles.uploadOverlay} onClick={() => setShareFolderContext(null)}>
          <div className={styles.metadataModal} onClick={e => e.stopPropagation()}>
            <div style={{ borderBottom: '1px solid #333', paddingBottom: '16px', marginBottom: '16px' }}>
              <h2 style={{ fontSize: '1.5rem', fontWeight: 'bold' }}>Поделиться папкой</h2>
              <p style={{ color: '#888', fontSize: '0.9rem', marginTop: '4px' }}>{shareFolderContext.name}</p>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
              <div>
                <label style={{ display: 'block', marginBottom: '8px', color: '#ccc', fontSize: '0.9rem', fontWeight: 500 }}>Срок действия ссылки</label>
                <select
                  className={styles.inputField}
                  value={shareFolderTtl}
                  onChange={e => { setShareFolderTtl(e.target.value); setShareFolderUrl(null); }}
                >
                  <option value="1h">1 час</option>
                  <option value="1d">1 день</option>
                  <option value="2d">2 дня</option>
                  <option value="7d">7 дней</option>
                  <option value="30d">30 дней</option>
                </select>
              </div>

              {shareFolderUrl && (
                <div>
                  <label style={{ display: 'block', marginBottom: '8px', color: '#ccc', fontSize: '0.9rem', fontWeight: 500 }}>Публичная ссылка</label>
                  <div style={{ display: 'flex', gap: '8px' }}>
                    <input
                      className={styles.inputField}
                      value={shareFolderUrl}
                      readOnly
                      style={{ flex: 1, cursor: 'text' }}
                      onFocus={e => e.target.select()}
                    />
                    <button className={styles.modalBtn} onClick={copyFolderShareUrl} style={{ whiteSpace: 'nowrap' }}>
                      <Copy size={16} /> {shareFolderCopied ? 'Скопировано!' : 'Копировать'}
                    </button>
                  </div>
                </div>
              )}
            </div>

            <div style={{ display: 'flex', gap: '12px', justifyContent: 'flex-end', marginTop: '24px', paddingTop: '16px', borderTop: '1px solid #333' }}>
              <button className={styles.modalBtnSecondary} onClick={() => setShareFolderContext(null)}>Закрыть</button>
              <button className={styles.modalBtn} onClick={generateFolderShareLink} disabled={shareFolderLoading}>
                <Share2 size={16} /> {shareFolderLoading ? 'Генерация...' : 'Создать ссылку'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ====== MOBILE FAB ====== */}
      {/* Backdrop */}
      {fabOpen && (
        <div className={styles.fabBackdrop} onClick={() => setFabOpen(false)} />
      )}

      <div className={`${styles.fab} ${fabOpen ? styles.fabOpen : ''}`}>
        {/* Speed dial options */}
        <div className={styles.fabOptions}>
          <div className={styles.fabOption}>
            <span className={styles.fabOptionLabel}>New Text File</span>
            <button
              className={`${styles.fabOptionBtn} ${styles.fabOptionBtnText}`}
              onClick={() => { setFabOpen(false); openTextEditor(); }}
            >
              <FileText size={20} />
            </button>
          </div>
          <div className={styles.fabOption}>
            <span className={styles.fabOptionLabel}>New Folder</span>
            <button
              className={`${styles.fabOptionBtn} ${styles.fabOptionBtnFolder}`}
              onClick={() => { setFabOpen(false); handleCreateFolder(); }}
              disabled={backupRunning}
            >
              <FolderPlus size={20} />
            </button>
          </div>
          <div className={styles.fabOption}>
            <span className={styles.fabOptionLabel}>Upload Files</span>
            <button
              className={`${styles.fabOptionBtn} ${styles.fabOptionBtnUpload}`}
              onClick={() => { setFabOpen(false); fileInputRef.current?.click(); }}
              disabled={backupRunning}
            >
              <Upload size={20} />
            </button>
          </div>
        </div>

        {/* Main FAB button */}
        <button
          className={styles.fabMain}
          onClick={() => setFabOpen(!fabOpen)}
          aria-label="Actions"
        >
          <Plus size={24} />
        </button>
      </div>

      {/* ====== MOBILE BOTTOM NAV ====== */}
      <nav className={styles.mobileBottomNav}>
        <button
          className={`${styles.mobileNavItem} ${currentPath === '/' && !searchQuery ? styles.mobileNavActive : ''}`}
          onClick={() => { setCurrentPath('/'); setSearchQuery(''); }}
        >
          <HardDrive size={22} />
          <span>Drive</span>
        </button>
        <Link href="/books" className={styles.mobileNavItem}>
          <BookOpen size={22} />
          <span>Library</span>
        </Link>
        <Link href="/backup" className={styles.mobileNavItem}>
          <Shield size={22} />
          <span>Backup</span>
        </Link>
        <button
          className={styles.mobileNavItem}
          onClick={() => setMobileMenuOpen(true)}
        >
          <Menu size={22} />
          <span>Menu</span>
        </button>
      </nav>

    </div>
  );
}
