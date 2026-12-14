document.addEventListener('DOMContentLoaded', () => {
  const api = window.__TAURI__;
  const invoke = api?.core.invoke || (async () => {});
  const main = document.querySelector('main');
  const template = document.querySelector('#tab');
  const step = 58;
  main.style.setProperty('--step', step + 'px');
  let tabs = [], hover, drop, selected, press, leaveTimer, expanded = false;
  let loaded = false, updated = false, lastLayout, side;
  let moveFrame, moveY;

  function layout() {
    const width = expanded ? 340 : 34, height = tabs.length * step + 160;
    const key = [side,width,height].join('/');
    if (key === lastLayout) return;
    lastLayout = key;
    invoke('layout', {width,height}).catch(reason => {
      lastLayout = null;
      tabs[0]?.notify('failed', reason);
    });
  }
  function appearance(settings) {
    const style = document.body.style;
    style.setProperty('--opacity', settings.image_opacity);
    style.setProperty('--motion', settings.rotation_speed ? 'running' : 'paused');
    style.setProperty('--period', 6 / (settings.rotation_speed || 1) + 's');
  }

  function makeTab(target) {
    const node = template.content.firstElementChild.cloneNode(true);
    const tab = {node, target, title:node.querySelector('strong'), output:node.querySelector('output'),
      badge:node.querySelector('.badge'), symbol:node.querySelector('.symbol')};
    tab.notify = (state, text) => {
      if (!tabs.includes(tab)) return;
      clearTimeout(tab.timer);
      tab.notice = {state, text:String(text?.message || text)};
      paint(tab);
      tab.timer = setTimeout(() => {
        tab.notice = null;
        paint(tab);
      }, state === 'success' ? 1200 : 6000);
    };
    tab.outbox = new Outbox(target.id, invoke, () => paint(tab), tab.notify);
    return tab;
  }
  function paint(tab) {
    const {node, target, outbox, notice} = tab;
    const {active, failed} = outbox;
    const over = drop === tab;
    const state = over && target.id ? 'drag' : notice?.state || (active ? 'sending' : 'rest');
    const open = expanded && (hover === tab || state !== 'rest');
    const pending = active?.progress == null;
    const classes = [state, !target.id && 'plus', open && 'open', hover === tab && 'peek',
      failed.length && 'retry', pending && 'pending'].filter(Boolean).join(' ');
    if (node.className !== classes) node.className = classes;
    tab.symbol.textContent = !target.id ? '+' : state === 'success' ? '✓' : '';
    tab.badge.textContent = failed.length ? String(failed.length) : '';
    let text = '';
    if (state === 'drag') text = '놓으면 바로 보냅니다';
    else if (notice) text = notice.text;
    else if (active) {
      const percent = pending ? '전송 중…' : Math.floor(active.progress * 100) + '%';
      node.style.setProperty('--progress', pending ? '25%' : percent);
      text = active.index + '/' + (active.index + outbox.queue.length) + ' · ' + percent;
    } else if (failed.length) text = '배지를 눌러 다시 보내기';
    tab.output.textContent = text;
  }
  function render() {
    layout();
    tabs.forEach(paint);
  }
  function apply(config, configured, initial = false) {
    const old = tabs;
    const targets = configured && config.targets.length ? config.targets :
      [{id:null, name:'대화방 설정', color:'#8b7bff'}];
    tabs = targets.map((target, i) => {
      // Preserve queues across cosmetic edits, never redirect them to a new chat.
      const tab = old.find(t => t.target.id === target.id && t.target.chat_id === target.chat_id)
        || makeTab(target);
      tab.target = target;
      tab.title.textContent = target.name || '대화방 ' + (i+1);
      tab.node.style.setProperty('--color', target.color);
      return tab;
    });
    for (const tab of old) if (!tabs.includes(tab)) {
      tab.outbox.dispose();
      clearTimeout(tab.timer);
    }
    if (!tabs.includes(selected)) selected = null;
    hover = drop = press = null;
    main.replaceChildren(...tabs.map(t => t.node));
    side = config.dock.side;
    document.body.classList.toggle('left', side === 'left');
    appearance(config.settings);
    loaded = !initial;
    if (initial) tabs.forEach(paint);
    else render();
  }
  function command(tab, name, args) {
    invoke(name, args).catch(reason => tab.notify('failed', reason));
  }
  function setup(tab) {
    tab.notify('failed', '먼저 설정을 마쳐 주세요');
    command(tab, 'open_settings');
  }
  function at(y) {
    return tabs[Math.max(0, Math.min(tabs.length-1, Math.floor((y-80) / step)))];
  }
  function enter(tab, dragging = false) {
    clearTimeout(leaveTimer);
    if (expanded && hover === tab && drop === (dragging ? tab : null)) return;
    expanded = true;
    hover = tab;
    drop = dragging ? tab : null;
    render();
  }
  function leave() {
    clearTimeout(leaveTimer);
    hover = drop = null;
    leaveTimer = setTimeout(() => {
      expanded = false;
      render();
    }, 300);
  }
  function receive(tab, data, paste) {
    if (!tab.target.id) return setup(tab);
    clearTimeout(tab.timer);
    tab.notice = null;
    tab.outbox.enqueue(transferItems(data, paste));
  }

  // The initial strip is independent of IPC, fonts, images and network.
  const defaults = {targets:[], dock:{side:'right'},settings:{rotation_speed:2,image_opacity:.95}};
  apply(defaults, false, true);
  requestAnimationFrame(() => invoke('app_ready').catch(reason => tabs[0].notify('failed', reason)));
  if (api) {
    const listen = (name, fn) => api.event.listen(name, e => fn(e.payload))
      .catch(reason => tabs[0].notify('failed', reason));
    listen('settings-changed', config => {
      updated = true;
      apply(config, Boolean(config.bot_token && config.targets.length));
    });
    listen('settings-preview', appearance);
    listen('send-progress', ({id,sent,total}) => {
      const tab = tabs.find(t => t.outbox.active?.id === id);
      if (!tab || total <= 0) return;
      tab.outbox.active.progress = Math.min(1, Math.max(0, sent / total));
      paint(tab);
    });
    listen('summon', () => main.animate([
      {filter:'brightness(1)'}, {filter:'brightness(2.4)'}, {filter:'brightness(1)'}
    ], {duration:520}));
    Promise.all([invoke('get_config'), invoke('is_configured')]).then(([config,ready]) => {
      if (!updated) apply(config,ready);
    }).catch(reason => {
      loaded = true;
      render();
      tabs[0].notify('failed', reason);
    });
  } else apply({...defaults,targets:['내 봇방','디자인','자료실'].map((name,i) =>
    ({id:'t'+i,name,color:['#8b7bff','#5ce1ff','#ffb25c'][i]}))}, true);

  // Only file drops extend the hit bands through the transparent panel margins.
  function pointerTab(e) {
    const panel = tabs.find(t => t.node.contains(e.target));
    if (panel) return panel;
    if (e.clientY < 80 || e.clientY >= 80 + step * tabs.length) return null;
    const edge = side === 'left' ? e.clientX : window.innerWidth - e.clientX;
    return edge > 26 ? null : at(e.clientY);
  }
  document.documentElement.addEventListener('mouseenter', e => enter(pointerTab(e)));
  document.documentElement.addEventListener('mouseleave', leave);
  window.addEventListener('pointermove', e => {
    if (press && (press.moved || Math.abs(e.screenY-press.y) >= 4)) {
      press.moved = true;
      moveY = e.screenY;
      if (moveFrame == null) moveFrame = requestAnimationFrame(() => {
        moveFrame = null;
        command(tabs[0], 'move_dock', {y:moveY});
      });
    } else if (!press) enter(pointerTab(e));
  });
  window.addEventListener('pointerdown', e => {
    if (e.button !== 0 || !loaded) return;
    const tab = tabs.find(t => t.node.contains(e.target));
    if (!tab) return;
    tab.node.setPointerCapture(e.pointerId);
    press = {tab, y:e.screenY, badge:e.target === tab.badge};
  });
  window.addEventListener('pointercancel', () => { press = null; });
  window.addEventListener('blur', () => { press = null; });
  window.addEventListener('pointerup', e => {
    if (e.button !== 0 || !press) return;
    const {tab, moved, badge} = press;
    press = null;
    if (moved) return;
    window.focus();
    selected = tab;
    if (!tab.target.id) return setup(tab);
    if (badge && tab.outbox.failed.length) {
      clearTimeout(tab.timer);
      tab.notice = null;
      tab.outbox.enqueue(tab.outbox.failed.splice(0));
    }
  });
  window.addEventListener('dblclick', e => {
    const tab = tabs.find(t => t.node.contains(e.target));
    if (tab?.target.id && e.target !== tab.badge) command(tab,'open_chat',{target:tab.target.id});
  });
  window.addEventListener('contextmenu', e => {
    e.preventDefault();
    const tab = tabs.find(t => t.node.contains(e.target));
    command(tab || tabs[0], 'show_menu', {target:tab?.target.id ?? null});
  });
  for (const name of ['dragenter','dragover']) window.addEventListener(name, e => {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
    enter(at(e.clientY), true);
  });
  window.addEventListener('dragleave', e => { if (!e.relatedTarget) leave(); });
  window.addEventListener('drop', e => {
    e.preventDefault();
    const tab = at(e.clientY);
    enter(tab);
    if (loaded) receive(tab, e.dataTransfer, false);
  });
  window.addEventListener('paste', e => {
    e.preventDefault();
    if (!loaded) return;
    const tab = hover || selected || (tabs.length === 1 ? tabs[0] : null);
    if (!tab) return;
    receive(tab, e.clipboardData, true);
  });
});
