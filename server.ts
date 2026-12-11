const root = import.meta.dir
const token = process.env.KREA_API_TOKEN || process.env.KREA_API_KEY
if (!token) {
  console.error('Set KREA_API_TOKEN in .env or your shell. Create one at https://www.krea.ai/settings/api-tokens')
  process.exit(1)
}
const allowed = (method: string, path: string) =>
  (method === 'POST' && path === '/generate/image/krea/krea-3') || (method === 'GET' && /^\/jobs\/[0-9a-f-]{36}$/.test(path))
const files: Record<string, string> = {
  '/': 'index.html',
  '/app.js': 'app.js',
  '/style.css': 'style.css',
  '/store.js': 'store.js',
  '/audio.js': 'audio.js',
  '/presets.js': 'presets.js',
  '/krea.js': 'krea.js',
}
const types: Record<string, string> = { js: 'text/javascript', css: 'text/css', html: 'text/html' }

const server = Bun.serve({
  hostname: process.env.HOST || '127.0.0.1',
  port: Number(process.env.PORT || 4173),
  idleTimeout: 120,
  async fetch(req) {
    const url = new URL(req.url)

    if (url.pathname.startsWith('/krea/')) {
      const path = url.pathname.slice(5)
      if (!allowed(req.method, path) || req.headers.get('sec-fetch-site') === 'cross-site') return new Response('forbidden', { status: 403 })
      const upstream = await fetch(`https://api.krea.ai${path}`, {
        method: req.method,
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: req.method === 'GET' ? undefined : await req.arrayBuffer(),
      })
      return new Response(upstream.body, {
        status: upstream.status,
        headers: { 'Content-Type': upstream.headers.get('content-type') || 'application/json' },
      })
    }

    if (url.pathname === '/img') {
      const target = URL.parse(url.searchParams.get('u') || '')
      if (target?.protocol !== 'https:' || !(target.hostname === 'krea.ai' || target.hostname.endsWith('.krea.ai'))) return new Response('forbidden', { status: 403 })
      const upstream = await fetch(target)
      return new Response(upstream.body, {
        status: upstream.status,
        headers: {
          'Content-Type': upstream.headers.get('content-type') || 'image/png',
          'Cache-Control': 'public, max-age=31536000, immutable',
        },
      })
    }

    const file = files[url.pathname]
    if (!file) return new Response('not found', { status: 404 })
    return new Response(Bun.file(`${root}/${file}`), {
      headers: { 'Cache-Control': 'no-cache', 'Content-Type': types[file.split('.').pop()!] },
    })
  },
})

console.log(`Flipbook running at http://${server.hostname}:${server.port}`)
