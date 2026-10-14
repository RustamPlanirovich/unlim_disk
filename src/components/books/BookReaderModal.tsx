"use client";

import dynamic from "next/dynamic";
import { BookMarked, BookOpen, Download, X } from "lucide-react";
import type { BookItem } from "@/lib/books/types";
import { getItemStreamUrl } from "@/lib/drive/types";
import { isDjvuFile, isFb2File } from "@/lib/files/fileTypes";
import styles from "@/app/books/page.module.css";

const EpubViewer = dynamic(() => import("@/components/viewers/EpubViewer"), { ssr: false });
const PdfViewer = dynamic(() => import("@/components/viewers/PdfViewer"), { ssr: false });
const DjvuViewer = dynamic(() => import("@/components/viewers/DjvuViewer"), { ssr: false });
const Fb2Viewer = dynamic(() => import("@/components/viewers/Fb2Viewer"), { ssr: false });

interface BookReaderModalProps {
  book: BookItem;
  onClose: () => void;
}

function downloadBook(book: BookItem) {
  const link = document.createElement("a");
  link.href = getItemStreamUrl(book, true);
  link.download = book.filename || "download";
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
}

export default function BookReaderModal({ book, onClose }: BookReaderModalProps) {
  return (
    <div className={styles["uploadOverlay"]} onClick={onClose}>
      <div className={styles["readerModal"]} onClick={e => e.stopPropagation()}>
        <div className={styles["readerHeader"]}>
          <div className={styles["readerTitle"]}>
            <BookOpen size={18} />
            <span>{book.filename}</span>
            {book.author !== undefined && book.author !== "" && <span className={styles["readerAuthor"]}> · {book.author}</span>}
          </div>
          <div className={styles["readerActions"]}>
            <button className={styles["actionBtn"]} onClick={() => downloadBook(book)} title="Скачать" aria-label="Скачать книгу">
              <Download size={16} /> <span className={styles["readerActionLabel"]}>Скачать</span>
            </button>
            <button className={styles["closeBtn"]} onClick={onClose} title="Закрыть" aria-label="Закрыть читалку">
              <X size={24} />
            </button>
          </div>
        </div>
        <div className={styles["readerBody"]}>
          {isDjvuFile(book.filename, book.mimeType) ? (
            <DjvuViewer url={getItemStreamUrl(book)} filename={book.filename} />
          ) : isFb2File(book.filename, book.mimeType) ? (
            <Fb2Viewer url={getItemStreamUrl(book)} />
          ) : book.mimeType?.startsWith("application/epub") ? (
            <div className={styles["epubContainer"]}>
              <EpubViewer url={getItemStreamUrl(book)} />
            </div>
          ) : book.mimeType === "application/pdf" ? (
            <PdfViewer url={getItemStreamUrl(book)} />
          ) : (
            <div className={styles["noPreview"]}>
              <BookMarked size={64} style={{ opacity: 0.5, marginBottom: "16px" }} />
              <p>Предпросмотр недоступен для этого формата</p>
              <button className={styles["btnPrimary"]} onClick={() => downloadBook(book)}>
                <Download size={16} /> Скачать для чтения
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
