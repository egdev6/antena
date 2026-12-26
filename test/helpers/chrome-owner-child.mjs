// A test process stand-in: opens a page the way tests do, reports it, and waits to be killed.
import http from 'node:http';
import { findChrome, openChromePage } from './react-browser.mjs';

const server = http.createServer((_req, res) => { res.writeHead(200, { 'content-type': 'text/html' }); res.end('<!doctype html><title>owned</title>'); });
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const chrome = await openChromePage(await findChrome(), `http://127.0.0.1:${server.address().port}/`);
process.send({ pid: chrome.child.pid, profile: chrome.profile });
setInterval(() => {}, 1000);
