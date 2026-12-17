#version 300 es
precision highp float;
in vec2 uv;
out vec4 pixel;
uniform sampler2D daylight;
uniform vec2 pointer;
uniform float channels;
uniform float seconds;

const float ior = 1.58;
const float thickness = .008;
const float gap = .28;
const float tau = 6.2831853;

vec3 lightAt(vec2 p) { return texture(daylight, (p-.5)/1.48+.5).rgb; }

void main() {
  // Only the observer and illumination move. Rib spacing is in CSS pixels.
  float phase = uv.x*channels;
  float x = fract(phase+.5)-.5;
  float footprint = max(.001, fwidth(phase));
  float rib = 1.-smoothstep(max(0.,.05-footprint), .05+footprint, abs(x));
  float g = x/.08;
  float lens = sin(tau*phase);
  float slope = .17*lens + .64*g*exp(-.5*g*g);
  vec3 normal = normalize(vec3(-slope,0.,1.));
  vec3 front = normalize(vec3(-slope*.22,0.,1.));
  vec3 view = normalize(vec3((.5-uv)*vec2(.12,.055) + pointer*vec2(.38,.22),1.));
  vec3 inner = refract(-view,normal,1./ior);
  vec3 outer = refract(inner,vec3(0.,0.,1.),ior);
  bool transmitted = outer.z < -.01;
  if (!transmitted) outer = -view;
  vec2 hit = uv + inner.xy*thickness/max(-inner.z,.12) + outer.xy*gap/max(-outer.z,.12);
  // A cylindrical face focuses grazing light at different heights across
  // the channel. Its periodic profile stays registered with the fixed ribs.
  hit.y += .06*(1.-cos(tau*phase))*(.55+.45*sin(8.*uv.x+2.6*uv.y));
  // The distant canopy drifts behind stationary ribs. Opposing vertical
  // phases keep bright and dark areas moving at different speeds.
  hit += vec2(.085*sin(seconds*.29), .095*(sin(seconds*.34+2.2*uv.x)-sin(2.2*uv.x)));
  hit += pointer * vec2(-.105,-.075);

  // Fixed elliptical quadrature on the prefiltered daylight field: broad
  // across the ribs and narrow along them, with no temporal sampling noise.
  vec2 r = vec2(.020,.003)*(1.+1.8*rib);
  vec3 light = .40*lightAt(hit);
  light += .19*(lightAt(hit+vec2(.53*r.x,.48*r.y))+lightAt(hit-vec2(.53*r.x,.48*r.y)));
  light += .11*(lightAt(hit+vec2(r.x,-.62*r.y))+lightAt(hit-vec2(r.x,-.62*r.y)));
  light *= exp(-vec3(.036,.024,.12)*(1.+1.8*rib)/max(-inner.z,.2));
  light *= 1.-.14*rib;

  vec3 reflected = reflect(-view,front);
  vec2 q = reflected.xy/max(reflected.z,.15);
  float reflectedEdge = (q.x+.32*q.y-.07)/.028;
  float strip = exp(-reflectedEdge*reflectedEdge);
  float skylight = exp(-dot((uv-vec2(.34,-.03))/vec2(.28,.78),(uv-vec2(.34,-.03))/vec2(.28,.78)));
  vec3 reflection = vec3(.055,.087,.054) + vec3(1.,.94,.61)*strip*(.32+2.4*skylight);
  float f0 = pow((ior-1.)/(ior+1.),2.);
  float fresnel = f0 + (1.-f0)*pow(1.-clamp(dot(view,front),0.,1.),5.);
  vec3 color = mix(light,reflection,transmitted ? fresnel : 1.);

  pixel = vec4(clamp(1.055*pow(max(color,0.),vec3(1./2.4))-.055,0.,1.),1.);
}
