import { getSTContext, getCurrentChatKey, getRecentMessages, writeHostNumber } from './stBridge.js';
import { extractAttributesFromStatusBar } from '../core/affectSyncEngine.js';

// Editor tickets live only in the panel, never in persisted profiles or prompts.
function snapshot(ctx) {
  const index = getRecentMessages(8).filter(m => m.role === 'assistant').at(-1)?.messageIndex;
  const msg = ctx.chat?.[index];
  return {index, msg, swipe:msg?.swipe_id ?? 0, text:msg?.mes, length:ctx.chat?.length};
}

function current(s, ctx) {
  const now = snapshot(ctx);
  return Object.keys(now).every(k=>now[k] === s[k]);
}

export function templateTickets(profile, candidates, singleName) {
  const ctx = getSTContext();
  if (!ctx || !profile.longTermAffect.templateFresh || profile.manualLocks.characterLocked) return [];
  const snap = snapshot(ctx);
  const locks = profile.manualLocks.lockedPaths;
  return profile.longTermAffect.cardTemplate.map(field => {
    const found = candidates.filter(c=>c.matched && c.rawKey===field.label && c.sourcePath===field.source);
    const source = found[0];
    if (found.length!==1 || field.raw!==source.raw || locks.includes('longTermAffect') ||
        (field.axis && (locks.includes(field.axis) || locks.includes('longTermAffect.'+field.axis)))) return null;
    const bar = source.source==='status_bar';
    if (bar && (typeof snap.text!=='string' || (!(ctx.saveChat && ctx.updateMessageBlock) && !globalThis.TavernHelper?.setChatMessages) ||
        (snap.msg.swipes && snap.msg.swipes[snap.swipe]!==snap.text))) return null;
    const links = candidates.filter(c=>c.source==='variables' && c.matched && c.rawKey===field.label);
    if (bar && links.length>1) return null;
    const variable = bar ? links[0] : source;
    if (variable && (variable.encoded || !(variable.writable ||
        (variable.provider==='metadata' && ctx.saveMetadata) ||
        (variable.provider==='floor' && ctx.saveChat)))) return null;
    const min = Math.max(source.min,variable?.min ?? source.min);
    const max = Math.min(source.max,variable?.max ?? source.max);
    if (max<=min) return null;
    const signature = JSON.stringify([profile.chatKey,profile.characterKey,profile.meta.createdAt,field,
      variable?.id,variable?.provider,variable?.original,variable?.options,variable?.swipe,min,max,singleName]);
    return {field,bar,variable,snap,signature,min,max,singleName};
  });
}

// Locate the exact numerator by replaying the same parser on a temporary copy.
// Never serialize rendered HTML, replace all matching labels or run card scripts.
function replaceNumber(ticket, name, value) {
  const {snap,field,singleName} = ticket;
  const parse = content => extractAttributesFromStatusBar(name,[{role:'assistant',name:snap.msg.name,content:content.trim()}],singleName)
    .filter(f=>f.rawKey===field.label);
  const tail = snap.text.slice(-40000);
  let tries = 0;
  for (const match of tail.matchAll(/[+-]?\d+(?:\.\d+)?/g)) {
    if (Number(match[0])!==field.raw) continue;
    if (++tries>100) break;
    const pos = snap.text.length-tail.length+match.index;
    const splice = n => snap.text.slice(0,pos)+n+snap.text.slice(pos+match[0].length);
    const probe = parse(splice(918273645));
    if (probe.length!==1 || probe[0].raw!==918273645) continue;
    const result = splice(value);
    if (parse(result)[0]?.raw===value) return result;
  }
  throw Error('无法定位原文中的数字，未写入');
}

async function saveVariable(ctx, key, v, value, guard) {
  if (v.writable) return writeHostNumber(key,v,value);
  const vars = ctx.chat?.[v.options?.message_id]?.variables;
  const floor = Array.isArray(vars) || typeof vars?.[v.swipe]==='object' ? vars?.[v.swipe] : vars;
  const root = v.provider==='metadata' ? (ctx.chatMetadata ?? ctx.chat_metadata)?.variables : floor;
  const parent = v.path.slice(0,-1).reduce((node,k)=>node && Object.hasOwn(node,k) ? node[k] : undefined,root);
  const leaf = v.path.at(-1);
  const before = parent?.[leaf];
  if (!parent || !Object.hasOwn(parent,leaf) || String(before).trim()!==v.display) throw Error('变量已变化，请重新读取');
  const after = typeof before==='number' ? value : before.replace(/[+-]?\d+(?:\.\d+)?/,String(value));
  parent[leaf]=after;
  try {
    if (v.provider==='metadata') await ctx.saveMetadata();
    else await ctx.saveChat();
  } catch (err) {
    if (parent[leaf]===after) parent[leaf]=before;
    throw err;
  }
  guard();
  if (parent[leaf]!==after) throw Error('变量未能核对，请重新读取');
}

export async function commitTemplate(profile, tickets, expected, value, confirmChange) {
  const ctx = getSTContext();
  const t = tickets.find(x=>x && x.signature===expected?.signature);
  if (!t || !current(expected.snap,ctx)) throw Error('来源、分支或数值已变化，请重新读取');
  const {snap,field,variable,bar} = t;
  if (!Number.isFinite(value) || value<t.min || value>t.max || /e/i.test(String(value)))
    throw Error('请输入 '+t.min+' 到 '+t.max+' 之间的普通数字');
  const guard = () => {
    if (profile.chatKey!==getCurrentChatKey() || !current(snap,getSTContext())) throw Error('会话或消息已变化，请重新读取');
  };
  const next = bar ? replaceNumber(t,profile.characterName,value) : null;
  const changes = [profile.characterName+' · '+field.label];
  if (variable) changes.push(variable.sourcePath+'  '+variable.raw+' → '+value);
  if (bar) changes.push('修改第 '+(snap.index+1)+' 条消息的状态栏原文  '+field.raw+' → '+value);
  if (confirmChange?.(changes.join('\n'))!==true) return {ok:false,message:'已取消'};
  guard();
  if (variable) await saveVariable(ctx,profile.chatKey,variable,value,guard);
  try {
    guard();
    if (bar && !(ctx.saveChat && ctx.updateMessageBlock)) {
      await globalThis.TavernHelper.setChatMessages([{message_id:snap.index,message:next}],{refresh:'affected'});
      if (getSTContext()?.chat?.[snap.index]?.mes!==next) throw Error('未能核对修改后的消息');
    } else if (bar) {
      const msg = snap.msg;
      msg.mes = next;
      if (msg.swipes) msg.swipes[snap.swipe]=next;
      try {
        await ctx.saveChat();
        if (msg.mes!==next || (msg.swipe_id ?? 0)!==snap.swipe) throw Error('消息或分支已变化');
      }
      catch (err) {
        if ((msg.swipe_id ?? 0)===snap.swipe && msg.mes===next) msg.mes=snap.text;
        if (msg.swipes?.[snap.swipe]===next) msg.swipes[snap.swipe]=snap.text;
        throw err;
      }
    }
    if (profile.chatKey!==getCurrentChatKey()) throw Error('会话已切换');
    if ((!bar || ctx.saveChat) && snap.msg && ctx.updateMessageBlock && ctx.chat[snap.index]===snap.msg &&
        (snap.msg.swipe_id ?? 0)===snap.swipe) await ctx.updateMessageBlock(snap.index,snap.msg);
  } catch (e) {
    throw Error((variable?'变量已写入，':'')+'状态栏保存或刷新未完成，请重新读取。'+e.message);
  }
  return {ok:true,message:bar?'已保存局内状态栏':'变量已保存，动态状态栏按原卡刷新规则显示'};
}
