#version 300 es
precision highp float;
in vec2 uv;
out vec4 pixel;

float pool(vec2 p, vec2 centre, vec2 radii) {
  vec2 d = (p - centre) / radii;
  return exp(-dot(d, d));
}

// The virtual scene behind the sheet, baked once in linear light. The border
// gives the refracted rays room outside the visible frame during parallax.
void main() {
  vec2 p = (vec2(uv.x, 1.-uv.y) - .5) * 1.48 + .5;
  float sun = pool(p, vec2(.315, -.10), vec2(.14,.56));
  float canopy = pool(p, vec2(.56,.42), vec2(.35,.50));
  float leaf = sin(12.*p.x+6.*p.y+1.6*sin(9.*p.x-2.3*p.y));
  leaf += .39*sin(31.*p.x-6.3*p.y) + .21*sin(39.*p.x+12.*p.y);
  float rim = exp(-10.*abs(leaf+.08));
  float sunbeam = p.y - (.66 + .14*sin(7.*p.x) - .27*p.x);
  float lux = 1.50*sun + canopy*(.22+.61*smoothstep(-.65,.65,leaf)+.29*rim);
  lux += .34*exp(-abs(sunbeam)*12.)*pool(p,vec2(.58,.53),vec2(.30,.60));
  lux += .09*canopy*sin(19.*p.x+8.4*p.y+.7*sin(18.*p.y-7.*p.x));
  lux += .30*pool(p,vec2(.8,.07),vec2(.17,.55));
  vec3 color = mix(vec3(.003,.011,.006),vec3(.074,.115,.019),smoothstep(.0,.36,lux));
  color = mix(color,vec3(.56,.53,.065),smoothstep(.3,.78,lux));
  color = mix(color,vec3(.93,.85,.40),smoothstep(.67,1.05,lux));
  color = mix(color,vec3(1.,.99,.84),smoothstep(.9,1.32,lux));
  pixel = vec4(color,1.);
}
