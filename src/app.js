import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { fileURLToPath } from 'node:url'
import express from 'express'
import WebTorrent from 'webtorrent'
import parseTorrent from 'parse-torrent'
import ZipStream from 'zip-stream'
import { loadTrackers } from './trackers.js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const PORT = Number(process.env.PORT) || 8765
const HOST = process.env.HOST || '127.0.0.1' // set HOST=0.0.0.0 to expose on your LAN
const DOWNLOAD_DIR = path.resolve(process.env.DOWNLOAD_DIR || path.join(ROOT, 'downloads'))
const DATA_DIR = path.join(ROOT, 'data')
const TORRENT_DIR = path.join(DATA_DIR, 'torrents')
const STATE_FILE = path.join(DATA_DIR, 'state.json')

for (const d of [DOWNLOAD_DIR, DATA_DIR, TORRENT_DIR]) fs.mkdirSync(d, { recursive: true })

// ───────────────────────── persistent state ─────────────────────────
// { settings: {downKB, upKB}, torrents: { [infoHash]: { magnet, paused, unselected: [idx], addedAt } } }
let state = { settings: { downKB: 0, upKB: 0 }, torrents: {} }
try { state = { ...state, ...JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')) } } catch {}
let saveTimer
function saveState () {
  clearTimeout(saveTimer)
  saveTimer = setTimeout(() => {
    fs.writeFile(STATE_FILE, JSON.stringify(state, null, 2), () => {})
  }, 300)
}

// ───────────────────────── torrent client ─────────────────────────
const trackers = await loadTrackers(DATA_DIR)

const client = new WebTorrent({
  maxConns: 200, // more simultaneous peers per torrent (default 55)
  utp: true, // uTP + TCP
  dht: true,
  lsd: true, // local peer discovery
  natUpnp: true, // try to open the listening port => more incoming peers
  natPmp: true,
  tracker: { announce: trackers },
  downloadLimit: state.settings.downKB > 0 ? state.settings.downKB * 1024 : -1,
  uploadLimit: state.settings.upKB > 0 ? state.settings.upKB * 1024 : -1
})
client.on('error', err => console.error('[client]', err.message))

/** infoHash -> runtime info { t, swarm: {seeds, leeches}, error, attached } */
const live = new Map()

function dropRuntime (infoHash) { live.delete(infoHash) }

/** Add a torrent (magnet string / .torrent Buffer / infoHash). Returns infoHash. */
async function addTorrent (input, { paused = false, unselected = null, addedAt = Date.now() } = {}) {
  const parsed = await parseTorrent(input)
  const id = parsed.infoHash
  if (live.has(id)) return { id, duplicate: true }

  const rec = state.torrents[id] ||= {}
  rec.addedAt = rec.addedAt || addedAt
  rec.paused = paused
  rec.unselected = unselected || rec.unselected || []
  rec.magnet ||= typeof input === 'string' ? input : null

  const info = { t: null, swarm: { seeds: 0, leeches: 0 }, error: null, trackerHooked: false, selected: null }
  live.set(id, info)

  const t = client.add(input, {
    path: DOWNLOAD_DIR,
    deselect: true, // we select files ourselves so single files can be (de)selected
    paused,
    announce: trackers
  })
  info.t = t

  t.on('error', err => { info.error = err.message; console.error(`[${id}]`, err.message) })
  t.on('warning', () => {})
  t.on('ready', () => {
    // keep a copy of the .torrent so restarts don't need DHT metadata lookups
    try { fs.writeFileSync(path.join(TORRENT_DIR, `${id}.torrent`), t.torrentFile) } catch {}
    const skip = new Set(state.torrents[id]?.unselected || [])
    info.selected = new Set()
    t.files.forEach((f, i) => {
      if (!skip.has(i)) { f.select(); info.selected.add(i) }
    })
    saveState()
  })
  return { id, duplicate: false }
}

async function restore () {
  for (const [id, rec] of Object.entries(state.torrents)) {
    const file = path.join(TORRENT_DIR, `${id}.torrent`)
    try {
      const input = fs.existsSync(file) ? fs.readFileSync(file) : (rec.magnet || id)
      await addTorrent(input, { paused: !!rec.paused, unselected: rec.unselected, addedAt: rec.addedAt })
    } catch (e) {
      console.error('restore failed for', id, e.message)
    }
  }
}

// ───────────────────────── helpers ─────────────────────────
function hookTracker (info) {
  // Best-effort swarm size (complete/incomplete) as reported by trackers.
  const tr = info.t.discovery?.tracker
  if (!tr || info.trackerHooked) return
  info.trackerHooked = true
  tr.on('update', r => {
    if (typeof r.complete === 'number') info.swarm.seeds = Math.max(info.swarm.seeds, r.complete)
    if (typeof r.incomplete === 'number') info.swarm.leeches = Math.max(info.swarm.leeches, r.incomplete)
  })
}

function summarize (id, info) {
  const t = info.t
  const rec = state.torrents[id] || {}
  hookTracker(info)

  let seeds = 0
  for (const w of t.wires) if (w.isSeeder) seeds++

  const hasMeta = !!t.files?.length
  let total = t.length || 0
  let got = t.downloaded || 0
  if (hasMeta && info.selected && info.selected.size < t.files.length) {
    total = 0; got = 0
    for (const i of info.selected) { const f = t.files[i]; total += f.length; got += f.downloaded }
  }
  const progress = total ? Math.min(1, got / total) : 0
  const complete = hasMeta && total > 0 && progress >= 1

  let status = 'downloading'
  if (info.error) status = 'error'
  else if (!hasMeta) status = t.paused ? 'paused' : 'metadata'
  else if (t.paused) status = 'paused'
  else if (complete) status = 'seeding'
  else if (total === 0) status = 'idle'

  const dl = t.paused ? 0 : t.downloadSpeed
  return {
    id,
    name: t.name || rec.magnet && (new URL(rec.magnet.startsWith('magnet:') ? rec.magnet : 'magnet:?').searchParams.get('dn')) || id,
    status,
    error: info.error,
    length: t.length || 0,
    selectedLength: total,
    downloaded: got,
    progress,
    downloadSpeed: dl,
    uploadSpeed: t.paused ? 0 : t.uploadSpeed,
    uploaded: t.uploaded,
    ratio: t.ratio || 0,
    eta: dl > 0 && total > got ? Math.round((total - got) / dl) : null,
    peers: t.numPeers,
    seeds, // seeders we're actually connected to
    swarmSeeds: info.swarm.seeds, // seeders reported by trackers
    swarmLeeches: info.swarm.leeches,
    numFiles: t.files?.length || 0,
    selectedFiles: info.selected ? info.selected.size : t.files?.length || 0,
    addedAt: rec.addedAt || 0,
    magnet: t.magnetURI
  }
}

async function diskInfo () {
  try {
    const s = await fs.promises.statfs(DOWNLOAD_DIR)
    return { free: s.bavail * s.bsize, total: s.blocks * s.bsize }
  } catch { return { free: 0, total: 0 } }
}

function getLive (req, res) {
  const info = live.get(req.params.id)
  if (!info) { res.status(404).json({ error: 'Torrent not found' }); return null }
  return info
}

function cleanName (s) { return String(s || 'download').replace(/[\\/:*?"<>|\x00-\x1f]/g, '_') }

// ───────────────────────── http ─────────────────────────
const app = express()
app.disable('x-powered-by')
app.use(express.static(path.join(ROOT, 'public')))
app.use(express.json({ limit: '1mb' }))

// live updates (Server-Sent Events, 1 push/second, shared serialisation)
const sseClients = new Set()
async function snapshot () {
  const torrents = []
  for (const [id, info] of live) torrents.push(summarize(id, info))
  torrents.sort((a, b) => b.addedAt - a.addedAt)
  return {
    torrents,
    global: {
      downloadSpeed: client.downloadSpeed,
      uploadSpeed: client.uploadSpeed,
      disk: await diskInfo(),
      downloadDir: DOWNLOAD_DIR,
      port: client.torrentPort || client.address?.()?.port || null,
      dht: client.dht ? client.dht.nodes?.toArray?.().length ?? 0 : 0,
      settings: state.settings
    }
  }
}
setInterval(async () => {
  if (!sseClients.size) return
  const payload = `data: ${JSON.stringify(await snapshot())}\n\n`
  for (const r of sseClients) r.write(payload)
}, 1000).unref?.()

app.get('/api/events', async (req, res) => {
  res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' })
  res.flushHeaders()
  res.write(`data: ${JSON.stringify(await snapshot())}\n\n`)
  sseClients.add(res)
  req.on('close', () => sseClients.delete(res))
})

app.get('/api/state', async (_req, res) => res.json(await snapshot()))

app.post('/api/magnet', async (req, res) => {
  const links = String(req.body?.magnet || '').split(/\s+/).map(s => s.trim()).filter(Boolean)
  if (!links.length) return res.status(400).json({ error: 'No magnet link provided' })
  const out = []
  for (const link of links) {
    try { out.push(await addTorrent(link)) } catch (e) { out.push({ error: `Invalid magnet/infohash: ${e.message}` }) }
  }
  saveState()
  const bad = out.find(o => o.error)
  res.status(bad && out.every(o => o.error) ? 400 : 200).json({ results: out, error: bad?.error })
})

app.post('/api/torrent', express.raw({ type: () => true, limit: '30mb' }), async (req, res) => {
  try {
    if (!Buffer.isBuffer(req.body) || !req.body.length) throw new Error('empty upload')
    const r = await addTorrent(req.body)
    saveState()
    res.json(r)
  } catch (e) {
    res.status(400).json({ error: `Invalid .torrent file: ${e.message}` })
  }
})

app.get('/api/torrents/:id/files', (req, res) => {
  const info = getLive(req, res); if (!info) return
  const t = info.t
  const files = (t.files || []).map((f, i) => ({
    index: i,
    name: f.name,
    path: f.path,
    length: f.length,
    downloaded: f.downloaded,
    progress: f.progress,
    selected: info.selected ? info.selected.has(i) : true
  }))
  res.json({ files })
})

app.post('/api/torrents/:id/select', (req, res) => {
  const info = getLive(req, res); if (!info) return
  const t = info.t
  if (!t.files?.length || !info.selected) return res.status(409).json({ error: 'Metadata not ready' })
  const want = new Set((req.body?.indexes || []).map(Number).filter(i => i >= 0 && i < t.files.length))
  t.files.forEach((f, i) => {
    const has = info.selected.has(i)
    if (want.has(i) && !has) { f.select(); info.selected.add(i) } else if (!want.has(i) && has) { f.deselect(); info.selected.delete(i) }
  })
  state.torrents[t.infoHash].unselected = t.files.map((_, i) => i).filter(i => !want.has(i))
  saveState()
  res.json({ ok: true })
})

app.post('/api/torrents/:id/pause', (req, res) => {
  const info = getLive(req, res); if (!info) return
  info.t.pause()
  // drop existing connections so bandwidth is freed immediately
  for (const w of [...info.t.wires]) w.destroy()
  state.torrents[req.params.id].paused = true
  saveState(); res.json({ ok: true })
})

app.post('/api/torrents/:id/resume', (req, res) => {
  const info = getLive(req, res); if (!info) return
  info.t.resume()
  info.t.discovery?.tracker?.start?.()
  state.torrents[req.params.id].paused = false
  saveState(); res.json({ ok: true })
})

app.delete('/api/torrents/:id', async (req, res) => {
  const info = getLive(req, res); if (!info) return
  const id = req.params.id
  const deleteFiles = req.query.files === '1'
  dropRuntime(id)
  delete state.torrents[id]
  fs.rm(path.join(TORRENT_DIR, `${id}.torrent`), { force: true }, () => {})
  saveState()
  client._remove(info.t, { destroyStore: deleteFiles }, () => {})
  res.json({ ok: true })
})

app.post('/api/settings', (req, res) => {
  const down = Math.max(0, Number(req.body?.downKB) || 0)
  const up = Math.max(0, Number(req.body?.upKB) || 0)
  state.settings = { downKB: down, upKB: up }
  client.throttleDownload(down > 0 ? down * 1024 : -1)
  client.throttleUpload(up > 0 ? up * 1024 : -1)
  saveState(); res.json({ ok: true })
})

// ── single file download (supports HTTP Range => resumable, seekable) ──
app.get('/api/torrents/:id/file/:index', (req, res) => {
  const info = getLive(req, res); if (!info) return
  const file = info.t.files?.[Number(req.params.index)]
  if (!file) return res.status(404).json({ error: 'File not found' })

  const size = file.length
  let start = 0; let end = size - 1
  const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '')
  if (range && (range[1] || range[2])) {
    if (range[1] === '') { start = Math.max(0, size - Number(range[2])) } else {
      start = Number(range[1]); if (range[2]) end = Math.min(end, Number(range[2]))
    }
    if (start > end || start >= size) {
      res.status(416).set('Content-Range', `bytes */${size}`).end(); return
    }
    res.status(206).set('Content-Range', `bytes ${start}-${end}/${size}`)
  }
  res.set({
    'Accept-Ranges': 'bytes',
    'Content-Length': String(end - start + 1),
    'Content-Type': 'application/octet-stream'
  })
  res.attachment(cleanName(file.name))
  if (size === 0) return res.end()
  const stream = file.createReadStream({ start, end })
  stream.on('error', () => res.destroy())
  res.on('close', () => stream.destroy())
  stream.pipe(res)
})

// ── ZIP download (whole torrent or ?files=1,2,3). Streamed, no temp files, STORE (no recompression) ──
app.get('/api/torrents/:id/zip', (req, res) => {
  const info = getLive(req, res); if (!info) return
  const t = info.t
  if (!t.files?.length) return res.status(409).json({ error: 'Metadata not ready' })
  // default = every file currently ticked for download; ?files=1,2 overrides
  const only = req.query.files ? new Set(String(req.query.files).split(',').map(Number)) : (info.selected && info.selected.size < t.files.length ? info.selected : null)
  const files = t.files.filter((_, i) => !only || only.has(i))
  if (!files.length) return res.status(400).json({ error: 'No files selected' })

  const zip = new ZipStream({ store: true })
  const name = cleanName(only && files.length === 1 ? files[0].name : t.name) + '.zip'
  res.attachment(name)
  res.set('Content-Type', 'application/zip')
  zip.on('error', () => res.destroy())
  zip.pipe(res)

  let current
  res.on('close', () => { current?.destroy(); zip.destroy() })

  // Entries are added one at a time and streams are opened lazily, so the torrent
  // prioritises exactly the file currently being zipped.
  ;(async () => {
    for (const f of files) {
      if (res.destroyed) return
      current = f.createReadStream()
      try {
        await new Promise((resolve, reject) => {
          current.on('error', reject)
          zip.entry(current, { name: f.path, store: true }, err => err ? reject(err) : resolve())
        })
      } catch { return res.destroy() }
    }
    zip.finalize()
  })()
})

app.use((err, _req, res, _next) => res.status(500).json({ error: err.message }))

await restore()
const server = app.listen(PORT, HOST, () => {
  console.log(`\n  Torrent downloader running → http://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${PORT}`)
  console.log(`  Downloads: ${DOWNLOAD_DIR}`)
  console.log(`  Trackers loaded: ${trackers.length} | cpus: ${os.cpus().length}\n`)
})
server.on('error', e => { console.error(e.message); process.exit(1) })

function shutdown () {
  try { fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2)) } catch {}
  client.destroy(() => process.exit(0))
  setTimeout(() => process.exit(0), 3000).unref()
}
process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)
process.on('uncaughtException', e => console.error('[uncaught]', e.message))
process.on('unhandledRejection', e => console.error('[unhandled]', e?.message || e))
