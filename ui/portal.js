// Transfer objects expire after the DOM event. Keep File handles, not byte copies.
function transferItems(data, paste) {
  const items = [];
  const entries = Array.from(data.items || []).filter(i => i.kind === 'file');
  const files = Array.from(data.files || []);
  for (let i = 0; i < Math.max(entries.length, files.length); i++) {
    const entry = entries[i];
    if (entry?.webkitGetAsEntry?.()?.isDirectory) {
      items.push({invalid:'폴더는 보낼 수 없어요'});
      continue;
    }
    const file = files[i] || entry?.getAsFile?.();
    if (!file) continue;
    if (file.size > 50 * 1024 * 1024) {
      items.push({invalid:'50MB 이하의 파일만 전송할 수 있습니다'});
      continue;
    }
    let name = file.name;
    if (paste && file.type === 'image/png' && /^(image\.png)?$/i.test(name)) {
      const d = new Date();
      const two = n => String(n).padStart(2, '0');
      name = 'screenshot-' + d.getFullYear() + two(d.getMonth()+1) + two(d.getDate()) +
        '-' + two(d.getHours()) + two(d.getMinutes()) + two(d.getSeconds()) + '.png';
    }
    items.push({file, name});
  }
  if (!items.length) {
    const text = data.getData('text/plain') || data.getData('text/uri-list');
    if (!text) items.push({invalid:'파일 또는 텍스트를 놓아 주세요'});
    else if (Array.from(text).length > 4096) items.push({file:new Blob([text], {type:'text/plain'}), name:'text.txt'});
    else items.push({text});
  }
  return items;
}

let transferId = 0;
class Outbox {
  constructor(target, invoke, update, notify) {
    this.target = target;
    this.invoke = invoke;
    this.update = update;
    this.notify = notify;
    this.queue = [];
    this.failed = [];
  }
  dispose() {
    this.disposed = true;
    this.queue.length = this.failed.length = 0;
  }
  async send(item) {
    if (item.invalid) throw item.invalid;
    if (!item.file) return this.invoke('send_text', {target:this.target, text:item.text});
    let bytes;
    try {
      bytes = new Uint8Array(await item.file.arrayBuffer());
    } catch (error) {
      if (!item.file.size && !item.file.type) {
        item.invalid = '폴더는 보낼 수 없어요';
        throw item.invalid;
      }
      throw error;
    }
    if (this.disposed) return;
    await this.invoke('send_file', bytes, {headers:{
      'x-name':encodeURIComponent(item.name), 'x-id':this.active.id, 'x-target':this.target
    }});
  }
  async enqueue(items) {
    this.queue.push(...items);
    if (this.active) return this.update();
    let firstError, done = 0;
    while (this.queue.length && !this.disposed) {
      const item = this.queue.shift();
      this.active = {id:String(++transferId), index:done+1, progress:null};
      this.update();
      try {
        await this.send(item);
      } catch (reason) {
        if (this.disposed) return;
        firstError ??= String(reason?.message || reason);
        if (!item.invalid) this.failed.push(item);
      }
      done++;
    }
    this.active = null;
    if (this.disposed) return;
    if (firstError) this.notify('failed', firstError);
    else this.notify('success', '✓ ' + done + '개 보냄');
  }
}
