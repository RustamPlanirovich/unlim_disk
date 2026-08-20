'use client';

import { BookMarked } from 'lucide-react';
import styles from '@/app/books/page.module.css';

interface CategorySidebarProps {
  categories: typeof import('@/lib/books/types').CATEGORIES;
  /** Book count per category id, straight from the server's facets. */
  counts: Record<string, number>;
  /** Books in the whole library, for the "all" row. */
  total: number;
  selectedCategory: string;
  onSelect: (id: string) => void;
  onHide: () => void;
}

export default function CategorySidebar({ categories, counts, total, selectedCategory, onSelect, onHide }: CategorySidebarProps) {
  return (
    <div className={styles['categorySidebar']}>
      <div className={styles['categoryHeader']}>
        <BookMarked size={18} />
        <h3>Категории</h3>
        <button className={styles['toggleCategoriesBtn']} onClick={onHide} title="Скрыть категории">−</button>
      </div>
      <div className={styles['categoryList']}>
        {categories.map(cat => {
          const count = cat.id === 'all' ? total : counts[cat.id] ?? 0;
          if (count === 0 && cat.id !== 'all') return null;
          return (
            <button
              key={cat.id}
              className={`${styles['categoryItem']} ${selectedCategory === cat.id ? styles['categoryActive'] : ''}`}
              onClick={() => onSelect(cat.id)}
              title={`${cat.name} — ${count}`}
              aria-pressed={selectedCategory === cat.id}
            >
              <span className={styles['categoryIcon']}>{cat.icon}</span>
              <span className={styles['categoryName']}>{cat.name}</span>
              {/* The count pill stays neutral: a category colour behind it had no
                  guaranteed contrast with the theme's text colour. */}
              <span className={styles['categoryCount']}>{count}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
