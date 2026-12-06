import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { RegisterStore, registerView } from './lib/register-store.mjs';
import { exportRegisterCsv } from './lib/export-csv.mjs';
import { WorkbookUpdater, defaultWorkbookPath } from './lib/update-workbook.mjs';

const webDirectory = fileURLToPath(new URL('./web/', import.meta.url));
const defaultDataDirectory = () => path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), '.local', 'share'), 'PersonalAccounting');

async function body(request) {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

function json(response, status, value) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  response.end(JSON.stringify(value));
}

export function createApp({ dataDirectory = defaultDataDirectory(), workbookUpdater = new WorkbookUpdater() } = {}) {
  const store = new RegisterStore(dataDirectory);
  return http.createServer(async (request, response) => {
    const url = new URL(request.url, 'http://localhost');
    try {
      if (request.method === 'GET' && url.pathname === '/api/register') {
        json(response, 200, registerView(await store.read()));
      } else if (request.method === 'POST' && url.pathname === '/api/import') {
        const result = await store.importFiles((await body(request)).files);
        json(response, 200, { ...result, register: registerView(await store.read()) });
      } else if (request.method === 'PATCH' && url.pathname.startsWith('/api/imports/')) {
        const id = decodeURIComponent(url.pathname.slice('/api/imports/'.length));
        const { accountLabel } = await body(request);
        const result = await store.renameAccount(id, accountLabel);
        json(response, 200, { ...result, register: registerView(await store.read()) });
      } else if (request.method === 'DELETE' && url.pathname.startsWith('/api/imports/')) {
        const id = decodeURIComponent(url.pathname.slice('/api/imports/'.length));
        const result = await store.undoImport(id);
        json(response, 200, { ...result, register: registerView(await store.read()) });
      } else if (request.method === 'GET' && url.pathname === '/api/workbook') {
        const register = await store.read();
        json(response, 200, { filename: register.workbookPath || defaultWorkbookPath() });
      } else if (request.method === 'POST' && url.pathname === '/api/workbook') {
        const input = await body(request);
        const register = await store.read();
        const filename = path.resolve(input.filename || register.workbookPath || defaultWorkbookPath());
        await store.setWorkbookPath(filename);
        try { json(response, 200, await workbookUpdater.update({ filename, register: await store.read() })); }
        catch (error) { json(response, 500, { error: error.message }); }
      } else if (request.method === 'GET' && url.pathname === '/api/export') {
        const csv = exportRegisterCsv((await store.read()).transactions);
        response.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="personal-accounting-register.csv"', 'Cache-Control': 'no-store' });
        response.end(csv);
      } else if (request.method === 'GET' && url.pathname.startsWith('/api/transactions/')) {
        const id = decodeURIComponent(url.pathname.slice('/api/transactions/'.length));
        const row = (await store.read()).transactions.find(item => item.id === id);
        json(response, row ? 200 : 404, row ?? { error: 'Transaction not found' });
      } else if (request.method === 'GET' && url.pathname.startsWith('/api/source/')) {
        const id = decodeURIComponent(url.pathname.slice('/api/source/'.length));
        const file = (await store.read()).imports.find(item => item.id === id);
        if (!file) { json(response, 404, { error: 'Import not found' }); return; }
        response.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Disposition': 'attachment; filename="original-import.csv"', 'Cache-Control': 'no-store' });
        response.end(Buffer.from(file.originalBase64, 'base64'));
      } else if (request.method === 'GET' && ['/', '/app.js', '/styles.css'].includes(url.pathname)) {
        const filename = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
        const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };
        response.writeHead(200, { 'Content-Type': types[path.extname(filename)] + '; charset=utf-8', 'Cache-Control': 'no-store' });
        response.end(await fs.readFile(path.join(webDirectory, filename)));
      } else json(response, 404, { error: 'Page not found' });
    } catch (error) {
      console.error('Request failed:', error.code || error.name);
      json(response, 500, { error: 'Request did not finish. Reload the register before retrying. ' + (error.code || error.name) });
    }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const flag = name => { const index = process.argv.indexOf(name); return index < 0 ? undefined : process.argv[index + 1]; };
  const port = Number(flag('--port') || process.env.PORT || 4317);
  const dataDirectory = flag('--data-dir') || defaultDataDirectory();
  const server = createApp({ dataDirectory });
  server.listen(port, '127.0.0.1', () => {
    console.log('Personal Accounting: http://127.0.0.1:' + server.address().port);
    console.log('Local data folder: ' + dataDirectory);
  });
}
