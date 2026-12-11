const PENDING = new Set(['backlogged', 'queued', 'scheduled', 'processing', 'sampling', 'intermediate-complete', 'finalizing'])
const ASPECTS = ['1:1', '4:5', '3:4', '2:3', '9:16', '5:4', '4:3', '3:2', '16:9', '21:9']

export const COST = 0.05
export const SECONDS = 7

export function nearestAspect(w, h) {
  const r = Math.log(w / h)
  const off = (a) => {
    const [x, y] = a.split(':').map(Number)
    return Math.abs(Math.log(x / y) - r)
  }
  return ASPECTS.reduce((best, a) => (off(a) < off(best) ? a : best))
}

const sleep = (ms, signal) =>
  new Promise((resolve) => {
    const t = setTimeout(resolve, ms)
    signal?.addEventListener('abort', () => (clearTimeout(t), resolve()), { once: true })
  })

async function api(path, init) {
  const res = await fetch(`/krea${path}`, init)
  const body = await res.json().catch(() => ({}))
  if (!res.ok) {
    const detail = body.details?.map((d) => `${d.field}: ${d.message}`).join(', ')
    const err = new Error(detail || body.error || `Request failed (${res.status})`)
    err.status = res.status
    throw err
  }
  return body
}

async function submit(take, frame, image, signal) {
  const body = JSON.stringify({
    prompt: frame.prompt,
    image_urls: [image],
    resolution: '1K',
    aspect_ratio: take.aspect,
    thinking_mode: 'fast',
    seed: take.seed,
  })
  for (let wait = 2000; ; wait = Math.min(wait * 1.6, 15000)) {
    try {
      return await api('/generate/image/krea/krea-3', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body })
    } catch (e) {
      if (e.status === 402) throw Object.assign(new Error('The workspace is out of credits. Add credits in Krea, then resume.'), { fatal: true })
      if (e.status === 401) throw Object.assign(new Error('The Krea API token was rejected. Check the token, then resume.'), { fatal: true })
      if (e.status && e.status !== 429 && e.status < 500) throw e
      await sleep(wait, signal)
      if (signal.aborted) throw e
    }
  }
}

async function waitFor(jobId, signal) {
  let misses = 0
  while (!signal.aborted) {
    await sleep(1500, signal)
    let job
    try {
      job = await api(`/jobs/${jobId}`)
      misses = 0
    } catch (e) {
      if (++misses > 8) throw e
      continue
    }
    if (job.status === 'completed') return job.result.urls[0]
    if (!PENDING.has(job.status)) throw new Error(job.error?.message || job.error?.code || `Job ${job.status}`)
  }
}

async function fetchImage(url) {
  const optim = `https://optim-images.krea.ai/${url.replace(/^https:\/\//, 'https---').replace(/[/.]/g, '-')}-1024.webp`
  for (const src of [optim, `/img?u=${encodeURIComponent(url)}`]) {
    const res = await fetch(src).catch(() => null)
    if (res?.ok && res.headers.get('content-type')?.startsWith('image/')) return res.blob()
  }
  throw new Error('Unable to download the result.')
}

export async function runTake(take, { grab, store, changed, signal, concurrency }) {
  const todo = take.frames.map((_, i) => i).filter((i) => take.frames[i].status !== 'done')
  let lock = Promise.resolve()
  const grabInOrder = (i) => {
    const p = lock.then(() => grab(i))
    lock = p.catch(() => {})
    return p
  }

  async function one(i) {
    const f = take.frames[i]
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        if (f.status !== 'submitted' || !f.jobId) {
          const image = await grabInOrder(i)
          if (signal.aborted) return
          f.jobId = (await submit(take, f, image, signal)).job_id
          f.status = 'submitted'
          f.error = null
          changed(i)
        }
        const url = await waitFor(f.jobId, signal)
        if (signal.aborted) return
        await store(i, await fetchImage(url))
        f.status = 'done'
        f.url = url
        changed(i)
        return
      } catch (e) {
        if (signal.aborted) return
        if (e.fatal) throw e
        Object.assign(f, { status: 'failed', jobId: null, error: e.message })
        changed(i)
      }
    }
  }

  let next = 0
  let fatal = null
  const worker = async () => {
    while (!signal.aborted && !fatal && next < todo.length) {
      try {
        await one(todo[next++])
      } catch (e) {
        fatal = e
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, todo.length) }, worker))
  if (fatal) throw fatal
}
