// Image-plane approximation in Schwarzschild radii. The direct disk and
// two bent images sample the same rotating texture at different angles.
const lensVertex = `
attribute vec2 vertex;
varying vec2 uv;
void main() {
  uv = vertex;
  gl_Position = vec4(vertex,0.,1.);
}`;
const lensFragment = `
precision highp float;
varying vec2 uv;
uniform float time;   // disk phase: JS speeds it up or slows it down
uniform float clock;  // wall time for pulses and ripples
uniform float energy; // 0 idle .. 1 uploading
uniform float fault;  // 0 ok .. 1 failed
uniform vec3 tint;

float glow(float x, float width) {
  float q = x / width;
  return exp(-q*q);
}
// Three uneven knots with broad tails. Sample two coherent orbits instead
// of winding a continuous phase into subpixel stripes over a long session.
float knots(float p) {
  float arm = cos(3.*p + .55*sin(p));
  return .62 + .15*arm + (1.22 + .42*cos(p))*exp(4.5*(arm-1.));
}
float flow(float r, float angle) {
  float spiral = angle + .33*(r-4.5);
  float inner = knots(spiral - time*pow(6./4.5,1.5));
  float outer = knots(spiral - time + 1.1);
  return mix(inner,outer,smoothstep(4.5,6.,r));
}
vec3 plasma(float r, float angle, float los) {
  float filaments = flow(r,angle)*(1. + .11*sin(23.*r + 2.*angle - time*2.));
  float shift = sqrt(max(.05, 1. - 1./max(r,1.1)));
  float beta = .48 / sqrt(max(1.,r/3.));
  float doppler = sqrt(1.-beta*beta)/(1.-beta*los);
  float beam = pow(doppler,2.1);
  vec3 base = mix(vec3(.50,.32,.97),tint,.68);
  vec3 temperature = mix(vec3(1.,.31,.11),base,smoothstep(.78,.92,shift));
  temperature = mix(temperature,vec3(.46,.83,1.),smoothstep(.92,1.65,doppler)*.66);
  temperature = mix(temperature,vec3(1.,.30,.16),smoothstep(.0,.5,1.-doppler)*.5);
  return (temperature + .15) * (.44 + .69*beam) * shift*shift * filaments;
}
void main() {
  const float t = .21;
  vec2 p = mat2(cos(t),-sin(t),sin(t),cos(t))*uv * 8.4;
  // Failure: a soft gravitational-wave ripple shakes spacetime outward.
  p *= 1. + fault*.045*sin(3.2*length(p) - clock*9.)*exp(-.12*length(p));
  float r = length(p);
  float mu = clamp(-p.x/max(r,.01),-1.,1.);
  float angle = atan(p.y,p.x+.0001);
  // Only the halo breathes. The shadow and approaching side stay put.
  float breath = sin(clock*1.15);
  const float shadow = 2.598;
  vec3 sky = vec3(.025,.019,.075);
  vec3 halo = mix(mix(tint,vec3(.54,.36,1.),.36),vec3(1.,.42,.52),fault*.75);
  vec3 color = sky + halo * (.28*glow(r-3.5,1.75)+.07*glow(r,6.)) * (1. + .16*breath + .5*energy);
  // Inclination 75 degrees. Obscure the rear direct image behind the shadow.
  float depth = p.y / .259;
  float d = length(vec2(p.x,depth));
  float a = atan(depth,p.x+.0001);
  float band = smoothstep(2.95,3.65,d)*(1.-smoothstep(4.,8.5,d));
  float nearSide = 1.-smoothstep(-.16,.08,p.y);
  float outside = smoothstep(shadow-.055,shadow+.05,r);
  vec3 direct = plasma(d,a,mu*.966)*band;
  color += direct*(1.-nearSide)*.78;
  // The upper primary image flares into the disk at its ends. The
  // fainter, inverted lower image hugs the critical curve.
  float above = smoothstep(-.32,.32,p.y);
  float bend = mix(.28,.93,above);
  float lensed = r - shadow - bend - .47*mu*mu;
  float w = mix(.16,.48,above)+.12*mu*mu;
  float arc = glow(lensed,w) + .32*glow(lensed,w*2.1);
  color += plasma(4.7+1.45*lensed,angle,mu)*arc*mix(.55,1.34,above);
  color = mix(vec3(.032,.016,.084)+halo*.034*glow(r-shadow,.6),color,outside);
  float photon = glow(r-shadow,.055)+.28*glow(r-shadow,.22);
  float flicker = 1. + fault*.7*sin(clock*21.)*sin(clock*5.3);
  color += mix(halo,vec3(1.,.90,.76),.7)*photon*(1.2+.46*mu)*(1.+.6*energy)*flicker;
  // Light from the near half crosses in front of the silhouette.
  float warp = p.y + .94 - .011*p.x*p.x;
  float extent = 1.-smoothstep(4.2,8.,abs(p.x));
  color += direct*nearSide*1.45;
  float front = asin(clamp(p.x/5.2,-1.,1.)) - 1.570796;
  float shine = extent*(.36 + .72*flow(4.7,front));
  color += (halo+.32)*shine*(.48*glow(warp,.36)+.16*glow(warp,1.18));
  color += vec3(1.,.79,.59)*glow(warp,.073)*shine*(1.+.43*mu);
  color *= 1. - .3*fault;
  color = 1.-exp(-color*1.24);
  float alpha = 1.-smoothstep(.72,1.,length(uv));
  gl_FragColor = vec4(color,alpha);
}`;

function shaderRenderer(canvas) {
  const gl = canvas.getContext('webgl',{alpha:true,premultipliedAlpha:false,depth:false,antialias:false});
  if (!gl) return null;
  const program = gl.createProgram();
  for (const [type,source] of [[gl.VERTEX_SHADER,lensVertex],[gl.FRAGMENT_SHADER,lensFragment]]) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader,source);
    gl.compileShader(shader);
    gl.attachShader(program,shader);
    gl.deleteShader(shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program,gl.LINK_STATUS)) return null;
  gl.useProgram(program);
  const buffer = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER,buffer);
  gl.bufferData(gl.ARRAY_BUFFER,new Float32Array([-1,-1,3,-1,-1,3]),gl.STATIC_DRAW);
  const vertex = gl.getAttribLocation(program,'vertex');
  gl.vertexAttribPointer(vertex,2,gl.FLOAT,false,0,0);
  gl.enableVertexAttribArray(vertex);
  const u = name => gl.getUniformLocation(program,name);
  const time = u('time'), clock = u('clock'), energy = u('energy'), fault = u('fault'), tint = u('tint');
  return (phase,color,now,e,f) => {
    const n = parseInt(color.slice(1),16);
    gl.uniform3f(tint,(n>>16)/255,((n>>8)&255)/255,(n&255)/255);
    gl.uniform1f(time,phase);
    gl.uniform1f(clock,now);
    gl.uniform1f(energy,e);
    gl.uniform1f(fault,f);
    gl.drawArrays(gl.TRIANGLES,0,3);
  };
}

// WebView2 can disable WebGL on machines without hardware acceleration.
function canvasRenderer(canvas) {
  const c = canvas.getContext('2d');
  if (!c) return () => {};
  function arc(rx,ry,start,end,color,width) {
    c.beginPath();
    c.ellipse(0,0,rx,ry,0,start,end);
    c.strokeStyle = color;
    c.lineWidth = width;
    c.stroke();
  }
  return (phase,color,now,energy,fault) => {
    c.setTransform(1,0,0,1,0,0);
    c.clearRect(0,0,canvas.width,canvas.height);
    c.scale(canvas.width/176,canvas.height/176);
    c.translate(88,88);
    c.rotate(-.21);
    if (fault > .5) color = '#ff7a8a';
    const g = c.createLinearGradient(-72,0,72,0);
    g.addColorStop(0,'#97efff'); g.addColorStop(.36,color);
    g.addColorStop(.69,'#ffbb96'); g.addColorStop(1,'#ad487c');
    c.shadowColor = color;
    c.shadowBlur = 18 + 14*energy + 4*Math.sin(now*1.15);
    arc(43,37,Math.PI,2*Math.PI,g,11);
    arc(34,31,0,Math.PI,g,5);
    arc(67,17,Math.PI,2*Math.PI,g,9);
    arc(27,27,0,Math.PI*2,'#ffdec6',1.5+fault*.65*Math.sin(now*21));
    c.fillStyle = '#0d0822';
    c.fill();
    arc(70,13,0,Math.PI,g,8);
    c.shadowBlur = 4;
    // Canvas Y points down, so subtract the orbital phase.
    for (let i=0;i<6;i++) {
      const outer = i%2;
      const a = i*Math.PI/3 - phase*(outer ? 1 : (6/4.5)**1.5);
      const front = Math.sin(a)>0;
      c.globalAlpha = Math.min(1,4*Math.abs(Math.sin(a)))*(.74-.24*Math.cos(a));
      arc(front ? 34 : 43,front ? 31 : 37,a-.19,a+.19,'#fff6dd',2+outer);
      if (front) arc(56+outer*12,11+outer*3,a-.24,a+.24,'#fff6dd',2.5);
    }
    c.globalAlpha = 1;
  };
}

function createLens() {
  // State eases in; the disk phase integrates speed so it never jumps.
  const goals = {idle:[0,0], sending:[1,0], failed:[0,1]};
  let canvas, draw, host, color, frame, last = -Infinity, mode = 'idle', energy = 0, fault = 0, phase = 0;
  function surface() {
    const node = document.createElement('canvas');
    node.width = 352;
    node.height = 352;
    return node;
  }
  function tick(now) {
    frame = null;
    if (!host || document.hidden) return;
    if (now-last >= 32) {
      const dt = Math.min(.1,(now-last)/1000), k = 1-Math.exp(-dt*3.5), [e,f] = goals[mode] || goals.idle;
      energy += (e-energy)*k;
      fault += (f-fault)*k;
      phase += dt*(2*Math.PI/8)*(1 + 1.5*energy - .6*fault);
      draw(phase,color,now/1000,energy,fault);
      last = now;
    }
    frame = requestAnimationFrame(tick);
  }
  function schedule() {
    if (frame != null) cancelAnimationFrame(frame);
    frame = host && !document.hidden ? requestAnimationFrame(tick) : null;
  }
  document.addEventListener('visibilitychange',schedule);
  return (next,tint,state) => {
    mode = state;
    if (next === host && tint === color) return;
    host = next;
    color = tint;
    if (host) {
      if (!canvas) {
        canvas = surface();
        draw = shaderRenderer(canvas);
        if (!draw) {
          canvas = surface();
          draw = canvasRenderer(canvas);
        }
      }
      if (canvas.parentNode !== host) host.prepend(canvas);
      last = -Infinity;
    }
    schedule();
  };
}
