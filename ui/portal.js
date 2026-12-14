// All geometry is in logical pixels around the center of the 220px window.
function createPortal(canvas) {
  const tau = Math.PI * 2;
  const scale = Math.min(devicePixelRatio, 2);
  function context(surface) {
    surface.width = surface.height = Math.round(220 * scale);
    const c = surface.getContext('2d');
    c.scale(surface.width / 220, surface.width / 220);
    c.translate(110, 110);
    return c;
  }
  const ctx = context(canvas);
  function layer(paint) {
    const surface = document.createElement('canvas');
    paint(context(surface));
    return surface;
  }
  function stamp(surface, angle = 0, alpha = 1) {
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.rotate(angle);
    ctx.drawImage(surface, -110, -110, 220, 220);
    ctx.restore();
  }
  function ring(c, radius, color, width, from = 0, length = tau) {
    c.beginPath();
    c.arc(0, 0, radius, from, from + length);
    c.strokeStyle = color;
    c.lineWidth = width;
    c.stroke();
  }
  function wash(c, radius, stops) {
    const g = c.createRadialGradient(0, 0, 0, 0, 0, radius);
    for (const [t, color] of stops) g.addColorStop(t, color);
    c.fillStyle = g;
    c.beginPath();
    c.arc(0, 0, radius, 0, tau);
    c.fill();
  }
  const vortex = layer(c => {
    wash(c, 75, [[0,'#ffffff'], [.15,'#927aff'], [.48,'#352392'], [1,'#080824']]);
    for (let i = 0; i < 40; i++) {
      c.rotate(2.4);
      c.beginPath();
      c.moveTo(0, 0);
      c.bezierCurveTo(-44, 15, -50, -48, 0, -72 + i % 10);
      c.strokeStyle = i % 3 ? '#bd94ff52' : '#85eaff77';
      c.lineWidth = i % 4 + .35;
      c.stroke();
    }
  });
  const rim = layer(c => {
    wash(c, 109, [[0,'#662cff00'], [.43,'#662cff00'], [.62,'#6742ff66'],
      [.684,'#9875ffef'], [.73,'#5832ff94'], [.86,'#5423fc35'], [1,'#5423fc00']]);
    const g = c.createLinearGradient(-60, -60, 60, 60);
    ['#ffbaff','#9951ff','#eaeaff','#538bff','#7cffff'].forEach((s,i) => g.addColorStop(i/4,s));
    c.shadowBlur = 8 * scale;
    c.shadowColor = '#714aff';
    ring(c, 75, g, 3);
    ring(c, 74, '#ffffffda', 1);
    c.shadowBlur = 0;
    for (let i = 0; i < 12; i++) {
      c.rotate(2.4);
      ring(c, 78 + i % 6, g, i % 2 ? .5 : 1, 0, .3 + i * .058);
    }
    for (let i = 0; i < 74; i++) {
      c.rotate(2.4);
      const r = 79 + (i * 17 % 24);
      const s = i % 17 ? .45 + i % 4 * .17 : 3.4;
      c.fillStyle = i % 3 ? '#b8ceff' : '#f5e8ff';
      c.beginPath();
      c.moveTo(r-s*2,0);
      c.lineTo(r,-s*.36);
      c.lineTo(r+s*2,0);
      c.lineTo(r,s*.36);
      c.fill();
      c.fillRect(r-.4,-s,.8,2*s);
    }
  });
  const core = layer(c => {
    wash(c, 46, [[0,'#06021b'], [.29,'#090325'], [.33,'#fff'],
      [.38,'#ae8affed'], [.58,'#6937e168'], [1,'#4812ff00']]);
    c.rotate(-.38);
    c.scale(1,.36);
    ring(c, 31, '#ffffffaa', 1.6, -.22, 3.5);
    ring(c, 39, '#fff2ff92', .8, -.33, 3.8);
  });
  let photo;
  function load() {
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => {
      photo = layer(c => {
        c.beginPath();
        c.arc(0, 0, 75, 0, tau);
        c.clip();
        const size = Math.min(img.width, img.height);
        c.drawImage(img, (img.width-size)/2, (img.height-size)/2, size, size, -75,-75,150,150);
      });
    };
    img.src = 'assets/andromeda.jpg';
  }
  let angle = 0, time = 0;
  function draw(dt, settings, state, age, progress) {
    time += dt;
    const drag = state === 'drag-over', sending = state === 'sending';
    const busy = drag || sending;
    const pulse = .5 + .5 * Math.sin(time * 2);
    angle += dt * settings.rotation_speed * tau / 6 * (drag ? 3 : sending ? 1.5 : 1);
    ctx.clearRect(-110,-110,220,220);
    ctx.save();
    if (state === 'success') {
      const k = 1 - .24 * Math.sin(Math.PI * Math.min(1, age / .72));
      ctx.scale(k,k);
    }
    stamp(vortex, angle);
    if (photo) stamp(photo, angle, settings.image_opacity);
    stamp(core);
    stamp(rim, time * .24, busy ? 1 : .76 + .24 * pulse);
    if (busy) {
      ctx.globalCompositeOperation = 'lighter';
      stamp(rim, -time * .8, drag ? .7 : .28);
      ctx.lineCap = 'round';
      for (let i = 0; i < 42; i++) {
        const t = (time * (drag ? 1.4 : .85) + i * .618) % 1;
        const r = 104 - 90*t;
        const a = i * 2.4 + t*t*6;
        ctx.globalAlpha = Math.sin(Math.PI*t);
        ctx.beginPath();
        ctx.moveTo(r*Math.cos(a), r*Math.sin(a));
        ctx.lineTo((r+4)*Math.cos(a-.21*t), (r+4)*Math.sin(a-.21*t));
        ctx.strokeStyle = i%2 ? '#90dfff' : '#deb4ff';
        ctx.lineWidth = 1.6;
        ctx.stroke();
      }
      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = 'source-over';
      if (sending) {
        ring(ctx, 87, '#100b35cf', 5);
        ring(ctx, 87, '#81fffa', 3.5, progress === null ? time*5 : -tau/4,
          progress === null ? 1.5 : progress*tau);
      }
    } else if (state === 'failed') {
      ctx.globalAlpha = .74 + .24*Math.sin(age*10);
      wash(ctx, 108, [[0,'#ff174455'], [.68,'#ff123fef'], [1,'#ff123f00']]);
      ring(ctx, 75, '#ffc2ca', 2);
    } else if (state === 'success') {
      ctx.globalAlpha = Math.max(0, 1-age*2);
      wash(ctx, 106, [[0,'white'], [.68,'#aaffff'], [1,'#62fffb00']]);
    }
    ctx.restore();
  }
  return {draw, load};
}
