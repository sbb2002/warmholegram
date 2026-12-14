document.addEventListener('DOMContentLoaded', () => {
  const api = window.__TAURI__;
  const portal = createPortal(document.querySelector('canvas'));
  const output = document.querySelector('output');
  const badge = document.querySelector('#badge');
  let settings = { image_opacity: .95, rotation_speed: 2 };
  let dragging = false, active = null, notice = null, configured = true;
  let frame, last, state, entered, hintAt = Infinity;
  let sequence = 0, completed = 0;
  const queue = [], failed = [];

  function render(now) {
    if (notice && now >= notice.until) notice = null;
    const next = dragging ? 'drag-over' : notice?.state ??
      (active ? 'sending' : configured ? 'idle' : 'unconfigured');
    if (state !== next) {
      state = document.body.dataset.state = next;
      entered = now;
    }
    const progress = active?.progress ?? null;
    let label = '';
    if (dragging) label = configured ? '놓아서 전송' : '설정 필요';
    else if (notice) label = notice.text;
    else if (active) {
      const amount = progress === null ? '전송 중…' : Math.floor(progress * 100) + '%';
      label = (completed + 1) + '/' + (completed + 1 + queue.length) + ' · ' + amount;
    } else if (!configured) label = '설정 필요';
    else if (now >= hintAt) label = failed.length ? '클릭해서 다시 전송' : '놓아서 전송 · 더블클릭 대화방';
    if (output.textContent !== label) output.textContent = label;
    const count = failed.length ? String(failed.length) : '';
    if (badge.textContent !== count) badge.textContent = count;
    portal.draw(Math.min(.08, (now - (last ?? now))/1000), settings, state, (now-entered)/1000, progress);
    last = now;
  }
  function tick(now) {
    if (document.hidden) return;
    if (last == null || now-last >= 32 || (state !== 'idle' && state !== 'unconfigured')) render(now);
    frame = requestAnimationFrame(tick);
  }
  function notify(state, text) {
    entered = performance.now();
    notice = {state, text, until: entered + (state === 'success' ? 1400 : 6000)};
  }
  function fail(error) {
    notify('failed', String(error?.message || error || '오류가 발생했습니다'));
  }
  render(performance.now());
  if (api) api.core.invoke('app_ready').catch(fail);
  portal.load();
  document.addEventListener('visibilitychange', () => {
    cancelAnimationFrame(frame);
    last = null;
    dragging = false;
    hintAt = Infinity;
    if (!document.hidden) frame = requestAnimationFrame(tick);
  });
  if (!document.hidden) frame = requestAnimationFrame(tick);
  if (!api) return;

  const { invoke } = api.core;
  let updated = false, checking;
  function checkConfiguration() {
    const request = checking = invoke('is_configured');
    request.then(value => {
      if (checking !== request) return;
      configured = value;
      if (configured && notice?.state === 'unconfigured') notice = null;
    }).catch(fail);
  }
  checkConfiguration();
  for (const name of ['settings-changed', 'settings-preview']) {
    api.event.listen(name, ({payload}) => {
      updated = true;
      settings = payload;
      if (name === 'settings-changed') checkConfiguration();
    }).catch(fail);
  }
  api.event.listen('send-progress', ({payload: {id, sent, total}}) => {
    if (active && active.id === id && total > 0) {
      active.progress = Math.max(0, Math.min(1, sent / total));
    }
  }).catch(fail);
  api.event.listen('summon', () => {
    document.body.animate([{transform:'scale(.91)'}, {transform:'scale(1.07)'}, {transform:'scale(1)'}],
      {duration:520, easing:'ease-out'});
  }).catch(fail);
  invoke('get_config').then(config => {
    if (!updated) settings = config.settings;
  }).catch(fail);

  let press, clickTimer, lastClick;
  const distance = e => Math.hypot(e.screenX - press.x, e.screenY - press.y);
  window.addEventListener('mousedown', e => {
    if (e.button !== 0) return;
    const second = clickTimer != null && e.timeStamp - lastClick.timeStamp <= 300 &&
      Math.hypot(e.screenX - lastClick.x, e.screenY - lastClick.y) < 4;
    press = {x:e.screenX, y:e.screenY, second};
    clearTimeout(clickTimer);
    clickTimer = null;
    hintAt = Infinity;
  });
  window.addEventListener('mousemove', e => {
    if (!press || distance(e) < 4) return;
    press = null;
    if (e.buttons & 1) api.window.getCurrentWindow().startDragging().catch(fail);
  });
  window.addEventListener('blur', () => { press = null; });
  window.addEventListener('mouseup', e => {
    if (!press || e.button !== 0) return;
    const click = distance(e) < 4, second = press.second;
    press = null;
    if (!click) return;
    if (second) {
      invoke('open_chat').catch(fail);
      return;
    }
    const retry = failed.slice();
    lastClick = {timeStamp:e.timeStamp, x:e.screenX, y:e.screenY};
    clickTimer = setTimeout(() => {
      clickTimer = null;
      if (retry.length) enqueue(retry, true);
    }, 300);
  });
  window.addEventListener('contextmenu', e => {
    e.preventDefault();
    invoke('show_menu').catch(fail);
  });
  document.body.addEventListener('mouseenter', () => { hintAt = performance.now() + 600; });
  document.body.addEventListener('mouseleave', () => { hintAt = Infinity; });
  for (const name of ['dragenter','dragover']) {
    window.addEventListener(name, e => {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
      dragging = true;
    });
  }
  window.addEventListener('dragleave', e => {
    if (!e.relatedTarget) dragging = false;
  });

  // 다시 보내도 실패할 오류: 재시도 배지에 넣지 않는다
  const permanent = message => Object.assign(new Error(message), {permanent: true});
  async function send({file, text, name, folder}, id) {
    if (folder) throw permanent('폴더는 보낼 수 없어요');
    if (!file) return invoke('send_text', {text});
    if (file.size > 50 * 1024 * 1024) throw permanent('50MB 이하의 파일만 전송할 수 있습니다');
    let bytes;
    try {
      bytes = new Uint8Array(await file.arrayBuffer());
    } catch (error) {
      if (!file.size && !file.type) throw permanent('폴더는 보낼 수 없어요');
      throw error;
    }
    await invoke('send_file', bytes, {headers: {
      'x-name': encodeURIComponent(name), 'x-id': id
    }});
  }
  async function sendQueue() {
    notice = null;
    completed = 0;
    let firstError;
    while (queue.length) {
      const item = queue.shift();
      active = {id:String(++sequence), progress:null};
      try {
        await send(item, active.id);
      } catch (error) {
        firstError ??= error?.message || String(error);
        if (!error?.permanent) failed.push(item);
      }
      completed++;
    }
    active = null;
    if (firstError) fail(firstError);
    else notify('success', '✓ ' + completed + '개 전송');
  }
  async function enqueue(items, retry = false) {
    // Snapshot the transfer synchronously, then wait for the latest configuration.
    try {
      let request, ready;
      do {
        request = checking;
        ready = await request;
      } while (request !== checking);
      if (!ready) {
        notify('unconfigured', '먼저 설정을 마쳐 주세요');
        await invoke('open_settings');
        return;
      }
      if (!items.length) return fail('파일 또는 텍스트를 놓아 주세요');
      for (const item of items) {
        if (retry) {
          const index = failed.indexOf(item);
          if (index < 0) continue;
          failed.splice(index, 1);
        }
        queue.push(item);
      }
      if (!active && queue.length) sendQueue();
    } catch (error) {
      fail(error);
    }
  }
  function screenshotName() {
    const d = new Date();
    const two = n => String(n).padStart(2, '0');
    return 'screenshot-' + d.getFullYear() + two(d.getMonth()+1) + two(d.getDate()) +
      '-' + two(d.getHours()) + two(d.getMinutes()) + two(d.getSeconds()) + '.png';
  }
  function receive(e) {
    e.preventDefault();
    dragging = false;
    const data = e.clipboardData || e.dataTransfer;
    const fileItems = Array.from(data.items || []).filter(i => i.kind === 'file');
    const files = Array.from(data.files || []);
    const items = [];
    for (let i = 0; i < Math.max(files.length, fileItems.length); i++) {
      const entry = fileItems[i];
      const folder = entry?.webkitGetAsEntry?.()?.isDirectory;
      const file = files[i] || entry?.getAsFile?.();
      if (folder) {
        items.push({folder:true});
        continue;
      }
      if (!file) continue;
      const screenshot = e.clipboardData && file.type === 'image/png' && /^(image\.png)?$/i.test(file.name);
      items.push({file, name:screenshot ? screenshotName() : file.name});
    }
    if (!items.length) {
      const text = data.getData('text/plain');
      if (text) items.push({text});
    }
    enqueue(items);
  }
  window.addEventListener('drop', receive);
  window.addEventListener('paste', receive);
});
