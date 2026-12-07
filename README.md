# Lite Torrent

Small web torrent downloader: magnet links + `.torrent` upload, live speeds, disk space, seeders/peers,
per-file selection, and download as a single file or ZIP.

```bash
npm install
npm start          # http://127.0.0.1:8765
```

Env vars: `PORT` (8765), `HOST` (127.0.0.1; use `0.0.0.0` for LAN), `DOWNLOAD_DIR` (./downloads).

Speed tweaks: 200 connections/torrent, uTP+TCP, DHT, local peer discovery, UPnP/NAT-PMP port mapping,
auto-refreshed public tracker list, 32-thread I/O pool. Limits can be set in the UI header.
Torrents persist across restarts (`data/`). Only download content you have the right to.
# lite-torrent
