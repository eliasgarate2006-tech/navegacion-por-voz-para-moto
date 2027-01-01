import { Navigator, dist, bearing, sayDist, showDist, sayTime, sayName, command } from './nav.js';
const $ = id => document.getElementById(id);
const API = { route: 'https://router.project-osrm.org/route/v1/driving/', search: 'https://photon.komoot.io/api/', fuel: 'https://photon.komoot.io/reverse', style: 'https://tiles.openfreemap.org/styles/liberty' };
const load = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
const save = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} };

/* ---------- Voz ---------- */
const synth = window.speechSynthesis;
let voices = [], muted = false, lastSaid = '', keep;
function fillVoices() {
  voices = (synth?.getVoices() || []).filter(v => /^es/i.test(v.lang));
  const s = $('voice'), want = load('voice', '');
  s.replaceChildren(...(voices.length ? voices.map(v => new Option(`${v.name} (${v.lang})`, v.voiceURI)) : [new Option('Voz del sistema', '')]));
  if (voices.some(v => v.voiceURI === want)) s.value = want;
}
fillVoices(); synth?.addEventListener?.('voiceschanged', fillVoices);
function say(text, { urgent = false, force = false } = {}) {
  (window.__said ||= []).push(text); if (window.__said.length > 200) window.__said.shift();
  if (!synth || (muted && !force)) return;
  if (urgent) synth.cancel();
  const u = new SpeechSynthesisUtterance(text);
  const v = voices.find(v => v.voiceURI === $('voice').value);
  if (v) u.voice = v;
  u.lang = v?.lang || 'es-ES'; u.rate = +$('rate').value;
  keep = u; // evita que el navegador descarte la frase a medias
  synth.speak(u);
}
let msgT;
function msg(t, ms = 5000) { $('msg').textContent = t; $('msg').hidden = !t; clearTimeout(msgT); if (t && ms) msgT = setTimeout(() => $('msg').hidden = true, ms); }
const tell = (t, o) => { msg(t); say(t, o); };

/* ---------- Ajustes ---------- */
for (const id of ['voice', 'rate', 'chat', 'limit']) {
  const e = $(id), box = e.type === 'checkbox', v = load(id, null);
  if (v !== null && id !== 'voice') box ? e.checked = v : e.value = v;
  e.onchange = () => save(id, box ? e.checked : e.value);
}
$('test').onclick = () => say('Hola, soy tu copiloto. Si me oyes bien en el casco, ya podemos salir.', { urgent: true, force: true });

/* ---------- Mapa (si falla, la voz sigue funcionando) ---------- */
let map, me, follow = true, line = null;
try {
  map = new maplibregl.Map({ container: 'map', style: API.style, center: load('pos', [-3.7038, 40.4168]), zoom: 13, attributionControl: { compact: true } });
  map.on('load', () => {
    map.addSource('route', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
    for (const [id, color, w] of [['r0', '#fff', 13], ['r1', '#0a4da3', 8]])
      map.addLayer({ id, type: 'line', source: 'route', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': color, 'line-width': w } });
    drawRoute();
  });
  map.on('error', () => {});
  map.on('dragstart', () => { if (nav) { follow = false; $('center').hidden = false; } });
  const el = document.createElement('div'); el.className = 'me';
  el.innerHTML = '<svg viewBox="0 0 38 38"><path d="M19 3 33 34 19 27 5 34Z" fill="#c8102e" stroke="#fff" stroke-width="3" stroke-linejoin="round"/></svg>';
  me = new maplibregl.Marker({ element: el, rotationAlignment: 'map', pitchAlignment: 'map' });
} catch { msg('Este navegador no puede dibujar el mapa, pero la voz funciona.'); }
function drawRoute() { map?.getSource('route')?.setData(line ? { type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: line } } : { type: 'FeatureCollection', features: [] }); }
$('center').onclick = () => { follow = true; $('center').hidden = true; };

/* ---------- GPS ---------- */
let pos = null, watch = null, waiters = [];
function startGPS() {
  if (watch !== null) return;
  if (!navigator.geolocation || !isSecureContext) { msg('El GPS solo funciona si abres la app por https.', 0); return; }
  watch = navigator.geolocation.watchPosition(g => {
    const c = g.coords, p = [c.longitude, c.latitude], dt = pos ? (g.timestamp - pos.t) / 1000 : 0, moved = pos ? dist(pos.p, p) : 0;
    const speed = c.speed ?? (dt > 0 ? Math.min(60, moved / dt) : 0);
    const heading = c.heading != null && !isNaN(c.heading) && speed > 1 ? c.heading : moved > 8 ? bearing(pos.p, p) : pos?.heading ?? null;
    onFix({ p, speed, heading, acc: c.accuracy, t: g.timestamp });
  }, e => {
    if (e.code === 1) { waiters.splice(0).forEach(w => w(null)); navigator.geolocation.clearWatch(watch); watch = null; msg('Necesito permiso de ubicación. Actívalo en los ajustes del navegador.', 0); }
  }, { enableHighAccuracy: true, maximumAge: 1000 });
}
const getPos = () => pos && Date.now() - pos.t < 30000 ? Promise.resolve(pos) : new Promise(r => {
  waiters.push(r); startGPS(); setTimeout(() => r(null), 20000);
});
let first = true, lastFix = Date.now(), lostSaid = false;
function onFix(f) {
  if (sim && !f.sim) return;
  pos = f; lastFix = Date.now();
  if (lostSaid) { lostSaid = false; say('GPS recuperado.'); }
  waiters.splice(0).forEach(w => w(f));
  if (nav) return ride(f);
  me?.setLngLat(f.p).addTo(map);
  if (first) { first = false; save('pos', f.p); map?.jumpTo({ center: f.p, zoom: 15 }); }
}

/* ---------- Buscar ---------- */
async function getJSON(url, ms = 12000) {
  const get = () => fetch(url, { signal: AbortSignal.timeout(ms) });
  const r = await get().catch(() => new Promise(ok => setTimeout(ok, 1500)).then(get)); // un corte breve no cuenta como fallo
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(j.message || r.status), { code: j.code });
  return j;
}
async function search(q) {
  const near = pos?.p || load('pos', null);
  const j = await getJSON(`${API.search}?limit=6&q=${encodeURIComponent(q)}${near ? `&lat=${near[1]}&lon=${near[0]}` : ''}`);
  return places(j);
}
// gasolineras más cercanas, hasta 30 km
const fuelNear = async p => places(await getJSON(`${API.fuel}?lat=${p[1]}&lon=${p[0]}&radius=30&limit=10&osm_tag=amenity:fuel`));
function places(j) {
  return j.features.map(({ properties: a, geometry: g }) => {
    const street = [a.street, a.housenumber].filter(Boolean).join(' ');
    const name = a.name || street || a.city || 'Destino';
    return { name, sub: [...new Set([street, a.city, a.state, a.country])].filter(x => x && x !== name).join(', '), p: g.coordinates };
  });
}
function list(items, recents) {
  $('list').replaceChildren(...items.map(d => {
    const li = document.createElement('li'), b = document.createElement('button'), s = document.createElement('small');
    b.textContent = d.name; s.textContent = d.sub + (pos ? ` · ${showDist(dist(pos.p, d.p))}` : ''); b.append(s);
    b.onclick = () => preview(d); li.append(b);
    if (recents) { const x = document.createElement('button'); x.className = 'del'; x.textContent = 'Borrar'; x.setAttribute('aria-label', `Borrar ${d.name}`);
      x.onclick = () => { save('recent', load('recent', []).filter(r => r.name !== d.name || r.sub !== d.sub)); list(load('recent', []), true); }; li.append(x); }
    return li;
  }));
}
$('search').onsubmit = async e => {
  e.preventDefault(); const q = $('q').value.trim(); if (!q) return list(load('recent', []), true);
  $('q').blur(); startGPS(); msg('Buscando…', 0);
  try { const r = await search(q); msg(r.length ? '' : 'No encuentro ese sitio. Prueba a añadir la ciudad.'); list(r); }
  catch { msg('No he podido buscar. Revisa la conexión.'); }
};
list(load('recent', []), true);

/* ---------- Calcular ruta ---------- */
async function getRoute(from, to) {
  const base = `${API.route}${from.p.join()};${to.p.join()}?overview=false&steps=true&geometries=geojson`;
  const dir = from.heading != null && from.speed > 3 ? `&bearings=${Math.round(from.heading) % 360},60;` : '';
  let err;
  for (const extra of new Set([dir, ''])) {
    try {
      const j = await getJSON(base + extra);
      if (j.routes?.length) return { route: j.routes[0] };
    } catch (e) { err = e; if (!e.code) break; } // sin código = fallo de red, no insistir
  }
  throw err || new Error('sin ruta');
}
let dest = null, nav = null, resumeTo = null, plan = null, job = 0;
const show = id => { for (const s of ['home', 'preview', 'ride']) $(s).hidden = s !== id; $('turn').hidden = id !== 'ride'; };
async function preview(d) {
  const my = ++job; msg('Buscando tu posición…', 0);
  const from = await getPos(); if (my !== job) return;
  if (!from) return msg('No tengo señal GPS. Sal a cielo abierto y revisa el permiso de ubicación.', 8000);
  msg('Calculando la ruta…', 0);
  try {
    const r = await getRoute(from, d); if (my !== job) return;
    plan = new Navigator(r.route); dest = d; line = plan.coords; drawRoute(); show('preview');
    $('pname').textContent = d.name; $('pinfo').textContent = `${showDist(plan.total)} · ${sayTime(plan.duration)}, sin contar el tráfico`;
    msg('');
    const b = new maplibregl.LngLatBounds(); line.forEach(c => b.extend(c));
    map?.fitBounds(b, { padding: { top: 60, bottom: 300, left: 40, right: 40 }, pitch: 0, bearing: 0 });
  } catch { if (my === job) msg('No he podido calcular la ruta. Revisa la conexión o prueba otro destino.'); }
}
$('back').onclick = () => { job++; line = null; drawRoute(); show('home'); list(load('recent', []), true); };

/* ---------- En marcha ---------- */
let sim = null, lock = null, startT = 0, lastChat = 0, lastOver = 0, lastBreak = 0, nextTry = 0, routing = false, now = null;
async function wake() { try { if (nav && document.visibilityState === 'visible') lock = await navigator.wakeLock?.request('screen'); } catch {} }
document.addEventListener('visibilitychange', wake);
function begin(simulate) {
  nav = plan; follow = true; $('center').hidden = true; show('ride'); msg(''); wake();
  startT = lastChat = lastBreak = lastFix = Date.now(); now = null; nextTry = 0;
  save('recent', [dest, ...load('recent', []).filter(r => r.name !== dest.name || r.sub !== dest.sub)].slice(0, 6));
  say(nav.intro(), { urgent: true });
  if (simulate) {
    let along = 0, v = 0;
    sim = setInterval(() => { const a = nav.man.find(m => m.pos > along), d = a ? a.pos - along : 99;
      v += Math.max(-3, Math.min(2, (d < 60 ? 7 : 14) - v)); along = Math.min(nav.total, along + v);
      const q = nav.at(along); onFix({ p: q.p, heading: q.heading, speed: v, acc: 5, t: Date.now(), sim: true }); }, window.__tick || 1000);
  } else if (pos) onFix(pos);
}
$('go').onclick = () => begin(false); $('sim').onclick = () => begin(true);
function end() {
  const wasSim = sim; clearInterval(sim); sim = null; nav = null; now = null; job++; line = null; drawRoute(); lock?.release?.().catch(() => {}); lock = null;
  if (wasSim) pos = null;
  show('home'); $('center').hidden = true; list(load('recent', []), true); map?.easeTo({ pitch: 0, bearing: 0, zoom: 15 });
}
$('stop').onclick = () => { resumeTo = null; synth?.cancel(); end(); };

function ride(f) {
  const n = nav, s = n.update(f), t = Date.now(); now = s.next ? s : now;
  for (const x of s.say) say(x.text, x);
  const r = n.remaining(), kmh = Math.round(f.speed * 3.6), lim = +$('limit').value;
  $('kmh').textContent = kmh; $('kmh').classList.toggle('over', lim > 0 && kmh > lim);
  $('eta').textContent = new Date(t + r.time * 1000).toLocaleTimeString('es', { hour: '2-digit', minute: '2-digit' });
  $('left').textContent = showDist(r.dist); $('mins').textContent = sayTime(r.time);
  if (s.next) { $('td').textContent = showDist(s.toNext); $('tt').textContent = s.next.name || s.next.text; $('arrow').innerHTML = arrow(s.next);
    $('after').textContent = s.after && s.after.pos - s.next.pos < 250 ? `Después, ${s.after.text}` : ''; }
  const p = s.point || f.p, h = s.heading ?? f.heading ?? 0;
  me?.setLngLat(p).setRotation(h).addTo(map);
  if (follow) map?.easeTo({ center: p, bearing: h, pitch: 50, zoom: f.speed > 22 ? 15 : 16.5, duration: 900, easing: x => x, padding: { top: 260, bottom: 120, left: 0, right: 0 } });

  if (s.arrived) {
    const go = resumeTo; resumeTo = null; end();
    if (go) { list([go]); tell(`Cuando quieras seguir, toca ${go.name}.`); resumeTo = go; }
    return;
  }
  if (s.reroute) return reroute(f);
  const quiet = s.toNext > Math.max(500, f.speed * 50);
  if (lim && kmh > lim + 3 && t - lastOver > 60000) { lastOver = t; say(`Vas a ${kmh}. Tu aviso está en ${lim}.`); }
  else if (quiet && t - lastBreak > 5400e3) { lastBreak = lastChat = t; say('Llevamos hora y media. Buen momento para parar, estirar y beber agua.'); }
  else if (quiet && +$('chat').value && t - lastChat > $('chat').value * 60000) { lastChat = t; say(status()); }
}
async function reroute(f) {
  if (routing || Date.now() < nextTry) return;
  routing = true; const my = job, to = dest; say('Te has salido de la ruta. Busco otro camino.', { urgent: true });
  try {
    const r = await getRoute(f, to); if (my !== job || !nav) return;
    nav = new Navigator(r.route); line = nav.coords; drawRoute(); nextTry = Date.now() + 8000; say(`Ya está. Quedan ${sayDist(nav.total)}.`);
  } catch { nextTry = Date.now() + 20000; if (my === job && nav) say('No tengo conexión para recalcular. Lo intento de nuevo enseguida.'); }
  finally { routing = false; }
}
setInterval(() => { if (nav && !lostSaid && Date.now() - lastFix > 20000) { lostSaid = true; tell('He perdido la señal GPS. Sigue por esta vía; te aviso cuando vuelva.'); } }, 5000);
function status() {
  const r = nav.remaining();
  return `Quedan ${sayDist(r.dist)}, ${sayTime(r.time)}. Llegamos sobre las ${new Date(Date.now() + r.time * 1000).toLocaleTimeString('es', { hour: 'numeric', minute: '2-digit' })}.`;
}
const repeat = () => now?.next && say(`En ${sayDist(now.toNext)}, ${now.next.text}.`, { urgent: true, force: true });
$('status').onclick = () => nav && say(status(), { urgent: true, force: true });
$('repeat').onclick = repeat;
function mute(v) { muted = v; $('mute').textContent = v ? 'Activar voz' : 'Silenciar'; if (v) synth?.cancel(); else say('Voz activada.'); }
$('mute').onclick = () => mute(!muted);

function arrow({ type, mod, exit }) {
  const o = c => `<svg viewBox="0 0 84 84" fill="none" stroke="#fff" stroke-width="9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${c}</svg>`;
  if (type === 'arrive') return o('<path d="M24 76V12h38l-8 14 8 14H24"/>');
  if (/roundabout|rotary/.test(type)) return o(`<circle cx="42" cy="42" r="30" stroke-width="8"/><text x="42" y="56" fill="#fff" stroke="none" font-size="40" font-weight="700" text-anchor="middle" font-family="system-ui">${Number(exit) || ''}</text>`);
  if (mod === 'uturn') return o('<path d="M58 76V32a17 17 0 0 0-34 0v26M10 46l14 14 14-14"/>');
  const a = { left: -90, right: 90, 'slight left': -40, 'slight right': 40, 'sharp left': -135, 'sharp right': 135 }[mod] || 0;
  return o(`<path d="M42 78V44"/><g transform="rotate(${a} 42 44)"><path d="M42 44V12M28 26 42 12l14 14"/></g>`);
}

/* ---------- Hablarle ---------- */
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
function listen(cb) {
  synth?.cancel(); const r = new SR(); r.lang = 'es-ES'; r.maxAlternatives = 1; msg('Te escucho…', 8000);
  r.onresult = e => { msg(''); cb(e.results[0][0].transcript); };
  r.onerror = e => tell(e.error === 'not-allowed' ? 'No tengo permiso para usar el micrófono.' : 'No te he oído bien.');
  try { r.start(); } catch {}
}
async function switchTo(d, stop) {
  const f = pos, my = job; if (!f) return;
  try {
    const r = await getRoute(f, d); if (my !== job || !nav) return;
    if (stop) resumeTo ||= dest; else resumeTo = null;
    dest = d; nav = new Navigator(r.route); line = nav.coords; drawRoute();
    say(`Vamos a ${sayName(d.name)}. Son ${sayDist(nav.total)}, ${sayTime(nav.duration)}.`);
  } catch { say('No he podido calcular esa ruta.'); }
}
async function obey(text) {
  const c = command(text); if (!nav) return;
  if (c.do === 'status') say(status(), { force: true });
  else if (c.do === 'repeat') repeat();
  else if (c.do === 'speed') say(`Vas a ${Math.round((pos?.speed || 0) * 3.6)} kilómetros por hora.`, { force: true });
  else if (c.do === 'mute') mute(true);
  else if (c.do === 'unmute') mute(false);
  else if (c.do === 'stop') { say('Ruta terminada.'); resumeTo = null; end(); }
  else if (c.do === 'resume') { if (resumeTo) await switchTo(resumeTo); else say('Ya vamos hacia tu destino.'); }
  else if (c.do === 'go' || c.do === 'fuel') {
    const fuel = c.do === 'fuel'; say(fuel ? 'Busco gasolinera.' : `Busco ${c.q}.`);
    try {
      let r = fuel ? await fuelNear(pos.p) : await search(c.q);
      if (fuel) r = r.sort((a, b) => dist(pos.p, a.p) - dist(pos.p, b.p));
      r.length ? await switchTo(r[0], fuel) : say('No he encontrado nada.');
    } catch { say('No he podido buscar. No hay conexión.'); }
  } else say('No te he entendido. Puedes decir: cuánto falta, repite, gasolinera, o llévame a un sitio.');
}
if (SR) { $('talk').hidden = $('dictate').hidden = false; $('talk').onclick = () => listen(obey);
  $('dictate').onclick = () => listen(t => { $('q').value = t; $('search').requestSubmit(); }); }
window.__obey = obey;

startGPS();
if ('serviceWorker' in navigator && isSecureContext) navigator.serviceWorker.register('sw.js').catch(() => {});
