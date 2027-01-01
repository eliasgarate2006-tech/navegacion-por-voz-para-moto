// Motor de navegación: sin pantalla ni red, solo geometría y frases.
const R = 6371000, rad = Math.PI / 180;
export function dist(a, b) { // [lon, lat]
  const x = (b[0] - a[0]) * rad * Math.cos((a[1] + b[1]) / 2 * rad), y = (b[1] - a[1]) * rad;
  return Math.hypot(x, y) * R;
}
export function bearing(a, b) {
  const x = (b[0] - a[0]) * Math.cos((a[1] + b[1]) / 2 * rad), y = b[1] - a[1];
  return (Math.atan2(x, y) / rad + 360) % 360;
}
const angle = (a, b) => Math.abs((a - b + 540) % 360 - 180);
const num = n => String(n).replace('.', ',');

export function sayDist(m) {
  if (m < 1000) {
    const r = m < 100 ? Math.max(10, Math.round(m / 10) * 10) : Math.round(m / 50) * 50;
    if (r < 1000) return `${r} metros`;
  }
  const k = m < 10000 ? Math.round(m / 100) / 10 : Math.round(m / 1000);
  return k === 1 ? '1 kilómetro' : `${num(k)} kilómetros`;
}
export const showDist = m => sayDist(m).replace(/ metros/, ' m').replace(/ kilómetros?/, ' km');
export function sayTime(s) {
  const m = Math.max(1, Math.round(s / 60)), h = Math.floor(m / 60), r = m % 60;
  const mm = r === 1 ? 'un minuto' : `${r} minutos`;
  if (!h) return mm;
  return (h === 1 ? 'una hora' : `${h} horas`) + (r ? ` y ${mm}` : '');
}
export function sayName(s) {
  return s.replace(/^C\/\s*/i, 'calle ').replace(/^Avda?\.\s*/i, 'avenida ').replace(/^Pza\.\s*/i, 'plaza ')
    .replace(/\b([A-Z]{1,3})-(\d+)/g, '$1 $2');
}

const ORD = ['', 'primera', 'segunda', 'tercera', 'cuarta', 'quinta', 'sexta', 'séptima', 'octava', 'novena'];
const TURN = { left: 'gira a la izquierda', right: 'gira a la derecha', 'slight left': 'gira ligeramente a la izquierda',
  'slight right': 'gira ligeramente a la derecha', 'sharp left': 'haz un giro cerrado a la izquierda',
  'sharp right': 'haz un giro cerrado a la derecha', uturn: 'da la vuelta', straight: 'sigue recto' };
const side = m => /left/.test(m) ? 'a la izquierda' : /right/.test(m) ? 'a la derecha' : '';
const road = s => s ? (s.name || (s.ref || '').split(';')[0].trim()) : '';

function describe(step, next) {
  const { type, modifier: mod = 'straight', exit } = step.maneuver;
  let text, name = road(step);
  if (type === 'arrive') return { text: 'llegas a tu destino' + (side(mod) ? `, ${side(mod)}` : ''), name: '' };
  if (/^(roundabout|rotary)$/.test(type)) {
    if (next && /^exit (roundabout|rotary)$/.test(next.maneuver.type)) name = road(next) || name;
    text = exit ? `en la rotonda, toma la ${ORD[exit] || exit} salida` : 'entra en la rotonda';
  } else if (type === 'off ramp') text = `toma la salida ${side(mod)}`.trim();
  else if (type === 'on ramp') text = `incorpórate ${side(mod)} por el acceso`.replace('  ', ' ');
  else if (type === 'merge') text = 'incorpórate con cuidado';
  else if (type === 'fork') text = side(mod) ? `en la bifurcación, mantente ${side(mod)}` : 'en la bifurcación, sigue recto';
  else if (type === 'end of road') text = `al final de la calle, ${TURN[mod] || TURN.straight}`;
  else text = TURN[mod] || TURN.straight;
  const dest = type.includes('ramp') && step.destinations ? step.destinations.split(/[,:]/).pop().trim() : '';
  if (dest) text += `, dirección ${sayName(dest)}`;
  else if (name) text += ` por ${sayName(name)}`;
  return { text, name: dest || name };
}
function relevant(s) {
  const { type, modifier: m = 'straight' } = s.maneuver;
  if (/^(depart|new name|notification|exit roundabout|exit rotary)$/.test(type)) return false;
  return !(m === 'straight' && /^(turn|continue|merge)$/.test(type));
}

export class Navigator {
  constructor(route) { // ruta de OSRM con steps=true y geometries=geojson
    this.coords = []; this.cum = [];
    this.legs = []; this.man = [];
    const steps = route.legs.flatMap(l => l.steps);
    steps.forEach((s, i) => {
      const start = this.cum.at(-1) || 0;
      for (const c of s.geometry.coordinates) {
        const p = this.coords.at(-1);
        if (p && p[0] === c[0] && p[1] === c[1]) continue;
        this.cum.push(p ? this.cum.at(-1) + dist(p, c) : 0);
        this.coords.push(c);
      }
      this.legs.push({ start, end: this.cum.at(-1) || 0, duration: s.duration });
      if (relevant(s)) this.man.push({ pos: start, type: s.maneuver.type, mod: s.maneuver.modifier || 'straight',
        exit: s.maneuver.exit, ...describe(s, steps[i + 1]) });
    });
    this.total = this.cum.at(-1) || 0;
    this.duration = route.duration;
    this.first = road(steps[0]);
    this.along = 0; this.max = 0; this.cur = -1; this.off = 0; this.wrong = 0; this.done = false;
  }
  intro() {
    return `En marcha. Son ${sayDist(this.total)}, ${sayTime(this.duration)}.` + (this.first ? ` Empezamos por ${sayName(this.first)}.` : '');
  }
  snap(p, from, to) {
    let best = { d: Infinity, along: 0, seg: 0 };
    const kx = Math.cos(p[1] * rad);
    for (let i = 0; i < this.coords.length - 1; i++) {
      if (this.cum[i + 1] < from) continue;
      if (this.cum[i] > to) break;
      const a = this.coords[i], b = this.coords[i + 1];
      const dx = (b[0] - a[0]) * kx, dy = b[1] - a[1], l = dx * dx + dy * dy;
      const t = l ? Math.min(1, Math.max(0, ((p[0] - a[0]) * kx * dx + (p[1] - a[1]) * dy) / l)) : 0;
      const q = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t], d = dist(p, q);
      if (d < best.d) best = { d, q, seg: i, along: this.cum[i] + (this.cum[i + 1] - this.cum[i]) * t };
    }
    return best;
  }
  remaining() {
    let t = 0;
    for (const l of this.legs) if (l.end > this.along)
      t += l.duration * (l.end - Math.max(l.start, this.along)) / Math.max(1, l.end - l.start);
    return { dist: this.total - this.along, time: t };
  }
  at(along) { // punto de la ruta a una distancia dada (simulación)
    let i = this.cum.findIndex(c => c >= along); if (i < 0) i = this.cum.length - 1; if (i < 1) i = 1;
    const a = this.coords[i - 1], b = this.coords[i], t = Math.min(1, (along - this.cum[i - 1]) / (this.cum[i] - this.cum[i - 1] || 1));
    return { p: [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t], heading: bearing(a, b) };
  }
  // fix: {p:[lon,lat], speed m/s, heading|null, acc m}
  update({ p, speed = 0, heading = null, acc = 10 }) {
    const out = { say: [], reroute: false, arrived: false };
    if (this.done) return out;
    const tol = Math.max(40, Math.min(100, acc * 1.5));
    let s = this.snap(p, this.along - 100, this.along + 600);
    if (s.d > tol) { const g = this.snap(p, this.along - 100, Infinity); if (g.d <= tol) s = g; }
    out.point = s.d <= tol ? s.q : p;
    if (s.d > tol) {
      if (acc < 100 && ++this.off >= 3) out.reroute = true;
      out.next = this.man[Math.max(0, this.cur)]; out.toNext = out.next ? Math.max(0, out.next.pos - this.along) : 0;
      return out;
    }
    this.off = 0;
    const dir = bearing(this.coords[s.seg], this.coords[s.seg + 1]);
    out.heading = dir;
    this.wrong = heading != null && speed > 3 && angle(heading, dir) > 130 ? this.wrong + 1 : 0;
    if (this.wrong >= 5) { out.reroute = true; this.wrong = 0; }
    this.along = s.along;
    if (this.total - this.along < 30) {
      this.done = out.arrived = true;
      const a = this.man.at(-1), sd = a ? side(a.mod) : '';
      out.say.push({ text: 'Has llegado a tu destino' + (sd ? `, está ${sd}.` : '.'), urgent: true });
      return out;
    }
    let i = this.man.findIndex(m => m.pos > this.along);
    if (i < this.cur) i = this.cur; // el GPS puede retroceder unos metros
    const m = this.man[i];
    if (!m) return out;
    const d = Math.max(0, m.pos - this.along);
    if (i !== this.cur) { const turned = this.cur >= 0; this.cur = i; this.stage = 0; this.last = Infinity;
      if (turned && d > 2000) out.say.push({ text: `Sigue por esta vía ${sayDist(d)}.` }); }
    const now = Math.max(35, speed * 6), near = Math.max(150, speed * 18), far = Math.min(2000, Math.max(400, speed * 45));
    const stage = d <= now ? 3 : d <= near ? 2 : d <= far ? 1 : 0;
    if (stage > this.stage) {
      this.stage = stage;
      if (m.type === 'arrive' ? stage < 3 && this.last > d * 1.6 : stage === 3 || this.last > d * 1.6) {
        const n = this.man[i + 1];
        const then = stage > 1 && n && n.type !== 'arrive' && n.pos - m.pos < Math.max(120, speed * 8) ? `. Y justo después, ${n.text}` : '';
        out.say.push({ text: (stage === 3 ? 'Ahora, ' : `En ${sayDist(d)}, `) + m.text + then + '.', urgent: stage > 1 });
        this.last = d;
      }
    }
    out.next = m; out.toNext = d; out.after = this.man[i + 1];
    return out;
  }
}

// Órdenes habladas
export function command(t) {
  t = t.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim();
  const go = t.match(/(?:llevame|vamos|ir|navega|quiero ir)\s+(?:a|al|hasta|hacia)\s+(.+)/);
  if (go) return { do: 'go', q: go[1] };
  if (/gasolin|repost|combustible/.test(t)) return { do: 'fuel' };
  if (/cuanto|falta|hora|llego|queda/.test(t)) return { do: 'status' };
  if (/repite|repetir|que has dicho|siguiente|como sigo/.test(t)) return { do: 'repeat' };
  if (/velocidad|rapido/.test(t)) return { do: 'speed' };
  if (/silencio|callate|calla/.test(t)) return { do: 'mute' };
  if (/habla|activa la voz/.test(t)) return { do: 'unmute' };
  if (/termina|cancela|para la ruta|acaba/.test(t)) return { do: 'stop' };
  if (/continua|sigue|reanuda/.test(t)) return { do: 'resume' };
  return { do: 'unknown' };
}
