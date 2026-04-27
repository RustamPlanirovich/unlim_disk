"use client";

import React, { memo, useCallback, useMemo } from "react";
import { Grid, CellComponentProps } from "react-window";
import { AutoSizer } from "react-virtualized-auto-sizer";

interface DriveItem {
  id: number;
  type: 'file' | 'folder';
  filename?: string;
  name?: string;
  size?: number;
  date: number;
  mimeType?: string;
  path: string;
  description?: string;
  author?: string;
  year?: string;
  coverUrl?: string;
}

interface VirtualizedFileListProps {
  items: DriveItem[];
  viewMode: 'grid' | 'list';
  onItemClick: (item: DriveItem) => void;
  onItemDoubleClick: (item: DriveItem) => void;
  onItemContextMenu?: (item: DriveItem, e: React.MouseEvent) => void;
  selectedIds?: Set<number>;
  renderItem: (item: DriveItem, isSelected: boolean) => React.ReactNode;
}

const VirtualizedFileList: React.FC<VirtualizedFileListProps> = memo(({
  items,
  viewMode,
  onItemClick,
  onItemDoubleClick,
  onItemContextMenu,
  selectedIds = new Set(),
  renderItem
}) => {
  // Calculate grid dimensions based on view mode
  const { columnCount, rowHeight, columnWidth } = useMemo(() => {
    if (viewMode === 'grid') {
      return {
        columnCount: Math.max(1, Math.floor(window.innerWidth / 200)), // Auto-calculate columns
        rowHeight: 220,
        columnWidth: 200
      };
    } else {
      return {
        columnCount: 1,
        rowHeight: 60,
        columnWidth: window.innerWidth - 250 // Account for sidebar
      };
    }
  }, [viewMode]);

  const rowCount = Math.ceil(items.length / columnCount);

  // Grid cell renderer
  const GridCell = useCallback(({ columnIndex, rowIndex, style }: CellComponentProps) => {
    const itemIndex = rowIndex * columnCount + columnIndex;

    if (itemIndex >= items.length) {
      return null;
    }

    const item = items[itemIndex];
    if (!item) {
      return null;
    }

    const isSelected = selectedIds.has(item.id);

    return (
      <div
        style={style}
        onClick={() => onItemClick(item)}
        onDoubleClick={() => onItemDoubleClick(item)}
        onContextMenu={(e) => {
          e.preventDefault();
          onItemContextMenu?.(item, e);
        }}
      >
        {renderItem(item, isSelected)}
      </div>
    );
  }, [items, columnCount, selectedIds, onItemClick, onItemDoubleClick, onItemContextMenu, renderItem]);

  // If no items, show empty state
  if (items.length === 0) {
    return (
      <div style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        height: '100%',
        color: 'var(--text-secondary)',
        fontSize: '1.1rem'
      }}>
        No files found
      </div>
    );
  }

  return (
    <AutoSizer
      renderProp={({ height, width }) => {
        const safeHeight = height ?? 0;
        const safeWidth = width ?? 0;

        if (safeHeight === 0 || safeWidth === 0) {
          return null;
        }

        const actualColumnCount = viewMode === 'grid'
          ? Math.max(1, Math.floor(safeWidth / 200))
          : 1;

        const actualRowCount = Math.ceil(items.length / actualColumnCount);
        const actualColumnWidth = viewMode === 'grid'
          ? Math.floor(safeWidth / actualColumnCount)
          : safeWidth;

        return (
          <Grid
            cellComponent={GridCell}
            cellProps={{}}
            columnCount={actualColumnCount}
            columnWidth={actualColumnWidth}
            defaultHeight={safeHeight}
            defaultWidth={safeWidth}
            rowCount={actualRowCount}
            rowHeight={rowHeight}
            overscanCount={2}
            style={{
              height: safeHeight,
              width: safeWidth,
              overflowX: 'hidden'
            }}
          />
        );
      }}
    />
  );
});

VirtualizedFileList.displayName = 'VirtualizedFileList';

export default VirtualizedFileList;
