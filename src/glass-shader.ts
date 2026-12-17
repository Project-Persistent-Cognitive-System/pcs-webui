import daylightSource from "./daylight.frag?raw";
import materialSource from "./polycarbonate.frag?raw";

export type GlassRenderer = { start(): void; pause(): void; dispose(): void };

// A single triangle is reused to bake the daylight field and draw the sheet.
const vertexSource = `#version 300 es
out vec2 uv;
void main() {
  vec2 corner = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  uv = vec2(corner.x, 1.0 - corner.y);
  gl_Position = vec4(corner * 2.0 - 1.0, 0.0, 1.0);
}`;

function link(gl: WebGL2RenderingContext, fragment: string) {
  const program = gl.createProgram();
  if (!program) return null;
  for (const [type, source] of [[gl.VERTEX_SHADER, vertexSource], [gl.FRAGMENT_SHADER, fragment]] as const) {
    const shader = gl.createShader(type);
    if (!shader) { gl.deleteProgram(program); return null; }
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
    gl.deleteShader(shader);
  }
  gl.linkProgram(program);
  if (gl.getProgramParameter(program, gl.LINK_STATUS)) return program;
  gl.deleteProgram(program);
  return null;
}

export function createGlassRenderer(canvas: HTMLCanvasElement, banner: HTMLElement): GlassRenderer | undefined {
  const gl = canvas.getContext("webgl2", {
    alpha: false, antialias: false, depth: false, stencil: false, powerPreference: "low-power",
  });
  if (!gl) return;
  const program = link(gl, materialSource);
  const sky = link(gl, daylightSource);
  const texture = gl.createTexture();
  const target = gl.createFramebuffer();
  function release() {
    if (gl && !gl.isContextLost()) {
      gl.deleteTexture(texture);
      gl.deleteProgram(program);
      gl.getExtension("WEBGL_lose_context")?.loseContext();
    }
  }
  if (!sky || !program || !texture || !target) { gl.deleteFramebuffer(target); gl.deleteProgram(sky); release(); return; }
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 640, 256, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.bindFramebuffer(gl.FRAMEBUFFER, target);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
  const complete = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
  if (complete) {
    gl.viewport(0, 0, 640, 256);
    gl.useProgram(sky);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  gl.deleteFramebuffer(target);
  gl.deleteProgram(sky);
  if (!complete) { release(); return; }
  gl.useProgram(program);
  const channels = gl.getUniformLocation(program,"channels");
  const pointer = gl.getUniformLocation(program,"pointer");
  const seconds = gl.getUniformLocation(program,"seconds");
  function resize() {
    const { width, height } = canvas.getBoundingClientRect();
    if (!gl || !width || !height) return;
    const scale = Math.min(1, Math.sqrt(320000 / (width * height)));
    canvas.width = Math.max(1, Math.floor(width*scale));
    canvas.height = Math.max(1, Math.floor(height*scale));
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.uniform1f(channels, width/16);
  }
  const observer = new ResizeObserver(resize);
  observer.observe(canvas);
  let targetX = 0, targetY = 0, x = 0, y = 0;
  function move(event: PointerEvent) {
    if (event.pointerType === "touch") return;
    const rect = banner.getBoundingClientRect();
    targetX = (event.clientX - rect.left) / rect.width - 0.5;
    targetY = (event.clientY - rect.top) / rect.height - 0.5;
  }
  function reset() { targetX = 0; targetY = 0; }
  banner.addEventListener("pointermove", move, {passive:true});
  banner.addEventListener("pointerleave", reset);

  let frame = 0, last = 0, elapsed = 0;
  function draw(now: number) {
    frame = requestAnimationFrame(draw);
    if (!gl || now-last < 1000/30 - 0.5) return;
    const dt = last ? Math.min((now-last)/1000, 0.1) : 1/30;
    last = now;
    elapsed += dt;
    const follow = 1-Math.exp(-dt/0.45);
    x += (targetX-x)*follow;
    y += (targetY-y)*follow;
    gl.uniform2f(pointer,x,y);
    gl.uniform1f(seconds,elapsed);
    gl.drawArrays(gl.TRIANGLES,0,3);
    if (!canvas.hasAttribute("data-ready")) canvas.dataset.ready = "";
  }
  function pause() { cancelAnimationFrame(frame); frame = 0; last = 0; }
  resize();
  return {
    start() { if (!frame) frame = requestAnimationFrame(draw); },
    pause,
    dispose() {
      pause();
      observer.disconnect();
      banner.removeEventListener("pointermove",move);
      banner.removeEventListener("pointerleave",reset);
      release();
    },
  };
}
