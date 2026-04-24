# Material You Dynamic Theme - Implementation Summary

## Реализованные функции

### Этап 1: Material You дизайн ✅

#### 1. Извлечение цветов из изображений
- Файл: `src/lib/colorExtractor.ts`
- Функция `extractDominantColor()` анализирует изображение и извлекает доминирующий цвет
- Кэширование результатов для производительности

#### 2. Генерация Material You палитры
- Использует `@material/material-color-utilities`
- Генерирует полную цветовую схему (светлую и темную) из одного цвета
- Поддержка всех Material 3 токенов

#### 3. Контекст темы
- Файл: `src/contexts/ThemeContext.tsx`
- Управление состоянием темы
- Сохранение в localStorage
- API:
  - `setThemeFromImage(imageUrl)` - извлечь цвет из изображения
  - `setThemeFromColor(color)` - установить тему по цвету
  - `setThemeMode(mode)` - установить режим темы (auto/light/dark)
  - `toggleDarkMode()` - переключить между режимами
  - `resetTheme()` - сброс к дефолтной теме

#### 4. CSS переменные
- Файл: `src/app/globals.css`
- Добавлены все Material You CSS переменные
- Плавные переходы между цветовыми схемами (0.3s)

#### 5. Компонент переключателя темы
- Файл: `src/components/ThemeToggle.tsx`
- Кнопка переключения между тремя режимами: Light → Dark → Auto
- Анимированные иконки (солнце/луна/монитор)

#### 6. Интеграция
- ThemeProvider обернут вокруг приложения в `layout.tsx`
- ThemeToggle добавлен в header страницы
- Автоматическая смена темы при открытии файлов с обложками

### Этап 2: Автоматическое переключение темы ✅

#### 1. Хук определения темы
- Файл: `src/hooks/useThemeDetection.ts`
- Отслеживание системных настроек через `prefers-color-scheme`
- Определение времени суток (6:00-18:00 = светлая, остальное = темная)
- Автоматическое обновление каждую минуту

#### 2. Режимы темы
- **Auto** - следует системным настройкам или времени суток
- **Light** - всегда светлая тема
- **Dark** - всегда темная тема

#### 3. Цветовые схемы
- Файл: `src/app/globals.css`
- `[data-theme="light"]` - светлая тема
- `[data-theme="dark"]` - темная тема
- Автоматическое применение через атрибут data-theme

## Использование

### В компонентах:
```tsx
import { useTheme } from "@/contexts/ThemeContext";

function MyComponent() {
  const { setThemeFromImage, isDark, themeMode, setThemeMode } = useTheme();
  
  // Извлечь цвет из обложки
  setThemeFromImage('/path/to/cover.jpg');
  
  // Установить режим темы
  setThemeMode('auto'); // или 'light', 'dark'
}
```

### CSS переменные:
```css
.myElement {
  background: var(--md-sys-color-primary);
  color: var(--md-sys-color-on-primary);
  /* или используйте существующие переменные */
  background: var(--background-dark);
  color: var(--text-main);
}
```

## Следующие шаги

Для полной реализации плана из `newp.md` осталось:
1. ~~Темная/светлая тема с автоматическим переключением~~ ✅
2. Оптимизация ресурсов (виртуализация, кэш, lazy loading)
3. Автоматические бэкапы в Telegram группу

## Технические детали

- Пакет: `@material/material-color-utilities`
- Кэширование цветовых схем в Map
- Плавные CSS transitions (0.3s ease)
- Сохранение предпочтений в localStorage
- Отслеживание системных настроек через MediaQuery API
- Автоматическое обновление темы по времени суток
