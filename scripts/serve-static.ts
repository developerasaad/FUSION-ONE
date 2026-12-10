// Static file server with SPA fallback for the verification surfaces.
// Usage: bun scripts/serve-static.ts <port> <directory>
import { existsSync } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import { join, normalize, extname } from 'node:path'

const port = Number(process.argv[2] ?? 8082)
const root = process.argv[3] ?? 'mobile/dist'

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.map': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
}

async function handle(req: Request): Promise<Response> {
  const url = new URL(req.url)
  let path = decodeURIComponent(url.pathname)
  if (path.endsWith('/')) path += 'index.html'
  const candidate = normalize(join(root, path))
  if ((await stat(candidate).catch(() => null))?.isFile()) {
    const body = await readFile(candidate)
    const type = MIME[extname(candidate)] ?? 'application/octet-stream'
    return new Response(body, { headers: { 'content-type': type } })
  }
  // SPA fallback: any non-asset path serves the shell index.html
  if (!extname(path)) {
    const shell = join(root, 'index.html')
    if (existsSync(shell)) {
      const body = await readFile(shell)
      return new Response(body, { headers: { 'content-type': 'text/html; charset=utf-8' } })
    }
  }
  return new Response('not found', { status: 404 })
}

const server = Bun.serve({ port, fetch: handle })
console.log(`serving ${root} on http://localhost:${server.port}`)
