module.exports = {
  apps: [
    {
      name: 'unlim-disk',
      cwd: '/opt/unlim_disk',
      // Next.js standalone: server.js читает PORT/HOSTNAME из окружения.
      script: '.next/standalone/server.js',
      instances: 1,
      exec_mode: 'fork',
      // Держим потолок кучи V8 НИЖЕ max_memory_restart. Без этого V8 сам
      // выводит лимит из объёма машины (здесь — 2096 МБ), не испытывает
      // давления собирать мусор до этой отметки, и PM2 успевает убить процесс
      // раньше: замер под экстракцией показал пик 1251 МБ при лимите 1 ГБ.
      //
      // Лимит стека поднят ради одного: abort WASM внутри воркера вылез как
      // `unhandledRejection: unwind` с четырьмя строками ни о чём, а сервер
      // девять минут просидел с мёртвым event loop. Пятьдесят кадров ничего не
      // стоят, пока ничего не падает.
      node_args: ['--max-old-space-size=1024', '--stack-trace-limit=50'],
      env: {
        NODE_ENV: 'production',
        PORT: 4010,
        HOSTNAME: '0.0.0.0',
        NEXT_TELEMETRY_DISABLED: '1'
      },
      // Запас на буферы вне кучи V8 (загрузки, sqlite). Это аварийный стоп для
      // настоящей утечки, а не штатный механизм перезапуска.
      max_memory_restart: '1800M',
      error_file: './logs/unlim-disk-error.log',
      out_file: './logs/unlim-disk-out.log',
      log_date_format: 'YYYY-MM-DD HH:mm:ss Z',
      restart_delay: 5000,
      max_restarts: 10,
      min_uptime: '10s'
    }
  ]
};
