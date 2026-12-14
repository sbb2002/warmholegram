const api = window.__TAURI__;
const win = api?.window.getCurrentWindow();
const el = id => document.getElementById(id);
const fields = document.querySelector('fieldset');
const opacity = el('opacity'), speed = el('speed');
const palette = ['#8b7bff','#5ce1ff','#ffb25c','#ff6ad5','#6dff9e','#ff7a7a'];
const kinds = {private:'개인', group:'그룹', supergroup:'그룹', channel:'채널'};
const rooms = el('rooms');
let original, unlisten, busy = false, version = 0;
let pending = Promise.resolve();

function status(node, style, text) {
  node.className = style;
  node.textContent = text;
  node.scrollTop = 0;
}
function error(reason) {
  const row = Array.from(rooms.children).find(r => r.dataset.id === reason?.target);
  const message = String(reason?.message || reason);
  if (row) {
    status(el('bot'), '', '대화방 정보를 확인해 주세요');
    status(row.querySelector('output'), 'error', message);
    row.scrollIntoView({block:'nearest'});
  } else status(el('bot'), 'error', message);
}
function updateButtons() {
  const rows = Array.from(rooms.children);
  el('count').textContent = rows.length + ' / 8';
  el('add').disabled = rows.length >= 8;
  rows.forEach((row,i) => {
    row.querySelector('.up').disabled = i === 0;
    row.querySelector('.down').disabled = i === rows.length-1;
  });
}
function addRoom(target) {
  if (rooms.children.length >= 8) return;
  const row = el('room').content.firstElementChild.cloneNode(true);
  const name = row.querySelector('.name'), chat = row.querySelector('.chat');
  const output = row.querySelector('output');
  row.dataset.id = target.id;
  name.value = target.name;
  chat.value = target.chat_id;
  status(output, '', target.chat_id ? '연결 확인 중…' : 'Chat ID를 입력해 주세요');
  chat.oninput = () => status(output, '', '저장 시 연결 확인');
  function color(value) {
    row.dataset.color = value;
    row.style.setProperty('--color', value);
  }
  color(target.color);
  row.querySelector('.color').onclick = () => color(palette[(palette.indexOf(row.dataset.color)+1)%palette.length]);
  row.querySelector('.up').onclick = () => {
    rooms.insertBefore(row, row.previousElementSibling);
    updateButtons();
    row.scrollIntoView({block:'nearest'});
  };
  row.querySelector('.down').onclick = () => {
    rooms.insertBefore(row.nextElementSibling, row);
    updateButtons();
    row.scrollIntoView({block:'nearest'});
  };
  row.querySelector('.delete').onclick = () => {
    row.remove();
    updateButtons();
  };
  rooms.append(row);
  updateButtons();
  return chat;
}
el('add').onclick = () => {
  let stamp = Date.now();
  const existing = new Set(Array.from(rooms.children, row => row.dataset.id));
  while (existing.has('t' + stamp.toString(36))) stamp++;
  const id = 't' + stamp.toString(36);
  addRoom({id, name:'', chat_id:'', color:palette[rooms.children.length%palette.length]})?.focus();
};
function targets() {
  return Array.from(rooms.children, row => ({
    id:row.dataset.id, color:row.dataset.color,
    name:row.querySelector('.name').value.trim(), chat_id:row.querySelector('.chat').value.trim()
  }));
}
function connected(connection, checked) {
  status(el('bot'), 'ok', '@' + connection.bot_username + ' · 연결됨');
  for (const row of rooms.children) {
    const match = checked.find(t => t.id === row.dataset.id);
    if (!match || match.chat_id !== row.querySelector('.chat').value.trim()) continue;
    const chat = connection.chats.find(c => c.id === match.id);
    if (!chat) continue;
    const output = row.querySelector('output');
    if (chat.error) status(output, 'error', chat.error);
    else {
      status(output, 'ok', '연결됨 · ' + kinds[chat.kind] + ' · ' + chat.title);
      row.querySelector('.name').placeholder = chat.title;
    }
  }
}
function unchecked() {
  for (const row of rooms.children) {
    if (row.querySelector('.chat').value) status(row.querySelector('output'), '', '저장 시 연결 확인');
  }
}
el('token').oninput = () => {
  version++;
  status(el('bot'), '', '저장 시 연결 확인');
  unchecked();
};
async function lookup() {
  const current = ++version, checked = targets();
  try {
    const connection = await api.core.invoke('get_connection');
    if (current === version) connected(connection, checked);
  } catch (reason) {
    if (current === version) {
      unchecked();
      error(reason);
    }
  }
}
function values() {
  return {image_opacity:opacity.valueAsNumber, rotation_speed:speed.valueAsNumber};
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
  return api?.event.emitTo('main','settings-preview', settings);
}
for (const slider of [opacity, speed]) {
  slider.oninput = () => {
    refresh();
    const settings = values();
    pending = pending.then(() => preview(settings)).catch(error);
  };
}
el('reveal').onclick = () => {
  const show = el('token').type === 'password';
  el('token').type = show ? 'text' : 'password';
  el('reveal').textContent = show ? '숨김' : '표시';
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
  version++;
  fields.disabled = el('close').disabled = true;
  if (save) {
    status(el('bot'), '', '텔레그램 연결 확인 중…');
    el('save').textContent = '확인 중…';
  }
  try {
    await pending;
    if (save) {
      const config = {
        bot_token:el('token').value.trim(), targets:targets(),
        dock:{side:el('left').checked ? 'left' : 'right', y:original.dock.y},
        autostart:el('autostart').checked, settings:values()
      };
      const {connection, warning} = await api.core.invoke('save_config', {config});
      original = config;
      if (connection) connected(connection, config.targets);
      else unchecked();
      if (warning) {
        status(el('bot'), 'warning', warning);
        el('cancel').textContent = '닫기';
        unlock();
        return;
      }
      el('save').textContent = '저장됨';
      await new Promise(resolve => setTimeout(resolve, 800));
    } else if (original) await preview(original.settings);
    await unlisten?.();
    unlisten = undefined;
    if (win) await win.close();
    else window.close();
  } catch (reason) {
    error(reason);
    unlock();
  }
}
el('close').onclick = el('cancel').onclick = () => finish(false);
document.onkeydown = e => { if (e.key === 'Escape') finish(false); };
document.querySelector('form').onsubmit = e => {
  e.preventDefault();
  finish(true);
};
async function init() {
  refresh();
  try {
    if (api) {
      unlisten = await api.event.listen('tauri://close-requested', () => finish(false),
        {target:{kind:'Window',label:win.label}});
      original = await api.core.invoke('get_config');
      el('token').value = original.bot_token;
      el('autostart').checked = original.autostart;
      el(original.dock.side).checked = true;
      opacity.value = original.settings.image_opacity;
      speed.value = original.settings.rotation_speed;
      refresh();
      original.targets.forEach(addRoom);
    } else {
      el('save').disabled = true;
      status(el('bot'), '', '브라우저 미리보기');
    }
    fields.disabled = false;
    if (!rooms.children.length) el('add').onclick();
    if (api) lookup();
  } catch (reason) {
    error(reason);
  }
}
init();
