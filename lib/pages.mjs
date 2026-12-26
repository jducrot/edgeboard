// The finished pages, kept in memory. A build writes straight into the
// output folder, so a page read from there could be half written. The
// server shows only what loadPages read after a build was done.

import fs from "node:fs/promises";
import path from "node:path";

// The kinds of files the site is made of. Nothing else is ever served.
export const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".png": "image/png",
  ".txt": "text/plain; charset=utf-8",
  ".woff2": "font/woff2",
};

// On Windows, names like CON or NUL.html open a device instead of a file,
// and reading one can hang the server.
const WINDOWS_DEVICE = /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i;

/** Every page and style file under `dir`, as Map("/review/index.html" -> { type, data }). */
export async function loadPages(dir) {
  const pages = new Map();
  const walk = async (folder, prefix) => {
    const entries = await fs.readdir(folder, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (WINDOWS_DEVICE.test(entry.name)) continue;
      const name = `${prefix}/${entry.name}`;
      const type = MIME[path.extname(entry.name).toLowerCase()];
      if (entry.isDirectory()) await walk(path.join(folder, entry.name), name);
      else if (entry.isFile() && type) pages.set(name, { type, data: await fs.readFile(path.join(folder, entry.name)) });
    }
  };
  await walk(dir, "");
  return pages;
}
