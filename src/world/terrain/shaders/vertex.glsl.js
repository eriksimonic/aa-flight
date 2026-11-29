// Vertex prologue: world-position varying declaration.
export const DETAIL_VERTEX_PARS = /* glsl */`
varying vec3 vTerrWorld;
`;

// Vertex main() snippet: writes the world-position varying.
export const DETAIL_VERTEX_MAIN = /* glsl */`
  vTerrWorld = ( modelMatrix * vec4( transformed, 1.0 ) ).xyz;
`;
