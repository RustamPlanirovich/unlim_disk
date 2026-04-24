"use client";

import React, { memo, useCallback, useMemo } from "react";
import { FixedSizeGrid, GridChildComponentProps } from "react-window";
import AutoSizer from "react-virtualized-auto-sizer";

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
  const GridCell = useCallback(({ columnIndex, rowIndex, style }: GridChildComponentProps) => {
    const itemIndex = rowIndex * columnCount + columnIndex;

    if (itemIndex >= items.length) {
      return null;
    }

    const item = items[itemIndex];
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
    <AutoSizer>
      {({ height, width }) => {
        // Recalculate columns based on actual width
        const actualColumnCount = viewMode === 'grid'
          ? Math.max(1, Math.floor(width / 200))
          : 1;

        const actualRowCount = Math.ceil(items.length / actualColumnCount);
        const actualColumnWidth = viewMode === 'grid'
          ? Math.floor(width / actualColumnCount)
          : width;

        return (
          <FixedSizeGrid
            columnCount={actualColumnCount}
            columnWidth={actualColumnWidth}
            height={height}
            rowCount={actualRowCount}
            rowHeight={rowHeight}
            width={width}
            overscanRowCount={2} // Render 2 extra rows above/below viewport
            style={{
              overflowX: 'hidden'
            }}
          >
            {GridCell}
          </FixedSizeGrid>
        );
      }}
    </AutoSizer>
  );
});

VirtualizedFileList.displayName = 'VirtualizedFileList';

export default VirtualizedFileList;
