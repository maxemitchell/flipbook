import { idb, loadState, saveState } from './store.js'
import { decodeAudio, analyze, sampleFeatures, loudestStart, detectKicks, fitTaps } from './audio.js'
import { PRESETS } from './presets.js'
import { runTake, COST, nearestAspect } from './krea.js'

const $ = (id) => document.getElementById(id)
const COLORS = ['#a8350f', '#2048b3', '#25683f', '#7a34b0', '#7a5000', '#0a6670']
const SOURCES = { beat: 'Beat', kick: 'Kick drum', volume: 'Volume', bass: 'Bass', mid: 'Mids', treble: 'Treble', pulse: 'Beat pulse', time: 'Over time' }
const FPS = [6, 8, 12, 24]
const GRID_DEFAULTS = { mode: 'detected', tap: null, nudge: 0 }
const VAR_DEFAULTS = { every: 1, offset: 0, shuffle: false, sensitivity: 0.5, lo: 0, hi: 1, smooth: 0, hold: 0, invert: false, window: 400, bandLo: 30, bandHi: 120, jump: 1.3, gap: 160, rearm: 0.25 }
const STATUS = { pending: 'waiting', submitted: 'rendering', done: 'done', failed: 'failed' }
const pct = (x) => `${Math.round(x * 100)}%`
const ms = (x) => `${x} ms`
const hz = (x) => `${x} Hz`
const OUT = { lo: pct, hi: pct, sensitivity: pct, smooth: ms, hold: ms, window: ms, gap: ms, bandLo: hz, bandHi: hz, rearm: pct, jump: (x) => `${x.toFixed(2)}×` }
const uid = () => Math.random().toString(36).slice(2, 10)
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c])
const fmt = (t) => `${Math.floor(t / 60)}:${(t % 60).toFixed(1).padStart(4, '0')}`
const color = (i) => COLORS[i % COLORS.length]
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const once = (el, ev, ms = 5000) => new Promise((r) => {
  const t = setTimeout(r, ms)
  el.addEventListener(ev, () => (clearTimeout(t), r()), { once: true })
})
const fromPreset = (p) => ({
  presetId: p.id,
  template: p.template,
  vars: p.vars.map((v) => ({ ...VAR_DEFAULTS, ...structuredClone(v), id: uid() })),
})

const S = loadState({
  ...fromPreset(PRESETS[0]),
  fps: 12, duration: 8, start: 0, concurrency: 8, grid: GRID_DEFAULTS,
  view: 'source', footage: null, song: null, takeId: null, focus: null,
})
S.vars = S.vars.map((v) => ({ ...VAR_DEFAULTS, ...v }))
if (!FPS.includes(S.fps)) S.fps = 12
S.grid = { ...GRID_DEFAULTS, ...S.grid }
delete S.grid.tempo
delete S.engine
const save = () => saveState(S)
const focusVar = () => S.vars.find((v) => v.id === S.focus) || S.vars[0]
const segBtns = (act, items, cur) =>
  items.map(([v, l]) => `<button data-act="${act}" data-val="${v}" aria-pressed="${String(v) === String(cur)}">${l}</button>`).join('')

const R = {
  A: null, takes: [], blobs: new Map(), urls: new Map(), bitmaps: new Map(), decoding: new Set(),
  running: null, abort: null, playing: false, t: 0, clock0: 0, featKey: '', feat: null,
  tlKey: '', taps: [], recording: null, exporting: null, analyzing: false, dirty: true,
}

const audio = new Audio()
const foot = Object.assign(document.createElement('video'), { muted: true, playsInline: true, loop: true, preload: 'auto' })
const grabber = Object.assign(document.createElement('video'), { muted: true, playsInline: true, preload: 'auto' })
const stage = $('stage')
const sc = $('stage-canvas')
const sctx = sc.getContext('2d')

function toast(msg, error = false) {
  const el = $('toast')
  el.innerHTML = `<span>${esc(msg)}</span>${error ? '<button class="link" data-act="dismiss">Dismiss</button>' : ''}`
  el.classList.add('on')
  el.classList.toggle('error', error)
  clearTimeout(toast.t)
  if (!error) toast.t = setTimeout(() => el.classList.remove('on'), 3600)
}

function features() {
  const key = `${S.start}|${S.duration}|${S.fps}|${JSON.stringify(S.grid)}|${!!R.A}`
  if (key !== R.featKey) {
    R.featKey = key
    R.feat = R.A ? sampleFeatures(R.A, S.start, S.duration, S.fps, S.grid) : synthetic(S.duration, S.fps)
  }
  return R.feat
}

function synthetic(duration, fps) {
  const n = Math.max(1, Math.round(duration * fps))
  const wave = (k) => Array.from({ length: n }, (_, i) => 0.5 + 0.45 * Math.sin((i / fps) * k))
  const beats = Array.from({ length: n }, (_, i) => Math.floor((i / fps) * 2))
  const pulse = beats.map((b, i) => (i === 0 || beats[i - 1] !== b ? 1 : 0.2))
  return {
    n, fps, duration, beats, pulse,
    kick: { spec: Float32Array.from({ length: Math.ceil(duration * 43) * 24 }, (_, j) => Math.exp(-((Math.floor(j / 24) / 43) % 1) * 12)), bins: 24, binHz: 21.5, fr: 43, t0: 0 },
    volume: wave(0.8), bass: wave(1.7), mid: wave(1.1), treble: wave(2.3),
    beatTimes: Array.from({ length: Math.ceil(duration * 2) }, (_, k) => k / 2),
  }
}

function perm(v, n) {
  let h = 7
  for (const c of v.name) h = (h * 31 + c.charCodeAt(0)) | 0
  const p = [...Array(n).keys()]
  for (let i = n - 1; i > 0; i--) {
    h = (h * 1103515245 + 12345) | 0
    const j = Math.abs(h) % (i + 1)
    ;[p[i], p[j]] = [p[j], p[i]]
  }
  return p
}

const level = (v, feat, i) => {
  const r = v.source === 'time' ? i / Math.max(1, feat.n - 1) : feat[v.source][i]
  return v.invert ? 1 - r : r
}
const span = (v, y) => Math.min(1, Math.max(0, (y - v.lo) / Math.max(0.01, v.hi - v.lo)))

const tracks = new WeakMap()
function track(v, feat) {
  let cache = tracks.get(feat)
  if (!cache) tracks.set(feat, (cache = new Map()))
  const key = JSON.stringify(v)
  if (cache.has(key)) return cache.get(key)
  const n = v.options.length
  const idx = new Int16Array(feat.n).fill(-1)
  let x = null
  let kicks = null
  let kick = null
  if (n) {
    let raw
    if (v.source === 'beat' || v.source === 'kick') {
      const count = v.source === 'kick' ? (kicks = (kick = detectKicks(feat.kick, feat.fps, feat.n, v)).count) : feat.beats
      const order = v.shuffle ? perm(v, n) : null
      raw = (i) => {
        const k = (((Math.floor((count[i] + v.offset) / Math.max(1, v.every)) % n) + n) % n)
        return order ? order[k] : k
      }
    } else {
      x = new Float32Array(feat.n)
      const a = v.smooth > 0 ? 1 - Math.exp(-1000 / (feat.fps * v.smooth)) : 1
      let y = level(v, feat, 0)
      for (let i = 0; i < feat.n; i++) {
        y += (level(v, feat, i) - y) * a
        x[i] = span(v, y)
      }
      raw = (i) => Math.min(n - 1, Math.floor(x[i] * n))
    }
    const holdN = Math.round((v.hold / 1000) * feat.fps)
    let last = -Infinity
    for (let i = 0; i < feat.n; i++) {
      let k = raw(i)
      if (i > 0 && k !== idx[i - 1]) {
        if (i - last < holdN) k = idx[i - 1]
        else last = i
      }
      idx[i] = k
    }
  }
  const out = { idx, x, kicks, kick }
  cache.set(key, out)
  return out
}
const pick = (v, feat, i) => track(v, feat).idx[i]

function resolve(feat, i) {
  const parts = []
  let last = 0
  for (const m of S.template.matchAll(/\{([^{}]+)\}/g)) {
    parts.push({ text: S.template.slice(last, m.index) })
    const vi = S.vars.findIndex((v) => v.name === m[1].trim())
    const k = vi < 0 ? -1 : pick(S.vars[vi], feat, i)
    parts.push(k < 0 ? { text: m[0], missing: true } : { text: S.vars[vi].options[k], c: color(vi) })
    last = m.index + m[0].length
  }
  parts.push({ text: S.template.slice(last) })
  return parts
}
const promptOf = (parts) => parts.map((p) => p.text).join('').replace(/\s+/g, ' ').trim()

// Footage

async function loadFootage(blob) {
  const url = URL.createObjectURL(blob)
  foot.src = url
  grabber.src = url
  await once(foot, 'loadedmetadata')
  let d = foot.duration
  if (!isFinite(d)) {
    foot.currentTime = 1e7
    await once(foot, 'seeked')
    d = foot.duration
    foot.currentTime = 0
  }
  sc.width = 1280
  sc.height = Math.round((1280 * foot.videoHeight) / foot.videoWidth) || 720
  stage.classList.add('has-media')
  stage.style.setProperty('--ar', `${foot.videoWidth} / ${foot.videoHeight}`)
  return { duration: d, w: foot.videoWidth, h: foot.videoHeight }
}

async function setFootage(blob, name, recorded) {
  try {
    const m = await loadFootage(blob)
    await idb.put('media', 'footage', blob)
    const duration = isFinite(m.duration) && m.duration > 0 ? (recorded ? Math.min(recorded, m.duration) : m.duration) : recorded
    S.footage = { name, duration, w: m.w, h: m.h }
    S.view = 'source'
    save()
    renderAll()
  } catch {
    toast('Unable to read that video. Try an MP4 or WebM file.', true)
  }
}

const gc = document.createElement('canvas')
async function grab(take, i) {
  if (grabber.readyState < 1) await once(grabber, 'loadedmetadata')
  const d = S.footage.duration
  const ft = Math.min(d - 0.04, (i / take.fps) % d)
  if (Math.abs(grabber.currentTime - ft) > 0.001 || grabber.readyState < 2) {
    const p = once(grabber, 'seeked')
    grabber.currentTime = ft
    await p
  }
  const s = Math.min(1, 1024 / Math.max(grabber.videoWidth, grabber.videoHeight))
  gc.width = Math.round(grabber.videoWidth * s)
  gc.height = Math.round(grabber.videoHeight * s)
  gc.getContext('2d').drawImage(grabber, 0, 0, gc.width, gc.height)
  return gc.toDataURL('image/jpeg', 0.86)
}

async function record() {
  let stream
  try {
    stream = await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false })
  } catch {
    toast('Camera access is blocked. Allow it in your browser\'s site settings, then try again.', true)
    return
  }
  pause()
  const cam = $('cam')
  cam.srcObject = stream
  await cam.play()
  stage.classList.add('live')
  R.recording = { cancel: false }
  renderFootage()
  for (const n of [3, 2, 1]) {
    $('count').textContent = n
    $('count').classList.add('on')
    await sleep(800)
    if (R.recording.cancel) break
  }
  $('count').classList.remove('on')
  const finish = () => {
    stream.getTracks().forEach((t) => t.stop())
    stage.classList.remove('live')
    audio.pause()
    R.recording = null
  }
  if (R.recording.cancel) {
    finish()
    renderFootage()
    return
  }
  const mime = ['video/webm;codecs=vp9', 'video/webm', 'video/mp4'].find((m) => MediaRecorder.isTypeSupported(m))
  const rec = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 6e6 })
  const chunks = []
  rec.ondataavailable = (e) => e.data.size && chunks.push(e.data)
  const stopped = new Promise((r) => (rec.onstop = r))
  R.recording.rec = rec
  rec.start(250)
  const t0 = performance.now()
  if (R.A) {
    audio.currentTime = S.start
    audio.play()
  }
  const timer = setInterval(() => {
    const s = (performance.now() - t0) / 1000
    if ($('rec-time')) $('rec-time').textContent = `${s.toFixed(1)}s of ${S.duration}s`
    if (s >= S.duration && rec.state === 'recording') rec.stop()
  }, 100)
  await stopped
  clearInterval(timer)
  const dur = (performance.now() - t0) / 1000
  finish()
  await setFootage(new Blob(chunks, { type: mime }), 'Webcam recording', dur)
}

// Song

async function loadSong(blob) {
  R.analyzing = true
  renderSong()
  await sleep(30)
  try {
    R.A = analyze(await decodeAudio(blob))
    audio.src = URL.createObjectURL(blob)
  } finally {
    R.analyzing = false
  }
  R.featKey = ''
}

async function setSong(blob, name) {
  try {
    await loadSong(blob)
  } catch {
    toast('Unable to read that audio file. Try an MP3, WAV or M4A file.', true)
    renderSong()
    return
  }
  await idb.put('media', 'song', blob)
  S.song = { name }
  resetGrid()
  S.duration = Math.min(S.duration, Math.floor(R.A.duration))
  S.start = loudestStart(R.A, S.duration)
  save()
  renderAll()
}

function clampStart() {
  if (R.A) S.start = Math.max(0, Math.min(S.start, R.A.duration - S.duration))
}

// Playback

function now() {
  if (!R.playing) return R.t
  if (R.A) {
    let t = audio.currentTime - S.start
    if (t >= S.duration || t < -0.5) {
      audio.currentTime = S.start
      t = 0
    }
    return Math.max(0, t)
  }
  let t = (performance.now() - R.clock0) / 1000
  if (t >= S.duration) {
    R.clock0 = performance.now()
    t = 0
  }
  return t
}

function play() {
  R.playing = true
  if (R.A) {
    audio.currentTime = S.start + R.t
    audio.play()
  }
  R.clock0 = performance.now() - R.t * 1000
  $('play').classList.add('on')
  $('play').setAttribute('aria-label', 'Pause')
}

function pause() {
  R.t = now()
  R.playing = false
  audio.pause()
  foot.pause()
  $('play').classList.remove('on')
  $('play').setAttribute('aria-label', 'Play')
}

function seek(t) {
  R.t = Math.max(0, Math.min(S.duration - 0.001, t))
  if (R.playing) {
    if (R.A) audio.currentTime = S.start + R.t
    R.clock0 = performance.now() - R.t * 1000
  }
}

function syncFoot(t) {
  const d = S.footage?.duration
  if (!d) return
  const want = t % d
  if (R.playing) {
    if (foot.paused) foot.play().catch(() => {})
    if (Math.abs(foot.currentTime - want) > 0.3) foot.currentTime = want
  } else {
    if (!foot.paused) foot.pause()
    if (Math.abs(foot.currentTime - want) > 0.02 && !foot.seeking) foot.currentTime = want
  }
}

const fkey = (take, i) => `${take.id}:${String(i).padStart(4, '0')}`

async function frameBlob(take, i) {
  const k = fkey(take, i)
  if (!R.blobs.has(k)) R.blobs.set(k, await idb.get('frames', k))
  return R.blobs.get(k)
}

async function frameUrl(take, i) {
  const k = fkey(take, i)
  if (!R.urls.has(k)) {
    const b = await frameBlob(take, i)
    if (!b) return null
    R.urls.set(k, URL.createObjectURL(b))
  }
  return R.urls.get(k)
}

function bitmap(take, i) {
  const k = fkey(take, i)
  const b = R.bitmaps.get(k)
  if (b) {
    R.bitmaps.delete(k)
    R.bitmaps.set(k, b)
    return b
  }
  if (take.frames[i]?.status === 'done' && !R.decoding.has(k)) {
    R.decoding.add(k)
    frameBlob(take, i)
      .then((bl) => bl && createImageBitmap(bl))
      .then((bm) => {
        if (!bm) return
        R.bitmaps.set(k, bm)
        while (R.bitmaps.size > 48) {
          const [ok, ob] = R.bitmaps.entries().next().value
          R.bitmaps.delete(ok)
          ob.close()
        }
      })
      .catch(() => {})
      .finally(() => R.decoding.delete(k))
  }
  return null
}

function bitmapNear(take, i) {
  const b = bitmap(take, i)
  if (b) return b
  for (let j = i - 1; j >= Math.max(0, i - 48); j--) {
    const c = R.bitmaps.get(fkey(take, j))
    if (c) return c
  }
  return null
}

function prefetch(take, i) {
  for (let j = i + 1; j < Math.min(take.frames.length, i + 8); j++) bitmap(take, j)
}

const currentTake = () => R.takes.find((t) => t.id === S.takeId) || null
const viewTake = () => (S.view === 'take' ? currentTake() : null)

function drawContain(img, w, h) {
  const s = Math.min(sc.width / w, sc.height / h)
  const dw = w * s
  const dh = h * s
  sctx.drawImage(img, (sc.width - dw) / 2, (sc.height - dh) / 2, dw, dh)
}

let lastI = -1
let lastNote = ''
function tick() {
  requestAnimationFrame(tick)
  const t = now()
  R.t = t
  const feat = features()
  const take = viewTake()
  const fps = take ? take.fps : S.fps
  const n = take ? take.frames.length : feat.n
  const i = Math.max(0, Math.min(n - 1, Math.floor(t * fps)))
  let note = ''

  sctx.fillStyle = '#e8e3d7'
  sctx.fillRect(0, 0, sc.width, sc.height)
  const b = take && bitmapNear(take, i)
  if (b) {
    drawContain(b, b.width, b.height)
    prefetch(take, i)
    if (take.frames[i].status !== 'done') note = `Frame ${i + 1} is ${take.frames[i].status === 'failed' ? 'failed' : 'rendering'}`
  } else if (S.footage && foot.readyState >= 2) {
    syncFoot(t)
    drawContain(foot, foot.videoWidth, foot.videoHeight)
    if (take) {
      prefetch(take, i)
      note = 'Source shown until frames arrive'
    }
  }
  if (note !== lastNote) {
    lastNote = note
    $('stage-note').textContent = note
    $('stage-note').classList.toggle('on', !!note)
  }

  $('clock').textContent = fmt(t)
  if (i !== lastI || R.dirty) {
    lastI = i
    R.dirty = false
    tl.setAttribute('aria-valuetext', `${fmt(t)}, frame ${i + 1} of ${n}`)
    showResolved(take, feat, i)
    document.querySelector('.cell.cur')?.classList.remove('cur')
    const cell = $('strip').children[i]
    if (cell && take) {
      cell.classList.add('cur')
      const st = $('strip')
      if (R.playing && (cell.offsetLeft < st.scrollLeft || cell.offsetLeft + cell.offsetWidth > st.scrollLeft + st.clientWidth))
        st.scrollLeft = cell.offsetLeft - st.clientWidth / 2
    }
  }
  if (R.exporting && $('export-btn')) $('export-btn').textContent = `Exporting ${R.exporting.t.toFixed(1)}s`
  drawTimeline(t, feat)
}

function apiSnippet(prompt) {
  const body = { prompt, image_urls: ['data:image/jpeg;base64,...'], resolution: '1K', aspect_ratio: S.footage ? nearestAspect(S.footage.w, S.footage.h) : '16:9', thinking_mode: 'fast' }
  return `curl https://api.krea.ai/generate/image/krea/krea-3 \\
  -H "Authorization: Bearer $KREA_API_TOKEN" \\
  -H "Content-Type: application/json" \\
  -d '${JSON.stringify(body, null, 2).replace(/'/g, "'\\''")}'

# then poll GET https://api.krea.ai/jobs/{job_id} until status is completed`
}

function logJob(take, i) {
  const f = take.frames[i]
  R.log = [`frame ${String(i + 1).padStart(3)}   job ${f.jobId?.slice(0, 8) || '--------'}   ${(f.ms / 1000).toFixed(1)} s`, ...(R.log || [])].slice(0, 6)
  $('api-log').innerHTML = R.log.map((l) => `<li>${esc(l)}</li>`).join('')
}

function showResolved(take, feat, i) {
  const el = $('resolved')
  $('api-code').textContent = apiSnippet(take ? take.frames[i]?.prompt || '' : promptOf(resolve(feat, Math.min(i, feat.n - 1))))
  if (take) {
    el.textContent = take.frames[i]?.prompt || ''
    return
  }
  el.innerHTML = resolve(feat, Math.min(i, feat.n - 1))
    .map((p) => (p.missing ? `<span class="missing">${esc(p.text)}</span>` : p.c ? `<mark style="--c:${p.c}">${esc(p.text)}</mark>` : esc(p.text)))
    .join('')
}

// Timeline

const tl = $('timeline')
const tctx = tl.getContext('2d')
const tlStatic = document.createElement('canvas')

function drawLane(x, v, vi, feat, X, Y, W, H, detail) {
  const tr = track(v, feat)
  const n = v.options.length
  const fw = W / feat.n
  const c = color(vi)
  let prev = -2
  for (let i = 0; i < feat.n; i++) {
    const k = tr.idx[i]
    if (k < 0) continue
    x.globalAlpha = (detail ? 0.06 : 0.16) + (detail ? 0.22 : 0.6) * (n > 1 ? k / (n - 1) : 0.5)
    x.fillStyle = c
    x.fillRect(X + i * fw, Y, fw + 0.5, H)
    if (k !== prev && i > 0) {
      x.globalAlpha = 1
      x.fillStyle = '#fbfaf6'
      x.fillRect(X + i * fw, Y, 1, H)
    }
    prev = k
  }
  x.globalAlpha = 1
  if (!detail) return
  const yOf = (val) => Y + H - 2 - val * (H - 4)
  const hline = (val) => {
    const y = Math.round(yOf(val)) + 0.5
    x.beginPath()
    x.moveTo(X, y)
    x.lineTo(X + W, y)
    x.stroke()
  }
  const plot = (f, alpha, width) => {
    x.globalAlpha = alpha
    x.lineWidth = width
    x.beginPath()
    for (let i = 0; i < feat.n; i++) x[i ? 'lineTo' : 'moveTo'](X + (i + 0.5) * fw, yOf(f(i)))
    x.stroke()
  }
  x.strokeStyle = c
  x.lineWidth = 1
  x.setLineDash([2, 3])
  x.globalAlpha = 0.55
  if (tr.x) for (let j = 1; j < n; j++) hline(j / n)
  x.setLineDash([])
  if (tr.x) {
    plot((i) => span(v, level(v, feat, i)), 0.3, 1)
    plot((i) => tr.x[i], 1, 1.5)
  } else if (tr.kick) {
    const k = tr.kick
    x.fillStyle = c
    x.globalAlpha = 0.35
    for (let i = 0; i < feat.n; i++) {
      const bh = k.energy[i] * (H - 4)
      x.fillRect(X + i * fw, Y + H - 2 - bh, Math.max(1, fw - 1), bh)
    }
    x.setLineDash([3, 2])
    plot((i) => k.thresh[i], 0.9, 1)
    x.setLineDash([])
    x.globalAlpha = 1
    for (const t of k.hits) x.fillRect(X + (t / feat.duration) * W - 1, Y, 2, 5)
  }
  x.globalAlpha = 1
}

const laneH = () => 40

function drawTimeline(t, feat) {
  const dpr = devicePixelRatio || 1
  const w = tl.clientWidth || 600
  const lh = laneH()
  const h = 52 + S.vars.length * (lh + 4) + 2
  const key = `${R.featKey}|${JSON.stringify(S.vars)}|${w}|${dpr}|${S.focus}`
  if (key !== R.tlKey) {
    R.tlKey = key
    tl.style.height = `${h}px`
    tl.width = tlStatic.width = Math.round(w * dpr)
    tl.height = tlStatic.height = Math.round(h * dpr)
    const x = tlStatic.getContext('2d')
    x.setTransform(dpr, 0, 0, dpr, 0, 0)
    x.clearRect(0, 0, w, h)
    if (R.A) {
      const data = R.A.buffer.getChannelData(0)
      const sr = R.A.buffer.sampleRate
      const a = Math.floor(S.start * sr)
      const per = (S.duration * sr) / w
      x.fillStyle = 'rgba(95,90,79,.45)'
      for (let px = 0; px < w; px++) {
        let m = 0
        for (let s = Math.floor(a + px * per), e = Math.floor(a + (px + 1) * per); s < e; s += 4) m = Math.max(m, Math.abs(data[s] || 0))
        const bh = Math.max(1, m * 40)
        x.fillRect(px, 24 - bh / 2, 1, bh)
      }
    } else {
      x.fillStyle = '#5f5a4f'
      x.font = '12px Inter, sans-serif'
      x.fillText('No song yet. Using 120 BPM.', 0, 28)
    }
    x.fillStyle = 'rgba(29,28,25,.55)'
    for (const bt of feat.beatTimes) x.fillRect(Math.round((bt / S.duration) * w), 2, 1, 44)
    const focused = focusVar()
    S.vars.forEach((v, vi) => {
      const y = 52 + vi * (lh + 4)
      drawLane(x, v, vi, feat, 0, y, w, lh, true)
      x.font = '500 10px Inter, sans-serif'
      x.fillStyle = 'rgba(251,250,246,.92)'
      x.fillRect(2, y + 1, x.measureText(v.name).width + 8, 12)
      x.fillStyle = color(vi)
      x.fillText(v.name, 6, y + 10)
      if (v === focused) {
        x.strokeStyle = color(vi)
        x.lineWidth = 1.5
        x.strokeRect(0.75, y + 0.75, w - 1.5, lh - 1.5)
      }
    })
  }
  tctx.setTransform(1, 0, 0, 1, 0, 0)
  tctx.clearRect(0, 0, tl.width, tl.height)
  tctx.drawImage(tlStatic, 0, 0)
  tctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  tctx.fillStyle = '#b53a16'
  tctx.fillRect(Math.round((t / S.duration) * w) - 0.75, 0, 1.5, h)
}

function scrub(e) {
  const r = tl.getBoundingClientRect()
  seek(((e.clientX - r.left) / r.width) * S.duration)
}
tl.addEventListener('pointerdown', (e) => {
  tl.setPointerCapture(e.pointerId)
  {
    const v = S.vars[Math.floor((e.clientY - tl.getBoundingClientRect().top - 52) / (laneH() + 4))]
    if (v && v.id !== S.focus) {
      S.focus = v.id
      save()
      renderTune()
    }
  }
  scrub(e)
})
tl.addEventListener('pointermove', (e) => e.buttons && scrub(e))
tl.addEventListener('keydown', (e) => {
  const fps = (viewTake() || S).fps
  const step = { ArrowLeft: -1, ArrowRight: 1 }[e.key]
  if (step) seek((Math.floor(R.t * fps) + step * (e.shiftKey ? fps : 1) + 0.5) / fps)
  else if (e.key === 'Home') seek(0)
  else if (e.key === 'End') seek(S.duration)
  else return
  e.preventDefault()
})

// Song overview

function drawOverview() {
  const c = $('overview')
  if (!c || !R.A) return
  const dpr = devicePixelRatio || 1
  const w = c.clientWidth
  const h = 44
  c.width = w * dpr
  c.height = h * dpr
  const x = c.getContext('2d')
  x.setTransform(dpr, 0, 0, dpr, 0, 0)
  const p = R.A.peaks
  const x0 = (S.start / R.A.duration) * w
  const x1 = ((S.start + S.duration) / R.A.duration) * w
  for (let px = 0; px < w; px++) {
    let m = 0
    for (let k = Math.floor((px / w) * p.length); k < Math.floor(((px + 1) / w) * p.length); k++) m = Math.max(m, p[k])
    x.fillStyle = px >= x0 && px <= x1 ? '#1d1c19' : '#c9c2b2'
    const bh = Math.max(1, m * h * 0.9)
    x.fillRect(px, (h - bh) / 2, 1, bh)
  }
  x.strokeStyle = '#b53a16'
  x.lineWidth = 1.5
  x.strokeRect(x0, 0.75, x1 - x0, h - 1.5)
  const lbl = $('seg-label')
  if (lbl) lbl.innerHTML = `<span>${fmt(S.start)}</span><span>${Math.round(S.grid.mode === 'tap' && S.grid.tap ? 60 / S.grid.tap.period : R.A.bpm)} BPM</span><span>${fmt(S.start + S.duration)}</span>`
}

function bindOverview() {
  const c = $('overview')
  if (!c) return
  let grab = 0
  const at = (e) => {
    const r = c.getBoundingClientRect()
    return ((e.clientX - r.left) / r.width) * R.A.duration
  }
  c.addEventListener('pointerdown', (e) => {
    c.setPointerCapture(e.pointerId)
    const t = at(e)
    grab = t >= S.start && t <= S.start + S.duration ? t - S.start : S.duration / 2
    S.start = t - grab
    clampStart()
    drawOverview()
  })
  c.addEventListener('pointermove', (e) => {
    if (!e.buttons) return
    S.start = at(e) - grab
    clampStart()
    drawOverview()
  })
  c.addEventListener('pointerup', () => {
    S.start = Math.round(S.start * 100) / 100
    seek(0)
    refresh()
  })
}

// Panels

function renderFootage() {
  const el = $('footage')
  document.querySelector('[data-act="clear-footage"]').hidden = !S.footage || !!R.recording
  if (R.recording) {
    el.innerHTML = `<div class="rec"><span class="rec-dot"></span><span class="mono" id="rec-time">Get ready</span><div class="spacer"></div><button class="btn small" data-act="stop-rec">Stop</button></div>`
    return
  }
  el.innerHTML = `${
    S.footage
      ? `<div class="file"><span class="file-name">${esc(S.footage.name)}</span><span class="mono meta">${S.footage.duration.toFixed(1)}s</span></div>`
      : `<label class="drop"><strong>Drop a video</strong><input type="file" accept="video/*" data-file="footage" class="vh"></label>`
  }<div class="row"><button class="btn small" data-act="record">Record webcam</button></div>`
}

function renderSong() {
  const el = $('song')
  document.querySelector('[data-act="clear-song"]').hidden = !S.song || R.analyzing
  if (R.analyzing) {
    el.innerHTML = '<p class="hint pulse">Finding the beat</p>'
    return
  }
  el.innerHTML = S.song && R.A
    ? `<div class="file"><span class="file-name">${esc(S.song.name)}</span><span class="mono meta">${fmt(R.A.duration)}</span></div>
       <canvas id="overview" class="overview" height="44"></canvas>
       <div class="between mono" id="seg-label"></div>
       <div class="grid-ctl">
         <div class="field"><span id="beat-label">Beat</span><div class="seg" role="group" aria-labelledby="beat-label">${segBtns('beat-mode', [['detected', 'Detected'], ['tap', 'Tap']], S.grid.mode)}</div></div>
         ${S.grid.mode === 'tap' ? '<div class="row"><button class="btn small" data-act="tap">Tap</button><span class="hint">Tap along as it plays, or press T</span></div>' : ''}
         <label class="field"><span>Nudge <output id="nudge-label">${nudgeLabel(S.grid.nudge)}</output></span><input type="range" min="-250" max="250" step="5" value="${S.grid.nudge}" data-input="nudge" /></label>
       </div>`
    : `<label class="drop"><strong>Drop a song</strong><input type="file" accept="audio/*" data-file="song" class="vh"></label>`
  requestAnimationFrame(() => {
    drawOverview()
    bindOverview()
  })
}

const nudgeLabel = (ms) => `${ms > 0 ? '+' : ''}${ms} ms`

function resetGrid() {
  S.grid = { ...GRID_DEFAULTS }
  R.taps = []
}

function tapTempo() {
  if (!R.A) return
  if (!R.playing) play()
  if (S.grid.mode !== 'tap') {
    S.grid.mode = 'tap'
    renderSong()
  }
  const t = audio.currentTime
  const last = R.taps.at(-1)
  if (last !== undefined && (t <= last || t - last > 2)) R.taps = []
  R.taps.push(t)
  const fit = fitTaps(R.taps)
  if (!fit) return
  S.grid.tap = fit
  refresh()
}

function renderOutput() {
  const max = R.A ? Math.min(30, Math.floor(R.A.duration)) : 30
  $('output').innerHTML = `
    <div class="field"><span id="fps-label">FPS</span><div class="seg" role="group" aria-labelledby="fps-label">${segBtns('fps', FPS.map((f) => [f, f]), S.fps)}</div></div>
    <label class="field"><span>Length <output id="dur-label">${S.duration}s</output></span><input type="range" min="2" max="${max}" step="1" value="${S.duration}" data-input="duration" /></label>
`
}

const knob = (v, f, label, min, max, step) =>
  `<label class="knob"><span>${label}<output>${OUT[f](v[f])}</output></span><input type="range" min="${min}" max="${max}" step="${step}" value="${v[f]}" data-field="${f}" /></label>`
const stepper = (v, f, label, min, max) =>
  `<label class="knob inline"><span>${label}</span><input type="number" class="num-in" min="${min}" max="${max}" value="${v[f]}" data-field="${f}" /></label>`
const toggle = (v, f, label) => `<label class="check"><input type="checkbox" data-field="${f}" ${v[f] ? 'checked' : ''} />${label}</label>`

function tuneControls(v) {
  if (v.source === 'beat') return `<div class="knobs">${stepper(v, 'every', 'Every N beats', 1, 16)}${toggle(v, 'shuffle', 'Shuffle')}</div>`
  if (v.source === 'kick')
    return `<div class="knobs">${knob(v, 'sensitivity', 'Sensitivity', 0.05, 0.95, 0.01)}${knob(v, 'hold', 'Hold', 0, 1000, 25)}${stepper(v, 'every', 'Every N kicks', 1, 16)}${toggle(v, 'shuffle', 'Shuffle')}</div>`
  return `<div class="knobs">${knob(v, 'smooth', 'Smoothing', 0, 1000, 25)}${knob(v, 'hold', 'Hold', 0, 1000, 25)}${toggle(v, 'invert', 'Invert')}</div>`
}

function varHead(v, vi) {
  return `<div class="var-head"><span class="swatch" aria-hidden="true"></span>
    <input class="var-name" data-field="name" value="${esc(v.name)}" aria-label="Variable name" />
    <select data-field="source" aria-label="Driven by">${Object.entries(SOURCES).map(([k, l]) => `<option value="${k}" ${k === v.source ? 'selected' : ''}>${l}</option>`).join('')}</select>
    <button class="icon" data-act="del-var" aria-label="Remove ${esc(v.name)}">×</button></div>`
}

const lines = (v) =>
  `<textarea class="lined" data-field="options" rows="${Math.max(2, v.options.length)}" spellcheck="false" aria-label="Lines for ${esc(v.name)}, one per line">${esc(v.options.join('\n'))}</textarea>`

function renderVars() {
  $('template').value = S.template
  const f = focusVar()
  $('vars').innerHTML = S.vars
    .map((v, vi) => `<div class="var${v === f ? ' focused' : ''}" style="--c:${color(vi)}" data-var="${v.id}">${varHead(v, vi)}${lines(v)}</div>`)
    .join('')
  renderTune()
}

function renderTune() {
  const el = $('tune')
  if (!S.vars.length) {
    el.hidden = true
    el.innerHTML = ''
    R.tlKey = ''
    return
  }
  const v = focusVar()
  const vi = S.vars.indexOf(v)
  el.hidden = false
  el.innerHTML = `<div class="var focused" style="--c:${color(vi)}" data-var="${v.id}">
    <div class="tune-head"><span class="swatch" aria-hidden="true"></span><b>${esc(v.name)}</b>
      <div class="spacer"></div><div class="seg" role="group" aria-label="Variable to tune">${segBtns('focus-var', S.vars.map((x) => [x.id, esc(x.name)]), v.id)}</div></div>
    ${tuneControls(v)}</div>`
  R.tlKey = ''
}

function renderPresets() {
  $('preset').innerHTML =
    PRESETS.map((p) => `<option value="${p.id}">${p.name}</option>`).join('') +
    (S.presetId === 'custom' ? '<option value="custom">Custom</option>' : '')
  $('preset').value = S.presetId
}

function refresh() {
  clampStart()
  save()
  renderPresets()
  const n = features().n
  $('estimate').innerHTML = `<span>${n} frames</span><span>$${(n * COST).toFixed(2)}</span>`
  R.dirty = true
  drawOverview()
}

function renderView() {
  for (const b of document.querySelectorAll('#view-seg button')) b.setAttribute('aria-pressed', String(b.dataset.val === S.view))
  R.dirty = true
}

function renderTakeHead() {
  const take = currentTake()
  $('render').disabled = !!R.running
  $('render').textContent = R.running ? 'Rendering' : 'Render'
  if (!take) {
    $('take-head').innerHTML = ''
    $('progress').style.width = '0'
    return
  }
  const n = take.frames.length
  const done = take.frames.filter((f) => f.status === 'done').length
  const failed = take.frames.filter((f) => f.status === 'failed').length
  const running = R.running === take
  $('progress').style.width = `${(100 * done) / n}%`
  $('take-head').innerHTML = `<h3>Take ${take.num}</h3>
    <span class="mono meta">${done} of ${n} frames</span>
    ${failed ? `<span class="mono" style="color:var(--accent)">${failed} failed</span>` : ''}
    <div class="spacer"></div>
    ${running ? '<button class="btn small" data-act="stop-take">Stop</button>' : done < n ? `<button class="btn small" data-act="resume">${failed ? 'Retry failed' : 'Resume'}</button>` : ''}
    ${take.exported && !R.exporting ? '<button class="link" data-act="download">Download</button>' : ''}
    <button class="link danger" data-act="del-take" aria-label="Delete take ${take.num}">Delete</button>
    <button class="btn small ${done === n ? 'primary' : ''}" id="export-btn" data-act="export" ${!done || R.exporting ? 'disabled' : ''}>Export</button>`
}

function renderStrip() {
  const take = currentTake()
  const strip = $('strip')
  if (!take) {
    strip.innerHTML = ''
    return
  }
  strip.innerHTML = take.frames.map((f, i) => `<button class="cell ${f.status}" data-act="seek-frame" data-val="${i}" aria-label="Frame ${i + 1}, ${STATUS[f.status]}"></button>`).join('')
  take.frames.forEach((f, i) => f.status === 'done' && paintCell(take, i))
  R.dirty = true
}

async function paintCell(take, i) {
  if (take !== currentTake()) return
  const cell = $('strip').children[i]
  if (!cell) return
  const f = take.frames[i]
  cell.className = `cell ${f.status}${i === lastI ? ' cur' : ''}`
  cell.title = f.error ? `Frame ${i + 1}: ${f.error}` : `Frame ${i + 1}`
  cell.setAttribute('aria-label', `Frame ${i + 1}, ${STATUS[f.status]}${f.error ? `: ${f.error}` : ''}`)
  if (f.status === 'done' && !cell.firstChild) {
    const url = await frameUrl(take, i)
    if (url && !cell.firstChild) cell.innerHTML = `<img src="${url}" alt="" loading="lazy" />`
  }
}

function renderTakes() {
  renderTakeHead()
  renderStrip()
  $('takes-list').innerHTML = R.takes.length < 2 ? '' : R.takes
    .map((t) => `<button class="take-chip" data-act="open-take" data-take="${t.id}" aria-label="Open take ${t.num}" aria-current="${t.id === S.takeId}"><span class="blank"></span><span>${t.num}</span></button>`)
    .join('')
  for (const t of R.takes) {
    const i = t.frames.findIndex((f) => f.status === 'done')
    if (i >= 0)
      frameUrl(t, i).then((url) => {
        const slot = document.querySelector(`[data-take="${t.id}"] .blank`)
        if (url && slot) slot.outerHTML = `<img src="${url}" alt="" />`
      })
  }
}

function renderAll() {
  renderFootage()
  renderSong()
  renderOutput()
  renderVars()
  renderView()
  renderTakes()
  refresh()
  stage.classList.toggle('has-media', !!S.footage)
}

// Takes

const saveTimers = new Map()
function saveTake(take, delay = 0) {
  clearTimeout(saveTimers.get(take.id))
  saveTimers.set(take.id, setTimeout(() => idb.put('takes', take.id, take), delay))
}

async function startRender() {
  if (!S.footage) return toast('Add footage first.')
  if (!S.template.trim()) return toast('Write a prompt first.')
  if (!R.A && !confirm('No song yet. Render with a steady 120 BPM and no audio?')) return
  const feat = features()
  const take = {
    id: uid(),
    num: Math.max(0, ...R.takes.map((t) => t.num)) + 1,
    createdAt: Date.now(),
    fps: S.fps,
    duration: S.duration,
    start: S.start,
    aspect: nearestAspect(S.footage.w, S.footage.h),
    seed: Math.floor(Math.random() * 1e6),
    status: 'running',
    exported: null,
    frames: Array.from({ length: feat.n }, (_, i) => ({
      prompt: promptOf(resolve(feat, i)),
      strength: Math.round((0.35 + 0.4 * feat.volume[i]) * 100) / 100,
      status: 'pending',
    })),
  }
  R.takes.unshift(take)
  S.takeId = take.id
  S.view = 'take'
  save()
  renderView()
  renderTakes()
  saveTake(take)
  run(take)
}

async function run(take) {
  if (R.running) return toast('Another take is rendering.')
  if (!S.footage) return toast('Add the footage again to resume.')
  R.abort = new AbortController()
  R.running = take
  take.status = 'running'
  for (const f of take.frames) if (f.status === 'failed') f.status = 'pending'
  renderTakes()
  try {
    await runTake(take, {
      grab: (i) => grab(take, i),
      store: async (i, blob) => {
        const k = fkey(take, i)
        R.blobs.set(k, blob)
        await idb.put('frames', k, blob)
      },
      changed: (i) => {
        const f = take.frames[i]
        if (f.status === 'submitted') f.t0 = Date.now()
        if (f.status === 'done' && f.t0) {
          f.ms = Date.now() - f.t0
          logJob(take, i)
        }
        saveTake(take, 400)
        paintCell(take, i)
        if (take === currentTake()) renderTakeHead()
      },
      signal: R.abort.signal,
      concurrency: S.concurrency,
    })
    take.status = R.abort.signal.aborted ? 'stopped' : 'finished'
    const failed = take.frames.filter((f) => f.status === 'failed')
    if (failed.length) toast(`${failed.length} frames failed: ${failed[0].error}. Select Retry failed to try them again.`, true)
    else if (take.status === 'finished') toast(`Take ${take.num} is done.`)
  } catch (e) {
    take.status = 'stopped'
    toast(e.message, true)
  }
  R.running = null
  saveTake(take)
  renderTakes()
}

async function deleteTake(take) {
  if (!confirm(`Delete take ${take.num}?`)) return
  if (R.running === take) R.abort.abort()
  R.takes = R.takes.filter((t) => t !== take)
  for (const [k, u] of R.urls) if (k.startsWith(take.id)) (URL.revokeObjectURL(u), R.urls.delete(k))
  for (const k of [...R.blobs.keys()]) if (k.startsWith(take.id)) R.blobs.delete(k)
  await Promise.all([idb.del('takes', take.id), idb.delPrefix('frames', `${take.id}:`), idb.del('media', `export:${take.id}`)])
  if (S.takeId === take.id) {
    S.takeId = R.takes[0]?.id || null
    if (!S.takeId) S.view = 'source'
  }
  save()
  renderView()
  renderTakes()
}

function openTake(take) {
  S.takeId = take.id
  S.view = 'take'
  Object.assign(S, { start: take.start, duration: take.duration, fps: take.fps })
  seek(0)
  renderOutput()
  renderView()
  renderTakes()
  refresh()
}

function download(blob, name) {
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob)
  a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 60000)
}

const MEDIABUNNY = 'https://cdn.jsdelivr.net/npm/mediabunny@1.66.7/dist/bundles/mediabunny.min.mjs'

function sliceAudio(buf, start, duration) {
  const a = Math.min(buf.length - 1, Math.floor(start * buf.sampleRate))
  const length = Math.max(1, Math.min(buf.length - a, Math.round(duration * buf.sampleRate)))
  const out = new AudioBuffer({ length, numberOfChannels: buf.numberOfChannels, sampleRate: buf.sampleRate })
  for (let c = 0; c < buf.numberOfChannels; c++) out.copyToChannel(buf.getChannelData(c).subarray(a, a + length), c)
  return out
}

// Encodes the frames directly with WebCodecs rather than recording playback: every image gets the same
// near-lossless quality, frame timing is exact, and it runs faster than real time.
async function exportTake(take) {
  if (R.exporting) return
  const first = take.frames.findIndex((f) => f.status === 'done')
  if (first < 0) return
  pause()
  R.exporting = { take, t: 0 }
  renderTakeHead()
  let output = null
  try {
    const mb = await import(MEDIABUNNY)
    const b0 = await createImageBitmap(await frameBlob(take, first))
    const s = Math.min(1, 1280 / b0.width)
    const c = document.createElement('canvas')
    c.width = Math.round((b0.width * s) / 2) * 2
    c.height = Math.round((b0.height * s) / 2) * 2
    const x = c.getContext('2d')
    x.drawImage(b0, 0, 0, c.width, c.height)
    b0.close()

    const format = new mb.Mp4OutputFormat({ fastStart: 'in-memory' })
    output = new mb.Output({ format, target: new mb.BufferTarget() })
    const quality = new mb.Quality({ quality: 0.9 })
    const vcodec = await mb.getFirstEncodableVideoCodec(format.getSupportedVideoCodecs(), { width: c.width, height: c.height, quality })
    if (!vcodec) throw new Error('This browser cannot encode video. Try Chrome or Safari.')
    const video = new mb.CanvasSource(c, { codec: vcodec, quality })
    output.addVideoTrack(video, { frameRate: take.fps })
    let sound = null
    if (R.A) {
      const clip = sliceAudio(R.A.buffer, take.start, take.duration)
      const acodec = await mb.getFirstEncodableAudioCodec(format.getSupportedAudioCodecs(), { numberOfChannels: clip.numberOfChannels, sampleRate: clip.sampleRate })
      if (acodec) {
        const audioSrc = new mb.AudioBufferSource({ codec: acodec, quality: new mb.Quality('high') })
        output.addAudioTrack(audioSrc)
        sound = { src: audioSrc, clip }
      }
    }
    await output.start()
    if (sound) await sound.src.add(sound.clip)

    // Frames that are not done yet hold the last finished image.
    for (let i = 0; i < take.frames.length; i++) {
      const blob = take.frames[i].status === 'done' && (await frameBlob(take, i))
      if (blob) {
        const bm = await createImageBitmap(blob)
        x.drawImage(bm, 0, 0, c.width, c.height)
        bm.close()
      }
      await video.add(i / take.fps, 1 / take.fps, { keyFrame: !!blob || i === 0 })
      R.exporting.t = (i + 1) / take.fps
    }
    await output.finalize()

    const out = new Blob([output.target.buffer], { type: format.mimeType })
    await idb.put('media', `export:${take.id}`, out)
    take.exported = format.fileExtension.slice(1)
    saveTake(take)
    download(out, `flipbook-take-${take.num}${format.fileExtension}`)
  } catch (e) {
    if (output && output.state !== 'finalized') output.cancel().catch(() => {})
    toast(`Export failed. ${e.message}`, true)
  } finally {
    R.exporting = null
    renderTakeHead()
  }
}

// Events

document.addEventListener('click', async (e) => {
  const el = e.target.closest('[data-act]')
  if (!el) return
  const { act, val } = el.dataset
  const take = el.closest('[data-take]') ? R.takes.find((t) => t.id === el.closest('[data-take]').dataset.take) : currentTake()
  const v = S.vars.find((x) => x.id === el.closest('[data-var]')?.dataset.var)
  switch (act) {
    case 'render': return startRender()
    case 'play': return R.playing ? pause() : play()
    case 'view':
      S.view = val
      save()
      return renderView()
    case 'beat-mode':
      S.grid.mode = val
      renderSong()
      return refresh()
    case 'tap': return tapTempo()
    case 'focus-var':
      S.focus = val || v?.id
      save()
      R.tlKey = ''
      return renderVars()
    case 'dismiss':
      return $('toast').classList.remove('on')
    case 'fps':
      S.fps = Number(val)
      renderOutput()
      return refresh()
    case 'add-var': {
      let n = S.vars.length + 1
      while (S.vars.some((x) => x.name === `word${n}`)) n++
      S.vars.push({ id: uid(), name: `word${n}`, source: 'beat', every: 1, shuffle: false, options: ['first idea', 'second idea'] })
      S.presetId = 'custom'
      renderVars()
      return refresh()
    }
    case 'del-var':
      S.vars = S.vars.filter((x) => x !== v)
      S.presetId = 'custom'
      renderVars()
      return refresh()
    case 'clear-footage':
      if (R.running) return toast('Stop the render before clearing the video.')
      pause()
      for (const v of [foot, grabber]) v.removeAttribute('src')
      stage.classList.remove('has-media')
      stage.style.removeProperty('--ar')
      S.footage = null
      await idb.del('media', 'footage')
      save()
      return renderAll()
    case 'clear-song':
      pause()
      audio.removeAttribute('src')
      R.A = null
      resetGrid()
      R.featKey = ''
      R.tlKey = ''
      S.song = null
      await idb.del('media', 'song')
      save()
      return renderAll()
    case 'copy-api':
      await navigator.clipboard.writeText($('api-code').textContent)
      return toast('Copied the request.')
    case 'record': return record()
    case 'stop-rec':
      if (R.recording?.rec?.state === 'recording') R.recording.rec.stop()
      else if (R.recording) R.recording.cancel = true
      return
    case 'stop-take': return R.abort?.abort()
    case 'resume': return run(take)
    case 'export': return exportTake(take)
    case 'download': {
      const b = await idb.get('media', `export:${take.id}`)
      return b && download(b, `flipbook-take-${take.num}.${take.exported}`)
    }
    case 'open-take': return openTake(take)
    case 'del-take': return deleteTake(take)
    case 'seek-frame':
      S.view = 'take'
      renderView()
      return seek((Number(val) + 0.5) / take.fps)
  }
})

document.addEventListener('input', (e) => {
  const el = e.target
  if (el.id === 'template') {
    S.template = el.value
    S.presetId = 'custom'
    return refresh()
  }
  if (el.dataset.input === 'nudge') {
    S.grid.nudge = Number(el.value)
    $('nudge-label').textContent = nudgeLabel(S.grid.nudge)
    return refresh()
  }
  if (el.dataset.input === 'duration') {
    S.duration = Number(el.value)
    $('dur-label').textContent = `${S.duration}s`
    seek(Math.min(R.t, S.duration))
    renderFootage()
    return refresh()
  }
  const v = S.vars.find((x) => x.id === el.closest('[data-var]')?.dataset.var)
  if (!v) return
  const f = el.dataset.field
  if (f === 'name') {
    const old = v.name
    v.name = el.value.replace(/[{}]/g, '').trim()
    if (old && S.template.includes(`{${old}}`)) {
      S.template = S.template.split(`{${old}}`).join(`{${v.name}}`)
      $('template').value = S.template
    }
  } else if (f === 'source') {
    v.source = el.value
    S.focus = v.id
    renderVars()
  } else if (f === 'every') v.every = Math.max(1, Math.min(16, Number(el.value) || 1))
  else if (f === 'offset') v.offset = Math.max(0, Math.min(16, Number(el.value) || 0))
  else if (f === 'shuffle' || f === 'invert') v[f] = el.checked
  else if (f in OUT) {
    v[f] = Number(el.value)
    if (f === 'lo' && v.lo > v.hi - 0.05) v.lo = v.hi - 0.05
    if (f === 'hi' && v.hi < v.lo + 0.05) v.hi = v.lo + 0.05
    if (f === 'bandLo' && v.bandLo > v.bandHi - 20) v.bandLo = v.bandHi - 20
    if (f === 'bandHi' && v.bandHi < v.bandLo + 20) v.bandHi = v.bandLo + 20
    if (v[f] !== Number(el.value)) el.value = v[f]
    el.closest('.knob').querySelector('output').textContent = OUT[f](v[f])
  }
  else if (f === 'options') v.options = el.value.split('\n').map((s) => s.trim()).filter(Boolean)
  S.presetId = 'custom'
  refresh()
})

document.addEventListener('change', (e) => {
  const el = e.target
  if (el.id === 'preset') {
    const p = PRESETS.find((x) => x.id === el.value)
    if (!p) return
    Object.assign(S, fromPreset(p))
    renderVars()
    return refresh()
  }
  const file = el.files?.[0]
  if (!file) return
  if (el.dataset.file === 'footage') setFootage(file, file.name)
  if (el.dataset.file === 'song') setSong(file, file.name)
})

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') $('toast').classList.remove('on')
  if (e.target.closest('input, textarea, select, [role="slider"]')) return
  if (e.key.toLowerCase() === 't' && !e.metaKey && !e.ctrlKey && !e.altKey) return tapTempo()
  if (e.code !== 'Space' || e.target.closest('button')) return
  e.preventDefault()
  R.playing ? pause() : play()
})

let dragDepth = 0
addEventListener('dragenter', (e) => {
  e.preventDefault()
  dragDepth++
  document.body.classList.add('dragging')
})
addEventListener('dragleave', () => --dragDepth <= 0 && document.body.classList.remove('dragging'))
addEventListener('dragover', (e) => e.preventDefault())
addEventListener('drop', (e) => {
  e.preventDefault()
  dragDepth = 0
  document.body.classList.remove('dragging')
  for (const file of e.dataTransfer.files) {
    if (file.type.startsWith('video/')) setFootage(file, file.name)
    else if (file.type.startsWith('audio/')) setSong(file, file.name)
  }
})
addEventListener('resize', () => {
  R.tlKey = ''
  drawOverview()
})

async function init() {
  renderPresets()
  R.takes = (await idb.all('takes')).sort((a, b) => b.createdAt - a.createdAt)
  const [fb, sb] = await Promise.all([idb.get('media', 'footage'), idb.get('media', 'song')])
  if (fb && S.footage) await loadFootage(fb).catch(() => (S.footage = null))
  else S.footage = null
  if (sb && S.song) await loadSong(sb).catch(() => (S.song = null))
  else S.song = null
  if (!currentTake()) S.takeId = R.takes[0]?.id || null
  renderAll()
  tick()
  const pending = R.takes.find((t) => t.status === 'running')
  if (pending && S.footage) {
    toast(`Resuming take ${pending.num}`)
    run(pending)
  }
}

init()
