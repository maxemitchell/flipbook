const N = 2048
const HOP = 1024

export async function decodeAudio(blob) {
  const ctx = new OfflineAudioContext(2, 1, 44100)
  return ctx.decodeAudioData(await blob.arrayBuffer())
}

function fft(re, im) {
  const n = re.length
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1
    for (; j & bit; bit >>= 1) j ^= bit
    j ^= bit
    if (i < j) {
      let t = re[i]; re[i] = re[j]; re[j] = t
      t = im[i]; im[i] = im[j]; im[j] = t
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len
    const wr = Math.cos(ang)
    const wi = Math.sin(ang)
    const half = len >> 1
    for (let i = 0; i < n; i += len) {
      let cr = 1
      let ci = 0
      for (let k = 0; k < half; k++) {
        const a = i + k
        const b = a + half
        const tr = re[b] * cr - im[b] * ci
        const ti = re[b] * ci + im[b] * cr
        re[b] = re[a] - tr
        im[b] = im[a] - ti
        re[a] += tr
        im[a] += ti
        const nr = cr * wr - ci * wi
        ci = cr * wi + ci * wr
        cr = nr
      }
    }
  }
}

export function analyze(buffer) {
  const sr = buffer.sampleRate
  const len = buffer.length
  const x = new Float32Array(len)
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    const data = buffer.getChannelData(c)
    for (let i = 0; i < len; i++) x[i] += data[i] / buffer.numberOfChannels
  }

  const n = Math.max(1, Math.floor((len - N) / HOP) + 1)
  const win = Float64Array.from({ length: N }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N))
  const re = new Float64Array(N)
  const im = new Float64Array(N)
  const prev = new Float64Array(N / 2)
  const rms = new Float32Array(n)
  const bass = new Float32Array(n)
  const mid = new Float32Array(n)
  const treble = new Float32Array(n)
  const onset = new Float32Array(n)
  const LOW = 24
  const low = new Float32Array(n * LOW)
  const bin = (f) => Math.round((f * N) / sr)
  const b1 = bin(150)
  const b2 = bin(2000)
  const b3 = bin(10000)

  for (let t = 0; t < n; t++) {
    const off = t * HOP
    let s2 = 0
    for (let i = 0; i < N; i++) {
      const v = x[off + i] || 0
      s2 += v * v
      re[i] = v * win[i]
      im[i] = 0
    }
    rms[t] = Math.sqrt(s2 / N)
    fft(re, im)
    let eb = 0
    let em = 0
    let et = 0
    let flux = 0
    for (let k = 1; k < N / 2; k++) {
      const p = re[k] * re[k] + im[k] * im[k]
      if (k < LOW) low[t * LOW + k] = Math.sqrt(p)
      if (k < b1) eb += p
      else if (k < b2) em += p
      else if (k < b3) et += p
      // Beats follow the kick and bass only.
      if (k < b1) {
        const lm = Math.log1p(10 * Math.sqrt(p))
        const d = lm - prev[k]
        if (d > 0 && t > 0) flux += d
        prev[k] = lm
      }
    }
    bass[t] = eb
    mid[t] = em
    treble[t] = et
    onset[t] = flux
  }

  const fr = sr / HOP
  const { beats, bpm } = trackBeats(onset, fr, N / 2 / sr)

  const peaks = new Float32Array(1600)
  const per = len / peaks.length
  for (let b = 0; b < peaks.length; b++) {
    let m = 0
    for (let i = Math.floor(b * per), e = Math.floor((b + 1) * per); i < e; i++) m = Math.max(m, Math.abs(x[i]))
    peaks[b] = m
  }

  return { buffer, duration: buffer.duration, fr, offset: N / 2 / sr, binHz: sr / N, LOW, low, rms, bass, mid, treble, beats, bpm, peaks }
}

function trackBeats(onset, fr, offset) {
  const n = onset.length
  let mean = 0
  for (const v of onset) mean += v / n
  let sd = 0
  for (const v of onset) sd += (v - mean) ** 2 / n
  sd = Math.sqrt(sd) || 1

  const minLag = Math.max(1, Math.floor((fr * 60) / 200))
  const maxLag = Math.min(n - 2, Math.ceil((fr * 60) / 55))
  const ac = new Float64Array(maxLag + 2)
  for (let lag = minLag - 1; lag <= maxLag + 1; lag++) {
    if (lag < 1 || lag >= n) continue
    let s = 0
    for (let i = lag; i < n; i++) s += (onset[i] - mean) * (onset[i - lag] - mean)
    const bpm = (60 * fr) / lag
    ac[lag] = (s / (n - lag)) * Math.exp(-0.5 * Math.log2(bpm / 120) ** 2)
  }
  let lag = minLag
  for (let l = minLag; l <= maxLag; l++) if (ac[l] > ac[lag]) lag = l
  const a = ac[lag - 1] || 0
  const b = ac[lag]
  const c = ac[lag + 1] || 0
  const denom = a - 2 * b + c
  const period = lag + (denom < 0 ? (0.5 * (a - c)) / denom : 0)

  const local = Float64Array.from(onset, (v, i) => (v + 0.5 * ((onset[i - 1] || 0) + (onset[i + 1] || 0))) / sd)
  const score = new Float64Array(n)
  const back = new Int32Array(n).fill(-1)
  for (let t = 0; t < n; t++) {
    const lo = Math.max(0, Math.round(t - 2 * period))
    const hi = Math.round(t - period / 2)
    let best = -Infinity
    for (let s = lo; s <= hi; s++) {
      const v = score[s] - 100 * Math.log((t - s) / period) ** 2
      if (v > best) {
        best = v
        back[t] = s
      }
    }
    score[t] = local[t] + (back[t] >= 0 ? best : 0)
  }
  let t = n - 1
  for (let i = Math.max(0, n - Math.round(period)); i < n; i++) if (score[i] > score[t]) t = i
  const frames = []
  for (; t >= 0; t = back[t]) frames.push(t)
  return { beats: frames.reverse().map((f) => f / fr + offset), bpm: (60 * fr) / period }
}

function normalize(arr, top = 0.95) {
  const sorted = [...arr].sort((a, b) => a - b)
  const q = (p) => sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))]
  const lo = q(0.05)
  const hi = q(top)
  return arr.map((v) => (hi - lo < 1e-9 ? 0.5 : Math.min(1, Math.max(0, (v - lo) / (hi - lo)))))
}

function gridBeats(A, { mode, tap, nudge }) {
  const beats = mode === 'tap' && tap ? metronome(tap, A.duration) : A.beats
  return beats.map((b) => b + nudge / 1000)
}

function metronome({ period, phase }, duration) {
  const beats = []
  for (let t = phase - Math.floor(phase / period) * period; t < duration; t += period) beats.push(t)
  return beats
}

// Fits a steady grid to tap times (song seconds), tolerating skipped taps. Null until there are enough.
export function fitTaps(taps) {
  if (taps.length < 3) return null
  const gaps = taps.slice(1).map((t, i) => t - taps[i]).sort((a, b) => a - b)
  const guess = gaps[gaps.length >> 1]
  const idx = taps.map((t) => Math.round((t - taps[0]) / guess))
  const n = taps.length
  const mi = idx.reduce((s, i) => s + i, 0) / n
  const mt = taps.reduce((s, t) => s + t, 0) / n
  let num = 0
  let den = 0
  for (let k = 0; k < n; k++) {
    num += (idx[k] - mi) * (taps[k] - mt)
    den += (idx[k] - mi) ** 2
  }
  const period = den ? num / den : guess
  if (!(period >= 0.25 && period <= 1.5)) return null
  return { period, phase: mt - period * mi }
}

export function sampleFeatures(A, start, duration, fps, grid) {
  const n = Math.max(1, Math.round(duration * fps))
  const grab = (arr, t0, t1) => {
    const a = Math.min(arr.length - 1, Math.max(0, Math.floor(t0 * A.fr)))
    const b = Math.min(arr.length, Math.max(a + 1, Math.ceil(t1 * A.fr)))
    return [a, b]
  }
  const avgLog = (arr, t0, t1) => {
    const [a, b] = grab(arr, t0, t1)
    let s = 0
    for (let i = a; i < b; i++) s += arr[i]
    return Math.log(1e-9 + s / (b - a))
  }
  const k0 = Math.max(0, Math.floor((start - 2) * A.fr))
  const k1 = Math.min(A.low.length / A.LOW, Math.ceil((start + duration) * A.fr))
  const all = gridBeats(A, grid)
  const raw = { volume: [], bass: [], mid: [], treble: [] }
  const beats = []
  const pulse = []
  let k = 0
  while (k < all.length && all[k] < start) k++
  const first = k
  let last = null
  for (let i = 0; i < n; i++) {
    const t0 = start + i / fps
    const t1 = t0 + 1 / fps
    raw.volume.push(avgLog(A.rms, t0, t1))
    raw.bass.push(avgLog(A.bass, t0, t1))
    raw.mid.push(avgLog(A.mid, t0, t1))
    raw.treble.push(avgLog(A.treble, t0, t1))
    while (k < all.length && all[k] < t1) last = all[k++]
    beats.push(k - first)
    pulse.push(last === null ? 0 : last >= t0 ? 1 : Math.exp(-(t0 - last) / 0.18))
  }
  return {
    n,
    fps,
    duration,
    beats,
    pulse,
    kick: { spec: A.low.slice(k0 * A.LOW, k1 * A.LOW), bins: A.LOW, binHz: A.binHz, fr: A.fr, t0: k0 / A.fr - start + A.offset },
    volume: normalize(raw.volume),
    bass: normalize(raw.bass),
    mid: normalize(raw.mid),
    treble: normalize(raw.treble),
    beatTimes: all.filter((b) => b >= start && b < start + duration).map((b) => b - start),
  }
}

export function bandEnvelope({ spec, bins, binHz }, lo, hi) {
  const b0 = Math.max(1, Math.round(lo / binHz))
  const b1 = Math.min(bins - 1, Math.max(b0, Math.round(hi / binHz)))
  return Float32Array.from({ length: spec.length / bins }, (_, i) => {
    let m = 0
    for (let k = b0; k <= b1; k++) m = Math.max(m, spec[i * bins + k])
    return m
  })
}

export function detectKicks(kick, fps, n, { sensitivity, window, bandLo, bandHi, jump, gap, rearm }) {
  const { fr, t0 } = kick
  const env = bandEnvelope(kick, bandLo, bandHi)
  const k = 0.5 + 2.5 * (1 - sensitivity)
  const w = Math.max(2, Math.round((window / 1000) * fr))
  const refractory = Math.round((gap / 1000) * fr)
  const inClip = [...env.filter((_, i) => t0 + i / fr >= 0)].sort((a, b) => a - b)
  const scale = inClip[Math.floor(inClip.length * 0.99)] || 1
  const floor = 0.05 * scale
  const count = new Int32Array(n)
  const energy = new Float32Array(n)
  const thresh = new Float32Array(n)
  const hits = []
  let sum = 0
  let sq = 0
  let gate = false
  let last = -Infinity
  for (let i = 0; i < env.length; i++) {
    sum += env[i]
    sq += env[i] * env[i]
    if (i >= w) {
      sum -= env[i - w]
      sq -= env[i - w] * env[i - w]
    }
    const m = Math.min(i + 1, w)
    const mean = sum / m
    const sd = Math.sqrt(Math.max(0, sq / m - mean * mean))
    const th = Math.max(floor, mean * jump, mean + k * sd)
    const on = gate ? env[i] > mean + rearm * k * sd : env[i] > th
    const t = t0 + i / fr
    const f = Math.floor(t * fps)
    if (on && !gate && i - last >= refractory) {
      last = i
      if (t >= 0) hits.push(t)
      if (f >= 0 && f < n) count[f]++
    }
    gate = on
    if (f >= 0 && f < n) {
      energy[f] = Math.max(energy[f], Math.min(1, env[i] / scale))
      thresh[f] = Math.max(thresh[f], Math.min(1, th / scale))
    }
  }
  for (let f = 1; f < n; f++) count[f] += count[f - 1]
  return { count, energy, thresh, hits }
}

export function loudestStart(A, duration) {
  const w = Math.max(1, Math.round(duration * A.fr))
  if (w >= A.rms.length) return 0
  let s = 0
  for (let i = 0; i < w; i++) s += A.rms[i]
  let best = s
  let at = 0
  for (let i = w; i < A.rms.length; i++) {
    s += A.rms[i] - A.rms[i - w]
    if (s > best) {
      best = s
      at = i - w + 1
    }
  }
  return at / A.fr
}
