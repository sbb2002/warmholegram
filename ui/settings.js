const api = window.__TAURI__;
const win = api?.window.getCurrentWindow();
const el = id => document.getElementById(id);
const fields = document.querySelector('fieldset');
const opacity = el('opacity'), speed = el('speed');
let original, unlisten, busy = false;
let pending = Promise.resolve();
let connectionVersion = 0;

function card(status, title, detail = '') {
  el('connection').dataset.status = status;
  el('status').textContent = title;
  el('detail').textContent = el('detail').title = String(detail);
}
function connected(connection) {
  if (!connection) return card('error', '텔레그램 미연결', '봇 토큰과 채팅 ID를 입력해 주세요');
  card('connected', '텔레그램 연결됨', '@' + connection.bot_username + ' ↔ ' + connection.chat_title);
}
async function lookup() {
  const version = ++connectionVersion;
  try {
    const result = await api.core.invoke('get_connection');
    if (version === connectionVersion) connected(result);
  } catch (reason) {
    if (version === connectionVersion) card('error', '텔레그램 미연결', reason);
  }
}

function error(reason) {
  el('message').textContent = String(reason?.message || reason);
}
function values() {
  return {image_opacity: opacity.valueAsNumber, rotation_speed: speed.valueAsNumber};
}
function refresh() {
  for (const slider of [opacity, speed]) {
    const fraction = (slider.valueAsNumber - slider.min) / (slider.max - slider.min);
    slider.style.setProperty('--fill', (fraction * 100) + '%');
  }
  el('percent').textContent = Math.round(opacity.valueAsNumber * 100) + '%';
  el('rate').textContent = speed.valueAsNumber.toFixed(1);
}
function preview(settings) {
  return api?.event.emitTo('main', 'settings-preview', settings);
}
for (const slider of [opacity, speed]) {
  slider.oninput = () => {
    refresh();
    const settings = values();
    // Keep previews ordered, including the final rollback.
    pending = pending.then(() => preview(settings)).catch(error);
  };
}
el('reveal').onclick = () => {
  const show = el('token').type === 'password';
  el('token').type = show ? 'text' : 'password';
  el('reveal').setAttribute('aria-pressed', String(show));
};
document.querySelector('header').onmousedown = e => {
  if (e.button === 0 && !e.target.closest('button')) win?.startDragging().catch(error);
};

function unlock() {
  fields.disabled = !original;
  busy = el('close').disabled = false;
  el('save').textContent = '저장';
}
async function finish(save) {
  if (busy) return;
  busy = true;
  fields.disabled = el('close').disabled = true;
  el('message').textContent = '';
  if (save) {
    ++connectionVersion;
    card('loading', '텔레그램 연결 확인 중…');
    el('save').textContent = '확인 중…';
  }
  try {
    await pending;
    if (save) {
      const config = {
        bot_token: el('token').value.trim(),
        chat_id: el('chat').value.trim(),
        autostart: el('autostart').checked,
        settings: values()
      };
      const {connection, warning} = await api.core.invoke('save_config', {config});
      original = config.settings;
      if (warning) {
        card('warning', '설정 저장됨', '경고 내용을 확인해 주세요');
        el('message').textContent = warning;
        el('cancel').textContent = '닫기';
        unlock();
        return;
      }
      connected(connection);
      el('save').textContent = '저장됨';
      await new Promise(resolve => setTimeout(resolve, 800));
    } else if (original) {
      await preview(original);
    }
    // Release the native close interceptor before requesting close ourselves.
    await unlisten?.();
    unlisten = undefined;
    if (win) await win.close();
    else window.close();
  } catch (reason) {
    if (save && el('connection').dataset.status === 'loading') {
      card('error', '저장 실패', '봇 토큰과 채팅 ID를 확인해 주세요');
    }
    error(reason);
    unlock();
  }
}
el('close').onclick = el('cancel').onclick = () => finish(false);
document.onkeydown = e => {
  if (e.key === 'Escape') finish(false);
};
document.querySelector('form').onsubmit = e => {
  e.preventDefault();
  finish(true);
};

async function init() {
  refresh();
  if (!api) {
    card('error', '텔레그램 미연결', '브라우저 미리보기');
    fields.disabled = false;
    el('save').disabled = true;
    return;
  }
  lookup();
  try {
    unlisten = await api.event.listen('tauri://close-requested', () => finish(false),
      {target: {kind: 'Window', label: win.label}});
    const config = await api.core.invoke('get_config');
    original = config.settings;
    el('token').value = config.bot_token;
    el('chat').value = config.chat_id;
    el('autostart').checked = config.autostart;
    opacity.value = original.image_opacity;
    speed.value = original.rotation_speed;
    refresh();
    fields.disabled = false;
  } catch (reason) {
    error(reason);
  }
}
init();
