'use client';

import { useMemo } from 'react';
import type { BookItem } from '@/lib/books/types';
import { matchesDiskIndexSearch } from '@/lib/search/search';

interface UseBookFilteringOptions {
  books: BookItem[];
  searchQuery: string;
  selectedCategory: string;
  sortBy: 'title' | 'author' | 'year' | 'date' | 'size';
  sortOrder: 'asc' | 'desc';
}

export function useBookFiltering({ books, searchQuery, selectedCategory, sortBy, sortOrder }: UseBookFilteringOptions) {
  return useMemo(() => {
    return books.filter(book => {
      if (selectedCategory !== 'all') {
        const bookCategory = book.category || 'uncategorized';
        if (selectedCategory === 'uncategorized') {
          if (bookCategory !== 'uncategorized') return false;
        } else {
          if (bookCategory !== selectedCategory) return false;
        }
      }
      return matchesDiskIndexSearch(book, searchQuery);
    }).sort((a, b) => {
      let comparison = 0;
      switch (sortBy) {
        case 'title':  comparison = (a.filename || '').localeCompare(b.filename || ''); break;
        case 'author': comparison = (a.author || '').localeCompare(b.author || ''); break;
        case 'year':   comparison = parseInt(a.year || '0') - parseInt(b.year || '0'); break;
        case 'date':   comparison = a.date - b.date; break;
        case 'size':   comparison = (a.size || 0) - (b.size || 0); break;
      }
      return sortOrder === 'asc' ? comparison : -comparison;
    });
  }, [books, searchQuery, selectedCategory, sortBy, sortOrder]);
}
