document.addEventListener('DOMContentLoaded', () => {
  const api = window.__TAURI__;
  const invoke = api?.core.invoke || (async (name,args) => {
    if (name === 'save_target') return {target:args.target};
    if (name === 'set_prefs') return {};
  });
  const el = id => document.getElementById(id);
  const menu = el('menu');
  const lens = createLens();
  const main = document.querySelector('main');
  const template = document.querySelector('#tab');
  const step = 58, drawer = 210, drawerWidth = 230, editorHeight = 258;
  const margin = 20 + (editorHeight - drawer)/2;
  const collapsedTop = margin + (drawer-step)/2;
  main.style.top = collapsedTop + 'px';
  main.style.setProperty('--step', step + 'px');
  main.style.setProperty('--drawer', drawer + 'px');
  main.style.setProperty('--drawer-width', drawerWidth + 'px');
  main.style.setProperty('--editor-height', editorHeight + 'px');
  let config = {targets:[], dock:{side:'right',y:.5}, autostart:false};
  let editing, menuTab, buffered;
  let tabs = [], opened, drop, selected, press, leaveTimer;
  let loaded = false, updated = false, lastLayout, side;
  let moveFrame, moveY;

  function layout() {
    const width = editing || menuTab ? 560 : opened ? 340 : 34;
    const height = (tabs.length-1)*step + editorHeight + 40;
    const key = [side,width,height].join('/');
    if (key === lastLayout) return;
    lastLayout = key;
    invoke('layout', {width,height}).catch(reason => {
      lastLayout = null;
      tabs[0]?.notify('failed', reason);
    });
  }
  function resetOutbox(tab,target) {
    tab.outbox?.dispose();
    clearTimeout(tab.timer);
    tab.notice = null;
    tab.target = target;
    tab.outbox = new Outbox(target.id,invoke,() => paint(tab),tab.notify);
  }
  function makeTab(target) {
    const node = template.content.firstElementChild.cloneNode(true);
    const tab = {node, target, rail:node.querySelector('.rail'), title:node.querySelector('strong'), output:node.querySelector('output'),
      hole:node.querySelector('.hole'), badge:node.querySelector('.badge'), symbol:node.querySelector('.symbol')};
    tab.notify = (state, text) => {
      if (!tabs.includes(tab)) return;
      clearTimeout(tab.timer);
      tab.notice = {state, text:String(text?.message || text)};
      // Blink the handle after a send until the user comes back to it.
      if (state === 'success') tab.done = true;
      paint(tab);
      tab.timer = setTimeout(() => {
        tab.notice = null;
        paint(tab);
      }, state === 'success' ? 1200 : 6000);
    };
    resetOutbox(tab,target);
    return tab;
  }
  function paint(tab) {
    const {node, target, outbox, notice} = tab;
    const {active, failed} = outbox;
    const over = drop === tab;
    const state = editing === tab ? 'rest' : notice?.state || (active ? 'sending' : 'rest');
    const pending = active?.progress == null;
    const classes = [state, !target.id && 'plus', opened === tab && 'open', editing === tab && 'editing', over && 'drag',
      failed.length && 'retry', pending && 'pending', tab.done && 'done'].filter(Boolean).join(' ');
    if (node.className !== classes) node.className = classes;
    tab.symbol.textContent = !target.id ? '+' : state === 'success' ? '✓' : '';
    tab.badge.textContent = failed.length ? String(failed.length) : '';
    let text = target.id ? '놓으면 바로 보냅니다' : '클릭해서 대화방 추가';
    if (editing === tab) text = '미리보기';
    else if (notice) text = notice.text;
    else if (active) {
      const percent = pending ? '전송 중…' : Math.floor(active.progress * 100) + '%';
      node.style.setProperty('--p', pending ? 25 : active.progress * 100);
      node.style.setProperty('--fill', pending ? '0%' : active.progress * 100 + '%');
      text = active.index + '/' + (active.index + outbox.queue.length) + ' · ' + percent;
    } else if (failed.length && !over) text = '배지를 눌러 다시 보내기';
    if (tab.output.textContent !== text) tab.output.textContent = text;
    tab.output.title = notice ? text : '';
    tab.state = state;
    if (tab === opened) lens(tab.hole, tab.color, state);
  }
  function render() {
    layout();
    tabs.forEach(paint);
    lens(opened?.hole, opened?.color, opened?.state);
  }
  function apply(next, initial = false, focusId = null) {
    config = next;
    const old = tabs;
    const targets = config.targets.length ? config.targets :
      [{id:null, name:'대화방 추가', color:palette[0]}];
    tabs = targets.map((target, i) => {
      // Preserve queues across cosmetic edits, never redirect them to a new chat.
      const tab = old.find(t => t.target.id === target.id) || makeTab(target);
      if (tab.target.chat_id !== target.chat_id || tab.target.bot_token !== target.bot_token) {
        resetOutbox(tab,target);
      }
      tab.target = target;
      tab.title.textContent = target.name || '대화방 ' + (i+1);
      tab.color = target.color;
      tab.node.style.setProperty('--color',tab.color);
      return tab;
    });
    for (const tab of old) if (!tabs.includes(tab)) {
      tab.outbox.dispose();
      clearTimeout(tab.timer);
    }
    if (!tabs.includes(selected)) selected = null;
    if (!tabs.includes(opened)) opened = drop = null;
    if (focusId) opened = selected = tabs.find(t => t.target.id === focusId);
    press = null;
    // Preserve the live panel and its width transition on save/cancel.
    if (old.length !== tabs.length || tabs.some((tab,i) => tab !== old[i])) {
      main.replaceChildren(...tabs.map(t => t.node));
    }
    side = config.dock.side;
    document.body.classList.toggle('left', side === 'left');
    loaded = !initial;
    if (initial) tabs.forEach(paint);
    else render();
  }
  function command(tab, name, args) {
    invoke(name, args).catch(reason => tab.notify('failed', reason));
  }
  const editor = createEditor(invoke, (name,color) => {
    editing.title.textContent = name.trim() || '새 대화방';
    editing.node.style.setProperty('--color',color);
    editing.color = color;
    lens(editing.hole,color);
  }, result => {
    const id = editing.target.id;
    editing = null;
    const next = buffered || config;
    buffered = null;
    let targets = next.targets;
    if (result?.deleted) targets = targets.filter(t => t.id !== result.deleted);
    if (result?.target) {
      targets = targets.some(t => t.id === id) ?
        targets.map(t => t.id === id ? result.target : t) : [...targets,result.target];
    }
    const prefs = result?.prefs;
    apply({...next,targets,autostart:prefs?.autostart ?? next.autostart,
      dock:{...next.dock,side:prefs?.side ?? next.dock.side}},false,result?.target?.id);
    if (result?.target) {
      opened.notify(result.warning ? 'warning' : 'success',result.warning || '저장됨');
      if (result.warning) {
        const saved = opened;
        setTimeout(() => {
          if (opened === saved && !main.matches(':hover')) leave();
        },6000);
        return;
      }
    }
    leave();
  });
  function edit(tab) {
    if (editing) return;
    const fresh = !tab?.target.id;
    if (fresh) {
      const count = config.targets.length;
      if (count >= 8) return;
      let stamp = Date.now();
      while (tabs.some(t => t.target.id === 't'+stamp.toString(36))) stamp++;
      const target = {id:'t'+stamp.toString(36),name:'',chat_id:'',bot_token:'',color:palette[count%palette.length]};
      if (!count) {
        // Keep the existing + drawer mounted during the second expansion.
        tab = tabs[0];
        resetOutbox(tab,target);
      } else {
        tab = makeTab(target);
        tabs.push(tab);
        main.append(tab.node);
      }
    }
    clearTimeout(leaveTimer);
    leaveTimer = press = drop = null;
    opened = editing = tab;
    editor.begin(tab.node.querySelector('.panel'),tab.target,config,fresh);
    render();
  }
  function hideMenu() {
    menu.hidden = true;
    menuTab = null;
    layout();
  }
  function showMenu(tab,e) {
    menuTab = tab;
    enter(tab);
    layout();
    menu.style.setProperty('--color',tab.target.color);
    el('openChat').hidden = el('editChat').hidden = !tab.target.id;
    el('addChat').disabled = config.targets.length >= 8;
    menu.hidden = false;
    const x = e.clientX + menu.offsetWidth + 8 > window.innerWidth ?
      e.clientX - menu.offsetWidth - 5 : e.clientX + 5;
    menu.style.left = Math.max(4,x) + 'px';
    menu.style.top = Math.max(4,Math.min(e.clientY,window.innerHeight-menu.offsetHeight-5)) + 'px';
    el(tab.target.id ? 'openChat' : 'addChat').focus({preventScroll:true});
  }
  for (const [id,action] of Object.entries({
    openChat:tab => command(tab,'open_chat',{target:tab.target.id}),
    addChat:() => edit(null), editChat:edit, quit:tab => command(tab,'quit')
  })) {
    el(id).onclick = () => {
      const tab = menuTab;
      if (!tab) return;
      menu.hidden = true;
      menuTab = null;
      action(tab);
      layout();
      leave();
    };
  }
  window.addEventListener('keydown',e => {
    if (e.key !== 'Escape' || e.isComposing) return;
    if (menuTab) { hideMenu(); leave(); }
    else if (editing) editor.escape();
  });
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
    if (tab?.done) {
      tab.done = false;
      paint(tab);
    }
    clearTimeout(leaveTimer);
    leaveTimer = null;
    if (opened === tab && drop === (dragging ? tab : null)) return;
    opened = tab;
    drop = dragging ? tab : null;
    render();
  }
  function leave() {
    if (!opened || drop || editing || menuTab || leaveTimer) return;
    leaveTimer = setTimeout(() => {
      leaveTimer = null;
      if (drop || editing || menuTab) return;
      opened = null;
      render();
    }, 300);
  }
  function receive(tab, data, paste) {
    if (!tab.target.id) return edit(tab);
    clearTimeout(tab.timer);
    tab.notice = null;
    tab.outbox.enqueue(transferItems(data, paste));
  }

  // The initial strip is independent of IPC, fonts, images and network.
  apply(config, true);
  requestAnimationFrame(() => invoke('app_ready').catch(reason => tabs[0].notify('failed', reason)));
  if (api) {
    const listen = (name, fn) => api.event.listen(name, e => fn(e.payload))
      .catch(reason => tabs[0].notify('failed', reason));
    listen('settings-changed', next => {
      updated = true;
      if (editing) buffered = next;
      else {
        if (menuTab) hideMenu();
        apply(next);
      }
    });
    listen('send-progress', ({id,sent,total}) => {
      const tab = tabs.find(t => t.outbox.active?.id === id);
      if (!tab || total <= 0) return;
      tab.outbox.active.progress = Math.min(1, Math.max(0, sent / total));
      paint(tab);
    });
    listen('summon', () => main.animate([
      {filter:'brightness(1)'}, {filter:'brightness(2.4)'}, {filter:'brightness(1)'}
    ], {duration:520}));
    invoke('get_config').then(next => {
      if (!updated) apply(next);
    }).catch(reason => {
      loaded = true;
      render();
      tabs[0].notify('failed', reason);
    });
  } else apply({...config,targets:['내 봇방','디자인','자료실'].map((name,i) =>
    ({id:'t'+i,name,color:palette[i],bot_token:'',chat_id:''}))});

  function point(e) {
    if (press || drop || menuTab || editing) return;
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
    if (menuTab) {
      if (!menu.contains(e.target)) { hideMenu(); leave(); }
      return;
    }
    if (editing) return;
    if (e.button !== 0 || !loaded) return;
    const tab = tabs.find(t => t.node.contains(e.target)) || hit(e);
    if (!tab) return;
    const handle = opened !== tab || tab.rail.contains(e.target);
    enter(tab);
    tab.node.setPointerCapture(e.pointerId);
    press = {tab, y:e.screenY, handle, badge:e.target === tab.badge};
  });
  window.addEventListener('pointercancel', () => { press = null; });
  window.addEventListener('blur', () => {
    press = null;
    if (menuTab) { hideMenu(); leave(); }
    if (editing) editor.conceal();
  });
  window.addEventListener('pointerup', e => {
    if (e.button !== 0 || !press) return;
    const {tab, moved, badge} = press;
    press = null;
    if (moved) return;
    window.focus();
    selected = tab;
    if (!tab.target.id) return edit(tab);
    if (badge && tab.outbox.failed.length) {
      clearTimeout(tab.timer);
      tab.notice = null;
      tab.outbox.enqueue(tab.outbox.failed.splice(0));
    }
  });
  window.addEventListener('dblclick', e => {
    if (editing || menuTab) return;
    const tab = tabs.find(t => t.node.contains(e.target));
    if (tab?.target.id && e.target !== tab.badge) command(tab,'open_chat',{target:tab.target.id});
  });
  window.addEventListener('contextmenu', e => {
    e.preventDefault();
    if (!loaded || editing || menu.contains(e.target)) return;
    const tab = tabs.find(t => t.node.contains(e.target)) || hit(e);
    if (tab) showMenu(tab,e);
    else if (menuTab) { hideMenu(); leave(); }
  });
  for (const name of ['dragenter','dragover']) window.addEventListener(name, e => {
    e.preventDefault();
    if (editing || menuTab) {
      e.dataTransfer.dropEffect = 'none';
      return;
    }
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
    if (editing || menuTab) return;
    const tab = hit(e, true);
    if (!tab) return endDrag();
    enter(tab);
    if (loaded) receive(tab, e.dataTransfer, false);
  });
  window.addEventListener('paste', e => {
    if (editing) return;
    e.preventDefault();
    if (!loaded || menuTab) return;
    const tab = (!leaveTimer && opened) || selected || (tabs.length === 1 ? tabs[0] : null);
    if (!tab) return;
    receive(tab, e.clipboardData, true);
  });
});
