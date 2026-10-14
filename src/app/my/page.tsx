"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  FolderLock, Folder, File as FileIcon, Menu, Download, Trash2, Pencil,
  FolderPlus, Upload, RotateCcw, ChevronRight, Home, X,
} from "lucide-react";
import Sidebar from "@/components/Sidebar";
import NameInputDialog from "@/components/common/NameInputDialog";
import ConfirmDialog from "@/components/common/ConfirmDialog";
import { useRequireSection } from "@/hooks/useSectionAccess";
import { useNotification } from "@/contexts/NotificationContext";
import { useUpload } from "@/contexts/UploadContext";
import { getItemStreamUrl } from "@/lib/drive/types";
import type { DriveItem } from "@/lib/drive/types";
import { formatSize, pluralRu } from "@/lib/files/formatters";
import styles from "./my.module.css";

interface Quota {
  limitBytes: number;
  usedBytes: number;
  trashBytes: number;
  reservedBytes: number;
  availableBytes: number;
}

interface TrashEntry {
  id: number;
  type: "file" | "folder";
  name: string;
  path: string;
  size: number;
  daysLeft: number;
}

const itemName = (item: DriveItem) => (item.type === "folder" ? item.name : item.filename) ?? "";

/** A refused request. Keeps the folder's child count the server reports with `folder_not_empty`. */
class ApiError extends Error {
  constructor(message: string, readonly childCount: number | null) {
    super(message);
  }
}

type NameDialog = { kind: "create" } | { kind: "rename"; item: DriveItem };

interface DeleteRequest {
  item: DriveItem;
  /** The server's count after it refused a plain delete of a non-empty folder. */
  childCount: number | null;
}

/**
 * What the delete confirmation says, and whether confirming it also covers the
 * folder's contents. `force` is sent only when the question named them, so the
 * server's guard against emptying a folder by accident still means something.
 */
function describeDelete({ item, childCount }: DeleteRequest): { text: string; force: boolean } {
  const name = itemName(item);
  if (item.type !== "folder") {
    return { text: `Файл «${name}» будет перемещён в корзину.`, force: false };
  }
  if (childCount !== null) {
    return {
      text: `Папка «${name}» не пуста: в ней ${childCount} ${pluralRu(childCount, ["элемент", "элемента", "элементов"])}. Она будет перемещена в корзину вместе с содержимым.`,
      force: true,
    };
  }
  const files = item.fileCount ?? 0;
  if (files > 0) {
    return {
      text: `Папка «${name}» и ${files} ${pluralRu(files, ["файл", "файла", "файлов"])} в ней будут перемещены в корзину.`,
      force: true,
    };
  }
  return { text: `Папка «${name}» будет перемещена в корзину.`, force: false };
}

export default function PersonalDrivePage() {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [homePath, setHomePath] = useState<string | null>(null);
  const [currentPath, setCurrentPath] = useState<string | null>(null);
  const [items, setItems] = useState<DriveItem[]>([]);
  const [quota, setQuota] = useState<Quota | null>(null);
  const [loading, setLoading] = useState(true);
  const [blocked, setBlocked] = useState<string | null>(null);
  const [showTrash, setShowTrash] = useState(false);
  const [trash, setTrash] = useState<TrashEntry[]>([]);
  const [dragging, setDragging] = useState(false);
  const [nameDialog, setNameDialog] = useState<NameDialog | null>(null);
  const [deleteRequest, setDeleteRequest] = useState<DeleteRequest | null>(null);
  const [purgeEntry, setPurgeEntry] = useState<TrashEntry | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const { pushNotice } = useNotification();
  const { enqueueFiles, registerRefresh } = useUpload();
  useRequireSection("personal");

  // The newest listing request; an older answer arriving late is dropped.
  const loadRequestRef = useRef(0);

  const loadFiles = useCallback(async (path?: string) => {
    const requestId = ++loadRequestRef.current;
    setLoading(true);
    try {
      // `limit=0`: the whole folder. The server pages by 100 otherwise, and this
      // screen never asked for a second page — larger folders were cut short.
      const query = path ? `?path=${encodeURIComponent(path)}&limit=0` : "?limit=0";
      const res = await fetch(`/api/my/files${query}`);
      const data = await res.json();
      if (requestId !== loadRequestRef.current) return;

      if (!res.ok) {
        // 403 without the section, 507 when no group has room left. Both are
        // states an admin resolves, so the message is shown as-is rather than
        // turned into an empty folder.
        setBlocked(data.error ?? "Раздел недоступен");
        return;
      }

      setBlocked(null);
      setHomePath(data.homePath);
      setCurrentPath(data.path);
      setItems(data.items ?? []);
      setQuota(data.quota ?? null);
    } catch {
      pushNotice("Не удалось загрузить личные файлы", "error");
    } finally {
      setLoading(false);
    }
  }, [pushNotice]);

  const loadTrash = useCallback(async () => {
    try {
      const res = await fetch("/api/my/trash");
      const data = await res.json();
      if (res.ok) setTrash(data.items ?? []);
    } catch {
      pushNotice("Не удалось загрузить корзину", "error");
    }
  }, [pushNotice]);

  useEffect(() => { loadFiles(); }, [loadFiles]);
  useEffect(() => { if (showTrash) loadTrash(); }, [showTrash, loadTrash]);

  // The upload panel lives outside this page, so a finished upload tells us to
  // re-read rather than pushing a row we would have to keep in sync.
  useEffect(() => registerRefresh(() => {
    if (currentPath) loadFiles(currentPath);
  }), [registerRefresh, currentPath, loadFiles]);

  const post = useCallback(async (body: Record<string, unknown>, endpoint = "/api/my/files") => {
    const res = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({})) as { error?: unknown; childCount?: unknown };
    if (!res.ok) {
      throw new ApiError(
        typeof data.error === "string" && data.error !== "" ? data.error : "Не удалось выполнить действие",
        typeof data.childCount === "number" ? data.childCount : null,
      );
    }
    return data;
  }, []);

  const breadcrumbs = useMemo(() => {
    if (!homePath || !currentPath) return [];
    const relative = currentPath.slice(homePath.length).split("/").filter(Boolean);
    return relative.map((segment, index) => ({
      label: segment,
      path: `${homePath}/${relative.slice(0, index + 1).join("/")}`,
    }));
  }, [homePath, currentPath]);

  const handleUpload = (files: File[]) => {
    if (files.length === 0 || !currentPath) return;
    // `personal` is what points the whole chunked pipeline — session lookup,
    // chunks, finalize, cancel — at the personal endpoints.
    enqueueFiles(files, currentPath, undefined, "personal");
  };

  // Both name handlers resolve to whether the dialog may close: on a refusal
  // it stays open with the typed name, and the reason goes to a notice.
  const handleCreateFolder = async (name: string): Promise<boolean> => {
    if (currentPath === null) return false;
    try {
      await post({ action: "createFolder", name, path: currentPath });
      pushNotice(`Папка "${name}" создана`, "success");
      setNameDialog(null);
      loadFiles(currentPath);
      return true;
    } catch (error) {
      pushNotice(error instanceof Error ? error.message : "Ошибка", "error");
      return false;
    }
  };

  const handleRename = async (item: DriveItem, name: string): Promise<boolean> => {
    if (name === itemName(item)) {
      setNameDialog(null);
      return true;
    }
    try {
      await post({ action: "rename", ids: [item.id], name });
      setNameDialog(null);
      loadFiles(currentPath ?? undefined);
      return true;
    } catch (error) {
      pushNotice(error instanceof Error ? error.message : "Ошибка", "error");
      return false;
    }
  };

  const handleDelete = async (item: DriveItem, force: boolean) => {
    try {
      await post({ action: "delete", ids: [item.id], force });
      pushNotice(`"${itemName(item)}" перемещено в корзину`, "success");
      loadFiles(currentPath ?? undefined);
    } catch (error) {
      // The listing counts files only, so a folder holding nothing but
      // subfolders was asked about as empty. Ask again with what the server saw.
      if (error instanceof ApiError && error.message === "folder_not_empty") {
        setDeleteRequest({ item, childCount: error.childCount ?? 0 });
        return;
      }
      pushNotice(error instanceof Error ? error.message : "Ошибка", "error");
    }
  };

  const handleRestore = async (id: number) => {
    try {
      await post({ action: "restore", ids: [id] }, "/api/my/trash");
      loadTrash();
      loadFiles(currentPath ?? undefined);
    } catch (error) {
      pushNotice(error instanceof Error ? error.message : "Ошибка", "error");
    }
  };

  const handlePurge = async (entry: TrashEntry) => {
    try {
      await post({ action: "purge", ids: [entry.id] }, "/api/my/trash");
      pushNotice(`"${entry.name}" удалено безвозвратно`, "success");
      loadTrash();
      loadFiles(currentPath ?? undefined);
    } catch (error) {
      pushNotice(error instanceof Error ? error.message : "Ошибка", "error");
    }
  };

  const usedPercent = quota && quota.limitBytes > 0
    ? Math.min(100, ((quota.usedBytes + quota.trashBytes) / quota.limitBytes) * 100)
    : 0;
  const trashPercent = quota && quota.limitBytes > 0
    ? Math.min(100, (quota.trashBytes / quota.limitBytes) * 100)
    : 0;
  const deleteDescription = deleteRequest !== null ? describeDelete(deleteRequest) : null;

  return (
    <div className={styles['container']}>
      {mobileMenuOpen && <div className={styles['overlay']} onClick={() => setMobileMenuOpen(false)} />}

      <Sidebar
        collapsed={sidebarCollapsed}
        onCollapse={setSidebarCollapsed}
        mobileOpen={mobileMenuOpen}
        onMobileClose={() => setMobileMenuOpen(false)}
        activePage="personal"
      />

      <div className={`${styles['main']} ${sidebarCollapsed ? styles['mainExpanded'] : ""}`}>
        <div className={styles['header']}>
          <button className={styles['hamburger']} onClick={() => setMobileMenuOpen(!mobileMenuOpen)}>
            <Menu size={24} />
          </button>
          <div className={styles['title']}>
            <FolderLock size={20} />
            <span>Мои файлы</span>
          </div>
          <div className={styles['headerActions']}>
            <button
              className={`${styles['btn']} ${showTrash ? styles['btnActive'] : ''}`}
              onClick={() => setShowTrash(v => !v)}
            >
              <Trash2 size={16} /> Корзина
            </button>
            {!showTrash && (
              <>
                <button className={styles['btn']} onClick={() => setNameDialog({ kind: "create" })} disabled={currentPath === null}>
                  <FolderPlus size={16} /> Папка
                </button>
                <button className={styles['btnPrimary']} onClick={() => fileInputRef.current?.click()} disabled={!currentPath}>
                  <Upload size={16} /> Загрузить
                </button>
              </>
            )}
          </div>
        </div>

        {quota && (
          <div className={styles['quota']}>
            <div className={styles['quotaBar']}>
              <div className={styles['quotaFill']} style={{ width: `${usedPercent}%` }} />
              <div className={styles['quotaTrash']} style={{ width: `${trashPercent}%` }} />
            </div>
            <div className={styles['quotaText']}>
              <span>
                Занято {formatSize(quota.usedBytes + quota.trashBytes)} из {formatSize(quota.limitBytes)}
              </span>
              {quota.trashBytes > 0 && (
                <span className={styles['quotaHint']}>
                  из них {formatSize(quota.trashBytes)} в корзине — освободится после безвозвратного удаления
                </span>
              )}
              {quota.reservedBytes > 0 && (
                <span className={styles['quotaHint']}>
                  {formatSize(quota.reservedBytes)} занято загрузками, которые ещё идут
                </span>
              )}
            </div>
          </div>
        )}

        <input
          ref={fileInputRef}
          type="file"
          multiple
          hidden
          onChange={e => {
            handleUpload(Array.from(e.target.files ?? []));
            e.target.value = "";
          }}
        />

        {blocked ? (
          <div className={styles['content']}>
            <div className={styles['empty']}>
              <FolderLock size={48} opacity={0.3} />
              <p>{blocked}</p>
            </div>
          </div>
        ) : showTrash ? (
          <div className={styles['content']}>
            {trash.length === 0 ? (
              <div className={styles['empty']}>
                <Trash2 size={48} opacity={0.3} />
                <p>Корзина пуста</p>
              </div>
            ) : (
              <div className={styles['list']}>
                {trash.map(entry => (
                  <div key={entry.id} className={styles['row']}>
                    <div className={styles['icon']}>
                      {entry.type === "folder" ? <Folder size={20} fill="currentColor" /> : <FileIcon size={20} />}
                    </div>
                    <div className={styles['info']}>
                      <div className={styles['name']}>{entry.name}</div>
                      <div className={styles['meta']}>
                        {entry.size > 0 ? `${formatSize(entry.size)} · ` : ""}
                        удалится через {entry.daysLeft} дн.
                      </div>
                    </div>
                    <div className={styles['actions']}>
                      <button className={styles['btnIcon']} title="Восстановить" onClick={() => handleRestore(entry.id)}>
                        <RotateCcw size={16} />
                      </button>
                      <button className={styles['btnIconDanger']} title="Удалить безвозвратно" onClick={() => setPurgeEntry(entry)}>
                        <X size={16} />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        ) : (
          <div
            className={`${styles['content']} ${dragging ? styles['contentDragging'] : ''}`}
            onDragOver={e => { e.preventDefault(); setDragging(true); }}
            onDragLeave={() => setDragging(false)}
            onDrop={e => {
              e.preventDefault();
              setDragging(false);
              handleUpload(Array.from(e.dataTransfer.files ?? []));
            }}
          >
            <div className={styles['breadcrumbs']}>
              <button className={styles['crumb']} onClick={() => homePath && loadFiles(homePath)}>
                <Home size={15} /> Мои файлы
              </button>
              {breadcrumbs.map(crumb => (
                <span key={crumb.path} className={styles['crumbWrap']}>
                  <ChevronRight size={14} opacity={0.5} />
                  <button className={styles['crumb']} onClick={() => loadFiles(crumb.path)}>{crumb.label}</button>
                </span>
              ))}
            </div>

            {loading ? (
              <div className={styles['empty']}>Загрузка...</div>
            ) : items.length === 0 ? (
              <div className={styles['empty']}>
                <FolderLock size={48} opacity={0.3} />
                <p>Здесь пока ничего нет</p>
                <p className={styles['emptyHint']}>Перетащите файлы сюда или нажмите «Загрузить»</p>
              </div>
            ) : (
              <div className={styles['list']}>
                {items.map(item => (
                  <div
                    key={item.id}
                    className={styles['row']}
                    onClick={() => {
                      if (item.type !== "folder") return;
                      const next = item.path === "/" ? `/${item.name}` : `${item.path}/${item.name}`;
                      loadFiles(next);
                    }}
                    style={item.type === "folder" ? { cursor: "pointer" } : undefined}
                  >
                    <div className={styles['icon']}>
                      {item.type === "folder" ? <Folder size={20} fill="currentColor" /> : <FileIcon size={20} />}
                    </div>
                    <div className={styles['info']}>
                      <div className={styles['name']}>{itemName(item)}</div>
                      <div className={styles['meta']}>
                        {item.type === "folder"
                          ? `${item.fileCount ?? 0} ${pluralRu(item.fileCount ?? 0, ['файл', 'файла', 'файлов'])} · ${formatSize(item.folderSize ?? 0)}`
                          : formatSize(item.size ?? 0)}
                      </div>
                    </div>
                    <div className={styles['actions']} onClick={e => e.stopPropagation()}>
                      {item.type === "file" && (
                        <a
                          className={styles['btnIcon']}
                          href={getItemStreamUrl(item, true)}
                          download={item.filename}
                          title="Скачать"
                        >
                          <Download size={16} />
                        </a>
                      )}
                      <button className={styles['btnIcon']} title="Переименовать" onClick={() => setNameDialog({ kind: "rename", item })}>
                        <Pencil size={16} />
                      </button>
                      <button className={styles['btnIconDanger']} title="В корзину" onClick={() => setDeleteRequest({ item, childCount: null })}>
                        <Trash2 size={16} />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {nameDialog?.kind === "create" && (
        <NameInputDialog
          title="Новая папка"
          label="Название папки"
          submitLabel="Создать"
          onSubmit={handleCreateFolder}
          onClose={() => setNameDialog(null)}
        />
      )}

      {nameDialog?.kind === "rename" && (
        <NameInputDialog
          key={nameDialog.item.id}
          title="Переименовать"
          label={nameDialog.item.type === "folder" ? "Новое название папки" : "Новое имя файла"}
          submitLabel="Сохранить"
          initialValue={itemName(nameDialog.item)}
          onSubmit={name => handleRename(nameDialog.item, name)}
          onClose={() => setNameDialog(null)}
        />
      )}

      {deleteRequest !== null && deleteDescription !== null && (
        <ConfirmDialog
          title="Переместить в корзину?"
          message={
            <>
              <p>{deleteDescription.text}</p>
              <p>Восстановить можно из раздела «Корзина». Место на диске освободится только после удаления из корзины.</p>
            </>
          }
          confirmLabel="В корзину"
          danger
          onConfirm={() => {
            const { item } = deleteRequest;
            setDeleteRequest(null);
            void handleDelete(item, deleteDescription.force);
          }}
          onClose={() => setDeleteRequest(null)}
        />
      )}

      {purgeEntry !== null && (
        <ConfirmDialog
          title="Удалить безвозвратно?"
          message={
            <p>
              {purgeEntry.type === "folder"
                ? `Папка «${purgeEntry.name}» будет удалена навсегда.`
                : `Файл «${purgeEntry.name}» будет удалён навсегда.`}
              {" "}Восстановить не получится, место освободится сразу.
            </p>
          }
          confirmLabel="Удалить"
          danger
          onConfirm={() => {
            const entry = purgeEntry;
            setPurgeEntry(null);
            void handlePurge(entry);
          }}
          onClose={() => setPurgeEntry(null)}
        />
      )}
    </div>
  );
}
