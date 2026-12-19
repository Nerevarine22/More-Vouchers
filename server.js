import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import handler from './api/scan.js'
const files = {
  '/index.html': 'text/html',
  '/app.js': 'text/javascript',
  '/analytics.js': 'text/javascript',
  '/report.js': 'text/javascript',
  '/style.css': 'text/css',
  '/SKILL.md': 'text/markdown',
  '/reports/payers-1641708.html': 'text/html',
  '/reports/payers-1641708.csv': 'text/csv',
  '/reports/payers-1641708.json': 'application/json',
  '/reports/agents-1643395.html': 'text/html',
  '/reports/agents-1643395.csv': 'text/csv',
  '/reports/agents-1643395.json': 'application/json',
}
files['/formula.js'] = 'text/javascript'
const port = Number(process.env.PORT || 4173)
createServer(async (req, res) => {
  const path = req.url.split('?')[0]
  if (path === '/api/scan') return handler(req, res)
  const file = path === '/' ? '/index.html' : path
  if (Object.hasOwn(files, file))
    try {
      const data = await readFile(new URL('./public' + file, import.meta.url))
      res.writeHead(200, {
        'Content-Type': files[file] + '; charset=utf-8',
        'X-Content-Type-Options': 'nosniff',
      })
      return res.end(data)
    } catch {}
  res.writeHead(404)
  res.end()
}).listen(port, '127.0.0.1', () => console.log('FLOP Efficiency Checker on http://127.0.0.1:' + port))
