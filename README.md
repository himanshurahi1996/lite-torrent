# Lite Torrent

A lightweight, self-hosted torrent downloader with a web UI. Add a magnet link or a `.torrent` file, pick the files you want, and download them one by one or as a ZIP, with live speeds, peer and seeder counts, and free disk space shown as it goes.

## Features

- **Add torrents** by magnet link, info hash, `.torrent` upload, drag and drop, or pasting a magnet link anywhere on the page
- **Live dashboard** with global download and upload speed, free disk space, and torrent counts
- **Per-torrent stats**: progress, download and upload speed, ETA, peers, seeders (connected and reported by trackers), and ratio
- **File selection**: choose which files to download; unselected files are not fetched
- **Downloads**: save a single file (resumable, supports HTTP range requests) or a ZIP of the whole torrent or any selection. ZIPs are streamed without temporary files.
- **Controls**: pause, resume, remove (optionally deleting files), copy magnet link, and optional download and upload speed limits
- **Persistence**: torrents, pause state and file selections survive restarts

## Requirements

- Node.js 20 or newer
- npm

## Quick start

```bash
npm install
npm start
```

Then open http://127.0.0.1:8765.

For development with auto-restart on file changes:

```bash
npm run dev
```

## Configuration

Set these as environment variables before starting:

| Variable       | Default          | Description                                                        |
| -------------- | ---------------- | ------------------------------------------------------------------ |
| `PORT`         | `8765`           | Port for the web UI                                                |
| `HOST`         | `127.0.0.1`      | Address to bind to. Use `0.0.0.0` to allow access from your LAN.   |
| `DOWNLOAD_DIR` | `./downloads`    | Where downloaded content is saved                                  |

Example:

```bash
PORT=9000 DOWNLOAD_DIR=~/Downloads/torrents npm start
```

Speed limits can also be changed at runtime from the header of the web UI (0 means unlimited).

## Performance settings

The client is tuned for throughput out of the box:

- Up to 200 peer connections per torrent (default is 55)
- uTP and TCP transports
- DHT and local peer discovery (LSD)
- UPnP and NAT-PMP port mapping for incoming connections
- About 30 public trackers, merged with trackers from the magnet or `.torrent` file and refreshed from an online list once a day (falls back to a built-in list when offline)
- A larger libuv thread pool (32 threads) so disk I/O and piece hashing don't stall while many peers are connected

Actual speed depends on swarm health and your network connection.

## Project structure

```
server.js           Entry point (sets thread pool size, starts the app)
src/app.js          Torrent client, HTTP API, SSE live updates, ZIP/file streaming
src/trackers.js     Tracker list loading and caching
public/index.html   Single-page web UI (no build step)
data/               Runtime state: saved torrents, settings, tracker cache (git-ignored)
downloads/          Default download location (git-ignored)
```

## API

All endpoints are served from the same host and port as the UI.

| Method   | Path                                        | Purpose                                        |
| -------- | ------------------------------------------- | ---------------------------------------------- |
| `GET`    | `/api/events`                               | Server-Sent Events stream of state (1/second)  |
| `GET`    | `/api/state`                                | One-off state snapshot                         |
| `POST`   | `/api/magnet`                               | Add magnet links / info hashes (`{ magnet }`)  |
| `POST`   | `/api/torrent`                              | Add a `.torrent` file (raw body)               |
| `GET`    | `/api/torrents/:id/files`                   | List files of a torrent                        |
| `POST`   | `/api/torrents/:id/select`                  | Set selected files (`{ indexes: [...] }`)      |
| `POST`   | `/api/torrents/:id/pause` / `resume`        | Pause or resume a torrent                      |
| `GET`    | `/api/torrents/:id/file/:index`             | Download one file (supports `Range`)           |
| `GET`    | `/api/torrents/:id/zip[?files=1,2,3]`       | Download selected files (or all) as a ZIP      |
| `POST`   | `/api/settings`                             | Set speed limits (`{ downKB, upKB }`)          |
| `DELETE` | `/api/torrents/:id[?files=1]`               | Remove a torrent, optionally deleting its data |

## Notes

- By default the server only listens on your own machine. If you expose it with `HOST=0.0.0.0`, anyone who can reach the port can add, remove and download torrents. Put it behind authentication or a trusted network first.
- Only download content you have the right to download.
