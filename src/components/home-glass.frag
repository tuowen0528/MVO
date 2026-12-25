#version 300 es
precision highp float;
uniform sampler2D scene;
uniform vec2 viewport;
uniform float density;
uniform float night;
uniform vec4 rect;
uniform vec2 light;
uniform float lift;
uniform int material; // tools, new, open, projects
uniform vec4 selection; // row center Y, half-height, opacity, velocity stretch
out vec4 pixel;

struct Surface {
  float depth;
  vec2 edge;
  vec3 normal;
};

Surface surface(vec2 p, vec2 extent, float radius, float bevel) {
  vec2 q = abs(p) - extent + radius;
  float depth = radius - length(max(q, 0.)) - min(max(q.x, q.y), 0.);
  vec2 axis = q.x > q.y ? vec2(1., 0.) : vec2(0., 1.);
  vec2 edge = sign(p) * (max(q.x, q.y) > 0. ? normalize(max(q, 0.)) : axis);
  float slope = pow(clamp(1. - depth / bevel, 0., 1.), 1.45);
  return Surface(depth, edge, vec3(edge * slope, sqrt(1. - slope * slope)));
}

// Back-project each wavelength through a convex interface onto the scene.
// All distances, including the gap between two panes, are in CSS pixels.
vec2 travel(vec3 normal, float index, float gap) {
  vec3 ray = refract(vec3(0., 0., -1.), normal, 1. / index);
  return gap * ray.xy / -ray.z;
}

vec3 transmit(vec2 point, Surface glass, float gap, float blur) {
  vec2 imageSize = vec2(textureSize(scene, 0));
  vec2 scale = viewport / imageSize;
  vec2 cover = imageSize * max(scale.x, scale.y);
  vec2 origin = vec2((cover.x - viewport.x) * .5, 0.);
  vec2 uv = (point * density + origin) / cover;
  vec2 pixelSize = density / cover;
  float lod = max(0., log2(blur * pixelSize.x * imageSize.x));
  // A ray perpendicular to the plane has exactly zero lateral offset.
  if (all(equal(glass.normal.xy, vec2(0.)))) return textureLod(scene, uv, lod).rgb;
  vec3 c = textureLod(scene, uv + travel(glass.normal, 1.49, gap) * pixelSize, lod).rgb;
  if (glass.normal.z < .9999) {
    c.r = textureLod(scene, uv + travel(glass.normal, 1.47, gap) * pixelSize, lod).r;
    c.b = textureLod(scene, uv + travel(glass.normal, 1.52, gap) * pixelSize, lod).b;
  }
  return c;
}

float shine(Surface glass, vec2 delta, float reach) {
  float nearLight = 1. - smoothstep(0., reach, length(delta));
  // For a flat interior both rim and slope are zero.
  if (glass.normal.z == 1. && glass.depth >= 1.35) return .44 * .038 + nearLight * .047;
  vec2 sun = vec2(-.53, -.85);
  vec2 direction = normalize(sun + nearLight * delta * .026);
  float alignment = dot(glass.edge, direction);
  float rim = 1. - smoothstep(.1, 1.35, glass.depth);
  float fresnel = .038 + .962 * pow(1. - glass.normal.z, 5.);
  float specular = pow(abs(alignment), 6.) * (.26 + nearLight * .46);
  float caustic = max(0., -dot(glass.edge, sun)) * smoothstep(0., 3., glass.depth);
  return rim * (.24 + specular + .11 * alignment) + .44 * fresnel
    + (1. - glass.normal.z) * (specular + .45 * caustic) + nearLight * .047;
}

void main() {
  vec2 p = vec2(gl_FragCoord.x, viewport.y - gl_FragCoord.y) / density;
  vec2 halfSize = rect.zw * .5;
  vec2 local = p - rect.xy - halfSize;
  bool panel = material == 3;
  // Away from rounded corners and the bevel all downstream depth terms
  // are saturated. Skip the normal calculation there, preserving row optics.
  bool flatPanel = panel && all(greaterThanEqual(halfSize - abs(local), vec2(34.)));
  Surface glass;
  if (flatPanel) glass = Surface(34., vec2(0.), vec3(0., 0., 1.));
  else glass = surface(local, halfSize, panel ? 34. : halfSize.y, panel ? 19. : 7. + lift * 2.);
  if (glass.depth < -.6) discard;

  vec2 delta = light - p;
  vec2 gaze = clamp((light - rect.xy - halfSize) / halfSize, -1., 1.);
  if (light.x < 0.) gaze = vec2(0.);
  vec2 sampleAt = p - local * (panel ? .032 : .065 + .034 * lift);
  sampleAt += gaze * (panel ? 5.5 : 1.6);
  float row = 0., rowLight = 0.;
  if (panel && selection.z > .001 && abs(p.y - selection.x) <= selection.y + .6) {
    // A thinner lens over the main pane. Offset the incoming ray before
    // sampling the scene, keeping labels in the crisp DOM foreground.
    vec2 pos = vec2(local.x, p.y - selection.x);
    vec2 size = vec2(halfSize.x - (rect.z < 480. ? 7. : 16.) + selection.w, selection.y);
    Surface pill = surface(pos, size, min(19., size.y), 9.);
    row = selection.z * smoothstep(-.6, .6, pill.depth);
    sampleAt += row * (travel(pill.normal, 1.49, 22.) - pos * vec2(.024, .11));
    rowLight = row * shine(pill, delta, 165.);
  }

  float core = smoothstep(1., panel ? 19. : 6., glass.depth);
  float blur = mix(.76, panel ? 4.8 - row * 3.2 : 2.3, core);
  float gap = panel ? 64. + 9. * gaze.y : 31. + 12. * lift;
  vec3 color = transmit(sampleAt, glass, gap, blur) * mix(1., .537, night);
  vec3 tint = vec3(.018, .067, .128);
  float amount = .49;
  if (panel) {
    // Compress bright snow locally rather than flattening the whole lake.
    float luma = dot(color, vec3(.21, .72, .07));
    amount = mix(.28, .64, smoothstep(.18, .88, luma)) + .07 * night;
    color = mix(vec3(luma), color, 1.1);
  } else if (material == 0) {
    tint = mix(vec3(1.), tint, night);
    amount = mix(.31, .57, night);
  } else if (material == 1) {
    tint = vec3(1.);
    amount = .87;
  }
  color = mix(color, tint, amount * mix(.16, 1., core));
  float highlight = shine(glass, delta, panel ? 320. : 180.) + .028 * lift;
  color = mix(color, vec3(.96, .985, 1.), clamp(highlight + .66 * rowLight + .074 * row, 0., 1.));
  float alpha = smoothstep(-.5, .5, glass.depth);
  pixel = vec4(color * alpha, alpha);
}
