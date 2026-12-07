import fs from 'node:fs'
import path from 'node:path'

// Extra public trackers are the single biggest "free" speed boost for magnet links:
// more trackers => more peers found in the first seconds.
const FALLBACK = [
  'udp://tracker.opentrackr.org:1337/announce',
  'udp://open.demonii.com:1337/announce',
  'udp://open.stealth.si:80/announce',
  'udp://exodus.desync.com:6969/announce',
  'udp://tracker.torrent.eu.org:451/announce',
  'udp://tracker.moeking.me:6969/announce',
  'udp://explodie.org:6969/announce',
  'udp://tracker.tiny-vps.com:6969/announce',
  'udp://opentracker.io:6969/announce',
  'udp://tracker1.bt.moack.co.kr:80/announce',
  'udp://tracker.dler.org:6969/announce',
  'udp://open.tracker.cl:1337/announce',
  'udp://retracker.lanta-net.ru:2710/announce',
  'udp://tracker.bittor.pw:1337/announce',
  'udp://bt.oiyo.tk:6969/announce',
  'https://tracker.tamersunion.org:443/announce',
  'https://tracker.gbitt.info:443/announce',
  'wss://tracker.openwebtorrent.com',
  'wss://tracker.btorrent.xyz'
]

const LIST_URL = 'https://cdn.jsdelivr.net/gh/ngosang/trackerslist@master/trackers_best.txt'

function parse (text) {
  return text.split(/\r?\n/).map(s => s.trim()).filter(s => /^(udp|http|https|ws|wss):\/\//.test(s))
}

/** Load trackers: cached list -> (best-effort) refresh from the web -> fallback. */
export async function loadTrackers (dataDir) {
  const cache = path.join(dataDir, 'trackers.txt')
  let list = []
  try { list = parse(fs.readFileSync(cache, 'utf8')) } catch {}

  const stale = !list.length || (Date.now() - (fs.statSync(cache, { throwIfNoEntry: false })?.mtimeMs || 0)) > 24 * 3600e3
  if (stale) {
    try {
      const res = await fetch(LIST_URL, { signal: AbortSignal.timeout(4000) })
      if (res.ok) {
        const fresh = parse(await res.text())
        if (fresh.length) {
          list = fresh
          fs.writeFileSync(cache, fresh.join('\n'))
        }
      }
    } catch { /* offline — use what we have */ }
  }
  return [...new Set([...list, ...FALLBACK])]
}
