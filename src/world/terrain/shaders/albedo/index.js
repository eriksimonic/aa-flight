import { ALBEDO_BASE } from './base.glsl.js';
import { ALBEDO_ORTHO } from './ortho.glsl.js';
import { ALBEDO_FOREST } from './forest.glsl.js';
import { ALBEDO_ROADS } from './roads.glsl.js';
import { ALBEDO_OPEN_LAND } from './open_land.glsl.js';
import { ALBEDO_LANDUSE } from './landuse.glsl.js';
import { ALBEDO_KARST_CITY } from './karst_city.glsl.js';

// Albedo / micro-roughness pass, injected right after <color_fragment>.
// Split in two so the Texture Lab preview (texlab_preview.glsl.js) can sit
// between them; DETAIL_ALBEDO is still the byte-identical concatenation.
export const DETAIL_ALBEDO_PRE = ALBEDO_BASE + ALBEDO_ORTHO + ALBEDO_FOREST + ALBEDO_ROADS;
export const DETAIL_ALBEDO_POST = ALBEDO_OPEN_LAND + ALBEDO_LANDUSE + ALBEDO_KARST_CITY;
export const DETAIL_ALBEDO = DETAIL_ALBEDO_PRE + DETAIL_ALBEDO_POST;
