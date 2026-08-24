This is a [Next.js](https://nextjs.org) project bootstrapped with [`create-next-app`](https://nextjs.org/docs/app/api-reference/cli/create-next-app).

## Getting Started

First, run the development server:

```bash
npm run dev
# or
yarn dev
# or
pnpm dev
# or
bun dev
```

Open [http://localhost:4010](http://localhost:4010) with your browser to see the result.

## Системные зависимости

Обложки книг снимаются на сервере, и для двух форматов это делают внешние
декодеры. Без них обложка просто не появится (в лог уйдёт предупреждение с
именем пакета), остальное приложение работает как обычно:

```bash
apt-get install -y poppler-utils djvulibre-bin
```

`pdftoppm` из poppler-utils рисует первую страницу PDF, `ddjvu` из
djvulibre-bin — первую страницу DjVu. Оба вызываются отдельным процессом
намеренно: декодер JPEG 2000 в pdf.js падает по SIGSEGV на сканах, из которых
состоит половина библиотеки, и уносил бы с собой весь сервер. См.
`src/lib/books/pageRaster.ts`.

## Структура проекта

Карта папок и модулей — см. [docs/STRUCTURE.md](docs/STRUCTURE.md).

You can start editing the page by modifying `src/app/page.tsx`. The page auto-updates as you edit the file.

This project uses [`next/font`](https://nextjs.org/docs/app/building-your-application/optimizing/fonts) to automatically optimize and load [Geist](https://vercel.com/font), a new font family for Vercel.

## Learn More

To learn more about Next.js, take a look at the following resources:

- [Next.js Documentation](https://nextjs.org/docs) - learn about Next.js features and API.
- [Learn Next.js](https://nextjs.org/learn) - an interactive Next.js tutorial.

You can check out [the Next.js GitHub repository](https://github.com/vercel/next.js) - your feedback and contributions are welcome!

## Deploy on Vercel

The easiest way to deploy your Next.js app is to use the [Vercel Platform](https://vercel.com/new?utm_medium=default-template&filter=next.js&utm_source=create-next-app&utm_campaign=create-next-app-readme) from the creators of Next.js.

Check out our [Next.js deployment documentation](https://nextjs.org/docs/app/building-your-application/deploying) for more details.
