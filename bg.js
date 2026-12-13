'use strict';
/* Living background: a slow liquid gradient drawn with WebGL at low
   resolution. Its colour follows the tuner state and it breathes with the
   input level. Falls back to the CSS gradient when WebGL is missing. */
window.Backdrop = (function () {
  const PALETTES = {
    idle: [[0.05, 0.03, 0.02], [0.13, 0.075, 0.035]],
    warm: [[0.09, 0.045, 0.015], [0.28, 0.14, 0.04]],
    far: [[0.10, 0.03, 0.02], [0.28, 0.075, 0.045]],
    ok: [[0.02, 0.08, 0.055], [0.055, 0.24, 0.16]],
  };
  const canvas = document.getElementById('bg');
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  let gl = null, prog, uni = {}, target = 'idle', level = 0, last = 0;
  const cur = PALETTES.idle.map(c => c.slice());

  try { gl = canvas.getContext('webgl', { antialias: false, alpha: false, powerPreference: 'low-power' }); } catch { gl = null; }
  if (!gl) { canvas.remove(); return { set() {}, level() {} }; }

  const vs = 'attribute vec2 p;void main(){gl_Position=vec4(p,0.,1.);}';
  const fs = `precision mediump float;
uniform vec2 r;uniform float t;uniform float l;uniform vec3 a;uniform vec3 b;
void main(){
  vec2 uv=(gl_FragCoord.xy-.5*r)/r.y;
  vec2 p=uv*1.6;float s=t*.07;
  for(int i=1;i<5;i++){float f=float(i);
    p+=vec2(.42/f*sin(f*p.y*1.7+s*1.3+l*1.5),.38/f*cos(f*p.x*1.5-s));}
  float m=.5+.5*sin(p.x*1.3+p.y*1.1+s);
  vec3 c=mix(a,b,m*m);
  float v=smoothstep(1.15,0.,length(uv*vec2(.85,1.)-vec2(0.,.3)));
  c*=v*(.7+l*.5)+.03;
  c+=(fract(sin(dot(gl_FragCoord.xy,vec2(12.9898,78.233)))*43758.5453)-.5)/160.; /* dither: no banding */
  gl_FragColor=vec4(c,1.);
}`;
  const sh = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); return s; };
  prog = gl.createProgram();
  gl.attachShader(prog, sh(gl.VERTEX_SHADER, vs));
  gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, fs));
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) { canvas.remove(); return { set() {}, level() {} }; }
  gl.useProgram(prog);
  const buf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  const loc = gl.getAttribLocation(prog, 'p');
  gl.enableVertexAttribArray(loc);
  gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
  ['r', 't', 'l', 'a', 'b'].forEach(k => { uni[k] = gl.getUniformLocation(prog, k); });

  function size() {
    const s = 0.4; /* draw small, let the browser blur it up */
    canvas.width = Math.max(64, Math.round(innerWidth * s));
    canvas.height = Math.max(64, Math.round(innerHeight * s));
    gl.viewport(0, 0, canvas.width, canvas.height);
  }
  addEventListener('resize', size);
  size();

  let smooth = 0;
  function draw(now) {
    requestAnimationFrame(draw);
    if (document.hidden || now - last < 33) return; /* ~30 fps is plenty */
    last = now;
    const goal = PALETTES[target];
    for (let k = 0; k < 2; k++) for (let j = 0; j < 3; j++) cur[k][j] += (goal[k][j] - cur[k][j]) * 0.06;
    smooth += (level - smooth) * 0.15;
    gl.uniform2f(uni.r, canvas.width, canvas.height);
    gl.uniform1f(uni.t, still ? 20 : now / 1000);
    gl.uniform1f(uni.l, smooth);
    gl.uniform3fv(uni.a, cur[0]);
    gl.uniform3fv(uni.b, cur[1]);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
  requestAnimationFrame(draw);

  return {
    set(name) { if (PALETTES[name]) target = name; },
    level(v) { level = Math.max(0, Math.min(1, v)); },
  };
})();
