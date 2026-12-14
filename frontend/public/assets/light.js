/* Sun through moving water, drawn live on the green hero (any <canvas data-water>).
   The caustic web is adapted from Hallmark's Refract theme (MIT, Hallmark contributors,
   github.com/Nutlope/hallmark), recoloured with the shop's own green from tokens.css.
   Kept light for phones: drawn at reduced resolution, about 30 frames a second, paused when
   off screen or in a background tab, one still frame when the visitor asks for reduced motion.
   Without WebGL nothing is drawn and the hero is plain green. */
(() => {
  const canvas = document.querySelector('canvas[data-water]');
  if (!canvas) return;
  const gl = canvas.getContext('webgl', { antialias: false, alpha: false, powerPreference: 'low-power' });
  if (!gl) return;
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const css = getComputedStyle(document.documentElement);
  const rgb = (name) => {
    const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(css.getPropertyValue(name).trim());
    return m ? [1, 2, 3].map((i) => parseInt(m[i], 16) / 255) : [0, 0, 0];
  };

  const VERT = 'attribute vec2 p; void main(){ gl_Position = vec4(p, 0.0, 1.0); }';
  const FRAG = `
precision mediump float;
uniform vec2 uRes; uniform float uScale; uniform float uTime;
uniform vec3 uShade; uniform vec3 uDeep; uniform vec3 uLight;
float h1(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float vnoise(vec2 p){
  vec2 i = floor(p), f = fract(p); vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(h1(i), h1(i + vec2(1.0, 0.0)), u.x), mix(h1(i + vec2(0.0, 1.0)), h1(i + vec2(1.0, 1.0)), u.x), u.y);
}
vec2 warp(vec2 p, float t){
  return vec2(vnoise(p * 0.32 + vec2(t * 0.05, 0.0)), vnoise(p * 0.32 + vec2(5.2, t * 0.043))) - 0.5;
}
float web(vec2 p, float t){
  vec2 q = p * 1.7 - 250.0; vec2 i = q; float c = 1.0; float inten = 0.0048;
  for (int n = 0; n < 5; n++) {
    float tt = t * (1.0 - 3.5 / float(n + 1));
    i = q + vec2(cos(tt - i.x) + sin(tt + i.y), sin(tt - i.y) + cos(tt + i.x));
    c += 1.0 / length(vec2(q.x / (sin(i.x + tt) / inten), q.y / (cos(i.y + tt) / inten)));
  }
  c /= 5.0; c = 1.17 - pow(c, 1.4);
  return pow(abs(c), 9.0);
}
float caustic(vec2 p, float t){
  p += warp(p, t) * 0.6;
  float lit = 0.55 + 0.6 * smoothstep(0.1, 0.9, vnoise(p * 0.8 + vec2(t * 0.05, -t * 0.04)));
  return min(web(p, t * 0.42 + 23.0) * 1.5, 1.7) * lit;
}
void main(){
  vec2 px = gl_FragCoord.xy / uScale;
  vec2 p = px / 118.0;
  float c = caustic(p, uTime);
  float depth = vnoise(px / 420.0 + vec2(uTime * 0.006, 0.0));
  vec3 base = mix(uDeep, uShade, 0.6 + 0.4 * depth);
  // brighter toward the top right, where the sun comes from
  float sunlit = 0.7 + 0.3 * (gl_FragCoord.x / uRes.x) * 0.5 + 0.3 * (gl_FragCoord.y / uRes.y) * 0.5;
  gl_FragColor = vec4(min(base + (uLight - base) * c * 0.42 * sunlit, vec3(1.0)), 1.0);
}`;

  const sh = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); return gl.getShaderParameter(s, gl.COMPILE_STATUS) ? s : null; };
  const vs = sh(gl.VERTEX_SHADER, VERT); const fs = sh(gl.FRAGMENT_SHADER, FRAG);
  if (!vs || !fs) return;
  const prog = gl.createProgram();
  gl.attachShader(prog, vs); gl.attachShader(prog, fs); gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return;
  gl.useProgram(prog);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  const loc = gl.getAttribLocation(prog, 'p');
  gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
  const u = {};
  ['uRes', 'uScale', 'uTime', 'uShade', 'uDeep', 'uLight'].forEach((n) => { u[n] = gl.getUniformLocation(prog, n); });
  gl.uniform3fv(u.uShade, rgb('--water-shade'));
  gl.uniform3fv(u.uDeep, rgb('--water-deep'));
  gl.uniform3fv(u.uLight, rgb('--water-light'));

  let scale = 1;
  function resize() {
    const r = canvas.getBoundingClientRect();
    scale = Math.min(window.devicePixelRatio || 1, 1) * (r.width < 700 ? 0.6 : 0.75);
    const w = Math.max(1, Math.round(r.width * scale)); const h = Math.max(1, Math.round(r.height * scale));
    if (w !== canvas.width || h !== canvas.height) { canvas.width = w; canvas.height = h; gl.viewport(0, 0, w, h); }
    gl.uniform2f(u.uRes, w, h); gl.uniform1f(u.uScale, scale);
  }
  function draw(t) {
    gl.uniform1f(u.uTime, t);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    canvas.classList.add('is-on');
  }

  resize();
  const start = performance.now() - 40_000; // start mid-pattern, not at the still first frame
  if (reduce) { draw(40); addEventListener('resize', () => { resize(); draw(40); }); return; }

  let visible = true; let raf = 0; let last = 0;
  const loop = (now) => {
    raf = 0;
    if (!visible || document.hidden) return;
    if (now - last > 32) { last = now; draw((now - start) / 1000); }
    raf = requestAnimationFrame(loop);
  };
  const run = () => { if (!raf && visible && !document.hidden) raf = requestAnimationFrame(loop); };
  new IntersectionObserver((e) => { visible = e[0].isIntersecting; run(); }).observe(canvas);
  document.addEventListener('visibilitychange', run);
  addEventListener('resize', () => { resize(); draw((performance.now() - start) / 1000); });
  draw((performance.now() - start) / 1000);
  run();
})();
