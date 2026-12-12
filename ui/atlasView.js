/** Visual components for the atlas. Only constant paths and numeric coordinates enter SVG markup. */
import { HEXACO_KEYS, HEXACO_SPECS } from '../core/schema.js';
import { deriveMoodTag } from '../core/livelinessEngine.js';

const paths = {
  atlas: 'M12 1C12 8 8 12 1 12Q12 12 12 23Q12 12 23 12Q12 12 12 1ZM3 8A10 10 0 0 1 8 3M16 3A10 10 0 0 1 21 8M21 16A10 10 0 0 1 16 21M8 21A10 10 0 0 1 3 16',
  add: 'M12 5v14M5 12h14',
  close: 'm6 6 12 12M6 18 18 6',
  back: 'M20 12H4m7-7-7 7 7 7',
  next: 'm9 6 6 6-6 6',
  search: 'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0ZM15 15l6 6',
  scan: 'M3 8V4h5m8 0h5v4M3 16v4h5m8 0h5v-4M2 12h20M9 9a3 3 0 0 1 6 0M8 17q4-5 8 0',
  tune: 'M3 7h5m4 0h9M3 17h10m4 0h4M12 7a2 2 0 1 1-4 0 2 2 0 0 1 4 0Zm5 10a2 2 0 1 1-4 0 2 2 0 0 1 4 0Z',
  trash: 'M3 6h18M9 3h6M6 6l1 15h10l1-15M10 10v7m4-7v7',
  brush: 'm14 10 6-7m-5 9L9 7l-4 4-2 8q5 2 11 1l4-6-3-2ZM7 19l2-4m2 5 1-3',
  lock: 'M5 10h14v11H5zM8 10V7a4 4 0 1 1 8 0v3m-4 4v3',
  unlock: 'M5 10h14v11H5zM8 10V7a4 4 0 1 1 8 0m-4 7v3',
  book: 'M12 6Q7 3 2 5v14q5-2 10 1 5-3 10-1V5q-5-2-10 1Zm0 0v14',
  pulse: 'M2 12h5l3-8 4 16 3-8h5',
  network: 'M14 5a2 2 0 1 1-4 0 2 2 0 1 1 4 0ZM7 18a2 2 0 1 1-4 0 2 2 0 1 1 4 0Zm14 0a2 2 0 1 1-4 0 2 2 0 1 1 4 0ZM6 16l5-9m2 0 5 9M7 18h10',
  moon: 'M19 15A10 10 0 0 1 9 3a9 9 0 1 0 10 12ZM18 3v6m-3-3h6',
  check: 'M4 12l5 5L20 6',
};
export function icon(name) {
  const span = document.createElement('span');
  span.className = 'pa-icon';
  span.setAttribute('aria-hidden', 'true');
  span.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="' + paths[name] + '"/></svg>';
  return span;
}

export function labelButton(button, glyph, text, compact = false) {
  button.textContent = '';
  button.title = text;
  button.setAttribute('aria-label', text);
  button.append(icon(glyph));
  if (compact) button.classList.add('pa-square');
  else button.append(document.createTextNode(text));
  return button;
}

function node(tag, cls, value = '') {
  const n = document.createElement(tag);
  n.className = cls;
  n.textContent = value;
  return n;
}

function point(i, r) {
  const angle = i * Math.PI / 3;
  return [100 + Math.sin(angle) * r, 85 - Math.cos(angle) * r].map(n => n.toFixed(2));
}

/** A polar plot with the same 0–100 scale on each of the six trait axes. */
function drawRadar(host, traits) {
  const shape = radius => HEXACO_KEYS.map((k, i) => point(i, radius(k)).join(',')).join(' ');
  const values = HEXACO_KEYS.map(k => traits[k]);
  const stamp = values.join('/');
  if (stamp === host.dataset.stamp) return;
  host.dataset.stamp = stamp;
  host.setAttribute('aria-label', HEXACO_KEYS.map(k => HEXACO_SPECS[k].label + ' ' + traits[k]).join('，'));
  const circles = [15, 30, 45, 60].map(r => '<polygon points="' + shape(() => r) + '"/>').join('');
  const rays = HEXACO_KEYS.map((k, i) => '<path d="M100 85L' + point(i,60).join(' ') + '"/>').join('');
  const labels = ['诚实','情绪','外向','宜人','尽责','开放'];
  const dots = values.map((v, i) => {
    const [x, y] = point(i, v * .6);
    const [lx, ly] = point(i, 76);
    return '<circle cx="'+x+'" cy="'+y+'" r="2.9"/><text x="'+lx+'" y="'+ly+'" dy=".35em">'+labels[i]+'</text>';
  }).join('');
  host.innerHTML = '<svg viewBox="0 0 200 170" aria-hidden="true"><g fill="none" stroke="#a2dfdc" stroke-opacity=".23">'+circles+rays+'</g><polygon points="'+shape(k => traits[k]*.6)+'" fill="#69dfc6" fill-opacity=".21" stroke="#79e1c8" stroke-width="1.8"/><g fill="#e1fff6" text-anchor="middle" font-size="13">'+dots+'</g></svg>';
}

/** A read-only summary shared by every tab, with a compact variant outside Overview. */
export function createPortrait() {
  const el = node('section','pa-portrait');
  const info = node('div','pa-portrait-copy');
  const source = node('div','pa-caption');
  const name = node('h2','pa-portrait-name');
  const mood = node('span','pa-mood');
  const title = node('div','pa-identity');
  title.append(name, mood);
  const metrics = node('div','pa-metrics');
  const stats = ['好感','信任','张力'].map(label => {
    const col = node('div','pa-metric');
    const val = node('strong','');
    col.append(node('span','',label), val);
    metrics.append(col);
    return val;
  });
  const radar = node('div','pa-radar');
  radar.setAttribute('role','img');
  info.append(source, title, metrics);
  el.append(info, radar);
  return { el, sync(p) {
    source.textContent = (p.meta.bootstrapSource === 'ai' ? 'AI 建档' : p.meta.bootstrapSource === 'local' ? '本地建档' : '手动建档') + '   /   ' + p.meta.turnCount + ' 轮演化';
    name.textContent = p.characterName;
    mood.textContent = deriveMoodTag(p).label;
    [p.longTermAffect.affection,p.longTermAffect.trust,p.layer3_adaptations.state.tension].forEach((n,i) => {
      stats[i].textContent = String(Math.round(n));
    });
    drawRadar(radar, p.layer2_traits.hexaco);
  }};
}

/** A deterministic miniature star map, so a character keeps the same mark after sorting. */
export function avatar(name) {
  const avatar = node('span','pa-avatar', Array.from(name || '人')[0]);
  let hash = 0;
  for (const letter of name) hash = (hash * 31 + letter.codePointAt(0)) >>> 0;
  avatar.style.setProperty('--hue',String([165,199,36,264,351,184,223,314,148,17,216][((hash ^ (hash >>> 6)) >>> 0) % 11]));
  return avatar;
}

export function rosterEntry(profile, active, selected) {
  const item = node('button','pa-char-tile');
  item.type = 'button';
  item.dataset.key = profile.characterKey;
  item.setAttribute('aria-pressed',String(selected));
  const title = node('span','pa-char-name',profile.characterName);
  const row = node('span','pa-identity');
  row.append(title);
  if (active) row.append(node('span','pa-current','在场'));
  if (profile.manualLocks.characterLocked) row.append(icon('lock'));
  const info = node('span','pa-char-info');
  info.append(row,node('span','pa-muted',deriveMoodTag(profile).label + '  ·  张力 ' + Math.round(profile.layer3_adaptations.state.tension)));
  item.append(avatar(profile.characterName),info,icon('next'));
  return item;
}
