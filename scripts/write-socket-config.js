/**
 * Writes public/socket-config.js for static hosting (e.g. Vercel).
 * Set SOCKET_PUBLIC_URL to your Render (or other) API origin, e.g. https://good-words.onrender.com
 */
const fs = require('fs');
const path = require('path');

const url = (process.env.SOCKET_PUBLIC_URL || '').trim();
const outPath = path.join(__dirname, '..', 'public', 'socket-config.js');
const contents = `window.__GOOD_WORDS_SOCKET_URL__=${JSON.stringify(url)};\n`;

fs.writeFileSync(outPath, contents, 'utf8');
console.log(`Wrote ${outPath} (SOCKET_PUBLIC_URL ${url ? 'set' : 'empty — same-origin when served by Node'})`);
