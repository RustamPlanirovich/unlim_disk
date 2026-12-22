"use client";

import { useEffect, useState, useRef, useCallback } from "react";
import { matchesDiskIndexSearch } from "@/lib/search/search";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { formatSize, pluralRu } from "@/lib/files/formatters";
import dynamic from "next/dynamic";
import styles from "./page.module.css";
import {
  Upload, File as FileIcon, Folder, Trash2, FolderPlus, ChevronRight, CornerUpRight,
  Info, Image as ImageIcon, BookOpen, X, HardDrive, LayoutGrid, List, Download,
  FileText, FileAudio, FileVideo, FileArchive, FileCode, FileSpreadsheet, FileJson,
  FileIcon as LucideFileIcon, Menu, Share2, Plus, Loader2, Shield, Star,
  Columns3, ChevronLeft, AlertTriangle,
} from "lucide-react";
import type { GroupConfig } from "@/lib/groups/types";
import Sidebar from "@/components/Sidebar";
import { useBackupStatus } from "@/hooks/useBackupStatus";
import { useBackupPending } from "@/hooks/useBackupPending";
import { useRequireSection } from "@/hooks/useSectionAccess";
import EpubViewer from "@/components/viewers/EpubViewer";
import ThemeToggle from "@/components/theme/ThemeToggle";
import { useUpload } from "@/contexts/UploadContext";
import { useNotification } from "@/contexts/NotificationContext";
import {
  DriveItem, MoveContext, getItemIds, getItemStreamUrl, isBulkMoveContext,
} from "@/lib/drive/types";
import { isDjvuFile, isFb2File } from "@/lib/files/fileTypes";
import { useAudioPlayer, isAudioFile } from "@/hooks/useAudioPlayer";
import { useTextEditor } from "@/hooks/useTextEditor";
import { useFileSelection } from "@/hooks/useFileSelection";
import { useDriveDragDrop } from "@/hooks/useDriveDragDrop";
import MoveModal from "@/components/drive/MoveModal";
import TextEditorModal from "@/components/drive/TextEditorModal";
import ShareFolderModal from "@/components/drive/ShareFolderModal";
import CreateFolderModal, { parseFolderInput } from "@/components/drive/CreateFolderModal";
import AudioPlayer from "@/components/drive/AudioPlayer";
import MetadataModal from "@/components/drive/MetadataModal";
import { downloadManyToBrowser, downloadToBrowser } from "@/components/drive/browserDownload";

const PdfViewer = dynamic(() => import("@/components/viewers/PdfViewer"), {
  ssr: false,
  loading: () => <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '100%', color: 'var(--md-sys-color-on-surface)' }}>Загрузка PDF...</div>
});
const DjvuViewer = dynamic(() => import("@/components/viewers/DjvuViewer"), {
  ssr: false,
  loading: () => <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '100%', color: 'var(--md-sys-color-on-surface)' }}>Загрузка DjVu...</div>
});
const Fb2Viewer = dynamic(() => import("@/components/viewers/Fb2Viewer"), {
  ssr: false,
  loading: () => <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '100%', color: 'var(--md-sys-color-on-surface)' }}>Загрузка FB2...</div>
});

type ViewMode = 'grid' | 'list' | 'columns';
type ColumnCount = 2 | 3;
type ColumnPane = {
  id: string;
  path: string;
  items: DriveItem[];
  loading: boolean;
};

// How many items each request brings back. The first page is what the user
// waits for, so it is sized to fill a screen and no more.
const PAGE_SIZE = 100;

const BACKUP_WARN_FILE_COUNT = getPositiveIntegerEnv('NEXT_PUBLIC_BACKUP_WARN_FILE_COUNT', 5000);
const BACKUP_FORCE_FILE_COUNT = getPositiveIntegerEnv('NEXT_PUBLIC_BACKUP_FORCE_FILE_COUNT', 8000);

function getPositiveIntegerEnv(name: string, defaultValue: number): number {
  const rawValue = process.env[name];
  const parsed = rawValue ? Number(rawValue) : defaultValue;
  if (!Number.isFinite(parsed) || parsed <= 0) return defaultValue;
  return Math.floor(parsed);
}

/**
 * Enter/Space handler for an element that acts as a button without being one —
 * the breadcrumb segments, which stay spans so their look does not change.
 */
function activateOnKey(action: () => void) {
  return (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      action();
    }
  };
}

/** Whether a key event belongs to a text field rather than to the page. */
function isTypingTarget(target: EventTarget | null): boolean {
  return target instanceof HTMLElement
    && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName));
}

export default function Dashboard() {
  const router = useRouter();
  const [items, setItems] = useState<DriveItem[]>([]);
  const [currentPath, setCurrentPath] = useState('/');
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasMoreItems, setHasMoreItems] = useState(false);
  // Guards against a scroll burst firing several requests for the same page.
  const loadingMoreRef = useRef(false);

  const [searchQuery, setSearchQuery] = useState('');
  const [totalCount, setTotalCount] = useState(0);
  const [totalFileCount, setTotalFileCount] = useState(0);
  const [totalSize, setTotalSize] = useState(0);
  const [allPaths, setAllPaths] = useState<string[]>(['/']);
  const [viewMode, setViewMode] = useState<ViewMode>('grid');
  const [columnCount, setColumnCount] = useState<ColumnCount>(2);
  const [columnPanes, setColumnPanes] = useState<ColumnPane[]>([
    { id: 'left', path: '/', items: [], loading: false },
    { id: 'right', path: '/', items: [], loading: false },
    { id: 'extra', path: '/', items: [], loading: false },
  ]);
  const [activeColumnIndex, setActiveColumnIndex] = useState(0);
  const [dragOverColumnIndex, setDragOverColumnIndex] = useState<number | null>(null);

  const { enqueueFiles, setCurrentPath: setUploadCurrentPath, registerRefresh } = useUpload();
  const { pushNotice } = useNotification();

  // Modals
  const [moveContext, setMoveContext] = useState<MoveContext | null>(null);
  const [metadataContext, setMetadataContext] = useState<DriveItem | null>(null);
  const [viewerContext, setViewerContext] = useState<DriveItem | null>(null);

  // Sidebar State
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  // Groups state
  const [groups, setGroups] = useState<GroupConfig[]>([]);
  const [groupsOpen, setGroupsOpen] = useState(false);
  const [selectedGroupId, setSelectedGroupId] = useState<string>('');

  // `/api/groups` is the admin-only disk *configuration*; this is the far
  // smaller "which disks may I open", so a plain user gets the ones the admin
  // granted them and an admin still gets the full list with its usage figures.
  useEffect(() => {
    fetch('/api/my/disks').then(r => r.json()).then((d: { groups?: GroupConfig[]; activeGroupId?: string }) => {
      const g: GroupConfig[] = d.groups || [];
      setGroups(g);
      if (!selectedGroupId) {
        // A disk named in the link (favourites open folders this way) when the
        // caller may open it; otherwise the active disk when it is in the list,
        // and otherwise the first disk that is — a user may have been granted
        // only a secondary one, and the selector must not point at a disk they
        // cannot read.
        const linked = new URLSearchParams(window.location.search).get('groupId');
        const fromLink = linked !== null ? g.find(x => x.id === linked) : undefined;
        const preferred = fromLink
          ?? g.find(x => x.id === d.activeGroupId)
          ?? g.find(x => x.role === 'active')
          ?? g[0];
        if (preferred) setSelectedGroupId(preferred.id);
        if (fromLink !== undefined) {
          const linkedPath = new URLSearchParams(window.location.search).get('path');
          void fetchItems(linkedPath?.startsWith('/') === true ? linkedPath : '/', '', true, fromLink.id);
        }
      }
    }).catch(() => {});
  }, []);

  // A folder named in the link (`/?path=…`, from favourites) opens there rather
  // than at the root. Read after mount: the URL is not known while rendering on
  // the server, and reading it during render would not hydrate.
  useEffect(() => {
    const linkedPath = new URLSearchParams(window.location.search).get('path');
    if (linkedPath?.startsWith('/') === true) setCurrentPath(linkedPath);
  }, []);

  // Bounces a user without the drive section to whichever tab they do have.
  const { isAdmin, can: canSection } = useRequireSection('drive');

  // Backup status
  const backupStatus = useBackupStatus(5000);
  const backupRunning = backupStatus.status === 'running';
  const selectedGroup = groups.find(g => g.id === selectedGroupId);
  // Files with no copy on the backup disk, counted in the index rather than
  // taken from the last run's report of itself. A run only knows what it
  // believed: the one that skipped 37449 files because the index claimed they
  // were already there went on to drop 37157 of those rows as pointing at
  // messages that do not exist, and still reported almost nothing outstanding.
  //
  // Unknown (the request failed, or a plain user cannot ask) means no banner:
  // a warning that blocks uploads must never appear because a fetch did not
  // come back.
  const backupPending = useBackupPending(selectedGroupId, backupStatus.status, isAdmin);
  const pendingBackupFiles = backupPending?.files ?? 0;
  const pendingBackupBytes = backupPending?.bytes ?? 0;
  const backupForced = pendingBackupFiles >= BACKUP_FORCE_FILE_COUNT;
  const backupWarning = !backupForced && pendingBackupFiles >= BACKUP_WARN_FILE_COUNT;
  const backupAutoFileCount = backupPending?.autoFileCount ?? null;
  // A running backup is already bringing the number down, so it lifts the limit.
  const uploadDisabled = backupForced && !backupRunning;
  const backupLimitTitle = uploadDisabled
    ? 'Сначала сделайте резервную копию — незабекопанных файлов уже слишком много'
    : undefined;

  // Share modal
  const [shareFolderContext, setShareFolderContext] = useState<DriveItem | null>(null);
  const [shareFolderTtl, setShareFolderTtl] = useState('1d');
  const [shareFolderUrl, setShareFolderUrl] = useState<string | null>(null);
  const [shareFolderLoading, setShareFolderLoading] = useState(false);
  const [shareFolderCopied, setShareFolderCopied] = useState(false);
  const [shareFolderError, setShareFolderError] = useState<string | null>(null);

  const [createFolderOpen, setCreateFolderOpen] = useState(false);
  const [fabOpen, setFabOpen] = useState(false);
  const [favoriteIds, setFavoriteIds] = useState<Set<number>>(new Set());
  const [dragOverFolderId, setDragOverFolderId] = useState<number | null>(null);

  // Metadata form
  const [metaForm, setMetaForm] = useState({ description: '', author: '', year: '', coverUrl: '', filename: '', tags: '' });

  const [canShare, setCanShare] = useState<boolean>(false);

  useEffect(() => {
    fetch('/api/auth')
      .then(r => r.json())
      .then(data => {
        setCanShare(data.canShare === true);
      })
      .catch(() => setCanShare(false));
  }, []);

  // Stars for the disk on screen. Without a disk the list was the union of every
  // disk's ids, so a file here lit up because a different file elsewhere shared
  // its id — and it was never re-read when the disk changed.
  useEffect(() => {
    if (!selectedGroupId) return;
    let cancelled = false;
    fetch(`/api/favorites?groupId=${encodeURIComponent(selectedGroupId)}`)
      .then(r => (r.ok ? r.json() : { ids: [] }))
      .then(d => {
        if (!cancelled) setFavoriteIds(new Set((d.ids || []) as number[]));
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [selectedGroupId]);

  const toggleFavorite = async (item: DriveItem) => {
    const isFav = favoriteIds.has(item.id);
    const action = isFav ? 'remove' : 'add';
    setFavoriteIds(prev => {
      const next = new Set(prev);
      isFav ? next.delete(item.id) : next.add(item.id);
      return next;
    });
    try {
      const res = await fetch('/api/favorites', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, itemId: item.id, groupId: item.groupId ?? selectedGroupId }),
      });
      if (!res.ok) throw new Error();
    } catch {
      setFavoriteIds(prev => {
        const next = new Set(prev);
        isFav ? next.add(item.id) : next.delete(item.id);
        return next;
      });
    }
  };

  const toggleBroken = async (item: DriveItem) => {
    if (item.type !== 'file') return;
    const nextValue = !item.isBroken;
    setItems(prev => prev.map(current => current.id === item.id ? { ...current, isBroken: nextValue } : current));
    try {
      const idsToUpdate = getItemIds(item);
      const res = await fetch('/api/metadata', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids: idsToUpdate, groupId: item.groupId ?? selectedGroupIdRef.current, path: item.path, isBroken: nextValue }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || 'Не удалось обновить отметку');
      }
      pushNotice(nextValue ? 'Файл отмечен как битый' : 'Отметка снята', 'success');
    } catch (e) {
      setItems(prev => prev.map(current => current.id === item.id ? { ...current, isBroken: Boolean(item.isBroken) } : current));
      pushNotice(e instanceof Error ? e.message : 'Не удалось обновить отметку', 'error');
    }
  };

  const fileInputRef = useRef<HTMLInputElement>(null);

  const selectedGroupIdRef = useRef(selectedGroupId);
  useEffect(() => { selectedGroupIdRef.current = selectedGroupId; }, [selectedGroupId]);

  // Everything needed to ask for the next page of the folder currently shown.
  const pageCursor = useRef({ path: '/', search: '', groupId: '', offset: 0, hasMore: false });
  // Which listing request is current. A slower answer for a folder or disk the
  // user has already left used to land last and replace the newer one — under
  // the new breadcrumb, with the page cursor, uploads and new folders now
  // pointing at the wrong place.
  const listRequestRef = useRef(0);

  const fetchItems = useCallback(async (targetPath: string, search: string = '', bustCache: boolean = false, groupId?: string) => {
    const requestId = ++listRequestRef.current;
    setLoading(true);
    try {
      const bustParam = bustCache ? '&bust=true' : '';
      const gid = groupId ?? selectedGroupIdRef.current;
      const groupParam = gid ? `&groupId=${encodeURIComponent(gid)}` : '';
      const res = await fetch(`/api/files?path=${encodeURIComponent(targetPath)}&search=${encodeURIComponent(search)}&limit=${PAGE_SIZE}&offset=0${bustParam}${groupParam}`);
      if (requestId !== listRequestRef.current) return;
      if (res.status === 401) { router.push('/setup'); return; }
      const data = await res.json();
      if (requestId !== listRequestRef.current) return;
      if (!res.ok) throw new Error(data.error);
      if (data.items) {
        setItems(data.items);
        pageCursor.current = {
          path: targetPath,
          search,
          groupId: gid ?? '',
          offset: data.items.length,
          hasMore: Boolean(data.hasMore),
        };
        setHasMoreItems(Boolean(data.hasMore));
        if (data.totalCount !== undefined) setTotalCount(data.totalCount);
        if (data.totalFileCount !== undefined) setTotalFileCount(data.totalFileCount);
        if (data.totalSize !== undefined) setTotalSize(data.totalSize);
        if (data.allPaths) setAllPaths(data.allPaths);
      }
    } catch {
      if (requestId !== listRequestRef.current) return;
      pushNotice('Не удалось загрузить файлы', 'error');
    }
    setLoading(false);
    clearSelection();
  }, [router, pushNotice]);

  // Pull the next page. Appends, so the list the user is already looking at
  // never blinks or reorders.
  const loadMoreItems = useCallback(async () => {
    const cursor = pageCursor.current;
    if (!cursor.hasMore || loadingMoreRef.current) return;
    // A page for the listing on screen only: if the folder changes meanwhile,
    // this answer belongs to the one the user left.
    const requestId = listRequestRef.current;
    loadingMoreRef.current = true;
    setLoadingMore(true);
    try {
      const groupParam = cursor.groupId ? `&groupId=${encodeURIComponent(cursor.groupId)}` : '';
      const res = await fetch(`/api/files?path=${encodeURIComponent(cursor.path)}&search=${encodeURIComponent(cursor.search)}&limit=${PAGE_SIZE}&offset=${cursor.offset}${groupParam}`);
      if (requestId !== listRequestRef.current) return;
      if (res.status === 401) { router.push('/setup'); return; }
      const data = await res.json();
      if (requestId !== listRequestRef.current) return;
      if (data.items?.length) {
        setItems(prev => [...prev, ...data.items]);
        pageCursor.current = { ...cursor, offset: cursor.offset + data.items.length, hasMore: Boolean(data.hasMore) };
      } else {
        pageCursor.current = { ...cursor, hasMore: false };
      }
      setHasMoreItems(Boolean(data.hasMore));
    } catch {
      pushNotice('Не удалось догрузить файлы', 'error');
    } finally {
      loadingMoreRef.current = false;
      setLoadingMore(false);
    }
  }, [router, pushNotice]);

  const fetchColumnItems = useCallback(async (columnIndex: number, targetPath: string, bustCache: boolean = false, groupId?: string) => {
    setColumnPanes(prev => prev.map((pane, idx) => idx === columnIndex ? { ...pane, loading: true } : pane));
    try {
      const bustParam = bustCache ? '&bust=true' : '';
      const gid = groupId ?? selectedGroupIdRef.current;
      const groupParam = gid ? `&groupId=${encodeURIComponent(gid)}` : '';
      // `limit=0`: the whole folder. Without it the server's default page of 100
      // applied, and a column silently showed only the first hundred entries.
      const res = await fetch(`/api/files?path=${encodeURIComponent(targetPath)}&search=${encodeURIComponent('')}&limit=0${bustParam}${groupParam}`);
      if (res.status === 401) { router.push('/setup'); return; }
      const data = await res.json();
      setColumnPanes(prev => prev.map((pane, idx) => idx === columnIndex ? {
        ...pane,
        path: targetPath,
        items: data.items || [],
        loading: false,
      } : pane));
      if (data.totalCount !== undefined) setTotalCount(data.totalCount);
      if (data.totalFileCount !== undefined) setTotalFileCount(data.totalFileCount);
      if (data.totalSize !== undefined) setTotalSize(data.totalSize);
      if (data.allPaths) setAllPaths(data.allPaths);
    } catch {
      setColumnPanes(prev => prev.map((pane, idx) => idx === columnIndex ? { ...pane, loading: false } : pane));
      pushNotice(`Не удалось загрузить папку ${targetPath}`, 'error');
    }
  }, [router, pushNotice]);

  // Load the next page once the end of the list comes into view. The margin
  // starts the request before the user actually reaches the bottom, so the
  // scroll does not stall.
  const loadMoreSentinelRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const sentinel = loadMoreSentinelRef.current;
    if (!sentinel || !hasMoreItems) return;

    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) void loadMoreItems();
    }, { rootMargin: '400px' });

    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [hasMoreItems, loadMoreItems, items.length]);

  // Selection
  const { selectedIds, selectionMode, toggleSelection, handleItemClick, selectAll, clearSelection, handleLongPressStart, handleLongPressCancel } = useFileSelection(items);

  // Audio
  const audio = useAudioPlayer();

  // Text editor
  const textEditor = useTextEditor({
    currentPath,
    groupId: selectedGroupId,
    onSaved: async () => { await fetchItems(currentPath, '', true); },
    pushNotice,
  });

  const switchActiveGroup = (groupId: string) => {
    setSelectedGroupId(groupId);
    setGroupsOpen(false);
    setCurrentPath('/');
    setColumnPanes(prev => prev.map(pane => ({ ...pane, path: '/', items: [], loading: false })));
    setActiveColumnIndex(0);
    fetchItems('/', '', true, groupId);
  };

  // Depends on the stable reset function, not on the whole player: the player
  // object changes with every playback tick, and the keyboard listener below
  // is rebuilt whenever this callback is.
  const { resetAudio } = audio;
  const closeViewer = useCallback(() => {
    resetAudio();
    setViewerContext(null);
  }, [resetAudio]);

  // Keyboard shortcuts
  const modalOpen = Boolean(moveContext || metadataContext || shareFolderContext || createFolderOpen || textEditor.textEditorOpen);
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (viewerContext) closeViewer();
        else if (selectionMode) clearSelection();
        else if (mobileMenuOpen) setMobileMenuOpen(false);
      }
      // Select-all and Delete act on the file list, so not while the user is
      // typing or working in a dialog: Delete in the metadata form used to offer
      // to delete the selected files, and Enter confirmed it.
      if (isTypingTarget(e.target) || modalOpen) return;
      if ((e.ctrlKey || e.metaKey) && e.key === 'a' && !searchQuery) {
        e.preventDefault();
        selectAll();
      }
      if (e.key === 'Delete' && selectedIds.size > 0 && isAdmin) {
        e.preventDefault();
        handleBulkDelete();
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [viewerContext, closeViewer, mobileMenuOpen, selectionMode, selectedIds, searchQuery, selectAll, clearSelection, modalOpen, isAdmin]);

  useEffect(() => {
    if (viewMode === 'columns') return;
    const delayDebounceFn = setTimeout(() => {
      fetchItems(currentPath, searchQuery);
    }, 150);
    return () => clearTimeout(delayDebounceFn);
  }, [currentPath, searchQuery, viewMode, fetchItems]);

  const currentPathRef = useRef(currentPath);
  useEffect(() => {
    currentPathRef.current = currentPath;
    if (viewMode !== 'columns') setUploadCurrentPath(currentPath);
  }, [currentPath, setUploadCurrentPath, viewMode]);

  const viewModeRef = useRef<ViewMode>(viewMode);
  useEffect(() => { viewModeRef.current = viewMode; }, [viewMode]);

  const columnPanesRef = useRef(columnPanes);
  useEffect(() => { columnPanesRef.current = columnPanes; }, [columnPanes]);

  const columnCountRef = useRef(columnCount);
  useEffect(() => { columnCountRef.current = columnCount; }, [columnCount]);

  const activeColumnIndexRef = useRef(activeColumnIndex);
  useEffect(() => { activeColumnIndexRef.current = activeColumnIndex; }, [activeColumnIndex]);

  useEffect(() => {
    if (viewMode !== 'columns') return;
    const uploadPath = columnPanes[activeColumnIndex]?.path || '/';
    setUploadCurrentPath(uploadPath);
  }, [activeColumnIndex, columnPanes, setUploadCurrentPath, viewMode]);

  const searchQueryRef = useRef(searchQuery);
  useEffect(() => { searchQueryRef.current = searchQuery; }, [searchQuery]);

  const itemsRef = useRef(items);
  useEffect(() => { itemsRef.current = items; }, [items]);

  const appendUploadedItem = useCallback((item: DriveItem) => {
    const activeSearch = searchQueryRef.current.trim();
    if (activeSearch) {
      const matchesSearch = item.type === 'folder'
        ? matchesDiskIndexSearch({ type: 'folder', name: item.name || '' }, activeSearch)
        : matchesDiskIndexSearch({
          type: 'file',
          ...(item.filename !== undefined ? { filename: item.filename } : {}),
          ...(item.description !== undefined ? { description: item.description } : {}),
          ...(item.author !== undefined ? { author: item.author } : {}),
          ...(item.year !== undefined ? { year: item.year } : {}),
          ...(item.size !== undefined ? { size: item.size } : {}),
        }, activeSearch);
      if (!matchesSearch) return;
    }

    const alreadyVisible = itemsRef.current.some(existing => existing.id === item.id);
    setItems(prev => (
      alreadyVisible
        ? prev.map(existing => existing.id === item.id ? item : existing)
        : [...prev, item]
    ));
    if (!alreadyVisible) {
      setTotalCount(prev => prev + 1);
      setTotalSize(prev => prev + (item.size || 0));
    }
    setLoading(false);
    clearSelection();
  }, [clearSelection]);

  useEffect(() => {
    return registerRefresh((path, item) => {
      if (viewModeRef.current === 'columns') {
        columnPanesRef.current.slice(0, columnCountRef.current).forEach((pane, index) => {
          if (pane.path === path) {
            if (item) {
              setColumnPanes(prev => prev.map((nextPane, paneIndex) => {
                if (paneIndex !== index) return nextPane;
                const alreadyVisible = nextPane.items.some(existing => existing.id === item.id);
                return {
                  ...nextPane,
                  items: alreadyVisible
                    ? nextPane.items.map(existing => existing.id === item.id ? item : existing)
                    : [...nextPane.items, item],
                  loading: false,
                };
              }));
            } else {
              fetchColumnItems(index, path, true);
            }
          }
        });
      }
      if (path === currentPathRef.current) {
        if (item) {
          appendUploadedItem(item);
        } else {
          fetchItems(currentPathRef.current, searchQueryRef.current, true);
        }
      }
    });
  }, [registerRefresh, fetchItems, fetchColumnItems, appendUploadedItem]);

  useEffect(() => {
    if (viewMode !== 'columns') return;
    columnPanes.slice(0, columnCount).forEach((pane, index) => {
      fetchColumnItems(index, pane.path, true);
    });
  }, [selectedGroupId, viewMode, columnCount, fetchColumnItems]);

  // Drag-drop
  const blockUploadForBackupIfNeeded = useCallback(() => {
    if (backupRunning) return false;
    if (backupForced) {
      pushNotice(`Сначала сделайте резервную копию: не забекопано ${pendingBackupFiles} файлов`, 'error');
      router.push('/backup');
      return true;
    }
    if (backupWarning && backupAutoFileCount === null) {
      pushNotice(`Пора сделать резервную копию: не забекопано ${pendingBackupFiles} файлов`, 'info');
    }
    return false;
  }, [backupAutoFileCount, backupForced, backupRunning, backupWarning, pendingBackupFiles, pushNotice, router]);

  const onDroppedFiles = useCallback((files: File[]) => {
    if (blockUploadForBackupIfNeeded()) return;
    const group = groups.find(g => g.id === selectedGroupIdRef.current);
    if (group?.isUploadBlocked) {
      pushNotice('Эта группа заполнена. Выберите другую группу для загрузки.', 'error');
      return;
    }
    const targetPath = viewModeRef.current === 'columns'
      ? (columnPanesRef.current[activeColumnIndexRef.current]?.path || '/')
      : currentPathRef.current;
    enqueueFiles(files, targetPath, selectedGroupIdRef.current);
  }, [blockUploadForBackupIfNeeded, enqueueFiles, groups, pushNotice]);
  const { isDragging, setIsDragging } = useDriveDragDrop({ onFiles: onDroppedFiles, itemsRef, disabled: isAdmin === false });

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;
    if (blockUploadForBackupIfNeeded()) {
      if (fileInputRef.current) fileInputRef.current.value = '';
      return;
    }
    if (selectedGroup?.isUploadBlocked) {
      pushNotice('Эта группа заполнена. Выберите другую группу для загрузки.', 'error');
      if (fileInputRef.current) fileInputRef.current.value = '';
      return;
    }
    const uploadPath = viewMode === 'columns'
      ? (columnPanes[activeColumnIndex]?.path || '/')
      : currentPath;
    enqueueFiles(Array.from(files), uploadPath, selectedGroupId);
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const handleCreateFolder = () => setCreateFolderOpen(true);

  const handleCreateFolderConfirm = async (input: string) => {
    setCreateFolderOpen(false);
    const folders = parseFolderInput(input);
    if (folders.length === 0) return;

    const errors: string[] = [];
    const basePath = viewMode === 'columns'
      ? (columnPanes[activeColumnIndex]?.path || '/')
      : currentPath;
    for (const { name, parent } of folders) {
      const folderPath = parent
        ? (basePath === '/' ? `/${parent}` : `${basePath}/${parent}`)
        : basePath;
      try {
        const res = await fetch("/api/create-folder", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name, path: folderPath, groupId: selectedGroupIdRef.current }),
        });
        if (!res.ok) {
          const data = await res.json().catch(() => ({})) as { error?: string; code?: string };
          // `parent/child` names the parent so the child has somewhere to go; a
          // parent that is already there is what the user wanted, not an error.
          const isExistingParent = data.code === 'FOLDER_EXISTS'
            && folders.some(entry => entry.parent === (parent ? `${parent}/${name}` : name));
          if (!isExistingParent) errors.push(data.error ?? `Не удалось создать папку "${name}"`);
        }
      } catch (e) {
        errors.push(e instanceof Error ? e.message : `Не удалось создать папку "${name}"`);
      }
    }

    if (viewMode === 'columns') {
      await refreshVisibleColumnsForPaths([basePath]);
    } else {
      await fetchItems(currentPath, '', true);
    }

    if (errors.length === 0) {
      const count = folders.length;
      pushNotice(count === 1 ? `Папка "${folders[0]?.name}" создана` : `Создано папок: ${count}`, 'success');
    } else {
      errors.forEach(msg => pushNotice(msg, 'error'));
    }
  };

  const handleDelete = async (item: DriveItem, force = false) => {
    if (!force && !confirm("Вы уверены, что хотите удалить этот элемент?")) return;
    try {
      const idsToDelete = getItemIds(item);
      const res = await fetch("/api/delete", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ids: idsToDelete, force, groupId: item.groupId ?? selectedGroupIdRef.current }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        if (data.error === 'folder_not_empty') {
          if (confirm(`Папка содержит ${data.childCount} ${pluralRu(data.childCount, ['элемент', 'элемента', 'элементов'])}. Удалить всё содержимое?`)) {
            await handleDelete(item, true);
          }
          return;
        }
        throw new Error(data.error || 'Не удалось удалить');
      }
      setItems((prev) => prev.filter((i) => i.id !== item.id));
      pushNotice(`"${item.filename || item.name}" перемещён в корзину`, 'success');
    } catch (e) {
      pushNotice(e instanceof Error ? e.message : 'Не удалось удалить', 'error');
    }
  };

  const isFolderNonEmpty = (item: DriveItem): boolean => {
    if (item.type !== 'folder') return false;
    if ((item.fileCount ?? 0) > 0) return true;
    const folderFullPath = item.path === '/' ? `/${item.name}` : `${item.path}/${item.name}`;
    return allPaths.some(p => p.startsWith(folderFullPath + '/'));
  };

  const refreshVisibleColumnsForPaths = useCallback(async (paths: string[]) => {
    const targetPaths = new Set(paths);
    const panes = columnPanesRef.current.slice(0, columnCountRef.current);
    await Promise.all(panes.map((pane, index) => (
      targetPaths.has(pane.path) ? fetchColumnItems(index, pane.path, true) : Promise.resolve()
    )));
  }, [fetchColumnItems]);

  const executeMoveItems = async (itemsToMove: DriveItem[], newPath: string): Promise<boolean> => {
    try {
      if (itemsToMove.length === 0) return false;
      const nonEmptyFolder = itemsToMove.find(i => i.type === 'folder' && isFolderNonEmpty(i));
      if (nonEmptyFolder) {
        pushNotice(`Невозможно переместить папку "${nonEmptyFolder.name}", которая содержит файлы или другие папки`, 'error');
        return false;
      }
      const hasInvalidMove = itemsToMove.some(item => {
        if (item.type !== 'folder') return false;
        const folderPath = item.path === '/' ? `/${item.name}` : `${item.path}/${item.name}`;
        return newPath === folderPath || newPath.startsWith(folderPath + '/');
      });
      if (hasInvalidMove) {
        pushNotice("Невозможно переместить папку в саму себя или в подпапку", 'error');
        return false;
      }
      const ids = itemsToMove.map(item => item.id);
      const sourcePaths = [...new Set(itemsToMove.map(item => item.path))];
      if (sourcePaths.length === 1 && sourcePaths[0] === newPath) {
        pushNotice('Элементы уже находятся в этой папке', 'error');
        return false;
      }
      for (const item of itemsToMove) {
        const filename = item.type === 'folder' ? item.name : item.filename;
        const itemIds = getItemIds(item);
        const res = await fetch("/api/move", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ids: itemIds, filename, newPath, groupId: selectedGroupIdRef.current }),
        });
        if (!res.ok) {
          const data = await res.json().catch(() => ({}));
          throw new Error(data.error || 'Не удалось переместить');
        }
      }
      const movedIds = new Set(ids);
      if (sourcePaths.includes(currentPathRef.current) || currentPathRef.current === newPath) {
        await fetchItems(currentPathRef.current, searchQueryRef.current, true);
      } else {
        setItems(prev => prev.filter(i => !movedIds.has(i.id)));
      }
      await refreshVisibleColumnsForPaths([...sourcePaths, newPath]);
      pushNotice(`${itemsToMove.length} ${pluralRu(itemsToMove.length, ['элемент', 'элемента', 'элементов'])} перемещено в ${newPath}`, 'success');
      return true;
    } catch (e) {
      pushNotice(e instanceof Error ? e.message : 'Не удалось переместить некоторые элементы. Попробуйте снова.', 'error');
      return false;
    }
  };

  const executeBulkMove = async (ids: number[], newPath: string) => {
    const itemsToMove = items.filter(i => ids.includes(i.id));
    return executeMoveItems(itemsToMove, newPath);
  };

  const findItemsForMovePayload = (ids: number[], sourcePath: string): DriveItem[] => {
    const fromColumns = columnPanesRef.current
      .filter(pane => pane.path === sourcePath)
      .flatMap(pane => pane.items)
      .filter(item => ids.includes(item.id));
    if (fromColumns.length > 0) return fromColumns;
    return itemsRef.current.filter(item => ids.includes(item.id));
  };

  const getFolderFullPath = (folder: DriveItem) => (
    folder.path === '/' ? `/${folder.name}` : `${folder.path}/${folder.name}`
  );

  const parseInternalDragPayload = (e: React.DragEvent): { ids: number[]; type: string; sourcePath?: string } | null => {
    const dataStr = e.dataTransfer.getData('application/x-unlimidrive-items');
    if (!dataStr) return null;
    try {
      const payload = JSON.parse(dataStr);
      if (!Array.isArray(payload.ids)) return null;
      return payload;
    } catch {
      return null;
    }
  };

  const executeMove = async (newPath: string) => {
    if (!moveContext) return;
    if (isBulkMoveContext(moveContext)) {
      const moved = await executeBulkMove(moveContext.ids, newPath);
      if (moved !== false) setMoveContext(null);
      return;
    }
    const moved = await executeMoveItems([moveContext], newPath);
    if (moved) {
      setMoveContext(null);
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
      tags: (item.tags || []).join(', '),
    });
  };

  const saveMetadata = async () => {
    if (!metadataContext) return;
    try {
      const idsToUpdate = getItemIds(metadataContext);
      const res = await fetch("/api/metadata", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ids: idsToUpdate, groupId: metadataContext.groupId ?? selectedGroupIdRef.current, path: metadataContext.path, ...metaForm, tags: metaForm.tags.split(',').map(tag => tag.trim()).filter(Boolean) }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || 'Не удалось сохранить');
      }
      setMetadataContext(null);
      await fetchItems(currentPath, '', true);
      pushNotice('Метаданные сохранены', 'success');
    } catch (e) {
      pushNotice(e instanceof Error ? e.message : 'Не удалось сохранить метаданные', 'error');
    }
  };

  /**
   * Opens a folder. `parentPath` is the folder's own location: search results
   * come from anywhere on the disk, and building the path from the folder being
   * viewed sent `/a/b/docs`, clicked from the root, to an empty `/docs`.
   */
  const navigateTo = (folderName: string, parentPath: string = currentPath) => {
    setSearchQuery('');
    const newPath = parentPath === '/' ? `/${folderName}` : `${parentPath}/${folderName}`;
    setCurrentPath(newPath);
  };

  const navigateUp = (steps: number) => {
    setSearchQuery('');
    const parts = currentPath.split('/').filter(Boolean);
    const newParts = parts.slice(0, parts.length - steps);
    setCurrentPath('/' + newParts.join('/'));
  };

  const goToRoot = () => {
    if (viewMode === 'columns') handleColumnPathChange(activeColumnIndex, '/');
    else { setCurrentPath('/'); setSearchQuery(''); }
  };

  // The disk the item was listed from goes into the download URL. List items
  // carry it already; the fallback covers one that somehow arrived without it,
  // which /api/stream would otherwise look up on the default disk.
  const withItemDisk = (item: DriveItem): DriveItem => (
    item.groupId !== undefined || !selectedGroupIdRef.current
      ? item
      : { ...item, groupId: selectedGroupIdRef.current }
  );

  const handleDownload = (item: DriveItem) => {
    if (item.type === 'folder') return;
    downloadToBrowser(withItemDisk(item));
  };

  const formatDate = (timestamp: number) => {
    if (!timestamp) return 'Неизвестная дата';
    const date = new Date(timestamp * 1000);
    return date.toLocaleDateString() + ' ' + date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  };

  // Drag & drop internal file moves
  const handleDragStart = (e: React.DragEvent, item: DriveItem) => {
    const itemsToDrag = selectedIds.has(item.id) ? items.filter(i => selectedIds.has(i.id)) : [item];
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('application/x-unlimidrive-items', JSON.stringify({
      ids: itemsToDrag.map(i => i.id), type: 'internal-move', sourcePath: currentPath,
    }));
    const dragImage = document.createElement('div');
    dragImage.className = styles['dragPreview'] ?? '';
    dragImage.textContent = itemsToDrag.length > 1 ? `${itemsToDrag.length} элементов` : (item.filename || item.name || 'Элемент');
    document.body.appendChild(dragImage);
    e.dataTransfer.setDragImage(dragImage, 0, 0);
    setTimeout(() => document.body.removeChild(dragImage), 0);
  };

  const handleFolderDragOver = (e: React.DragEvent, targetFolder: DriveItem) => {
    if (targetFolder.type !== 'folder') return;
    if (!e.dataTransfer.types.includes('application/x-unlimidrive-items')) return;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = 'move';
    setDragOverFolderId(targetFolder.id);
  };

  const handleFolderDragEnter = (e: React.DragEvent, targetFolder: DriveItem) => {
    if (targetFolder.type !== 'folder') return;
    if (!e.dataTransfer.types.includes('application/x-unlimidrive-items')) return;
    e.preventDefault();
    e.stopPropagation();
    setDragOverFolderId(targetFolder.id);
  };

  const handleFolderDragLeave = (e: React.DragEvent, targetFolder: DriveItem) => {
    if (targetFolder.type !== 'folder') return;
    if (!e.dataTransfer.types.includes('application/x-unlimidrive-items')) return;
    const nextTarget = e.relatedTarget instanceof Node ? e.relatedTarget : null;
    if (nextTarget && e.currentTarget.contains(nextTarget)) return;
    setDragOverFolderId(current => current === targetFolder.id ? null : current);
  };

  const handleFolderDrop = async (e: React.DragEvent, targetFolder: DriveItem) => {
    const payload = parseInternalDragPayload(e);
    if (!payload) return;
    e.preventDefault();
    e.stopPropagation();
    const { ids, type, sourcePath = currentPath } = payload;
    if (type !== 'internal-move') return;
    const targetPath = getFolderFullPath(targetFolder);
    const itemsToMove = findItemsForMovePayload(ids, sourcePath);
    await executeMoveItems(itemsToMove, targetPath);
    clearSelection();
  };

  const handleColumnPathChange = (columnIndex: number, path: string) => {
    setActiveColumnIndex(columnIndex);
    fetchColumnItems(columnIndex, path, true);
  };

  const navigateColumnToFolder = (columnIndex: number, folder: DriveItem) => {
    if (folder.type !== 'folder') return;
    handleColumnPathChange(columnIndex, getFolderFullPath(folder));
  };

  const navigateColumnUp = (columnIndex: number) => {
    const pane = columnPanesRef.current[columnIndex];
    if (!pane || pane.path === '/') return;
    const parts = pane.path.split('/').filter(Boolean);
    const nextPath = parts.length <= 1 ? '/' : `/${parts.slice(0, -1).join('/')}`;
    handleColumnPathChange(columnIndex, nextPath);
  };

  const handleColumnDragStart = (e: React.DragEvent, item: DriveItem, sourcePath: string) => {
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('application/x-unlimidrive-items', JSON.stringify({
      ids: [item.id], type: 'internal-move', sourcePath,
    }));
    const dragImage = document.createElement('div');
    dragImage.className = styles['dragPreview'] ?? '';
    dragImage.textContent = item.filename || item.name || 'Элемент';
    document.body.appendChild(dragImage);
    e.dataTransfer.setDragImage(dragImage, 0, 0);
    setTimeout(() => document.body.removeChild(dragImage), 0);
  };

  const handleColumnDragOver = (e: React.DragEvent, columnIndex: number) => {
    if (!e.dataTransfer.types.includes('application/x-unlimidrive-items')) return;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = 'move';
    setDragOverColumnIndex(columnIndex);
  };

  const handleColumnDragLeave = (e: React.DragEvent, columnIndex: number) => {
    if (!e.dataTransfer.types.includes('application/x-unlimidrive-items')) return;
    const nextTarget = e.relatedTarget instanceof Node ? e.relatedTarget : null;
    if (nextTarget && e.currentTarget.contains(nextTarget)) return;
    setDragOverColumnIndex(current => current === columnIndex ? null : current);
  };

  const handleColumnDrop = async (e: React.DragEvent, targetPath: string, columnIndex: number) => {
    const payload = parseInternalDragPayload(e);
    if (!payload || payload.type !== 'internal-move') return;
    e.preventDefault();
    e.stopPropagation();
    setDragOverColumnIndex(null);
    const sourcePath = payload.sourcePath || currentPathRef.current;
    const itemsToMove = findItemsForMovePayload(payload.ids, sourcePath);
    const moved = await executeMoveItems(itemsToMove, targetPath);
    if (moved) setActiveColumnIndex(columnIndex);
    clearSelection();
  };

  const handleColumnFolderDrop = async (e: React.DragEvent, targetFolder: DriveItem, columnIndex: number) => {
    const payload = parseInternalDragPayload(e);
    if (!payload || payload.type !== 'internal-move') return;
    e.preventDefault();
    e.stopPropagation();
    setDragOverFolderId(null);
    setDragOverColumnIndex(null);
    const sourcePath = payload.sourcePath || currentPathRef.current;
    const itemsToMove = findItemsForMovePayload(payload.ids, sourcePath);
    const moved = await executeMoveItems(itemsToMove, getFolderFullPath(targetFolder));
    if (moved) setActiveColumnIndex(columnIndex);
    clearSelection();
  };

  const handleBulkDelete = async (force = false) => {
    const count = selectedIds.size;
    if (!force && !confirm(`Вы уверены, что хотите удалить ${count} элемент${count > 1 ? 'ов' : ''}?`)) return;
    try {
      const itemsToDelete = items.filter(i => selectedIds.has(i.id));
      const allIds: number[] = [];
      for (const item of itemsToDelete) allIds.push(...getItemIds(item));
      const res = await fetch("/api/delete", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ids: allIds, force, groupId: selectedGroupIdRef.current }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        if (data.error === 'folder_not_empty') {
          if (confirm(`Выбранные папки содержат ${data.childCount} ${pluralRu(data.childCount, ['элемент', 'элемента', 'элементов'])}. Удалить всё содержимое?`)) {
            await handleBulkDelete(true);
          }
          return;
        }
        throw new Error(data.error || 'Не удалось удалить');
      }
      setItems(prev => prev.filter(i => !selectedIds.has(i.id)));
      clearSelection();
      pushNotice(`${count} ${pluralRu(count, ['элемент', 'элемента', 'элементов'])} перемещено в корзину`, 'success');
    } catch (e) {
      pushNotice(e instanceof Error ? e.message : 'Не удалось удалить некоторые элементы. Попробуйте снова.', 'error');
    }
  };

  const handleBulkDownload = async () => {
    const itemsToDownload = items.filter(i => selectedIds.has(i.id) && i.type === 'file');
    if (itemsToDownload.length === 0) {
      pushNotice('Не выбрано файлов для скачивания', 'error');
      return;
    }
    // Cleared first: the downloads are paced a second apart, and the toolbar
    // should not sit there for the whole run inviting a second click.
    clearSelection();
    if (itemsToDownload.length > 1) {
      pushNotice(`Скачивание ${itemsToDownload.length} ${pluralRu(itemsToDownload.length, ['файла', 'файлов', 'файлов'])} начнётся по очереди`, 'info');
    }
    await downloadManyToBrowser(itemsToDownload.map(withItemDisk));
  };

  const openBulkMoveModal = () => setMoveContext({ type: 'bulk', ids: Array.from(selectedIds) });

  const openShareFolderModal = useCallback((item: DriveItem) => {
    setShareFolderContext(item);
    setShareFolderTtl('1d');
    setShareFolderUrl(null);
    setShareFolderCopied(false);
    setShareFolderError(null);
  }, []);

  const generateFolderShareLink = useCallback(async () => {
    if (!shareFolderContext) return;
    setShareFolderLoading(true);
    setShareFolderUrl(null);
    setShareFolderError(null);
    try {
      const isFile = shareFolderContext.type === 'file';
      const folderPath = isFile
        ? shareFolderContext.path
        : (shareFolderContext.path === '/' ? `/${shareFolderContext.name}` : `${shareFolderContext.path}/${shareFolderContext.name}`);
      const res = await fetch(isFile ? '/api/share/file' : '/api/share/folder', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(isFile
          ? { fileId: shareFolderContext.id, groupId: selectedGroupId, ttl: shareFolderTtl }
          : { folderPath, groupId: selectedGroupId, ttl: shareFolderTtl }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Ошибка');
      const url = isFile
        ? `${window.location.origin}/api/share/file/${shareFolderContext.id}?token=${encodeURIComponent(data.token)}`
        : `${window.location.origin}/api/share/folder/${folderPath.replace(/^\//, '').split('/').map(encodeURIComponent).join('/')}?token=${encodeURIComponent(data.token)}`;
      setShareFolderUrl(url);
    } catch (e) {
      const message = e instanceof Error ? e.message : 'Ошибка генерации ссылки';
      setShareFolderError(message);
      pushNotice(message, 'error');
    } finally {
      setShareFolderLoading(false);
    }
  }, [shareFolderContext, shareFolderTtl, selectedGroupId, pushNotice]);

  const copyShareFolder = () => {
    if (!shareFolderUrl) return;
    navigator.clipboard.writeText(shareFolderUrl)
      .then(() => {
        setShareFolderCopied(true);
        pushNotice(shareFolderContext?.type === 'file' ? 'Публичный файл скопирован' : 'Публичная папка скопирована', 'success');
        setTimeout(() => setShareFolderCopied(false), 2000);
      })
      .catch(() => {
        // Clipboard API failed — the URL remains visible in the modal for manual copying
        setShareFolderError('Не удалось скопировать ссылку автоматически. Скопируйте её вручную.');
      });
  };

  const getFileIcon = (item: DriveItem) => {
    const iconSize = viewMode === 'grid' ? 64 : 24;
    if (item.type === 'folder') return <Folder size={iconSize} fill="currentColor" />;
    if (item.coverUrl) return <img src={item.coverUrl} className={styles['fileCover']} alt="Cover" />;
    if (isDjvuFile(item.filename, item.mimeType)) return <BookOpen size={iconSize} />;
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
    if (item.filename) {
      const ext = item.filename.split('.').pop()?.toLowerCase();
      if (['pdf', 'doc', 'docx', 'txt'].includes(ext || '')) return <FileText size={iconSize} />;
      if (['jpg', 'jpeg', 'png', 'gif', 'webp'].includes(ext || '')) return <ImageIcon size={iconSize} />;
      if (['epub', 'mobi', 'fb2', 'djvu', 'djv'].includes(ext || '')) return <BookOpen size={iconSize} />;
      if (['xls', 'xlsx', 'csv'].includes(ext || '')) return <FileSpreadsheet size={iconSize} />;
      if (['zip', 'rar', '7z', 'tar', 'gz'].includes(ext || '')) return <FileArchive size={iconSize} />;
      if (['mp4', 'mkv', 'avi', 'mov'].includes(ext || '')) return <FileVideo size={iconSize} />;
      if (['mp3', 'wav', 'ogg', 'flac'].includes(ext || '')) return <FileAudio size={iconSize} />;
      if (['html', 'css', 'js', 'ts', 'jsx', 'tsx'].includes(ext || '')) return <FileCode size={iconSize} />;
    }
    return <LucideFileIcon size={iconSize} />;
  };

  const breadcrumbs = currentPath.split('/').filter(Boolean);
  const rootIsCurrent = viewMode !== 'columns' && currentPath === '/' && !searchQuery;
  const visibleColumnPanes = columnPanes.slice(0, columnCount);
  const sortedPaths = [...new Set(['/', ...allPaths, ...visibleColumnPanes.map(pane => pane.path)])].sort((a, b) => {
    if (a === '/') return -1;
    if (b === '/') return 1;
    return a.localeCompare(b);
  });

  const renderColumnPane = (pane: ColumnPane, index: number) => (
    <section
      key={pane.id}
      className={styles['columnPane']}
      data-active={activeColumnIndex === index || undefined}
      data-drop-active={dragOverColumnIndex === index || undefined}
      onClick={() => setActiveColumnIndex(index)}
      onDragOver={(e) => handleColumnDragOver(e, index)}
      onDragLeave={(e) => handleColumnDragLeave(e, index)}
      onDrop={(e) => handleColumnDrop(e, pane.path, index)}
    >
      <div className={styles['columnPaneHeader']}>
        <button
          className={styles['columnIconBtn']}
          onClick={(e) => { e.stopPropagation(); navigateColumnUp(index); }}
          disabled={pane.path === '/'}
          title="На уровень выше"
          aria-label="На уровень выше"
        >
          <ChevronLeft size={16} />
        </button>
        <select
          className={styles['columnPathSelect']}
          value={pane.path}
          onChange={(e) => handleColumnPathChange(index, e.target.value)}
          onClick={(e) => e.stopPropagation()}
          title="Папка колонки"
          aria-label="Папка колонки"
        >
          {sortedPaths.map(path => <option key={path} value={path}>{path}</option>)}
        </select>
      </div>
      <div className={styles['columnList']}>
        {pane.loading ? (
          <div className={styles['columnState']}>Загрузка...</div>
        ) : pane.items.length === 0 ? (
          <div className={styles['columnState']}>Папка пуста</div>
        ) : (
          pane.items.map(item => (
            <div
              key={`${pane.id}-${item.id}`}
              className={styles['columnRow']}
              draggable
              onDragStart={(e) => handleColumnDragStart(e, item, pane.path)}
              onDragOver={(e) => handleFolderDragOver(e, item)}
              onDragEnter={(e) => handleFolderDragEnter(e, item)}
              onDragLeave={(e) => handleFolderDragLeave(e, item)}
              onDrop={(e) => {
                if (item.type === 'folder') handleColumnFolderDrop(e, item, index);
              }}
              data-drag-over={dragOverFolderId === item.id || undefined}
              onClick={(e) => {
                e.stopPropagation();
                setActiveColumnIndex(index);
                if (item.type === 'folder') navigateColumnToFolder(index, item);
                else if (item.mimeType?.startsWith('text/')) textEditor.openTextFileEditor(item);
                else setViewerContext(item);
              }}
            >
              <div className={item.type === 'folder' ? styles['columnFolderIcon'] : styles['columnFileIcon']}>
                {getFileIcon(item)}
              </div>
              <div className={styles['columnItemInfo']}>
                <div className={styles['columnItemName']}>{item.type === 'folder' ? item.name : item.filename}</div>
                <div className={styles['columnItemMeta']}>
                  {item.type === 'folder'
                    ? `${item.fileCount ?? 0} ${pluralRu((item.fileCount ?? 0), ['файл', 'файла', 'файлов'])} · ${formatSize(item.folderSize ?? 0)}`
                    : `${formatSize(item.size || 0)} · ${formatDate(item.date)}`}
                </div>
              </div>
            </div>
          ))
        )}
      </div>
    </section>
  );

  return (
    <div className={styles['container']}>
      {mobileMenuOpen && <div className={styles['mobileMenuOverlay']} onClick={() => setMobileMenuOpen(false)} />}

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

      <div className={`${styles['main']} ${sidebarCollapsed ? styles['mainExpanded'] : ''}`}>
        <div className={styles['header']}>
          <button className={styles['hamburgerBtn']} onClick={() => setMobileMenuOpen(!mobileMenuOpen)} title="Открыть меню" aria-label="Открыть меню" aria-expanded={mobileMenuOpen}>
            <Menu size={24} />
          </button>
          <div className={styles['searchBar']}>
            <input
              type="text"
              placeholder="Поиск файлов по названию, автору, году, размеру..."
              aria-label="Поиск файлов"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
            />
          </div>
          <div className={styles['headerActions']}>
            <div className={styles['viewToggle']} role="group" aria-label="Вид списка">
              <button className={`${styles['viewBtn']} ${viewMode === 'grid' ? styles['active'] : ''}`} onClick={() => setViewMode('grid')} title="Сетка" aria-label="Сетка" aria-pressed={viewMode === 'grid'}><LayoutGrid size={18} /></button>
              <button className={`${styles['viewBtn']} ${viewMode === 'list' ? styles['active'] : ''}`} onClick={() => setViewMode('list')} title="Список" aria-label="Список" aria-pressed={viewMode === 'list'}><List size={18} /></button>
              <button
                className={`${styles['viewBtn']} ${viewMode === 'columns' ? styles['active'] : ''}`}
                onClick={() => {
                  setViewMode('columns');
                  setColumnPanes(prev => prev.map((pane, idx) => idx === 0 ? { ...pane, path: currentPath } : pane));
                  setActiveColumnIndex(0);
                }}
                title="Колонки"
                aria-label="Колонки"
                aria-pressed={viewMode === 'columns'}
              >
                <Columns3 size={18} />
              </button>
            </div>
            <div className={styles['totalCount']}>Всего: {totalFileCount} файлов · {formatSize(totalSize)}</div>
            <ThemeToggle />
            {isAdmin && (
              <>
                <button className={styles['newTextBtn']} onClick={textEditor.openTextEditor} disabled={uploadDisabled} title={backupLimitTitle}>
                  <Plus size={18} /> Новый текст
                </button>
                <button className={styles['newFolderBtn']} onClick={handleCreateFolder}>
                  <FolderPlus size={18} /> Новая папка
                </button>
                <input type="file" multiple ref={fileInputRef} onChange={handleFileUpload} className={styles['uploadInput']} disabled={uploadDisabled} aria-label="Выбрать файлы для загрузки" />
                <button className={styles['uploadBtn']} onClick={() => fileInputRef.current?.click()} disabled={uploadDisabled} title={backupLimitTitle}>
                  <Upload size={18} /> Загрузить файлы
                </button>
              </>
            )}
          </div>
        </div>

        <div className={styles['content']}>
          {backupRunning && (
            <div className={styles['backupBanner']}>
              <Loader2 size={16} className={styles['spin']} />
              <span>Идёт резервное копирование. Загружать файлы можно: новые попадут в следующую копию.</span>
            </div>
          )}
          {/* Backups are an admin job — /backup is admin-only, so a regular user
              can act on none of this and would just see a warning they cannot
              clear, plus a link that bounces them back to the drive. */}
          {isAdmin && !backupRunning && (backupWarning || backupForced) && (
            <div className={`${styles['backupBanner']} ${backupForced ? styles['backupBannerCritical'] : styles['backupBannerWarning']}`}>
              <AlertTriangle size={16} />
              <span>
                {backupForced
                  ? `Не забекопано ${pendingBackupFiles} файлов (${formatSize(pendingBackupBytes)}). Новые загрузки заблокированы, пока не сделаете резервную копию.`
                  : `Не забекопано ${pendingBackupFiles} файлов (${formatSize(pendingBackupBytes)}). ${backupAutoFileCount !== null
                      ? `Копия начнётся сама, когда их станет ${backupAutoFileCount}.`
                      : `Сделайте резервную копию до ${BACKUP_FORCE_FILE_COUNT}, чтобы загрузки не остановились.`}`}
              </span>
              <Link href="/backup" className={styles['backupBannerAction']}>Открыть бекап</Link>
            </div>
          )}
          <div className={styles['contentHeader']}>
            {/* Spans that act as buttons, so they get the role, a tab stop and
                Enter/Space — a keyboard user could not leave a deep folder
                through the path at all. The look is unchanged. */}
            <div className={styles['breadcrumb']} role="navigation" aria-label="Путь к папке">
              <span
                role={rootIsCurrent ? undefined : 'button'}
                tabIndex={rootIsCurrent ? undefined : 0}
                onClick={goToRoot}
                onKeyDown={rootIsCurrent ? undefined : activateOnKey(goToRoot)}
                aria-current={rootIsCurrent ? 'page' : undefined}
                className={rootIsCurrent ? styles['active'] : ''}
              >
                Мой диск
              </span>
              {viewMode === 'columns' ? (
                <div style={{ display: 'flex', alignItems: 'center' }}>
                  <ChevronRight size={20} style={{ margin: '0 8px', color: 'var(--md-sys-color-outline)' }} />
                  <span className={styles['active']}>Колонки</span>
                </div>
              ) : searchQuery ? (
                <div style={{ display: 'flex', alignItems: 'center' }}>
                  <ChevronRight size={20} style={{ margin: '0 8px', color: 'var(--md-sys-color-outline)' }} />
                  <span className={styles['active']}>Результаты поиска</span>
                </div>
              ) : (
                breadcrumbs.map((crumb, idx) => {
                  const isCurrent = idx === breadcrumbs.length - 1;
                  const goUp = () => navigateUp(breadcrumbs.length - 1 - idx);
                  return (
                    <div key={idx} style={{ display: 'flex', alignItems: 'center' }}>
                      <ChevronRight size={20} style={{ margin: '0 8px', color: 'var(--md-sys-color-outline)' }} aria-hidden="true" />
                      <span
                        role={isCurrent ? undefined : 'button'}
                        tabIndex={isCurrent ? undefined : 0}
                        onClick={goUp}
                        onKeyDown={isCurrent ? undefined : activateOnKey(goUp)}
                        aria-current={isCurrent ? 'page' : undefined}
                        className={isCurrent ? styles['active'] : ''}
                      >
                        {crumb}
                      </span>
                    </div>
                  );
                })
              )}
            </div>
            {viewMode === 'columns' && (
              <div className={styles['columnControls']}>
                <button
                  className={`${styles['columnCountBtn']} ${columnCount === 2 ? styles['active'] : ''}`}
                  onClick={() => setColumnCount(2)}
                  title="Две колонки"
                  aria-label="Две колонки"
                  aria-pressed={columnCount === 2}
                >
                  2
                </button>
                <button
                  className={`${styles['columnCountBtn']} ${columnCount === 3 ? styles['active'] : ''}`}
                  onClick={() => setColumnCount(3)}
                  title="Три колонки"
                  aria-label="Три колонки"
                  aria-pressed={columnCount === 3}
                >
                  3
                </button>
              </div>
            )}
          </div>

          {viewMode === 'columns' ? (
            <div className={styles['columnsView']} data-columns={columnCount}>
              {visibleColumnPanes.map(renderColumnPane)}
            </div>
          ) : loading ? (
            <div style={{ padding: '40px', color: 'var(--md-sys-color-on-surface-variant)' }}>Загрузка файлов...</div>
          ) : items.length === 0 ? (
            <div style={{ padding: '40px', color: 'var(--md-sys-color-on-surface-variant)' }}>
              {searchQuery ? "Файлы не найдены." : "Папка пуста."}
            </div>
          ) : (
            <div className={viewMode === 'grid' ? styles['fileGrid'] : styles['fileList']}>
              {items.map((item) => (
                <div
                  key={item.id}
                  className={(viewMode === 'grid' ? styles['fileCard'] : styles['fileListRow']) + ` ${styles['animate-fade-in']}`}
                  onClick={(e) => {
                    if (handleItemClick(item.id, e)) return;
                    if (selectionMode) { e.stopPropagation(); toggleSelection(item.id); }
                    else {
                      if (item.type === 'folder') navigateTo(item.name!, item.path);
                      else if (item.mimeType?.startsWith('text/')) textEditor.openTextFileEditor(item);
                      else setViewerContext(item);
                    }
                  }}
                  onTouchStart={() => handleLongPressStart(item.id)}
                  onTouchMove={handleLongPressCancel}
                  onTouchEnd={handleLongPressCancel}
                  onTouchCancel={handleLongPressCancel}
                  draggable={true}
                  onDragStart={(e) => handleDragStart(e, item)}
                  onDragOver={(e) => handleFolderDragOver(e, item)}
                  onDragEnter={(e) => handleFolderDragEnter(e, item)}
                  onDragLeave={(e) => handleFolderDragLeave(e, item)}
                  onDrop={(e) => { setDragOverFolderId(null); if (item.type === 'folder') handleFolderDrop(e, item); }}
                  data-selected={selectedIds.has(item.id)}
                  data-drag-over={dragOverFolderId === item.id || undefined}
                  style={item.type === 'folder' ? { cursor: 'pointer' } : { cursor: selectionMode ? 'pointer' : 'zoom-in' }}
                >
                  {selectionMode && (
                    <div className={styles['selectionCheckbox']} onClick={(e) => { e.stopPropagation(); toggleSelection(item.id); }}>
                      <input type="checkbox" checked={selectedIds.has(item.id)} onChange={() => {}} className={styles['checkbox']} aria-label={`Выбрать ${item.type === 'folder' ? item.name : item.filename}`} />
                    </div>
                  )}
                  {item.type === 'file' && item.isBroken && (
                    <div className={styles['brokenBadge']} title="Битый файл" aria-label="Битый файл">
                      <span>!</span>
                    </div>
                  )}
                  <div className={item.type === 'folder' ? styles['folderIcon'] : styles['fileIcon']}>
                    {getFileIcon(item)}
                  </div>
                  <div className={styles['fileInfo']}>
                    <div className={styles['fileName']}>{item.type === 'folder' ? item.name : item.filename}</div>
                    <div className={styles['fileDate']}>{formatDate(item.date)}</div>
                    {item.type === 'file' && <div className={styles['fileSize']}>{formatSize(item.size || 0)}</div>}
                    {item.type === 'folder' && (
                      <div className={styles['fileSize']}>
                        {item.fileCount ?? 0} файл{(item.fileCount ?? 0) === 1 ? '' : (item.fileCount ?? 0) >= 2 && (item.fileCount ?? 0) <= 4 ? 'а' : 'ов'} · {formatSize(item.folderSize ?? 0)}
                      </div>
                    )}
                    {item.author && <div className={styles['fileAuthor']}>{item.author} {item.year ? `(${item.year})` : ''}</div>}
                  </div>
                  {!selectionMode && (
                    <div className={styles['actions']} onClick={e => e.stopPropagation()}>
                      {item.type === 'file' && (
                        <button className={styles['actionBtn']} onClick={() => handleDownload(item)} title="Скачать" aria-label={`Скачать ${item.filename ?? ''}`}><Download size={16} /></button>
                      )}
                      <button
                        className={styles['actionBtn']}
                        onClick={() => toggleFavorite(item)}
                        title={favoriteIds.has(item.id) ? "Убрать из избранного" : "Добавить в избранное"}
                        aria-label={favoriteIds.has(item.id) ? "Убрать из избранного" : "Добавить в избранное"}
                        aria-pressed={favoriteIds.has(item.id)}
                        style={favoriteIds.has(item.id) ? { color: 'var(--md-sys-color-primary)' } : undefined}
                      >
                        <Star size={16} fill={favoriteIds.has(item.id) ? 'currentColor' : 'none'} />
                      </button>
                      {(isAdmin || canShare) && (
                        <button className={styles['actionBtn']} onClick={() => openShareFolderModal(item)} title={item.type === 'file' ? 'Поделиться файлом' : 'Поделиться папкой'} aria-label={item.type === 'file' ? 'Поделиться файлом' : 'Поделиться папкой'}><Share2 size={16} /></button>
                      )}
                      {isAdmin && (
                        <>
                          {item.type === 'file' && (
                            <button
                              className={styles['actionBtn']}
                              onClick={() => toggleBroken(item)}
                              title={item.isBroken ? 'Снять отметку битого файла' : 'Отметить как битый файл'}
                              aria-label={item.isBroken === true ? 'Снять отметку битого файла' : 'Отметить как битый файл'}
                              style={item.isBroken ? { color: 'var(--md-sys-color-error)' } : undefined}
                            >
                              <AlertTriangle size={16} fill={item.isBroken ? 'currentColor' : 'none'} />
                            </button>
                          )}
                          <button className={styles['actionBtn']} onClick={() => openMetadataModal(item)} title="Редактировать" aria-label="Редактировать сведения"><Info size={16} /></button>
                          <button className={styles['actionBtn']} onClick={() => setMoveContext(item)} title="Переместить" aria-label="Переместить"><CornerUpRight size={16} /></button>
                          <button className={styles['actionBtn']} onClick={() => handleDelete(item)} title="Удалить" aria-label="Удалить"><Trash2 size={16} /></button>
                        </>
                      )}
                    </div>
                  )}
                </div>
              ))}
              {hasMoreItems && (
                <div ref={loadMoreSentinelRef} className={styles['loadMoreSentinel']}>
                  {loadingMore ? 'Загрузка…' : ''}
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {selectionMode && selectedIds.size > 0 && (
        <div className={styles['bulkActionToolbar']}>
          <div className={styles['toolbarContent']}>
            <div className={styles['toolbarInfo']}>
              <span className={styles['selectedCount']}>{selectedIds.size} выбрано</span>
              <button className={styles['toolbarBtn']} onClick={selectAll} title="Выбрать все">Все ({items.length})</button>
            </div>
            <div className={styles['toolbarActions']}>
              {isAdmin && (
                <>
                  <button className={styles['toolbarActionBtn']} onClick={openBulkMoveModal} title="Переместить выбранные">
                    <CornerUpRight size={18} /><span>Переместить</span>
                  </button>
                  <button className={styles['toolbarActionBtn']} onClick={() => { void handleBulkDelete(); }} title="Удалить выбранные">
                    <Trash2 size={18} /><span>Удалить</span>
                  </button>
                </>
              )}
              <button className={styles['toolbarActionBtn']} onClick={handleBulkDownload} title="Скачать выбранные">
                <Download size={18} /><span>Скачать</span>
              </button>
            </div>
            <button className={styles['toolbarCloseBtn']} onClick={clearSelection} title="Отменить выбор" aria-label="Отменить выбор"><X size={20} /></button>
          </div>
        </div>
      )}

      {isDragging && (
        <div className={styles['dropZoneOverlay']} onClick={() => setIsDragging(false)}>
          <div className={styles['dropZoneContent']}>
            <Upload size={64} />
            <h2>Перетащите файлы для загрузки</h2>
            <p>Файлы будут загружены в текущую папку</p>
          </div>
        </div>
      )}

      {moveContext && (
        <MoveModal
          context={moveContext}
          allPaths={allPaths}
          items={items}
          onExecute={executeMove}
          onClose={() => setMoveContext(null)}
        />
      )}

      {createFolderOpen && (
        <CreateFolderModal
          onConfirm={handleCreateFolderConfirm}
          onClose={() => setCreateFolderOpen(false)}
        />
      )}

      {textEditor.textEditorOpen && (
        <TextEditorModal
          currentPath={currentPath}
          editingTextFile={textEditor.editingTextFile}
          textEditorLoading={textEditor.textEditorLoading}
          textEditorSaving={textEditor.textEditorSaving}
          textEditorError={textEditor.textEditorError}
          savedTextFileId={textEditor.savedTextFileId}
          textForm={textEditor.textForm}
          setTextForm={textEditor.setTextForm}
          setSavedTextFileId={textEditor.setSavedTextFileId}
          setTextEditorError={textEditor.setTextEditorError}
          onClose={() => {
            // Closing — the backdrop, Escape, the X — throws away what was typed.
            if (textEditor.isDirty && !confirm('Закрыть без сохранения? Изменения будут потеряны.')) return;
            textEditor.resetTextEditor();
          }}
          onSave={textEditor.saveTextFile}
          onDownload={textEditor.downloadTextDraft}
          onShare={textEditor.shareTextFile}
          onCopyLink={textEditor.copyShareLink}
          isAdmin={isAdmin === true}
          canShare={isAdmin === true || canShare === true}
        />
      )}

      {metadataContext && (
        <MetadataModal
          context={metadataContext}
          metaForm={metaForm}
          onMetaChange={setMetaForm}
          onSave={saveMetadata}
          onClose={() => setMetadataContext(null)}
        />
      )}

      {viewerContext && (
        <div className={styles['uploadOverlay']} onClick={closeViewer}>
          <div className={isAudioFile(viewerContext) ? styles['audioPlayerModal'] : styles['viewerModal']} onClick={e => e.stopPropagation()}>
            <div className={styles['viewerHeader']}>
              <h3>{viewerContext.filename}</h3>
              <button className={styles['viewerCloseBtn']} onClick={closeViewer} title="Закрыть" aria-label="Закрыть просмотр"><X size={24} /></button>
            </div>
            {isAudioFile(viewerContext) ? (
              <AudioPlayer
                item={viewerContext}
                audioRef={audio.audioRef}
                audioPlaying={audio.audioPlaying}
                audioDuration={audio.audioDuration}
                audioCurrentTime={audio.audioCurrentTime}
                audioVolume={audio.audioVolume}
                audioMuted={audio.audioMuted}
                audioLoading={audio.audioLoading}
                setAudioLoading={audio.setAudioLoading}
                onTimeUpdate={audio.handleAudioTimeUpdate}
                onLoadedMetadata={audio.handleAudioLoadedMetadata}
                onEnded={audio.handleAudioEnded}
                onTogglePlayPause={audio.togglePlayPause}
                onSeek={audio.handleAudioSeek}
                onVolumeChange={audio.handleVolumeChange}
                onToggleMute={audio.toggleMute}
                onSkip={audio.skipBy}
              />
            ) : (
              <div className={styles['viewerBody']}>
                {isDjvuFile(viewerContext.filename, viewerContext.mimeType) ? (
                  <DjvuViewer url={getItemStreamUrl(viewerContext)} filename={viewerContext.filename} />
                ) : isFb2File(viewerContext.filename, viewerContext.mimeType) ? (
                  <Fb2Viewer url={getItemStreamUrl(viewerContext)} />
                ) : viewerContext.mimeType?.startsWith('image/') ? (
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
                    <p>Предпросмотр недоступен для этого типа файла.</p>
                    <button onClick={() => handleDownload(viewerContext)} style={{ color: '#3b82f6', background: 'none', border: 'none', cursor: 'pointer', marginTop: '8px', display: 'inline-block' }}>Скачать файл</button>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {shareFolderContext && (
        <ShareFolderModal
          context={shareFolderContext}
          ttl={shareFolderTtl}
          url={shareFolderUrl}
          loading={shareFolderLoading}
          copied={shareFolderCopied}
          error={shareFolderError}
          onTtlChange={(ttl) => { setShareFolderTtl(ttl); setShareFolderUrl(null); setShareFolderError(null); }}
          onGenerate={generateFolderShareLink}
          onCopy={copyShareFolder}
          onClose={() => setShareFolderContext(null)}
        />
      )}

      {fabOpen && <div className={styles['fabBackdrop']} onClick={() => setFabOpen(false)} />}

      {isAdmin && (
        <div className={`${styles['fab']} ${fabOpen ? styles['fabOpen'] : ''}`}>
          <div className={styles['fabOptions']}>
            <div className={styles['fabOption']}>
              <span className={styles['fabOptionLabel']}>Новый текст</span>
              <button className={`${styles['fabOptionBtn']} ${styles['fabOptionBtnText']}`} onClick={() => { setFabOpen(false); textEditor.openTextEditor(); }} disabled={uploadDisabled} title={backupLimitTitle} aria-label="Новый текст">
                <FileText size={20} />
              </button>
            </div>
            <div className={styles['fabOption']}>
              <span className={styles['fabOptionLabel']}>Новая папка</span>
              <button className={`${styles['fabOptionBtn']} ${styles['fabOptionBtnFolder']}`} onClick={() => { setFabOpen(false); handleCreateFolder(); }} aria-label="Новая папка">
                <FolderPlus size={20} />
              </button>
            </div>
            <div className={styles['fabOption']}>
              <span className={styles['fabOptionLabel']}>Загрузить файлы</span>
              <button className={`${styles['fabOptionBtn']} ${styles['fabOptionBtnUpload']}`} onClick={() => { setFabOpen(false); fileInputRef.current?.click(); }} disabled={uploadDisabled} title={backupLimitTitle} aria-label="Загрузить файлы">
                <Upload size={20} />
              </button>
            </div>
          </div>
          <button className={styles['fabMain']} onClick={() => setFabOpen(!fabOpen)} aria-label="Действия" aria-expanded={fabOpen}>
            <Plus size={24} />
          </button>
        </div>
      )}

      <nav className={styles['mobileBottomNav']}>
        <button className={`${styles['mobileNavItem']} ${currentPath === '/' && !searchQuery ? styles['mobileNavActive'] : ''}`} onClick={() => { setCurrentPath('/'); setSearchQuery(''); }}>
          <HardDrive size={22} /><span>Диск</span>
        </button>
        {canSection('books') && (
          <Link href="/books" className={styles['mobileNavItem']}>
            <BookOpen size={22} /><span>Библиотека</span>
          </Link>
        )}
        {canSection('favorites') && (
          <Link href="/favorites" className={styles['mobileNavItem']}>
            <Star size={22} /><span>Избранное</span>
          </Link>
        )}
        {isAdmin && (
          <Link href="/backup" className={styles['mobileNavItem']}>
            <Shield size={22} /><span>Бэкап</span>
          </Link>
        )}
        <button className={styles['mobileNavItem']} onClick={() => setMobileMenuOpen(true)}>
          <Menu size={22} /><span>Меню</span>
        </button>
      </nav>
    </div>
  );
}
