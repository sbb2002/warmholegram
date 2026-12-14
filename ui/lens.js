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
uniform float time;
uniform vec3 tint;

float glow(float x, float width) {
  float q = x / width;
  return exp(-q*q);
}
vec3 plasma(float r, float angle, float los) {
  float phase = angle - time * 0.95 * pow(3. / max(r,3.),1.5);
  float streak = sin(4.*phase + r*7.) + .55*sin(7.*phase - r*15.);
  float filaments = .85 + .10*sin(32.*r + streak) + .18*cos(streak + r*9.);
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
  vec2 p = uv * vec2(9.2,6.9);
  p = mat2(.978,-.208,.208,.978)*p;
  float r = length(p);
  float mu = clamp(-p.x/max(r,.01),-1.,1.);
  float angle = atan(p.y,p.x+.0001);
  const float shadow = 2.598;
  vec3 sky = vec3(.025,.019,.075);
  vec3 halo = mix(tint,vec3(.54,.36,1.),.36);
  vec3 color = sky + halo * (.28*glow(r-3.5,1.75)+.07*glow(r,6.));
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
  color += mix(halo,vec3(1.,.90,.76),.7)*photon*(1.2+.46*mu);
  // Light from the near half crosses in front of the silhouette.
  float warp = p.y + .94 - .011*p.x*p.x;
  float extent = 1.-smoothstep(4.2,8.,abs(p.x));
  color += direct*nearSide*1.45;
  color += (halo+.32)*extent*(.48*glow(warp,.36)+.16*glow(warp,1.18));
  color += vec3(1.,.79,.59)*glow(warp,.073)*extent*(1.+.43*mu);
  color = 1.-exp(-color*1.24);
  float alpha = 1.-smoothstep(.74,1.,length(uv));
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
  const time = gl.getUniformLocation(program,'time'), tint = gl.getUniformLocation(program,'tint');
  return (seconds,color) => {
    const n = parseInt(color.slice(1),16);
    gl.uniform3f(tint,(n>>16)/255,((n>>8)&255)/255,(n&255)/255);
    gl.uniform1f(time,seconds);
    gl.drawArrays(gl.TRIANGLES,0,3);
  };
}

// WebView2 can disable WebGL on machines without hardware acceleration.
function canvasRenderer(canvas) {
  const c = canvas.getContext('2d');
  if (!c) return () => {};
  c.scale(canvas.width/192,canvas.height/144);
  c.translate(96,72);
  c.rotate(-.21);
  function arc(rx,ry,start,end,color,width) {
    c.beginPath();
    c.ellipse(0,0,rx,ry,0,start,end);
    c.strokeStyle = color;
    c.lineWidth = width;
    c.stroke();
  }
  return (seconds,color) => {
    c.clearRect(-120,-110,240,220);
    const g = c.createLinearGradient(-72,0,72,0);
    g.addColorStop(0,'#97efff'); g.addColorStop(.36,color);
    g.addColorStop(.69,'#ffbb96'); g.addColorStop(1,'#ad487c');
    c.shadowColor = color;
    c.shadowBlur = 18;
    arc(43,37,Math.PI,2*Math.PI,g,11);
    arc(34,31,0,Math.PI,g,5);
    arc(67,17,Math.PI,2*Math.PI,g,9);
    arc(27,27,0,Math.PI*2,'#ffdec6',1.5);
    c.fillStyle = '#0d0822';
    c.fill();
    arc(70,13,0,Math.PI,g,8);
    c.shadowBlur = 4;
    for (let i=0;i<12;i++) {
      const a = (seconds*.75+i*1.89)%Math.PI;
      arc(58+i*1.5,11+i*.43,a,Math.min(Math.PI,a+.48),'#fff6dd99',1);
    }
  };
}

function createLens() {
  let canvas, draw, host, color, frame, last = -Infinity;
  function surface() {
    const node = document.createElement('canvas');
    node.width = 384;
    node.height = 288;
    return node;
  }
  function tick(now) {
    frame = null;
    if (!host || document.hidden) return;
    if (now-last >= 32) {
      draw(now/1000,color);
      last = now;
    }
    frame = requestAnimationFrame(tick);
  }
  function schedule() {
    if (frame != null) cancelAnimationFrame(frame);
    frame = host && !document.hidden ? requestAnimationFrame(tick) : null;
  }
  document.addEventListener('visibilitychange',schedule);
  return (next,tint) => {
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
