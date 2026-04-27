'use client';

import { BookMarked, User } from 'lucide-react';
import type { BookItem, CATEGORIES as CategoriesType } from '@/lib/books/types';
import styles from '@/app/books/page.module.css';

interface CategorySidebarProps {
  categories: typeof import('@/lib/books/types').CATEGORIES;
  books: BookItem[];
  selectedCategory: string;
  onSelect: (id: string) => void;
  onHide: () => void;
}

export default function CategorySidebar({ categories, books, selectedCategory, onSelect, onHide }: CategorySidebarProps) {
  return (
    <div className={styles['categorySidebar']}>
      <div className={styles['categoryHeader']}>
        <BookMarked size={18} />
        <h3>Categories</h3>
        <button className={styles['toggleCategoriesBtn']} onClick={onHide} title="Скрыть категории">−</button>
      </div>
      <div className={styles['categoryList']}>
        {categories.map(cat => {
          const count = cat.id === 'all'
            ? books.length
            : cat.id === 'uncategorized'
              ? books.filter(b => !b.category || b.category === 'uncategorized').length
              : books.filter(b => b.category === cat.id).length;
          if (count === 0 && cat.id !== 'all') return null;
          return (
            <button
              key={cat.id}
              className={`${styles['categoryItem']} ${selectedCategory === cat.id ? styles['categoryActive'] : ''}`}
              onClick={() => onSelect(cat.id)}
            >
              <span className={styles['categoryIcon']}>{cat.icon}</span>
              <span className={styles['categoryName']}>{cat.name}</span>
              <span className={styles['categoryCount']} style={{ backgroundColor: cat.color }}>{count}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
