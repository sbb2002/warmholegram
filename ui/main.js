document.addEventListener('DOMContentLoaded', () => {
  const api = window.__TAURI__;
  const invoke = api?.core.invoke || (async () => {});
  const main = document.querySelector('main');
  const template = document.querySelector('#tab');
  const step = 58, drawer = 210, drawerWidth = 230, margin = 20;
  const collapsedTop = margin + (drawer-step)/2;
  main.style.top = collapsedTop + 'px';
  main.style.setProperty('--step', step + 'px');
  main.style.setProperty('--drawer', drawer + 'px');
  main.style.setProperty('--drawer-width', drawerWidth + 'px');
  let tabs = [], opened, drop, selected, press, leaveTimer;
  let loaded = false, updated = false, lastLayout, side;
  let moveFrame, moveY;

  function layout() {
    const width = opened ? 340 : 34, height = (tabs.length-1)*step + drawer + 2*margin;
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
    const tab = {node, target, rail:node.querySelector('.rail'), title:node.querySelector('strong'), output:node.querySelector('output'),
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
    const state = notice?.state || (active ? 'sending' : 'rest');
    const pending = active?.progress == null;
    const classes = [state, !target.id && 'plus', opened === tab && 'open', over && 'drag',
      failed.length && 'retry', pending && 'pending'].filter(Boolean).join(' ');
    if (node.className !== classes) node.className = classes;
    tab.symbol.textContent = !target.id ? '+' : state === 'success' ? '✓' : '';
    tab.badge.textContent = failed.length ? String(failed.length) : '';
    let text = target.id ? '놓으면 바로 보냅니다' : '먼저 설정을 마쳐 주세요';
    if (notice) text = notice.text;
    else if (active) {
      const percent = pending ? '전송 중…' : Math.floor(active.progress * 100) + '%';
      node.style.setProperty('--progress', pending ? '25%' : percent);
      text = active.index + '/' + (active.index + outbox.queue.length) + ' · ' + percent;
    } else if (failed.length && !over) text = '배지를 눌러 다시 보내기';
    if (tab.output.textContent !== text) tab.output.textContent = text;
    tab.output.title = state === 'failed' ? text : '';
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
    if (!tabs.includes(opened)) opened = drop = null;
    press = null;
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
  // Use the destination bands throughout the morph so moving siblings
  // cannot switch the target underneath a stationary cursor.
  function hit(e, dragging = false) {
    const edge = side === 'left' ? e.clientX : window.innerWidth - e.clientX;
    let y = e.clientY - (opened ? margin : collapsedTop);
    if (opened) {
      const start = tabs.indexOf(opened)*step;
      if (y >= start && y < start + drawer) return edge > drawerWidth ? null : opened;
      if (y >= start + drawer) y -= drawer - step;
    }
    if ((opened || !dragging) && (edge > 26 || y < 0 || y >= tabs.length*step)) return null;
    return tabs[Math.max(0, Math.min(tabs.length-1, Math.floor(y/step)))];
  }
  function enter(tab, dragging = false) {
    clearTimeout(leaveTimer);
    leaveTimer = null;
    if (opened === tab && drop === (dragging ? tab : null)) return;
    opened = tab;
    drop = dragging ? tab : null;
    render();
  }
  function leave() {
    if (!opened || drop || leaveTimer) return;
    leaveTimer = setTimeout(() => {
      leaveTimer = null;
      if (drop) return;
      opened = null;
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

  function point(e) {
    if (press || drop) return;
    const tab = hit(e);
    if (tab) enter(tab);
    else leave();
  }
  document.documentElement.addEventListener('mouseenter', point);
  document.documentElement.addEventListener('mouseleave', leave);
  window.addEventListener('pointermove', e => {
    if (press?.handle && (press.moved || Math.abs(e.screenY-press.y) >= 4)) {
      press.moved = true;
      moveY = e.screenY;
      if (moveFrame == null) moveFrame = requestAnimationFrame(() => {
        moveFrame = null;
        command(tabs[0], 'move_dock', {y:moveY});
      });
    } else point(e);
  });
  window.addEventListener('pointerdown', e => {
    if (e.button !== 0 || !loaded) return;
    const tab = tabs.find(t => t.node.contains(e.target)) || hit(e);
    if (!tab) return;
    const handle = opened !== tab || tab.rail.contains(e.target);
    enter(tab);
    tab.node.setPointerCapture(e.pointerId);
    press = {tab, y:e.screenY, handle, badge:e.target === tab.badge};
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
    const tab = hit(e, true);
    enter(tab || opened, true);
    e.dataTransfer.dropEffect = tab ? 'copy' : 'none';
  });
  function endDrag() {
    drop = null;
    if (opened) paint(opened);
    leave();
  }
  window.addEventListener('dragleave', e => { if (!e.relatedTarget) endDrag(); });
  window.addEventListener('dragend', endDrag);
  window.addEventListener('drop', e => {
    e.preventDefault();
    const tab = hit(e, true);
    if (!tab) return endDrag();
    enter(tab);
    if (loaded) receive(tab, e.dataTransfer, false);
  });
  window.addEventListener('paste', e => {
    e.preventDefault();
    if (!loaded) return;
    const tab = (!leaveTimer && opened) || selected || (tabs.length === 1 ? tabs[0] : null);
    if (!tab) return;
    receive(tab, e.clipboardData, true);
  });
});
