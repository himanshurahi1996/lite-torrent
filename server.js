// Lightweight torrent downloader — bootstrap.
// The libuv thread pool must be sized *before* any fs/crypto work happens, so we
// set it first and load everything else dynamically. A bigger pool = faster disk I/O
// and piece hashing while many peers are connected.
process.env.UV_THREADPOOL_SIZE ||= '32'
await import('./src/app.js')
