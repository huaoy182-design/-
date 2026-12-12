import { isPlainObject, round1 } from './schema.js';

const blocked = /^(?:__proto__|prototype|constructor|display_data|delta_data|schema|old_variables|history|日志|历史记录)$|(?:token|password|secret|api.?key|密钥|令牌|密码)/i;
const wrappers = /^(?:stat_data|角色|人物|属性|主角|状态|好感系统|关系|情感|情感状态|关系值|人际关系|情绪|心理|心理状态|数值|状态栏|对主角|对你的态度|对玩家的态度|对玩家的情感|个人信息|基本信息|对我|对玩家|对用户|玩家|用户|user|<user>|\{\{user\}\}|player|relationship|stats?|affect|attributes|characters?|npc)$/i;
const numeric = /^([+-]?\d+(?:\.\d+)?)\s*(?:\/\s*(\d+(?:\.\d+)?)|[%％])?$/;

export function readNumber(raw, min = 0, max = 100) {
  const match = (typeof raw === 'string' || typeof raw === 'number') && numeric.exec(String(raw).trim());
  if (!match) return null;
  const n = Number(match[1]);
  if (match[2]) { min = 0; max = Number(match[2]); }
  if (![n,min,max].every(Number.isFinite) || max <= min) return null;
  return { raw: n, min, max, value: round1(100 * (n - min) / (max - min)) };
}

function decode(raw) {
  if (typeof raw !== 'string' || raw.length > 250000 || !/^\s*[[{]/.test(raw)) return raw;
  try { return JSON.parse(raw); } catch { return raw; }
}

// Traverse bounded snapshots only. Preserve path segments so literal dots stay literal.
export function listCardFields(name, host) {
  const target = String(name || '').trim().toLowerCase();
  if (!target || !host) return [];
  const sources = Array.isArray(host.atlasSources) ? host.atlasSources : [{ scope: '变量', data: host }];
  const single = String(host.singleName || '').trim().toLowerCase() === target;
  const items = [];
  const seen = new Set();
  for (const { scope, data, provider, options, swipe } of sources) {
    const ancestors = new Set();
    let visits = 0;
    const walk = (input, path, owns, anonymous, encoded = false) => {
      if (++visits > 4000 || path.length > 11 || items.length >= 800) return;
      const node = decode(input);
      encoded = encoded || node !== input;
      if (!node || typeof node !== 'object' || ancestors.has(node)) return;
      ancestors.add(node);
      const label = node.name ?? node.姓名 ?? node.名字 ?? node.名称 ?? node.角色名;
      const named = typeof label === 'string' && label.trim();
      if (named) {
        owns = named.toLowerCase() === target;
        anonymous = false;
      }
      for (const k of Object.keys(node)) {
        if (++visits > 4000 || items.length >= 800) break;
        if (!k || k.length > 90 || blocked.test(k) || /^[$_]/.test(k)) continue;
        const value = node[k];
        const lower = k.trim().toLowerCase();
        const next = [...path, k];
        const self = lower === target;
        const prefixed = lower.startsWith(target) && /^[._:：/·-]/.test(lower.slice(target.length));
        const attr = prefixed ? k.slice(target.length + 1).trim() : k;
        const flat = /[._:：/·-]/.test(k);
        const scoped = prefixed || owns || (single && anonymous && !flat);
        let leaf = value, address = next, min = 0, max = 100;
        if (Array.isArray(value) && value.length <= 2 && (value.length === 1 || typeof value[1] === 'string')) {
          leaf = value[0];
          address = [...next, '0'];
        } else if (isPlainObject(value)) {
          const field = ['value','current','当前值','数值','当前','值'].find(key => Object.hasOwn(value,key));
          if (field) {
            leaf = value[field];
            address = [...next, field];
            min = Number(value.min ?? value.最小值 ?? 0);
            max = Number(value.max ?? value.最大值 ?? value.上限 ?? 100);
          }
        }
        const parsed = readNumber(leaf, min, max);
        if (parsed && !/^\d+$/.test(k)) {
          const id = JSON.stringify([scope, ...address]);
          if (seen.has(id) || id.length > 768) continue;
          seen.add(id);
          items.push({ ...parsed, display: String(leaf).trim(), id, path: address, rawKey: attr, scope, source: 'variables',
            sourcePath: scope + ' · ' + address.join(' › '),
            matched: !!scoped,
            direct: !!(prefixed || owns), provider, encoded, options, swipe, original: leaf, writable: !!options && host.canUpdate && provider === 'helper' && !encoded });
        } else if (typeof value === 'object' || (typeof value === 'string' && /^\s*[[{]/.test(value))) {
          const structural = wrappers.test(k) || /^\d+$/.test(k);
          walk(value, next, self || (owns && structural), anonymous && structural, encoded);
        }
      }
      ancestors.delete(node);
    };
    walk(data, [], false, true);
  }
  return items;
}

export function setManualAffect(profile, key, value) {
  const lt = profile.longTermAffect;
  lt[key] = value;
  const meta = lt.syncMeta[key];
  meta.storyDelta = 0;
  meta.storyBase = null;
  meta.policy = 'manual';
  meta.mode = 'manual';
  const mirror = { affection: 'intimacy', dependence: 'dependence' }[key];
  const locks = profile.manualLocks?.lockedPaths || [];
  if (mirror && !locks.includes('rapport') && !locks.includes('rapport.' + mirror)) profile.rapport[mirror] = value;
}
