import { httpError } from '../http-util.mjs';

// Binary response, dispatched after server.mjs applies the normal HTTP admission checks.
export function serveNowPlayingArtwork(res, nowPlaying) {
  const artwork = nowPlaying.artwork();
  if (!artwork) throw httpError(404, 'No hay portada disponible');
  res.writeHead(200, {
    'Content-Type': artwork.contentType,
    'Content-Length': artwork.bytes.length,
    'Cache-Control': 'no-store',
    'Cross-Origin-Resource-Policy': 'same-origin',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(artwork.bytes);
}
