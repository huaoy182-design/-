import { LONG_TERM_AFFECT_KEYS, LONG_TERM_AFFECT_SPECS } from '../core/schema.js';
import { setManualAffect } from '../core/cardFields.js';
import { relationshipRule } from '../core/relationshipRules.js';

export function createAffectPanel({ controller, el, createPrecisionSlider, mutateSelected, handleToggleLock,
  getProfile, flush, refresh, showToast }) {
  const card = el('div', 'pa-card pa-affect');
  const heading = el('div','pa-row-between');
  function button(label, action) {
    const btn = el('button', 'pa-btn', label);
    btn.type = 'button';
    btn.addEventListener('click', action);
    return btn;
  }
  const read = button('读取卡值', () => load());
  heading.append(el('div','pa-section-title','长期情感'), read);
  const rule = el('div','pa-affect-rule');
  const stage = el('strong');
  const behavior = el('span');
  rule.append(stage,behavior);
  const status = el('div','pa-muted');
  status.setAttribute('role','status');
  card.append(heading, rule, status);
  const templateMode = el('select','pa-select');
  templateMode.setAttribute('aria-label','长期情感模板');
  for (const [value,label] of [['auto','自动 · 优先使用卡片模板'],['card','卡片模板'],['default','默认五项']]) {
    const opt = el('option','',label);
    opt.value = value;
    templateMode.append(opt);
  }
  const sourceHint = el('div','pa-muted');
  const sheet = el('div','pa-template');
  const estimate = el('div','pa-derived');
  const expand = button('调整五项与来源', () => {
    expanded = !expanded;
    render(getProfile());
  });
  let expanded = false;
  templateMode.addEventListener('change', () => {
    const mode = templateMode.value;
    expanded = false;
    mutateSelected(p => { p.longTermAffect.templateMode = mode; }, false, {refreshProjection:false});
  });
  card.append(templateMode,sourceHint,sheet,estimate,expand);
  const controls = {};
  const extras = el('div', 'pa-affect-extras');
  let generation = 0;
  let candidates = [];
  let tickets = [];
  let identity = '';
  const identify = p => p ? JSON.stringify([p.chatKey, p.characterKey]) : '';
  const isCurrent = p => p && identify(getProfile()) === identify(p) &&
    controller.getRuntimeSnapshot().chatKey === p.chatKey;

  async function load(change) {
    const p = getProfile();
    if (!isCurrent(p)) return;
    const request = ++generation;
    status.textContent = '正在读取当前聊天…';
    try {
      await flush();
      if (!isCurrent(p) || request !== generation) return;
      const result = await controller.syncCardAffect(p.characterKey, change);
      if (!isCurrent(p) || request !== generation) return;
      if (!result.ok) throw Error(result.message);
      candidates = result.candidates;
      tickets = result.tickets || [];
      for (const ctrl of Object.values(controls)) if (ctrl.details.open) ctrl.populate(result.profile);
      status.textContent = result.locked ? '整人锁已开启，卡值不会覆盖当前人物。'
        : result.count ? '已读取卡值。拖动后该项改为手动优先，点击下方来源可切换。'
        : candidates.length ? '已找到数值。可在各项下方指定字段，手动值不会被覆盖。'
        : '未读到数值。请确认变量已初始化，或检查回复中是否有具名状态栏。';
      await refresh();
    } catch (error) {
      if (isCurrent(p) && request === generation) status.textContent = error.message;
    }
  }

  for (const axis of LONG_TERM_AFFECT_KEYS) {
    const spec = LONG_TERM_AFFECT_SPECS[axis];
    const row = el('div','pa-affect-axis');
    row.dataset.axis = axis;
    const slider = createPrecisionSlider({
      label: spec.label, min: 0, max: 100, color: spec.color, lockPath: 'longTermAffect.' + axis,
      onValue: (v, deb) => mutateSelected(d => setManualAffect(d, axis, v), deb),
      onToggleLock: handleToggleLock,
    });
    const details = el('details', 'pa-affect-source');
    const summary = el('summary');
    const badge = el('span','pa-badge');
    const path = el('span','pa-muted');
    summary.append(badge,path);
    const panel = el('div','pa-affect-options');
    const select = el('select','pa-select');
    select.setAttribute('aria-label', spec.label + '来源');
    const range = el('div', 'pa-btn-grid');
    const bounds = ['最小值','最大值'].map(label => {
      const field = el('label','pa-field');
      const input = el('input','pa-input');
      input.type = 'number';
      input.step = 'any';
      input.setAttribute('aria-label', spec.label + label);
      field.append(el('span','pa-muted','卡片' + label), input);
      range.append(field);
      return input;
    });
    const [low, high] = bounds;
    function displayScale(meta) {
      const current = candidates.find(c => c.id === select.value);
      range.classList.toggle('pa-hidden', !current);
      low.value = meta?.scaleMin ?? current?.min ?? 0;
      high.value = meta?.scaleMax ?? current?.max ?? 100;
    }
    select.addEventListener('change', () => displayScale());
    function populate(p) {
      const meta = p.longTermAffect.syncMeta[axis];
      const option = (value, text) => {
        const o = el('option','',text);
        o.value = value;
        return o;
      };
      select.replaceChildren(option('auto','自动匹配卡值'), option('manual','手动优先'), option('local','仅自主演化'));
      const fields = [...candidates].sort((a,b) => Number(b.matched) - Number(a.matched));
      for (const item of fields) select.append(option(item.id, item.sourcePath + '  ·  ' + item.raw));
      if (meta.binding && !fields.some(c => c.id === meta.binding))
        select.append(option(meta.binding, '等待原字段 · ' + meta.sourcePath));
      select.value = meta.policy === 'bound' ? meta.binding : meta.policy;
      displayScale(meta.policy === 'bound' ? meta : null);
    }
    const apply = button('应用来源', () => {
      const policy = select.value.startsWith('[') ? 'bound' : select.value;
      load({ axis, policy, binding: select.value, scaleMin: low.valueAsNumber, scaleMax: high.valueAsNumber });
    });
    const write = button('写回卡值', async () => {
      const p = getProfile();
      if (!isCurrent(p)) return;
      const field = candidates.find(f => f.sourcePath === p.longTermAffect.syncMeta[axis].sourcePath && f.writable);
      if (!field) return;
      write.disabled = true;
      try {
        await flush();
        if (!isCurrent(p)) return;
        const r = await controller.writeCardAffect(p.characterKey, axis, field,
          text => isCurrent(p) && confirm(p.characterName + ' · ' + spec.label + '\n' + text));
        if (isCurrent(p)) {
          showToast(r.message, r.ok ? 'ok' : 'err');
          if (r.ok) await load();
        }
      } catch (e) { showToast(e.message, 'err'); }
      finally { write.disabled = false; }
    });
    const resume = button('跟随卡值', () => {
      const m = getProfile().longTermAffect.syncMeta[axis];
      load({ axis, policy: m.binding ? 'bound' : 'auto', binding: m.binding, scaleMin: m.scaleMin, scaleMax: m.scaleMax });
    });
    const actions = el('div', 'pa-affect-actions');
    actions.append(apply,resume,write);
    const info = el('div','pa-muted');
    panel.append(select, range, actions, info);
    details.append(summary, panel);
    details.addEventListener('toggle', () => {
      if (details.open && getProfile()) populate(getProfile());
    });
    row.append(slider.el, details);
    card.append(row);
    controls[axis] = { row, details, populate, render(p) {
      const lt = p.longTermAffect;
      const m = lt.syncMeta[axis];
      const locks = p.manualLocks.lockedPaths;
      const locked = p.manualLocks.characterLocked || locks.includes('longTermAffect') || locks.includes('longTermAffect.' + axis);
      slider.sync(lt[axis], locked);
      const manual = m.policy === 'manual';
      badge.textContent = locked ? '已锁定' : manual ? '手动优先' : m.mode === 'waiting' ? '等待卡值'
        : m.mode === 'synced' ? '卡同步' : '自主演化';
      badge.className = 'pa-badge' + (manual || locked ? ' pa-badge-warn' : m.mode === 'synced' ? ' pa-badge-ok' : '');
      path.textContent = m.cardValue != null ? '卡值 ' + m.cardValue + ' · ' + m.sourcePath
        : m.mode === 'waiting' ? '暂缺来源，保留原值' : '选择来源';
      const canWrite = manual && m.cardValue != null && candidates.some(c => c.writable && c.sourcePath === m.sourcePath);
      write.classList.toggle('pa-hidden', !canWrite);
      resume.classList.toggle('pa-hidden', !manual || m.cardValue == null);
      info.textContent = locked ? '请先解除锁定再跟随卡值。' : m.mode === 'waiting' ? '上次来源 · ' + (m.sourcePath || m.sourceKey)
        : manual ? '当前值固定。' + (canWrite ? '确认后可单次写回。' : '未检测到可写的数字字段。')
        : '自动匹配优先读取楼层。自定义字段请核对人物和量程。';
    }};
  }
  card.append(extras, el('div', 'pa-muted', '仅影响当前聊天。自动匹配找不到卡值时，新字段按剧情演化，曾同步过的字段保留上次值。'));
  function editor(p, item, field, ticket) {
    if (!ticket || ticket.field.source!==field.source || ticket.field.raw!==field.raw ||
        ticket.field.label!==field.label || !p.longTermAffect.templateFresh) {
      item.append(el('div','pa-muted','只读 · 请检查锁定、来源和宿主写入权限'));
      return;
    }
    const edit = button('修改', () => {
      edit.hidden = true;
      form.hidden = false;
      input.focus();
      input.select();
    });
    const form = el('div','pa-template-edit');
    form.hidden = true;
    const input = el('input','pa-input');
    Object.assign(input,{type:'number',step:'any',min:ticket.min,max:ticket.max,value:field.raw});
    input.setAttribute('aria-label','原卡数值 · '+field.label);
    const cancel = button('取消',()=>{
      input.value = String(field.raw);
      form.hidden = true;
      edit.hidden = false;
    });
    const save = button('保存到局内',async()=>{
      if (!isCurrent(p) || save.disabled) return;
      if (!input.value || !input.checkValidity()) return showToast('请输入 '+ticket.min+' 到 '+ticket.max+' 的数值','err');
      const value = input.valueAsNumber;
      save.disabled = true;
      try {
        await flush();
        if (!isCurrent(p)) return;
        const result = await controller.writeTemplateField(p.characterKey,ticket,value,
          message=>isCurrent(p) && confirm(message));
        if (isCurrent(p) && result.ok) {
          await load();
          if (isCurrent(p)) showToast(result.message,'ok');
        }
      } catch (err) {
        if (isCurrent(p)) { showToast(err.message,'err'); await load(); }
      } finally { save.disabled = false; }
    });
    input.addEventListener('keydown',e=>{
      if (e.key==='Enter') { e.preventDefault(); save.click(); }
      if (e.key==='Escape') { e.preventDefault(); e.stopPropagation(); cancel.click(); }
    });
    form.append(input,save,cancel);
    item.firstChild.append(edit);
    item.append(form);
  }
  function render(p) {
    if (identify(p) !== identity) {
      identity = identify(p);
      expanded = false;
      candidates = [];
      tickets = [];
      for (const ctrl of Object.values(controls)) { ctrl.details.open = false; ctrl.populate(p); }
    }
    const lt = p.longTermAffect;
    const useCard = lt.templateMode !== 'default' && lt.cardTemplate.length > 0;
    templateMode.value = lt.templateMode;
    sheet.replaceChildren();
    if (useCard) {
      for (const [i,field] of lt.cardTemplate.entries()) {
        const item = el('div','pa-template-entry');
        const heading = el('div','pa-row-between');
        heading.append(el('span','',field.label),el('strong','',field.display));
        const fill = el('span');
        fill.style.width = Math.max(0,Math.min(100,100*(field.raw-field.min)/(field.max-field.min || 1)))+'%';
        const bar = el('div','pa-meter');
        bar.append(fill);
        item.append(heading,bar);
        item.title = field.source;
        if (field.axis) {
          const label = LONG_TERM_AFFECT_SPECS[field.axis].label;
          item.append(el('div','pa-muted',label + ' · 剧情生效值 ' + lt[field.axis] + ' / 100'));
        }
        editor(p,item,field,tickets[i]);
        sheet.append(item);
      }
    }
    sourceHint.textContent = useCard ? (lt.templateFresh ? '按原卡量程修改，确认后写入局内。手动优先的生效值保持不变。' : '本轮缺少数值，显示上次读取的卡片模板') :
      lt.templateMode === 'card' ? '未发现卡片模板，暂用默认五项' : '';
    const m = lt.syncMeta.affection;
    estimate.textContent = m.storyDelta ? '剧情估算 · 好感度 ' + (m.storyDelta>0 ? '+' : '') + m.storyDelta +
      '，当前生效 ' + lt.affection + '。未修改原卡。' : '';
    for (const node of [sheet,sourceHint,estimate]) node.classList.toggle('pa-hidden',!node.childNodes.length || !node.textContent);
    expand.classList.toggle('pa-hidden',!useCard);
    expand.textContent = expanded ? '收起五项与来源' : '调整五项与来源';
    for (const ctrl of Object.values(controls)) ctrl.row.classList.toggle('pa-hidden',useCard && !expanded);
    extras.classList.toggle('pa-hidden',useCard);
    const plan = relationshipRule(p);
    stage.textContent = plan.stage + '  ·  好感 ' + p.longTermAffect.affection;
    behavior.textContent = plan.behavior + '。';
    Object.values(controls).forEach(ctrl => ctrl.render(p));
    extras.replaceChildren(...p.longTermAffect.syncedExtras.map(ex => el('span','pa-badge',ex.key + ' ' + ex.value)));
  }
  return { card, render, load };
}
