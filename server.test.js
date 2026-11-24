import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { app, openDb } from './server.js';

const server = http.createServer(app(openDb(':memory:'))).listen(0);
const base = `http://127.0.0.1:${server.address().port}`;
const post = (path, form, headers = {}) => fetch(base + path, { method: 'POST', redirect: 'manual', headers, body: new URLSearchParams(form) });
test.after(() => server.close());

test('add, auto-complete, escape, delete', async () => {
  let r = await post('/add', { type: 'anime', title: '<b>Frieren</b>', total: '28' });
  assert.equal(r.status, 303);
  const path = r.headers.get('location');
  assert.match(path, /^\/item\/\d+$/);

  r = await post(path, { title: '<b>Frieren</b>', status: 'In progress', progress: '27', total: '28' });
  assert.equal(r.status, 303);
  r = await post(path + '/inc', {});
  const html = await (await fetch(base + '/?type=anime')).text();
  assert.match(html, /data-s="Completed"[^]*28 \/ 28/, 'reaching the total marks it completed');
  assert.ok(html.includes('&#60;b&#62;Frieren') && !html.includes('<b>Frieren'), 'titles are escaped');

  assert.equal((await post(path, { title: 'x', score: '11' })).status, 400);
  assert.equal((await post(path, { title: '' })).status, 400);
  assert.equal((await post(path + '/delete', {}, { Origin: 'https://evil.example' })).status, 403);
  assert.equal((await post(path + '/delete', {})).status, 303);
  assert.equal((await fetch(base + path)).status, 404);
});

test('search results dedupe by source id', async () => {
  const form = { type: 'game', source: 'steam', source_id: '620', title: 'Portal 2' };
  const a = (await post('/add', form)).headers.get('location');
  const b = (await post('/add', form)).headers.get('location');
  assert.equal(a, b);
});

test('genres: create, tag, filter, stay within their category, delete keeps titles', async () => {
  const g = (await post('/genres', { type: 'game', name: 'Metroidvania' })).headers.get('location');
  const genre = new URL(g, base).searchParams.get('genre');
  const rock = new URL((await post('/genres', { type: 'music', name: 'Rock' })).headers.get('location'), base).searchParams.get('genre');
  assert.equal((await post('/genres', { type: 'game', name: '  ' })).status, 400);

  const body = new URLSearchParams({ type: 'game', title: 'Hollow Knight', genres_sent: '1', progress: '40', total: '99' });
  body.append('genre', genre); body.append('genre', rock); // rock belongs to music and must be ignored
  const item = (await fetch(base + '/add', { method: 'POST', redirect: 'manual', body })).headers.get('location');
  await post('/add', { type: 'game', title: 'Celeste' });

  const list = await (await fetch(base + g)).text();
  assert.ok(list.includes('Hollow Knight') && !list.includes('Celeste'), 'genre filter');
  assert.match(list, /40 h/, 'games track hours, with no total');
  const page = await (await fetch(base + item)).text();
  assert.ok(!page.includes('Total episodes') && page.includes('Hours played'), 'game form has game fields');
  assert.ok(!(await (await fetch(`${base}/?type=music&genre=${rock}`)).text()).includes('Hollow Knight'), 'cross-category genre ignored');

  await post(`/genres/${genre}/delete`, {});
  assert.equal((await fetch(base + item)).status, 200, 'deleting a genre keeps its titles');
});

test('assets are cached, new-genre lives on the category page, details links are validated', async () => {
  const html = await (await fetch(base + '/?type=game')).text();
  const css = html.match(/href="(\/app\.css\?v=\w+)"/)[1];
  assert.match((await fetch(base + css)).headers.get('cache-control'), /immutable/);
  assert.ok(html.indexOf('action="/genres"') > html.indexOf('<main'), 'genre form is in the page, not the sidebar');

  assert.equal((await fetch(base + '/info?type=music&source=musicbrainz&id=../../etc')).status, 400);
  assert.equal((await fetch(base + '/info?type=book&source=openlibrary&id=//evil.example/x')).status, 400);
  assert.equal((await fetch(base + '/info?type=game&source=manual&id=1')).status, 400);
  assert.equal(await (await fetch(base + '/suggest?type=game&q=a')).text(), '', 'no lookups for 1 letter');

  const item = (await post('/add', { type: 'game', title: 'Manual game' })).headers.get('location');
  assert.equal(await (await fetch(base + item + '/about')).text(), '', 'manual entries have no source details');
});

test('password protects everything when set', async () => {
  process.env.MEDIAKAT_PASSWORD = 'hunter2';
  try {
    assert.equal((await fetch(base + '/')).status, 401);
    const ok = await fetch(base + '/', { headers: { Authorization: 'Basic ' + btoa('me:hunter2') } });
    assert.equal(ok.status, 200);
  } finally {
    delete process.env.MEDIAKAT_PASSWORD;
  }
});
