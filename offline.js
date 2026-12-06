'use strict';
// Собирает «Игры для пар» в один файл .html для игры без интернета:
// шрифты встроены внутрь, работает только режим «Вместе».
// Запуск вручную: node offline.js [куда-сохранить.html]
const fs = require('fs');
const path = require('path');

const PUB = path.join(__dirname, 'public');

function buildOffline() {
  let h = fs.readFileSync(path.join(PUB, 'index.html'), 'utf8');
  const must = (cond, what) => { if (!cond) throw new Error('offline build: не найдено ' + what); };
  must(h.includes('<html lang="ru">'), '<html lang="ru">');
  h = h.replace('<html lang="ru">', '<html lang="ru" data-offline="1">');
  let fonts = 0;
  h = h.replace(/url\(\/fonts\/([a-z0-9-]+\.woff2)\)/g, (m, f) => {
    fonts++;
    return `url(data:font/woff2;base64,${fs.readFileSync(path.join(PUB, 'fonts', f)).toString('base64')})`;
  });
  must(fonts >= 4, 'шрифты');
  // ссылки на файлы сайта в файле без сайта не нужны
  h = h.replace(/<link rel="(manifest|apple-touch-icon)"[^>]*>\n?/g, '');
  return h;
}

module.exports = { buildOffline };

if (require.main === module) {
  const out = process.argv[2] || path.join(__dirname, 'igry-dlya-par.html');
  fs.writeFileSync(out, buildOffline());
  console.log('сохранено:', out);
}
