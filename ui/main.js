document.addEventListener('DOMContentLoaded', () => {
  const api = window.__TAURI__;
  const portal = createPortal(document.querySelector('canvas'));
  const output = document.querySelector('output');
  let settings = { image_opacity: .95, rotation_speed: 2 };
  let dragging = false, active = null, notice = null;
  let frame, last, state, entered;
  function render(now) {
    if (notice && now >= notice.until) notice = null;
    const next = dragging ? 'drag-over' : notice?.state ?? (active ? 'sending' : 'idle');
    if (state !== next) {
      state = document.body.dataset.state = next;
      entered = now;
    }
    const progress = active?.progress ?? null;
    const label = dragging ? '놓아서 전송' : notice?.text ??
      (active ? (progress === null ? '전송 중…' : Math.floor(progress * 100) + '%') : '');
    if (output.textContent !== label) output.textContent = label;
    portal.draw(Math.min(.08, (now - (last ?? now))/1000), settings, state, (now-entered)/1000, progress);
    last = now;
  }
  function tick(now) {
    if (document.hidden) return;
    if (state !== 'idle' || last == null || now-last >= 32) render(now);
    frame = requestAnimationFrame(tick);
  }
  function notify(state, text) {
    notice = { state, text, until: performance.now() + (state === 'error' ? 5200 : 1400) };
    entered = performance.now();
  }
  function fail(error) {
    notify('error', String(error?.message || error || '오류가 발생했습니다'));
  }

  render(performance.now());
  if (api) api.core.invoke('app_ready').catch(fail);
  portal.load();
  document.addEventListener('visibilitychange', () => {
    cancelAnimationFrame(frame);
    last = null;
    dragging = false;
    if (!document.hidden) frame = requestAnimationFrame(tick);
  });
  if (!document.hidden) frame = requestAnimationFrame(tick);
  if (!api) return;

  const { invoke } = api.core;
  let updated = false;
  for (const name of ['settings-changed', 'settings-preview']) {
    api.event.listen(name, ({payload}) => {
      updated = true;
      settings = payload;
    }).catch(fail);
  }
  api.event.listen('send-progress', ({payload: {id, sent, total}}) => {
    if (active && active.id === id && total > 0) {
      active.progress = Math.max(0, Math.min(1, sent / total));
    }
  }).catch(fail);
  invoke('get_config').then(config => {
    if (!updated) settings = config.settings;
  }).catch(fail);

  // Native dragging can consume mouseup on Windows. Recognize the second press.
  let press;
  window.addEventListener('mousedown', e => {
    if (e.button !== 0) return;
    if (e.detail === 2 || (press && e.timeStamp-press.timeStamp < 450 &&
        Math.hypot(e.screenX-press.screenX, e.screenY-press.screenY) < 5)) {
      press = null;
      invoke('open_chat').catch(fail);
    } else {
      press = e;
      api.window.getCurrentWindow().startDragging().catch(fail);
    }
  });
  window.addEventListener('contextmenu', e => {
    e.preventDefault();
    invoke('open_settings').catch(fail);
  });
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

  const queue = [];
  let sequence = 0;
  async function sendQueue() {
    notice = null;
    let failures = 0, message;
    while (queue.length) {
      const {file, text} = queue.shift();
      const id = String(++sequence);
      active = {id, progress: null};
      try {
        if (file) {
          if (file.size > 50 * 1024 * 1024) throw new Error('50MB 이하의 파일만 전송할 수 있습니다');
          const bytes = new Uint8Array(await file.arrayBuffer());
          await invoke('send_file', bytes, {headers: {
            'x-name': encodeURIComponent(file.name), 'x-id': id
          }});
        } else {
          await invoke('send_text', {text});
        }
      } catch (error) {
        failures++;
        message ??= String(error?.message || error);
        fail(message);
      }
    }
    active = null;
    if (failures) fail(failures > 1 ? failures + '건 실패 · ' + message : message);
    else if (notice?.state !== 'error') notify('success', '✓ 전송 완료');
  }
  window.addEventListener('drop', e => {
    e.preventDefault();
    dragging = false;
    const data = e.dataTransfer;
    if (data.files.length) {
      for (const file of data.files) queue.push({file});
    } else {
      const text = data.getData('text/plain');
      if (!text) return fail('파일 또는 텍스트를 놓아 주세요');
      queue.push({text});
    }
    if (!active) sendQueue();
  });
});
