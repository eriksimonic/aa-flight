# Issue tracker — every user report (F8 annotations + chat)

Rules (see `AGENTS.md`): every new annotation or chat report gets an entry here the moment it arrives.
Status flow: OPEN → IN-PROGRESS (worker) → LANDED-UNVERIFIED (commit on main) → CLOSED (commit on main AND verified by
shot/test/measurement, how verified written in the entry). Partial fixes stay OPEN with **Gaps** filled in.
Entry format: Source · User said (verbatim) · Where · Expected · Status · Evidence · Gaps.
Initial audit 2026-11-30 (annotation entries I-A**, chat entries I-C**; I-C12..17 duplicate I-A29/A25/A24/A28/A27 — the
I-A entry is canonical).

# Part A — F8 annotations

# Issues from user annotations: audit against main (task i1)

Scope: all annotation dirs in `.temp/annotations/` (**42 dirs found, not the 44 in the brief**; all 42 read). Commits checked by subject against `git log --since=2026-11-29` on main (HEAD e42ce92). Reports in `.temp/tasks/*.md` read where they bear on the status. Diffs were NOT re-read for every commit: where a status is LANDED-UNVERIFIED, the commit subject is the only evidence and the diff still needs a look. Chat-sourced items are not in this audit (annotations only) except where the ledger links them.

Status counts: 14 LANDED-UNVERIFIED, 15 OPEN, 1 IN-PROGRESS, 0 CLOSED (no entry has a main commit plus a measured verification that covers every mark).

---

### I-A01 Mountain cast shadows
- Source: annotation 20261130-175314-jcl (2026-11-30 17:53) | "casting shadows from the mountains"
- User said: "casting shadows from the mountains"
- Where: Čepovan / Gorenja Trebuša (jcl, 2 marks)
- Expected: Terrain should cast real shadows from surrounding mountains.
- Status: LANDED-UNVERIFIED (c3445df, 26623c2)
- Evidence: c3445df "real mountain shadows via CPU horizon sweep around the camera"; 26623c2 tunes the CPU budget to 1.5 ms/frame and adds a terrain shadow test to `npm test`. Both are on main.
- Gaps: no before/after shot for the jcl view in the reports. Mark 1 of jcl ("river width is wrong") is a river issue, tracked as I-A02.

### I-A02 Rivers too wide or not rendered
- Source: annotations 20261130-175314-jcl (mark 1), 20261130-175715-9we (2026-11-30 17:57), 20261130-180258-xkh (2026-11-30 18:02)
- User said: "rvers to wide" (9we, Trtnik/Podbrdo); "not rendered river or to wide river." (xkh, Oleis/Orsaria); "river width is wrong" (jcl mark 1, Čepovan)
- Where: Trtnik/Podbrdo; Oleis/Orsaria (Natisone, IT); Čepovan
- Expected: Rivers drawn at real widths and present where they exist, including the Natisone.
- User guidance (chat 2026-11-30): "r3 si not only for soča, this is genral gudance for all rivers.." — the water/gravel/stream shading fix must hold for EVERY river and stream (Soča, Vipava, Hubelj, Idrijca, Natisone, Isonzo lower course, Trtnik/Čepovan streams), not just Tolmin. Verification must cover all of them.
- Status: OPEN — b0fb0da re-baked all rivers/named+long streams/riverbanks (data verified); 00e39a4 (r3c) narrower foam gate, gravel mix 0.5→0.15, bank band 1.2–4.5 m for ALL rivers — Soča/Tolmin + Vipava shots show a subtle improvement, no regression. Natisone pale band still open → follow-up worker (river mask coverage). | r4 (70a3567, partial): Natisone lies outside the HD river box (x>-25000); the regional tier (91 m texels) cannot resolve its ~25 m channel, so it reads as a pale gravel band. Landed: regional texel divisor 1023→1535 and gravel bank only on resolvable channels — NOT visible (diff ≈ noise). Real fix needs a bake (extend HD box west or min-width in regional rasteriser) → pending r4b (Opus) once main's uncommitted re-bakes are settled.
- Evidence: 01ed683 "real river widths stored without texel inflation, thin streams drawn as energy-conserving lines" is the main fix for widths. `.temp/tasks/ledger.md` shows r1 (xkh) as OPEN, "was dropped". No r1 report exists in `.temp/tasks/`, so the Natisone case was never checked.
- Gaps: Natisone (xkh) not rendered: unchecked. Trtnik/Čepovan widths: unchecked against the new widths. Needs a shot of the xkh and 9we views.

### I-A03 River colour and black patches
- Source: annotation 20261130-180401-c2s (2026-11-30 18:04); also 20261130-180258-xkh mark 3
- User said: "2. almost correctly rendered river, but needs color adjustmant. 3. black patchers, this is not correct."
- Where: Selo / Batuje (c2s, 3 marks); Vipava valley (ledger)
- Expected: river colour matches the photo; no black patches on rivers.
- Status: OPEN
- Evidence: 92cf41c "photo-tinted river colour" addresses mark 2 (colour). Ledger shows c2s as "landed 92cf41c"; r1 checks it (OPEN).
- Gaps: mark 3 (black patches) has no commit that names it. Colour fix not verified visually.

### I-A04 Vegetation texture in riverbeds
- Source: annotation 20261130-175755-t7d (2026-11-30 17:57) | "texture in the rover bed as a vegetation.."
- User said: "texture in the rover bed as a vegetation.."
- Where: Modrejce / Poljubinj (t7d, 2 marks)
- Expected: Riverbeds should read as gravel/water, not vegetation.
- Status: OPEN
- Evidence: none found. The river commits (01ed683, 92cf41c) do not mention vegetation or the riverbed.
- Gaps: both marks unaddressed.

### I-A05 Roads blended with satellite data
- Source: annotation 20261130-175412-51p (2026-11-30 17:54) | "roas must be a blend of satalite data and our roads implementaion"
- User said: "roas must be a blend of satalite data and our roads implementaion"; marks "black road ok" and "no road, satalite texture"
- Where: Logatec / Kalce (51p)
- Expected: Roads are a blend of the satellite texture and the roads model, so roads appear where the photo shows them.
- Status: LANDED-UNVERIFIED (a03bedf)
- Evidence: a03bedf "blend baked asphalt with the satellite photo instead of painting over it". Matches the request in intent.
- Gaps: "no road, satellite texture" mark (road absent in model) is not checked by any commit.

### I-A06 Texture filtering, jagged look
- Source: annotation 20261130-175535-mca (2026-11-30 17:55) | "texture filtering what woudl make less jagged"
- User said: "texture filtering what woudl make less jagged"
- Where: Ajdovščina (mca)
- Expected: Less aliasing and jaggies on textures at distance.
- Status: OPEN
- Evidence: 9c5e41e "native render scale, lens supersampling, thresholded FXAA + CAS" is related but is not texture filtering. Nothing names texture mip or anisotropic filtering.
- Gaps: texture filtering not addressed explicitly. Needs a check of mip/anisotropy settings.

### I-A07 Trees above 1500 m and on white slopes
- Source: annotation 20261130-175616-yge (2026-11-30 17:56) | "tress above 1500m elevation not realy a thing. or on a white slopes."
- User said: "tress above 1500m elevation not realy a thing. or on a white slopes."
- Where: Rut / Lisec (yge)
- Expected: No trees above the treeline (~1500 m); none on snow-covered slopes.
- Status: LANDED-UNVERIFIED (793e05d)
- Evidence: 793e05d "treeline (conifers thin out 1350-1550 m, broadleaf ends ~1300 m)". Constants TREELINE_START_M 1350, TREELINE_END_M 1550 (`.temp/tasks/fix_d_treeline.md`).
- Gaps: "white slopes" (snow) is not addressed; no commit mentions snow.

### I-A08 Missing towns and quarry detail
- Source: annotation 20261130-180005-iw3 (2026-11-30 18:00) | "missing town, quory details, of we can inferr."
- User said: "missing town, quory details, of we can inferr."
- Where: Dragovica / Anhovo (iw3, 2 marks)
- Expected: Missing towns appear; quarry detail is inferred from data where possible.
- Status: OPEN
- Evidence: a520db6 "Buildings + town streets baked over the whole theatre area (664k footprints, was 280k in named towns only)" covers the missing-town part, probably.
- Gaps: quarry detail not addressed. Town coverage at Dragovica not checked.

### I-A09 Cloud artefacts in satellite data
- Source: annotation 20261130-180051-q9z (2026-11-30 18:00) | "artifact in satalite data as couds ware apssing over."
- User said: "artifact in satalite data as couds ware apssing over."
- Where: Golo Brdo (q9z)
- Expected: Cloud shadows/patches baked into the satellite ortho are removed.
- Status: LANDED-UNVERIFIED (95ab70d)
- Evidence: 95ab70d "clean seams and cloud patches in ortho tiles (clean_ortho_tiles.py), re-baked tiles".
- Gaps: no before/after shot at Golo Brdo in the reports.

### I-A10 Cultivated land looks like a repeated pattern; low-res data
- Source: annotation 20261130-180153-176 (2026-11-30 18:01) | "low res data, can we fix this with some textures for cultivated ares should not look like a repeted landscae."
- User said: "low res data, can we fix this with some textures for cultivated ares should not look like a repeted landscae."
- Where: Firmano (176, 2 marks)
- Expected: Farmland varies per field and does not look tiled. Low-res data is handled with textures.
- Status: LANDED-UNVERIFIED (ae4ec1f, bb7cec2)
- Evidence: ae4ec1f "per-parcel tone and furrow variation on farmland"; bb7cec2 band-limits the row/furrow patterns (moire fix).
- Gaps: "low res data" part is not addressed by these commits. Verification not in the reports.

### I-A11 Rendering defects and green blob
- Source: annotation 20261130-180231-bvi (2026-11-30 18:02) | "defects in rendering and what is tis green blob?>"
- User said: "defects in rendering and what is tis green blob?>"
- Where: Cividale del Friuli (bvi, 4 marks)
- Expected: Explanation or fix for the green blob and the rendering defects.
- Status: OPEN
- Evidence: none. No report in `.temp/tasks/` covers Cividale.
- Gaps: all 4 marks unchecked. Needs a view of bvi annotated.png.

### I-A12 Roads missing, wrong or distorted near Nanos / Podnanos
- Source: annotation 20261130-181901-1n2 (2026-11-30 18:19) | "bad texture"; annotation 20261130-181922-2sh (2026-11-30 18:19) | "mising, wrong or distoreted roads"
- User said: "bad texture" (1n2, Nanos); "mising, wrong or distoreted roads" (2sh, 6 marks, Podnanos/Nanos)
- Where: Podnanos / Nanos / Razdrto
- Expected: Roads present and aligned with the photo; texture not bad.
- Status: OPEN
- Evidence: `.temp/tasks/d_roads_nanos.report.md` diagnosed the trunk road drawn 30–50 m off from the photo road (misaligned). No fix commit targets this. b39ef3b and d72cb76 touch road widths and bridges, not alignment.
- Gaps: alignment is the cause found and not fixed. "bad texture" (1n2) not addressed.

### I-A13 Airfield wrongly positioned (LJAJ)
- Source: annotation 20261130-180637-8qa (2026-11-30 18:06) | "1,2 airfeald wrongly positioned."
- User said: "1,2 airfeald wrongly positioned."
- Where: Ajdovščina (8qa, 2 marks)
- Expected: Both airfield marks sit at the real field position.
- Status: LANDED-UNVERIFIED (ccfa66f)
- Evidence: ccfa66f "LJAJ/LJPO/LJDI as grass strips from theatre config ..., LJAJ position/heading fixed". `.temp/tasks/fix_l2_airfield_runtime.md` records LJAJ moved from (-450,-130) to (-22.8,-176).
- Gaps: mark 2 (LJPO / second airfield) not separately confirmed.

### I-A14 Airfield furniture on the highway and in town
- Source: annotation 20261130-182327-sm0 (2026-11-30 18:23) | "the airfield is till tower on the higway, hangars in the middle of town.."
- User said: "the airfield is till tower on the higway, hangars in the middle of town.."
- Where: Ajdovščina (sm0, 2 marks at world (-39,265) and (-206,403))
- Expected: Tower, terminal and hangars sit on the airfield, not on the highway or in town.
- Status: LANDED-UNVERIFIED (edd6e2e)
- Evidence: edd6e2e "Airports: airfield furniture layout". `.temp/tasks/l3_airfield_furniture.md` identified the cause (fixed offsets from runway). Whether the layout follows the runway was not checked in a shot.
- Gaps: no shot confirms the tower is off the H4 and the hangars are off the town.

### I-A15 Trees rendered from far away: wasteful
- Source: annotation 20261130-180715-qy5 (2026-11-30 18:07) | "nosense to render small trees from such distance bump map is doing great"; annotation 20261130-181648-kac (2026-11-30 18:16) | "trees rendered from this distance waste of comute..."
- User said: "nosense to render small trees from such distance bump map is doing great" (qy5, Stomaž); "trees rendered from this distance waste of comute..." (kac, Vipava)
- Where: Stomaž; Vipava
- Expected: Small distant trees are not drawn as 3D; terrain shading carries forest at distance. Performance cost avoided.
- Status: LANDED-UNVERIFIED (d078337, 13c748c)
- Evidence: d078337 fades 3D trees by projected size; 13c748c fades them fully under 4 px. e26bc53 (cap at 5.2 km) was reverted by 6f4ac04, so no distance cap remains.
- Gaps: the performance benefit is not measured in the reports. The reverted cap means trees beyond 5.2 km may still be built.

### I-A16 Highway lanes and road colour
- Source: annotation 20261130-180601-7up (2026-11-30 18:06) | "higway ridge there is a bridge but no two lane, it needs to be infered from the street width and te color is to dark, depends on time of day"
- User said: "higway ridge there is a bridge but no two lane, it needs to be infered from the street width and te color is to dark, depends on time of day"
- Where: Vipavski Križ (7up, 2 marks)
- Expected: Dual carriageways are inferred from street width. Road colour is correct for the time of day.
- Status: OPEN
- Evidence: b39ef3b "real carriageway widths, dual-carriageway split from width, lighter motorway asphalt" covers the lane split and the colour. Night road colour by time of day is not named in any commit.
- Gaps: the bridge over the highway at Vipavski Križ not checked. Time-of-day colour not addressed.

### I-A17 City lights too dim or missing in towns
- Source: annotation 20261130-180813-ma4 (2026-11-30 18:08) | "city lights to dimm I will add nother shot from lyoublana after this one."; annotation 20261130-181005-c9v (2026-11-30 18:10) | "no lights it should be more then that for a city"; annotation 20261130-181033-tso (2026-11-30 18:10) | "ljubalana no lights again"
- User said: "city lights to dimm ..." (ma4, Žapuže/Ajdovščina); "no lights it should be more then that for a city" (c9v, Stara vas); "ljubalana no lights again" (tso)
- Where: Žapuže / Ajdovščina; Stara vas; Ljubljana
- Expected: Towns and cities at night show clearly visible lights, Ljubljana included.
- Status: LANDED-UNVERIFIED (f75a87d, 1d2d01f, 23b3df2, cf70da2, 240e353)
- Evidence: f75a87d "brighter, distance-compensated city glow + lit streets"; 1d2d01f window lights and lamps; 23b3df2 lit town streets; cf70da2 lit streets from altitude; 240e353 volumetric town glow.
- Gaps: no Ljubljana shot in the reports (tso and the follow-up shot were never checked). Brightness is a judgement call the user has not confirmed.

### I-A18 Small villages and rural settlements not bright enough
- Source: annotation 20261130-183017-2c8 (2026-11-30 18:30) | "jsut a fiew small vilages under 200objects or rual setlemants are not so bright at night, this is not only for tthis 12 but for all the curretn and new"
- User said: "jsut a fiew small vilages under 200objects or rual setlemants are not so bright at night, this is not only for tthis 12 but for all the curretn and new"
- Where: 12 marks across the theatre
- Expected: Small and rural settlements are lit at night across the whole theatre.
- Status: OPEN
- Evidence: add4a8d "weight city-night bake by settlement size (small villages/rural dimmer)". This goes the other way for small villages: it makes them dimmer, not brighter. The note is ambiguous, so the direction is unconfirmed.
- Gaps: direction conflict with add4a8d must be settled with the user before this can be called done. All 12 marks unchecked.

### I-A19 Texture joining problem (Novi Svet)
- Source: annotation 20261130-181121-q0c (2026-11-30 18:11) | "texture joining problem"
- User said: "texture joining problem"
- Where: Novi Svet (q0c)
- Expected: Seams between texture tiles are invisible.
- Status: OPEN
- Evidence: 95ab70d "clean seams ... in ortho tiles" may cover it, but it was not checked at Novi Svet.
- Gaps: unverified. Needs a view of q0c.

### I-A20 Precise time setting (±1 h)
- Source: annotation 20261130-181218-am7 (2026-11-30 18:12) | "add a more precise tie setting no is +-1h"; chat (2nd) per ledger
- User said: "add a more precise tie setting no is +-1h"
- Where: global
- Expected: Time of day can be set to a precision finer than one hour.
- Status: IN-PROGRESS (t2). Ledger: d50cff2 landed, but the chat says the T overlay is not discoverable or working, so it was reopened.
- Evidence: 091a936 (Shift/Ctrl step 10/1 min, 5-minute sliders); d50cff2 (T opens exact entry). Ledger shows t2 IN-PROGRESS.
- Gaps: the user still cannot set precise time from the UI as they expect (slider above the Free Cam bar).

### I-A21 Moon phases and sun position from location and date
- Source: annotation 20261130-181311-h0o (2026-11-30 18:13) | "moon is always full, can we use the rotain caclualton to get the moon phases days and the current day sun position ragarding the location and the lenght of the day and night"
- User said: "moon is always full, can we use the rotain caclualton to get the moon phases days and the current day sun position ragarding the location and the lenght of the day and night"
- Where: global (sky pin)
- Expected: Moon phase from date; sun position and day length from location and date.
- Status: LANDED-UNVERIFIED (62447ec)
- Evidence: 62447ec "real sun/moon ephemeris for theatre location and date (moon phases, day length)". Also 9467e97 date-aware day parts.
- Gaps: moon phase not checked on a known date in a shot.

### I-A22 Stars as a static, correct map
- Source: annotation 20261130-181415-ccw (2026-11-30 18:14) | "stars can be a static map ... so we have always correct stars and first last stars at dusk and susnset"
- User said: "stars can be a static map ... so we have always correct stars and first last stars at dusk and susnset"
- Where: global (sky pin)
- Expected: Real star catalogue with correct sidereal positions; first and last stars visible at dusk and sunset.
- Status: LANDED-UNVERIFIED (48cc0bb, 6e04fe6)
- Evidence: 48cc0bb "BSC5 star catalogue (stars.bin) and StarField module"; 6e04fe6 wires it into the sky and replaces procedural stars.
- Gaps: dusk/dawn star visibility not checked in a shot.

### I-A23 Sharp city lights with haze spill
- Source: annotation 20261130-182630-fuz (2026-11-30 18:26) | "this still does not look correct, as the light are sharp in reality jsut the haze is soemthing that spils out..."
- User said: "this still does not look correct, as the light are sharp in reality jsut the haze is soemthing that spils out..."
- Where: Branik (fuz)
- Expected: Point lights stay sharp; haze glow spills out separately.
- Status: LANDED-UNVERIFIED (381b51f)
- Evidence: 381b51f "sharp point city lights with separate haze spill (citylights.glsl.js)". This matches the request.
- Gaps: no Branik before/after in the reports.

### I-A24 Trieste at night: black holes in the city
- Source: annotation 20261130-182856-i9a (2026-11-30 18:28) | "the look of a city at night light with some black holes, how can we make this looking like in real life."
- User said: "the look of a city at night light with some black holes, how can we make this looking like in real life."
- Where: Trieste (i9a, camera -4148,3110,19514, box centre -7467,26318)
- Expected: Trieste at night has no black holes inside the built-up area.
- Status: OPEN (partial)
- Evidence: 02c1598 (low sodium fallback on built-up land-use with no baked glow); a26a07a (raise far area/dark-pocket floors); 5134fd0 (far-facade glow). `.temp/tasks/n7.report.md` measured +1 to +2 luma in H3/H4/H5 and states "partial against target". The ledger says LANDED for 02c1598, but the n7 report does not support calling it done.
- Gaps: holes H3–H5 remain dim (+1–2 luma against a +4 target). H2 is open sea, so darkness there is correct.

### I-A25 Trieste "weird look" and distance mismatch
- Source: annotation 20261130-185407-wwy (2026-11-30 18:54) | "triste wierd look"; annotation 20261130-185448-ujv (2026-11-30 18:54) | "aha this is the problem as differen render on different distance"
- User said: "triste wierd look" (wwy, 18.7 km); "aha this is the problem as differen render on different distance" (ujv, ~4 km)
- Where: Trieste / Muggia (wwy camera -19697,14709,25529, box -8536,28817)
- Expected: The town looks the same at all distances; no hard blotches over rural land.
- Status: OPEN
- Evidence: `.temp/tasks/w1.report.md` diagnosed the cause: window/yard lights in `citylights.glsl.js:65-93` supply about 12 of the ~20 luma in the box, with a hard onset and no distance fade. No fix applied. `.temp/tasks/w3_distance_match.md` is the follow-up (w5, OPEN).
- Update 2026-11-30 20:xx:
  - The day/building part landed: 864656e (t2b) gives far boxes the colour, roof and shape of their OSM footprint (99.9 % matched).
  - Night part: w4/w5 measured the mean luma of the CORE patch at 2/4/9/13/18 km as 10.6/17.0/57.7/84.1/94.3. Far is ~5.5× brighter than near.
  - Cause: the distance ramps in sheen.glsl.js, `areaFloor` (~l.88, 0.25→0.95 over 4–18 km) and `aerialT` (~l.253).
  - w5 ran out of turns. Its partial citylights.glsl.js diff sits uncommitted in .temp/wt/w1: it fixes the expected-value disc radius at 3 m and adds a soft far density ramp.
  - Decision: near (4 km) is the reference. The ramps will be flattened as part of the f1 city-lights plan, which owns citylights/sheen.
- Gaps: the night distance mismatch is not fixed yet. The day part still needs a shot of the wwy/ujv views on main.

### I-A26 Distant and close ground colour and geometry disagree (Batuje, Žapuže)
- Source: annotation 20261130-183912-9cp (2026-11-30 18:39) | "the ditant and close gometry do not agree"; annotation 20261130-183929-350 (2026-11-30 18:39) | "see?"; annotation 20261130-183959-7w5 (2026-11-30 18:39) | "the distant colors do not agree with the close geometry"
- User said: "the ditant and close gometry do not agree" (9cp, Batuje); "see?" (350, same spot closer); "the distant colors do not agree with the close geometry" (7w5, Žapuže)
- Where: Batuje (9cp, 350); Žapuže (7w5, camera -2489,2436,-484, pin 1507,103,397)
- Expected: Close HD ortho and the far regional colour match; no visible seam between them.
- Status: OPEN (partial)
- Evidence: 0483bb1 "colour-match HD tiles to the regional tier (drop legacy HD reference), ±70 km tier defaults". `.temp/tasks/d_fix.report.md` shows the change (far mean diff up to 14 on zap_far_7w5) and that the blue channel is still clamped at the floor in 58.5% of cells. It asks for a decision on GAIN_MIN.
- Gaps: blue-channel clamp unresolved; the report asks the user to confirm far-view appearance.

### I-A27 Floating bridge over the H4 near Vipava
- Source: annotation 20261130-184949-737 (2026-11-30 18:49) | "bridge falyin over the ground.."
- User said: "bridge falyin over the ground.."
- Where: Vipava H4 viaduct (737)
- Expected: Bridge deck sits on its piers or ground, not floating.
- Status: LANDED-UNVERIFIED (e42ce92)
- Evidence: e42ce92 "lay low-clearance (<3 m, dry) bridge spans flush without piers; 40 m approach stubs in bridges-only mode". `.temp/tasks/b2.report.md` open items: stub count (7,421) and the flush change to hill spans alter the bridge network; "confirm before landing"; ramp code inert for land spans.
- Gaps: b2 asked for confirmation that the change is acceptable. No shot of the H4 viaduct in the reports.

### I-A28 Bright 3D buildings at night (Muggia / Caresana / Mattonaia)
- Source: annotation 20261130-185520-u0d (2026-11-30 18:55) | "bright 3d buildings eent at night"
- User said: "bright 3d buildings eent at night"
- Where: Muggia / Caresana / Mattonaia (u0d camera -10774,3457,26199, hdg 122, pitch -25, date 2026-12-17 06:05)
- Expected: Far footprint buildings are dark at night like real buildings.
- Status: OPEN
- Evidence: a8a0118 "drive far footprint material with sky/night uniforms". `.temp/tasks/k2.report.md` says the fix was applied and tested, but the noon acceptance criterion FAILED (mean diff 1.07, required < 0.2). `.temp/tasks/n6.report.md` states `footprint_city/system.js` never sets `uLightOn`/`uNight` on `farMaterial`, a pre-existing gap.
- Gaps: noon regression (1.07) not resolved in any report. farMaterial uniform gap is open. Night result not measured against the new commit.

### I-A29 Small light sources too bright and too wide
- Source: annotation 20261130-192539-ef3 (2026-11-30 19:25) | "the bridghtnes and radius of small light sources is to to widen, i am making anoder shot."; annotation 20261130-192602-t3b (2026-11-30 19:26) | "this does not look natural" (pitch -87)
- User said: "the bridghtnes and radius of small light sources is to to widen..." (ef3, Šebrelje/Stopnik, 5 marks); "this does not look natural" (t3b, pitch -87)
- Where: Šebrelje / Stopnik
- Expected: Small lights are less bright and narrower in radius.
- Status: LANDED-UNVERIFIED via I-A44 (49248ea removes the A1/E carpets and adds 5-15 m house pools). The Šebrelje/Stopnik marks were not re-shot.
- Evidence: `.temp/tasks/l1_small_lights.md` is the task brief. The ledger lists l1 as OPEN. 381b51f (sharp point lights) may affect radius but was not aimed at this.
- Gaps: all 5 marks and the t3b look unaddressed.

### I-A30 Annotator: distance from camera and persist F8 across reloads
- Source: annotation 20261130-183253-ls2 (2026-11-30 18:32) | "need to persist" (pin text: add distance from camera, persist F8 if UI restarts)
- User said: "can you add to this annotation tool distance from camera to the pin or element that I made, and if the UI restarts the F8 needs to persist"
- Where: global (annotator tool)
- Expected: Each mark shows its camera distance; F8 drafts survive a UI reload.
- Status: LANDED-UNVERIFIED (2eac1a4, be71e13)
- Evidence: 2eac1a4 "show camera distance per mark, persist F8 drafts across reloads". `.temp/tasks/u1_annotator_distance_persist.md` specifies the verification to be done.
- Gaps: persistence not verified in a browser reload in the reports.

### I-A31 Mission target: tank farm at Zaule/Mattonaia, draw distance 10 km
- Source: annotation 20261130-183101-vbq (2026-11-30 18:31) | "this can be a nice mission target, so 3d moredls needs to be added."; annotation 20261130-183203-qj8 (2026-11-30 18:32) | "they are alredy, soty but the render distance is to low ... we need at leas 10km render distance."
- User said: "this can be a nice mission target, so 3d moredls needs to be added." (vbq); "they are alredy, soty but the render distance is to low ... we need at leas 10km render distance." (qj8)
- Where: Mattonaia / Lacotišče / Zaule (Trieste); marked points (-3595,31203), (-3366,32178), (-4072,31587)
- Expected: Tank farm visible at 10 km from the aircraft.
- Status: LANDED-UNVERIFIED (6425e39)
- Evidence: 6425e39 "far landmark layer (1.8-14 km) so industrial tank farms render from 10 km". `.temp/tasks/t1_target_draw_distance.md` gives the t_10km test view, which requires the tanks to be visible. No result is recorded.
- Gaps: the 10 km shot in t1 was not recorded. 3D models were already there per the user, so no new models are needed.

### I-A32 City lights at dawn too bright
- Source: annotation 20261130-183806-bsk (2026-11-30 18:38) | "are the city lights at down to bright?"
- User said: "are the city lights at down to bright?"
- Where: Ajdovščina area, ~13.8 km from camera (box world -1055,125,2369)
- Expected: City lights fade properly toward sunrise and sunset.
- Status: LANDED-UNVERIFIED (615f119)
- Evidence: 615f119 "shared sky.lightLevel so city/building/terrain lights fade out by ~+6° sun at dawn". `.temp/tasks/n6.report.md` measured the lights reduce by +2° (mean diff 0.60 vs 0.128 at night). The +6° view shows mean diff 0.33 with no visible change; the residual is unexplained (cloud or time animation), no control render.
- Gaps: residual diff at +6° not confirmed as lights. Control render still needed.

---

### I-A33 Bled island has no ground
- Source: annotation 20261130-194539-6a3 (2026-11-30 18:45)
- User said: "bled isle has no ground."
- Where: Lake Bled, Blejski otok (world 15756,477,-52737; 46.36234, 14.09007)
- Expected: The island (with its church) stands on land above the lake surface, not floating in water.
- Status: CLOSED (11da051) — verified at Bled — b1: inner rings and closed natural=island / place=islet|island ways (≥100 m²) are kept as holes, keyhole-joined to the lake outer ring (1294 islands in 159 lakes/riverbanks), plus a full theater re-bake. Bled shot `.temp/shots/b1_after/bled_island_6a3.png`: the island is land with its church. Spot-check of other islands for keyhole seam artefacts → b1c (Haiku) running. | b1c done (`.temp/tasks/b1c.report.md`, shots `.temp/shots/b1c/`): no keyhole seams in lake689, lake829, riv680 render views; islands read as land.
- Evidence: root cause from code: scripts/bake_vipava_water.py drops inner rings of multipolygon lakes ("inner islands dropped, as for plain way lakes"), so the lake polygon fills over the island and the DEM is flattened under it.
- Gaps: riv680 sandbar (-47631,-25495) has a teal diamond + rectangle water patch inside the land — likely separate small OSM ponds drawn in the old turquoise lake colour (tie-in with I-A40 gap b, lake shader palette); riv675 view missed its island (inconclusive); keyhole() nearest-vertex bridge (bake_vipava_water.py:185-198) could cross concave outlines — not observed.

---

### I-A34 Lake Bled shoreline: lakeside road runs over the water, lake shape coarse
- Source: annotation 20261130-194619-jdi (2026-11-30 18:46)
- User said: "road is overflowing the watter, this data I dowt is from city maps isn such a bad shape.. or it is"
- Where: Lake Bled west/south-west shore (marks at world 16546,479,-52775 and 16938,479,-52957; 46.3627,14.1003 / 46.3643,14.1053)
- Expected: Water edge follows the real OSM shoreline; the lakeside road sits on land beside the water. Lake outline as precise as the map.
- Status: OPEN — queued as worker ls1 after b1 (same bake files)
- Evidence: shot shows the shoreline road drawn on top of water along the west shore, and a smoothed/blocky outline. Likely the lake mask/SDF raster resolution or texel inflation, or a road/water offset; to be diagnosed.
- Gaps: not diagnosed yet. Need to compare the OSM shoreline and road polylines with the rendered water edge at that spot. The fix must be generic (all lakes and shorelines).

---

### I-A35 Bridges dip to the ground mid-span or break (motorway viaduct at Moste/Žirovnica)
- Source: annotation 20261130-194747-8bf (2026-11-30 18:47)
- User said: "bridges sometimes gor under or are totaly broken, a bettr algorithem as start stop positn that are ok and then the offsset cant go to the ground sudenly"
- Where: A2 motorway viaduct near Moste / Žirovnica (world 18534,491,-57820; 46.40808, 14.12589); "sometimes", so many bridges
- Expected: The bridge deck profile is anchored at its two ends (abutments/approach road heights) and interpolated smoothly between them. It never follows the terrain mid-span or drops suddenly to the ground; no broken segments.
- Status: LANDED-UNVERIFIED (14b8545: adjacent bridge ways are merged into one run, so the deck is interpolated between the true abutments)
- Evidence: the shot shows the deck right of the marked box sagging. After br1, the 8bf view shows a continuous viaduct on piers (`.temp/shots/br1_after/`). and kinking down toward the valley floor.
- Gaps: a closed-loop crest (ways 9696/3206/3208) still sits 0.4–0.7 m above the terrain; runs need splitting where non-bridge roads attach. The Ajdovščina bridge view had no bridge in frame, and the it4 reference has not been shot. Related to I-A27 / I-C17 (floating bridges, e42ce92). The new algorithm must keep low bridges flush and avoid floating. Needs a before/after shot of 8bf plus the 737 H4 viaduct.
- Reference (positive): annotation 20261130-195210-it4 "nicel loking bridge". Camera 26851,997,-47586 hdg 52 pitch -26, bridge at world 27551,452,-47912 near Ljubno. This look must not regress; include it in the br1 after-shots.

### I-A36 City facades look copy-pasted (variety, weathering, colour palette)
- Source: annotation 20261130-194901-hac (2026-11-30 18:49)
- User said: "some more randomnes to city facades can be introduced so they are not so much a copy paste, we can add wetahering some citis have some more colerfull skycrapers sometimes we have extravagant colored ouses less often.. but more of groudn colors."
- Where: Blejska Dobrava / Jesenice area (world 16120,598,-58109; camera 17026,987,-57862 hdg 274 pitch -26); applies to all towns
- Expected: Per-building facade variation (tint, window pattern, weathering/grime), palette dominated by earthy ground colours, occasional colourful high-rises, rare extravagant-coloured houses, deterministic per building.
- Status: LANDED-UNVERIFIED — 1177927 (fv1b): extravagant house palette 6.5%, tall-tower accents 25%, window bay/pitch jitter, grime band + rain streaks (box LOD only). Gaps: weathering does NOT reach footprint-LOD walls (most town walls; needs footprint_city/material.js); worker judged the change subtle; no Ljubljana/Trieste view.
- Evidence: —
- Gaps: needs a before/after shot of the hac camera plus one city (Ljubljana / Trieste); must keep the living_vipava_test window-lighting substrings.

### I-A37 Alpine summits: grass patch where rock should be; slopes lack stony relief (Stol, Nanos)
- Source: annotation 20261130-195032-j83 (2026-11-30 18:50)
- User said: "1. wird grass lieke texture where stone should be / 2, 3 we can intrsuce a stone ish bump map to get this more mountain hill like this applies to nanos to"
- Where: Stol ridge above Žirovnica, ~2150 m (marks at world 22323,2160,-60388 [hut, green patch], 22210,2139,-60317, 22233,2171,-60613); also Nanos
- Expected: (1) No green lawn/clearing decal around a high-mountain hut. Above the tree line the ground stays rock/scree. (2,3) High, steep or bare slopes get a stony/rocky normal and albedo detail (bump) so they read as mountain rock rather than smooth sandy felt. The same applies to Nanos's karst plateau edges.
- Status: LANDED-UNVERIFIED (2c2f79c: yard lawn suppressed above 1500–1800 m; procedural stony albedo+bump on steep, high, bare slopes)
- Evidence: the annotated shot shows a smooth beige/pink summit with an oval green patch around the hut. In the rk1 after-shot (worktree `.temp/shots/rk1_after2/j83_stol_hut.png`) the green disc is gone and the slope has stony grain. Branik village diff is 0.018 (unchanged) and Nanos 0.031.
- Gaps: needs before/after shots of j83 plus a Nanos view, and a check that lowland villages keep their green surroundings.

### I-A38 Roads (incl. A2 motorway) disappear beyond ~1.5–2 km: not in the lower-resolution tiers
- Source: annotation 20261130-195137-ydo (2026-11-30 18:51)
- User said: "the roads I dont know if you did a rebake but well nto looking corect as they disaper so we did not bake them to the lowwer resolution tiles."
- Where: A2 motorway Radovljica → Mošnje (marks at 1.29 / 1.71 / 1.93 / 2.78 km from camera 21801,1088,-50733 hdg 104 pitch -16); all roads
- Expected: Roads stay visible continuously with distance, at least as a baked road line in the regional/lower-resolution terrain tiers, with no hard cut where the road mesh ends.
- Status: LANDED-UNVERIFIED — 0fb79e7 (rd3): the cause was the ortho photo-blend (phW) washing far roads into the photo colour; the blend now fades out at 1.5–2.6 km, so procedural asphalt keeps the road visible. Worker shot `rd3_after/annot_cam` shows the motorway continuous up the valley (rd1 SDF-floor attempt rejected; rd2 found no draw-range cause). Needs the user's confirmation in-game.
- Evidence: the shot shows the motorway sharp up to mark 4 at 1.29 km, faint at 1.7–1.9 km and gone by 2.8 km while the land-use remains.
- Gaps: needs before/after shots of ydo plus a far motorway view (Vipava valley H4/A1).

### I-A39 Colour seam between low-res and high-res terrain tiers (Kranj)
- Source: annotation 20261130-195337-jqj (2026-11-30 18:53)
- User said: "the transition betwen low and hig ress colors."
- Where: Kranj (box at world 37069,382,-40079, 1.57 km from camera 38269,1058,-39319 hdg 282 pitch -21); all terrain tier hand-offs
- Expected: The near (detail) and far (regional/ortho) tiers have the same mean colour on the same ground, and the tier boundary is invisible.
- Status: OPEN — worker cs1 IN-PROGRESS
- Evidence: the annotated shot shows cool green-grey near ground against warm orange/brown far ground, with a visible seam across the frame at ~1.3–1.6 km.
- Gaps: needs measured tier colour ratios before and after, plus shots of jqj, jqj+3 km and a rural view.

### I-A40 Sea/lagoon colour is Caribbean turquoise (Grado); jagged green slab offshore
- Source: annotation 20261130-195616-ra1 (2026-11-30 18:56)
- User said: "grad see see colors can be infered from satalite imaginaray so the wont look like a malidavas as grado are is very green. tihs is overal texture feal fix."
- Where: Grado / Marano lagoon and the Gulf of Trieste (camera -29741,4415,24516 hdg 309 pitch -44); slab at pins 1 and 5 (world -32110,1,21615 and -33254,1,23015)
- Expected: Water tint is derived from the satellite (ortho) colour, so it is murky green/olive-teal where the real water is, with no Maldives turquoise. The blocky dark-green slab with sawtooth edges on the sea is gone.
- Status: OPEN — sea1 attempt (ortho-ratio multiply) amplified cyan → reverted; found the "slab" is a real low spit (ortho olive), jagged edge = far-LOD sea-pinned vertices. sea2 (Haiku) STILL RUNNING (ortho-chroma target in water.glsl.js; spit edge). sea3 spec (`.temp/tasks/sea3_spec.md`, covers defects 1-4 below) runs next in worktree sea1 — on Opus if sea2 fails (rule: failed Haiku implementation → Opus). | UPDATE: sea2 FAILED (Grado still teal-grey — Beer-Lambert absorption pushes back to cyan; land colour leaked into shallow water at coast_trieste; sawtooth unchanged; disabling sea-pin did not change it) → escalated: sea3 on OPUS running (worktree sea1) covering defects 1-4. | UPDATE: sea3 ran out of 90 turns — left an uncommitted coast_sdf bake fix (far-field re-sign of mask blobs not connected to OSM coast: targets square islets + inland sea squares), no colour change, no after-shots. → sea4 (Opus continuation, 120 turns) running: verify coast fix, then colour (defect 1). | UPDATE: sea4 LANDED 7b483ba (coast SDF re-signs detached EMODnet shoals, shore distance clamped to OSM, ortho-fitted olive/blue-green palette in water.glsl.js). VERIFIED on main (`.temp/shots/sea4_main/{user_grado,annot_slab}.png` vs `.temp/tasks/sea3_user_view_main.png`): defect 1 turquoise → olive/green-grey FIXED; defect 2 square islets with foam rims GONE; defect 3 staircase marsh rectangles GONE; defect 4 spit sawtooth not visible at these views. Kept OPEN for the gaps below.
- Follow-up (chat 2026-11-30 ~20:05): "the grado are is stll no ok". The user's view on main (camera -39568.6,2344.2,24906.7 hdg 331 pitch -39; `.temp/tasks/sea3_user_view_main.png`) shows: (1) turquoise sea/lagoon; (2) square dark-green islets with rounded white foam rims offshore; (3) blocky staircase light-blue water rectangles over the marsh north of Grado; (4) plus the spit sawtooth from ra1.
- Evidence: the annotated shot shows saturated turquoise water and a staircase-edged green slab offshore.
- UPDATE: sea5 (Haiku) took no shots (dev server blocked); primary shot it (`.temp/shots/sea5_sbs/`, views `.temp/tasks/sea5_views.json` incl. grado_1km/piran/koper/open_gulf): lagoon ponds slate-blue→olive OK, open gulf bluer OK, Bled unchanged; near-shore blotches only softened; REGRESSION milky olive band in Piran shallows (olive override applies to all shallow water). → escalated sea5b (OPUS, same worktree) RUNNING.
- Gaps: (a) blotchy teal/blue sediment patches in the near-shore band (visible in both views); (b) lagoon/marsh ponds are still slate-blue: a different lake shader draws them, and they need the same ortho palette; (c) open sea slightly too green; (d) no shots yet of Grado from 1 km, Piran/Koper or the open Adriatic.
- UPDATE: sea5b (Opus) LANDED 836a43e (water.glsl.js only: blurred depth so near-shore sediment is smooth, parametric Isonzo plume, olive lagoon body). VERIFIED on main (`.temp/shots/sea5b_main_sea/`, side-by-sides `.temp/shots/sea5b_sbs2/`): (a) blotchy near-shore slab GONE (user_grado, annot_slab, grado_1km); (b) lagoon ponds slate-blue → olive-grey FIXED; Piran/Koper shallows clear blue-teal, the sea5 milky band GONE; (d) shot. Main vs worker after ≤0.35 mean (animation); inland day views unchanged (town_top 0.001, karst 0.12, `.temp/shots/sea5b_main_day_diff`). Shader baseline regenerated (terrain.material hash changed only).
- Status: CLOSED (836a43e, verified). Residual, not reported by the user: the Isonzo river channel itself is still teal; the plume is parametric, not derived from ortho.

### I-A41 Near roads look like flat black geometry strips; wedge gaps at joints
- Source: annotation 20261130-195723-hh9 (2026-11-30 18:57)
- User said: "the road look like they are geometry, do they need to be?"
- Where: Karst road near Krajna vas (world -7050,263,13227, 72 m from camera -7060,297,13289 hdg 5 pitch -27); all road ribbons
- Expected: Roads read as asphalt laid into the terrain (grey, grain, lit, soft shoulder), with no light wedge cracks at segment joints.
- Status: CLOSED (d20ce68) — rg1 (Haiku) answered the question: ground roads are already SDF-painted into the terrain (world.js:29 bridgesOnly); only bridges and approach stubs are geometry, and the black strip is one of those. Its ribbon fix failed: the wedges are still visible and roadnet_test broke. Escalated to **rg1b (Opus)** for the joint fix and the asphalt look. | rg1b LANDED d20ce68: the black strip was BuildingSystem town-street ribbons (street_ribbons.js), not RoadNetwork; joints now share one bisector cross-section (wedges gone), terrain-lit asphalt with procedural grain, roadnet 1/cos miter removed. Verified on the hh9 view: `.temp/shots/rg1b_landed/rg1b_after/annot_pin1.png` vs `rg1_before/` (no wedges, mid-grey instead of black); baseline views stayed within noise.
- Moiré/tile seam in the same view → I-A42 (tm1) and I-A39.
- Evidence: the annotated shot shows a uniform near-black ribbon with light triangular gaps at joints. The same view also shows a hard terrain tile seam and coarse striped field texture (moiré) — not yet assigned.
- Gaps: the terrain tile seam and field stripes in the hh9 view need their own worker (after cs1, which may cover the seam). Ribbon is still a bit darker/less warm than the photo-blended SDF road; junctions of 3+ streets keep square ends; hairpins >120° keep a tiny notch; gravel ribbons have no grain. Long term: move town streets to SDF paint.

### I-A42 Fields blurry/blocky with moiré stripes — use local image-gen textures
- Source: chat 2026-11-30 ("can we use image gen local llm to genrate textures for fields and similar areas to use them to be baked in?" / "can you set up it use docker contaire for it." / "and add docuemtnaion how to use it then") + annotation 20261130-200013-cyd (2026-11-30 19:00) "apply the texture gen here."
- Where: Karst plateau near Pliskovica / Krajna vas (pin world -7316,258,13178; camera -7020,1076,13196 hdg 258 pitch -70); also the field stripes in hh9 (I-A41 gap)
- Expected: crisp, natural field/meadow/vineyard/karst-grass detail baked from locally generated seamless textures; no moiré stripes.
- Annotation 20261130-233949-40i (2026-11-30 22:39): "can we try to use gen ai to genreate farm land textre?" Pen outline around the Podnanos valley fields (around world 8164,249,10712; camera 8630,1373,11377 hdg 293 pitch -70; 1.29 km from Podnanos). In the shot the fields are smeared ochre/olive strips with soft 20 m edges and no crop structure.
- Chat 2026-11-30: "the model will have better luck if it gets a bigger area as the source". fm1 img2img now uses 1/2/4 km ortho crops (36 px at 300 m carries nothing at 8.33 m/px) and compares a regional enhanced overlay against repeating tiles.
- Annotation 20261130-234639-ngm (22:46): "1234 plowed or ripe weed or similar / 5 still gren agroculture / we could use algoritimic flaten so we get geometry from fields and then fill them with generative ai content so tey look bigger and better, we could generate 50varins of this and use them". Marks near Podraga: 1 (5825,143,8873), 2 (6071,146,8906), 3 (5580,144,8688), 4 (5113,126,7743) ploughed/ripe; 5 (5823,150,9112) green crop.
  - Plan: fp1 (diagnosis/design) finds the parcel geometry source (OSM, cached Esri/ortho imagery segmentation, or the open RABA/GERK data, which needs a download), prototypes the extraction and designs the per-parcel fill (variant, orientation, class) that samples the generated tile array. fm1 produces the class candidates; about 50 variants per chosen prompt follow after the user's pick.
  - fp1 result (`.temp/tasks/fp1.report.md`, overlay `.temp/tasks/fp1/overlay_parcels.png`): OSM has no farmland polygons at the marks. The cached Esri z15 imagery (21k tiles, about 3.3 m/px, whole theatre) separates individual strips, and the prototype boundaries follow the real field edges. Ripe vs green classification is not calibrated yet (mark 2, ripe, came out green). Open datasets (MKGP RABA/GERK with crop codes, FVG LPIS) need a download and are the user's decision. fp2 (the parcel bake, calibrated on marks 1-5) is running.
- Status: OPEN — tg1 LANDED 40d0d60 (Docker SDXL generator tools/texgen + docs/features/43; generation verified: wheat_field_ripe 2 seeds, ~8 s/1024² tile, seamless). Queue (user "yes", 2026-11-30): after the I-C32/I-C33 tools land and the night lights are reviewed: tg1b, then T1/T2 bake, with Lab preview knobs as tunables and bakes delivered as review batches. Earlier: Texture Lab I-C30 (tx1) to assess tiles, then tg1b (img2img "enhance the real ortho" + free-prompt modes, per user: "we can use the real texture and instruct the gen to enahance it .. or describe what it should look like"). tg2 done (code-reading; `.temp/tasks/tg2.report.md`): moiré = row-pattern Nyquist fade too permissive (open_land.glsl.js:120-147, fragment_pars.glsl.js:247-249) → tm1 IN-PROGRESS. Integration plan T1 (bake tiles → 512² DataArrayTexture) + T2 (shader luminance overlay) waits for tg1 output. | tm1 landed e3754ff: hh9 diagonal/horizontal field stripes largely gone in worker shots; cyd not verified, close-range rows not verified. Docker image falcon-texgen built; first generation (wheat_field_ripe) running.
- Evidence: —
- Gaps: integration into the terrain shader + bake step is pending tg2's plan.


### I-A43 Clouds need work: plane shake + white radial streaks/smear when flying in/through clouds
- Source: annotation 20261130-202209-w9j (2026-11-30 19:22) "the plane shakes an those white strikes apera, this is somethign to do with the clouds, log tis as clouds need work" + annotation 20261130-202308-07e (19:23) "simial smear and defects when passing trought a cloud. note for later work"
- Where: cockpit view, fov 140, sunset. w9j: camera -11149,845,1549 hdg 256 pitch 36, jet 2763 ft / 297 kts, near the cloud base (box on sky). 07e: camera -12431,1864,1868 hdg 253 pitch 44, jet 6105 ft / 289 kts, inside a cloud.
- Expected: no camera/plane shake from cloud entry; no white radial streaks, dithered smear or blocky halos while inside or near clouds; cloud interior reads as smooth fog.
- Status: OPEN — deferred by the user ("note for later work"). Related to I-C22 (volumetric cloud redesign). Not started.
- Evidence: 07e shows strong radial streaks fanning out from the screen centre, plus a dithered/checkered noise pattern in the cloud interior, at fov 140 (likely raymarch step/jitter banding stretched by the wide FOV, or temporal reprojection smear). w9j shows wispy streaked cloud edges around the view centre. The "shake" may be cockpit turbulence tied to cloud density, or reprojection jitter — not yet diagnosed.
- Gaps: everything — diagnosis (cloud raymarch at wide FOV, temporal upscale/reprojection, turbulence shake source), then a fix.

### I-A44 Village night lights are wide flat orange ellipses — repeat of I-A29/I-C12
- Source: annotation 20261130-211302-2b1 (2026-11-30 20:13) | "did we do any fixes for this 1,2,3 his do not. 4. looks quite good"; chat 2026-11-30 | "i reorted this before. some light needs to be added to the houses but not at such radius."
- Where: night, free cam -2811,378,2296 hdg 96 pitch -7 fov 60. Marks 1-3 (bad): Velike Žablje/Vrtovče/Tevče, world (-1894,86,2612), (-1855,136,2875), (-1181,219,3263), 1.0-1.9 km. Mark 4 (good, keep): Ajdovščina lights at (-675,148,1426), 2.3 km.
- Expected: village houses get small, warm lights at the houses themselves (tight pools of metres to tens of metres, not ~150-300 m elliptical carpets); Ajdovščina keeps its current look.
- Status: CLOSED — LANDED 49248ea + VERIFIED on main. Cause: area-fill terms A1 (flat sodium urban fill) and E (skyglow) in `sheen.glsl.js` were drawn over the thresholded urban mask, and they are removed. New `src/world/buildings/house_lights.js` (HouseLights): porch bulb at floor+2.2 m plus a 5-15 m ground pool on each OSM house/apartment of the custom settlement. 78% of houses lit, range 4.5 km, cap 7000, night-only (hidden by day, no rebuild while level ≤0.02).
- Evidence: main night `.temp/shots/nl1_main_night/` matches worker `nl1c_after` (≤0.166). `velike_close`: distinct house points with small pools, no carpet. Main `nl1_main_day/night_ajdovscina`: villages are point clusters, and Ajdovščina keeps its street and point glow (mark 4). Day views vs `sea5b_main_day` are all ≤0.083 inland, so lights are invisible by day. Gate passed (wt_finish rc=0). Shader hashes: terrain-detail-v4 1fcdf03759ca→338c1130ccb7, plus house-light-bulbs a93e1329baf6 and house-light-pools 6ace4c2c1f10. Baseline refreshed, old kept as `.temp/shader_hashes_baseline.pre_nl1.txt`.
- Gaps: quay houses use the ground Y, not the quay Y. Fog extinction is unverified at dusk. Villages outside the OSM custom settlement get no house lights.

### I-A45 Night lights around Koper: refine good dots, fill unlit villages, distant depth
- Source: annotation 20261130-220203-04z (2026-11-30 22:02) | "1..3 realy nice and realsitic a smaller dot and more difusion would do a lot. 4..7 mising sam elights so not night effect is very rando, we can make a rule here rual small setelemnts light at houses and cross roads, thwon beside roads cross roas basicly a lot fo lights, distant view is nice but it need a bit of deth the texture can get a brighter dots so it we simulate the haze and lghts"
- Where: dusk/night, free cam -6528,1155,37037 hdg 211 pitch -27 fov 60, looking SW over the Koper hinterland.
  - Marks 1-3 (GOOD, refine): Vanganel/Prade/Bertoki, 2.5-4.4 km.
  - Marks 4-7 (BAD: no lights): Pobegi/Čežarji, 2.0-2.3 km.
  - Marks 8-12 (distant, "nice but needs depth"): Čentur, Boršt, Padna, 5.7-10.7 km.
- Expected:
  - (a) Marks 1-3: keep the look, but make the dots smaller with more soft diffusion around each.
  - (b) Marks 4-7: every settlement gets lights by rule. Rural/small settlements get lights at houses and at road crossings. Towns get lights along roads and at crossings, "basically a lot of lights". Today it looks random, with some settlements fully dark.
  - (c) Distant view (8-12): add depth, e.g. brighter dots in the far texture, simulating haze around the lights.
- Go-ahead (chat, 2026-11-30): "city town brightnes is brighter then vilage or small settelmant lats say palče has lights on cornes and fiew on the main road, ajdovcina has light at all cornes at houses and on all main road.." and "to overal look that we have now is good, but it needs a little tweaks."
  - Tier rule: towns are brighter than villages. A village (e.g. Plače, between Vipavski Križ and Ajdovščina at x -570 z 1370; user clarified 2026-11-30) gets lights at corners/crossings plus a few along the main road. A town (e.g. Ajdovščina) gets lights at all corners, at houses, and along all main roads.
  - Constraint: keep the current overall look; tweaks only, no redesign.
- Status: IN PROGRESS. Workers nh1 (tiers + unlit villages + dot look) and nd1 (distant depth + I-A46).
- Evidence: annotated.png shows lit clusters at 1-3. At 4-7 the houses are visible but there are no lights; Pobegi/Čežarji are probably outside the OSM `customSettlement` that HouseLights (49248ea) anchors to. At 8-12 there are only faint sparse dots.
- Gaps: whole fix; cause of 4-7 not yet diagnosed.

### I-A46 Trieste/Domio at dusk: dark spots in the city lights (minor)
- Source: annotation 20261130-220229-kuj (2026-11-30 22:02) | "dark sports, but they do not look to bed."
- Where: dusk, free cam -6528,1155,37037 hdg 354 pitch -12 fov 60. Mark 1: Trieste centre (-8153,27,26853), 10.4 km. Mark 2: Domio/Aquilinia (-5336,4,30508), 6.7 km.
- Expected: the user notes dark spots in the lit city area but says they are acceptable. Low priority; review together with I-A45 (c) distant depth.
- Status: IN PROGRESS (minor; worker nd1, with I-A45 (c)).
- Evidence: annotated.png shows a lit Trieste spread with a bluish building cast, patchy darker gaps, and a road light line toward Domio.
- Gaps: not diagnosed.

### I-A47 Sežana at night: baked far dots too dim next to the real house lights
- Source: annotation 20261130-220534-e6i (2026-11-30 22:05) | "liek ths one the bake in the dots are to dim and the ral light are good"
- Where: night, free cam -300,1886,24542 hdg 344 pitch -15 fov 60. Mark 1: Sežana centre (-1479,369,20080), 4.86 km, lit by the baked far texture. Mark 2: south Sežana (-915,378,20725), 4.15 km, lit by the real HouseLights.
- Expected: the real house lights (2) are good. The baked dots in the far texture (1) are too dim and should be brightened to match the real lights, so the handover is not visible.
- Status: IN PROGRESS. Same goal as I-A45 (c); worker nd1 (far-texture dots). View `ann_e6i` added to `.temp/tasks/nh_views.json`.
- Evidence: annotated.png shows the Sežana core as a dim orange smear, while the nearer houses show crisp bright points.
- Gaps: whole fix.

### I-A48 High view over the Vipava valley at night: "thsi looks good" (reference, keep)
- Source: annotation 20261130-220628-5af (2026-11-30 22:06) | "thsi looks good"
- Where: night, free cam -1082,4485,6329 hdg 356 pitch -30 fov 60. Ajdovščina is lit at the right; village road-light strings are spread across the valley.
- Expected: positive reference. The I-A45/I-A47 tweaks must not regress this view.
- Status: REFERENCE. View `ann_5af_ref` is in `.temp/tasks/nh_views.json`; nh1/nd1 results are checked against it before landing.
- Evidence: annotated.png.

### I-A49 Valley from 7.6 km at night: small villages render as filled glowing patches
- Source: annotation 20261130-220650-yz9 (2026-11-30 22:06) | "this looks bad, am refereing to small vialges like pače here."
- Where: night, free cam -721,7635,11734 hdg 356 pitch -30 fov 60 (same direction as the I-A48 reference, from higher up).
- Expected: small villages (Plače-like) should read as sparse discrete points: corners plus a few along the main road (I-A45 tier rule). Today the whole village footprint is filled with a smeared orange glow. Ajdovščina (the town) may stay denser and brighter. The I-A48 view at 4.5 km must not regress.
- Status: IN PROGRESS. nd1 fe9cf1f + nh1b ea401ba landed. Live session 2026-11-30 22:56, session overrides only (not saved): `night.far.spillFloor` 0.95→0.35, `night.bake.glowGamma` 1→1.6, `night.bake.urbanGain` 1→0.6. In the user's view, mid-range villages turned from tan streaks into discrete dots (`.temp/agent/shots/20261130-225635-842.png` before, `-225642-509.png` after). A smear band remains beyond about 15 km (no 3D points there, see I-A51). The user then tuned 26 knobs themselves and saved: committed e513242 (`src/config/tunables.json`; e.g. bake urbanGain 0.2, glowGamma 1.6, bulb halo 0.82, far3d falloff 1, fadeEnd 24500). Status: LANDED-UNVERIFIED. The user saved the look, but has not yet confirmed the Plače view (cam -721,7635,11734) specifically. Second session (committed after ceab08d): far dot layer retuned (dotAmp 3.25, density 0.47, gain 1.4), bake glowGamma 2.25, lamps/windows/streets regained, `render.exposure` 0.77. The user said "this is now good I like it". CLOSED on that verdict (taken as covering the Plače view; reopen if not). Note: `render.exposure` is global, so daytime is about 35% darker than the old 1.18 default. Flagged to the user.
- Evidence: annotated.png shows village areas as solid orange blobs or strings across the valley, unlike the point-like look at 4.5 km.
- Gaps: whole fix.

### I-A50 Target look for distant lights: fine sparse dots near Vrtovče (reference)
- Source: annotation 20261130-220827-j1a (2026-11-30 22:08) | "basicly this is the texture that i expet from the distance and it looks grat"
- Where: night, free cam 326,3646,6820 hdg 317 pitch -38 fov 60. Box 1 is around Vrtovče/Šmarje (-1791,310,3918), 4.9 km.
- Expected: this is the target. Inside the box, settlements are fine, sparse, discrete bright points with no fill. Further out (top of the frame, outside the box), the same villages turn into smeared orange strings or patches (I-A49). The far texture should keep this boxed look at every distance.
- Status: REFERENCE / target for nd1 (I-A49). View `ann_j1a_target` added.
- Evidence: annotated.png.

### I-A51 Extend the 3D house lights toward the horizon with density falloff
- Source: annotation 20261130-220945-tun (2026-11-30 22:09) | "the 3d lights can be extended to the horizon with density fall of that would add nother level of realism"
- Where: dusk, free cam -15913,1594,-2065 hdg 307 pitch -7 fov 60, looking over Šempeter (mark 1, 3.38 km) to Gorizia (mark 2, 8.11 km).
- Expected: the 3D HouseLights point lights (crisp near the camera, good) continue beyond today's 4.5 km range to the horizon, thinning with distance, so the far field is not only the flat texture.
- Status: LANDED-UNVERIFIED ea401ba (nh1b): far 3D point layer 3.5-20 km, hash-thinned with keep = (3.5 km/d)^2.2, FAR_CAP 16000. Knobs 1956172: `night.far3d.{falloff,fadeStart,fadeEnd,gain}`, `night.bulb.handover*` (fade-out end is capped at 20 km by the CPU field FAR_RANGE). Gap: "to the horizon" means beyond 20 km. hz1 landed d615da8: knob `night.far3d.range` (5-60 km, default 20 km); fadeStart/fadeEnd maxima raised to 60 km; FAR_CAP 65536; cache pruned beyond range+5 km. Measured in Node at 60 km: 11.5k cells, 12 MB cache, steps under the 3 ms budget, about 5k instances at falloff 2.2 and 19k at the user's falloff 1, so the cap is not hit. Set to 25000 live in the user's tab (session-only, not saved) to cover the saved fadeEnd of 24500. CLOSED 2026-11-30: the user saved range 25000 in the second live session and said "this is now good I like it". Earlier gaps (now moot): no live shot of a >20 km horizon view yet (hz1 could not capture because the dev server served main); the user has not seen it; the default range is still 20 km until the user saves a value.
- Evidence: annotated.png shows crisp points out to about 4 km, then the flat texture glow toward Gorizia.
- Gaps: whole fix; overlap with the far texture (nd1) must not double the light.

### I-A52 Night lights read as small squares
- Source: chat 2026-11-30 | "on little thing this is not a request but the lights that are rendered look like a squere, is this due geometry or what" -> then "if it does not conflict with the worker."
- Where: night, any view; most visible on distant bulbs and the far baked dots (crops `.temp/sq/near.png`, `.temp/sq/far.png` from annotation tun raw).
- Expected: lights read as round, soft points at every distance.
- Cause: not geometry. Bulbs are round camera-facing Gaussians, but the min core radius is 1.5 px, so the visible blob is about 3x3 px, and the core is about 3x over-exposed, so the centre clips to flat white. Far baked dots are single texels.
- Status: CLOSED. The user fixed it with the live knobs (bulb core sharpness, halo, lamp min radius/px scale, far dot spacing and brightness), saved in 7fcc46a/e513242/b1e15ae. User verdict 2026-11-30: "I-A52, are fixed with manual tune."
- Gaps: —

### I-C32 Live tuning panel: user picks look values (tunables)
- Source: chat 2026-11-30 | "insted of trying to do it all on your own i think we need to build a system where we can valdate easily what you prioduce and I can give feedback or even controls that I can twak" -> on the proposal: "aha this is what we need! this is the next thing we need to build! then we can proceed with other implemetaions."
- Where: in-game dev overlay plus bridge; values committed in `src/config/tunables.json`.
- Expected: every look parameter is a live slider; Save writes the defaults; A/B saved vs current; Snapshot saves camera + values as a reference view; bridge tools tune_get/set.
- Status: LANDED ad9d53e (tune1). Panel, registry, save/snapshot and bridge tune_* are used live in the user's tab (tune_list/tune_set verified 2026-11-30 22:56). Gap: the A/B and Snapshot buttons have not been exercised by the user yet.

### I-C34 Live tuning sessions: click → knob appears → tune together
- Source: chat 2026-11-30 | "would be even more efective if we do it live ir now I am looking at the night landscape and I can clikc and tel youwhat to change + you could dynamicy crate the controls that can be tuned? for each of those settigs that we tune, when a contrl is built then it can be reused as now we are still in guess game."
- Where: tune panel (I-C32) + F8 annotator + bridge.
- Expected: the user clicks a spot and says what is wrong; the agent maps it to the responsible layer and moves its knobs live (`tune_set`) while the user watches; a missing knob is added on the spot and appears in the panel through HMR; every knob stays in the registry for reuse; the user's accepted values are saved with `tune_save`.
- Plan: (1) land tune1; (2) tune2: runtime `tune_define` bridge tool (bind a knob to an existing uniform without a code edit), a "pick" mode in the panel (click → shows the knobs for the layers at that point), knobs tagged by layer; (3) after nh1b/nd1 land, a knob pass that turns every night-light look constant into a tunable; (4) first live night-light session.
- Status: IN PROGRESS. Knob pass done: terrain night lights, 21 knobs (bf0c684, `src/world/terrain/night_tunables.js`), and 3D bulbs/far points, 15 knobs (1956172, `night.bulb.*`, `night.far3d.*` in house_lights.js); defaults = old constants. First live session running (see I-A49). tune2 (runtime tune_define, pick mode) still queued.
- Gaps: tune2; nh1b tier thresholds (night_light_field.js) not yet knobs.

### I-C33 Review page for worker results
- Source: same chat as I-C32.
- Where: dev page `/__review/`.
- Expected: per batch, before/after per view with wipe/flick/diff/4x zoom; keep/reject/comment sent back through the annotation inbox; golden views (user-praised 5af, j1a) flagged on drift.
- Status: LANDED-UNVERIFIED 92b2908 (rev1b): titled batches, `--open` banner, golden drift, flip/zoom; demo batch `/__review/demo`. Not yet seen by the user. History: rev1 (Haiku) built the base but skipped addendum 1 and took no screenshots; Opus rev1b continues. Follow-up from the user: "review page can open autoamticly when needed and add a title what we are reviewing" (rev1 addendum 1: required title, summary, per-view hints, auto-notify banner in the game tab + `--open-browser`).
- Gaps: whole feature.

### I-C30 Texture Lab: inspect/assess generated textures before big bakes
- Source: chat 2026-11-30 | "where I can inspect them, i think we need to create a tool so we can asses the textures before we do big bakes."
- Where: dev-only page (Vite dev server) over `.temp/texgen/out/**`; in-game Free Cam preview
- Expected: (a) gallery of every texgen run/tile with prompt/seed metadata, 3×3 tiled seam view, view at world scale (m/tile), side-by-side with a real ortho crop of the target landuse class, keep/reject marking; (b) live in-game preview of a chosen tile on the terrain for a landuse class with scale/strength sliders and A/B toggle — no bake; bridge tool so shots can be compared.
- Status: CLOSED — (a) gallery LANDED 66e6b4d + VERIFIED: `npm run dev` → http://localhost:<port>/__texlab/ (dev-only, absent from dist); Seam 3×3 with tile-edge lines, Scale (camera-distance slider, px/tile, texel/px), Compare (real ortho tile next to the tiled texgen), Meta (prompt/seed/model), Keep/Maybe/Reject + note → `<run>/ratings.json`; shots `.temp/shots/tx1/{seam,scale,compare,meta}.png`, no console errors, tests/texlab_test.mjs 33/33. Gap: Compare at ortho scale (8.33 m/px vs 20 m tile = 2.4 px) collapses the tile to its mean colour, so it checks colour, not grain. (b) in-game preview tx2 LANDED fe6df01 (TEXLAB panel, bridge `texlab_preview`, shot.mjs `texlab`); preview off renders the same as before (views_baseline pre/post diff ≤0.13 except unfrozen clouds; `.temp/shots/tx2_offdiff`). NOT usable yet (`.temp/shots/tx2_main/`): the farmland mask covers only field outline bands, the replace mode barely shows the tile, and the panel does not appear in shots → tx3 (Opus escalation, tx2 ran out of turns) ALSO ran out of turns (70), with a partial diff: per-texel landuse class mask, preview chunk moved after KARST_CITY, Ctrl+Shift+L panel toggle in any mode, bridge `panel` arg. No shots or report → tx3b (Opus continuation) finished it: LANDED 692cacf + VERIFIED. Farmland mask = solid field interiors, replace shows wheat rows at 20 m/tile with hillshade, panel opens with Ctrl+Shift+L in any camera mode (`.temp/shots/tx3b_close/`, `tx3b_after/`, `tx3b_flight/`). Main re-shot `.temp/shots/tx3_main_close` = worker shots (diff 0.000); preview-off baseline ≤0.077 except clouds. Shader-hash baseline refreshed on main (old kept as `.temp/shader_hashes_baseline.pre692.txt`).
- Evidence: first texgen output `.temp/texgen/out/20261130-191414_wheat_field_ripe/contact_sheet.png` (2 seeds)
- Gaps: open-land mask speckles into dark forest; masks blocky at land-use texel size; farmland = OSM-tagged only (most fields here are meadow); 20 m tile detail sub-pixel above ~1 km; wheat tile itself is desaturated.

### I-C31 Workers capture previews in the user's main Chrome (headless unreliable)
- Source: chat 2026-11-30 | "the wrokers should use the main chrome for preview as hedels does not wok always, how this would work ave current state do what needs to be done and restore state, I do not mind main window incursion when the worker des captures I or anoher worker cant work with the server, so it needs to stay fixed."
- Where: scripts/shot.mjs, mcp/vite_plugin.mjs (tab routing), src/core/mcp_bridge.js
- Expected:
  - `shot.mjs --live` renders in the user's running Chrome. The user's Chrome has no CDP port, so it is driven through bridge 5179.
  - It opens its OWN `?agentshot=` window, so the user's game tab state is never touched.
  - A global lock means one capturer at a time; others wait.
  - Images come out at a fixed resolution.
  - The window closes afterwards and the bridge's active-tab routing stays on the user's tab.
- Status: LANDED-UNVERIFIED (148710c + bp1 66f07ff + ls1c d491dae). Live mode works on main. Only the menu-hidden window is still unconfirmed by eye, because captures show only the canvas.
  - d491dae: `src/core/agentshot.js` plus `src/main.js:586`. An agentshot tab boots straight into Free Cam with no menu and no Free Cam bar, and skips restoring the saved view. `src/app/persistence.js` stops it reading or writing localStorage, so it cannot change the user's settings.
  - `scripts/shot.mjs` keeps at most ONE agent window: it reuses a live one on the same port and closes any others. It closes its window on exit (`--keep-window` keeps it), waits up to 30 s for a stalled tab, and takes the lock before the server check. Documented in README "Live mode".
- Evidence:
  - Headless path unchanged: ls1_headless vs sea5b_base ≤0.14 mean on every non-animated view.
  - Main live run `.temp/shots/ls1_main_live/ajd.png` via 5173: clean 1600x900 render. Log: registered → one ~3 s stall recovered → "agent window closed". Afterwards the agent client stopped polling and the user's tab stayed `*` active.
  - Worker (`.temp/tasks/ls1b.report.md`): live A vs B ≤0.15 except unfrozen clouds 2.03. Live vs headless max 3.40 (different render path). Lock test: the second run waited ~20 s, then both exited 0.
  - Gate passed and shader hashes are identical (19).
- Gaps:
  - The user has not yet confirmed the visible agent window shows the world, not the menu.
  - Stale agent windows from the ls1b/ls1c test runs (`?agentshot=1ec3b90a…`, `p5262-*`) may still be open and must be closed by hand; their 5262 server is dead.
  - Each cold run has one ~3 s stall.
  - Landing main.js reloaded the user's tab once (Vite HMR).
  - No DOM/page capture in live mode (texlab panel shots stay headless).

---

## Summary

| id | title | status |
|---|---|---|
| I-A01 | Mountain cast shadows | LANDED-UNVERIFIED (c3445df, 26623c2) |
| I-A02 | Rivers too wide or not rendered | OPEN (r4 70a3567 partial; Natisone needs bake → r4b) |
| I-A03 | River colour and black patches | OPEN |
| I-A04 | Vegetation texture in riverbeds | OPEN |
| I-A05 | Roads blended with satellite data | LANDED-UNVERIFIED (a03bedf) |
| I-A06 | Texture filtering, jagged look | OPEN |
| I-A07 | Trees above 1500 m and on snow | LANDED-UNVERIFIED (793e05d) |
| I-A08 | Missing towns and quarry detail | OPEN |
| I-A09 | Cloud artefacts in satellite data | LANDED-UNVERIFIED (95ab70d) |
| I-A10 | Cultivated land repetitive; low-res data | LANDED-UNVERIFIED (ae4ec1f, bb7cec2) |
| I-A11 | Rendering defects and green blob (Cividale) | OPEN |
| I-A12 | Roads missing or misaligned (Nanos/Podnanos) | OPEN |
| I-A13 | Airfield wrongly positioned (LJAJ) | LANDED-UNVERIFIED (ccfa66f) |
| I-A14 | Airfield furniture on highway and in town | LANDED-UNVERIFIED (edd6e2e) |
| I-A15 | Distant small trees wasteful | LANDED-UNVERIFIED (d078337, 13c748c) |
| I-A16 | Highway lanes and road colour at night | OPEN |
| I-A17 | City lights too dim or missing in towns | LANDED-UNVERIFIED (f75a87d, 1d2d01f, 23b3df2, cf70da2, 240e353) |
| I-A18 | Small villages not bright enough | OPEN (direction conflicts with add4a8d) |
| I-A19 | Texture joining problem (Novi Svet) | OPEN |
| I-A20 | Precise time setting | IN-PROGRESS (t2) |
| I-A21 | Moon phases and sun from location | LANDED-UNVERIFIED (62447ec) |
| I-A22 | Static correct stars | LANDED-UNVERIFIED (48cc0bb, 6e04fe6) |
| I-A23 | Sharp city lights with haze spill | LANDED-UNVERIFIED (381b51f) |
| I-A24 | Trieste night black holes | OPEN (partial: 02c1598, a26a07a) |
| I-A25 | Trieste weird look and distance mismatch | OPEN (day part landed 864656e; night → f1 plan) |
| I-A26 | Distant vs close colour/geometry (Batuje, Žapuže) | OPEN (partial: 0483bb1) |
| I-A27 | Floating bridge over H4 | LANDED-UNVERIFIED (e42ce92) |
| I-A28 | Bright 3D buildings at night | OPEN (noon criterion failed; a8a0118) |
| I-A29 | Small light sources too bright and wide | LANDED-UNVERIFIED via I-A44 49248ea (Šebrelje marks not re-shot) |
| I-A30 | Annotator distance and persist | LANDED-UNVERIFIED (2eac1a4) |
| I-A31 | Mission target tanks visible at 10 km | LANDED-UNVERIFIED (6425e39) |
| I-A32 | City lights at dawn too bright | LANDED-UNVERIFIED (615f119) |
| I-A33 | Bled island has no ground | CLOSED — 11da051, Bled verified; b1c found no seams (gap: riv680 teal pond patches) |
| I-A34 | Lake Bled road over water / coarse shoreline | OPEN (ls1 queued) |
| I-A35 | Bridges dip to ground mid-span / broken | LANDED-UNVERIFIED (14b8545); loop-crest gap |
| I-A36 | Facade variety / weathering / palette | LANDED-UNVERIFIED (1177927; footprint walls unweathered) |
| I-A37 | Alpine summit grass patch / no rock relief | LANDED-UNVERIFIED (2c2f79c) |
| I-A38 | Roads vanish beyond ~2 km (not in low-res tiers) | LANDED-UNVERIFIED (0fb79e7) |
| I-A39 | Low/high-res tier colour seam (Kranj) | OPEN (cs1 inconclusive: noise floor 0.83) |
| I-A40 | Sea turquoise not satellite-derived; square islets, blocky marsh water, jagged spit | CLOSED (7b483ba + 836a43e, verified on main; residual: Isonzo channel teal) |
| I-A41 | Near roads flat black strips, joint wedges | CLOSED — d20ce68, wedges gone + grey asphalt in the hh9 view (gaps: slightly dark, 3-way junction ends) |
| I-A42 | Fields blurry/moiré — local image-gen textures (Docker) | OPEN (moiré e3754ff landed-unverified; texgen generating) |
| I-C31 | Live captures in the user's Chrome (shot.mjs --live) | LANDED-UNVERIFIED (d491dae: no menu, single agent window closed on exit; live run on main OK; user to confirm the window by eye) |
| I-C30 | Texture Lab: assess texgen tiles before bakes | CLOSED — 692cacf, masks/replace/panel verified on main (gaps: forest speckle, blocky masks) |
| I-C29 | Free Cam LAYERS panel + deterministic freeze | CLOSED — 39d4e6d, frozen runs diff 0.000 (minor gap: no camera motion while frozen) |
| I-A44 | Village night lights = wide flat orange ellipses (2b1, repeat of I-A29) | CLOSED (49248ea, verified nl1_main_night/day) |
| I-A45 | Koper night lights: 1-3 good (smaller dot + diffusion), 4-7 unlit villages, distant needs depth (04z) | IN PROGRESS (nh1, nd1) |
| I-A46 | Trieste/Domio dusk: dark spots in city lights, "do not look too bad" (kuj) | IN PROGRESS (nd1, minor) |
| I-A47 | Sežana night: baked far dots too dim vs real house lights (e6i) | IN PROGRESS (nd1) |
| I-A48 | Vipava valley high night view "looks good" (5af) | REFERENCE (no-regress view for nh1/nd1) |
| I-A49 | Valley 7.6 km night: small villages are filled glow patches, want sparse points (yz9) | CLOSED (user verdict 2026-11-30 after session 2) |
| I-A50 | Target far-light look: fine sparse dots near Vrtovče (j1a) | REFERENCE (target for nd1/I-A49) |
| I-A51 | Extend 3D house lights to horizon with density falloff (tun) | CLOSED (hz1 d615da8, user saved range 25 km) |
| I-A52 | Night lights read as small squares (bulb min size, far texels) | CLOSED (user: fixed by manual tune, b1e15ae) |
| I-A53 | Nanos flank does not look like rock formation; test generative textures | PARKED (AI gen off; gi1 unlanded) |
| I-A54 | Round grey discs around isolated buildings | CLOSED (50ba712, shots) |
| I-C37 | Texgen persistent HTTP service, model loaded once | PARTIAL (cache shared; tg1c queued) |
| I-C38 | Sharper near ortho from cached native z15 | CLOSED for Ajdovščina (58be52e, shots) |
| I-A43 | Clouds: shake + white radial streaks/smear in/near clouds (w9j, 07e) | OPEN (deferred by user, "for later work") |
</content>

# Part C — chat requests

# Chat-request audit (i2) — user chat requests and docs-derived requests vs main

Scope: genuine user chat messages from `.temp/tasks/chat_user_msgs.txt` (typed + queued, 2026-11-30 16:06–18:33 UTC),
plus user-reported problems in `docs/SESSION_HANDOFF.md`. Evidence: `git log --stat` on main, `.temp/tasks/*.md`,
`.temp/tasks/ledger.md`. Write-only audit: no src/ edits, no commits.

Timestamps below are the transcript times (UTC, as recorded).

---

### I-C01 Hard paths after moving the folder Desktop → Documents
- Source: chat (2026-11-30 16:06)
- User said: "I moed this folder from Dekstop to Docuemnts check that we do not have any hard paths"
- Where: global
- Expected: no hard-coded `/home/erik/Desktop` (or `Dekstop`) paths left in the repo; scripts and docs use relative or project-root paths.
- Status: OPEN
- Evidence: Working tree (excluding `.temp/`) has no `/home/erik/Desktop` or `Dekstop` strings. But main still has the hard path in `AGENTS.md` §1 Hermes example (`--in /home/erik/Desktop/falcon-infinite`). The working-tree copy of AGENTS.md is modified (uncommitted), so the fix exists only uncommitted.
- Gaps: Commit the AGENTS.md path fix to main. Then re-grep main (`git grep -n Desktop -- ':!.temp'`) to confirm nothing else remains.

### I-C02 Remove the git worktrees
- Source: chat (2026-11-30 16:07, queued 16:06:56)
- User said: "no the work trees can be removed."
- Where: global (`.temp/wt/`)
- Expected: stale worktrees removed (`git worktree remove` + prune); only needed ones kept.
- Status: OPEN
- Evidence: `git worktree list` still shows `.temp/wt/a1` (ccfa66f), `.temp/wt/l1` (e42ce92), `.temp/wt/t2` (e42ce92), `.temp/wt/w1` (381b51f). These are the workers' worktrees; a1, l1, t2 and w1 have no landed merge.
- Gaps: Remove each after its worker finishes or its work is merged/abandoned. Do not remove a1/l1/t2/w1 while their workers are still running (a1c, l1, t2, w1 are not yet reported as done).

### I-C03 F8 annotation system and dev-bridge API ("MCP or API" so the agent can call the running app)
- Source: chat (2026-11-30 16:12)
- User said: "firs of all in the curren runing npm dev we need to add the mpc or api so we can call it this needs to be nored to the docuetaion, easy task, position distances screen grab with a anottaion for me when I need to explan something to you brin gup a anotation sytem on the current screen I will mark where problems are and you can address them, lets do it like that"
- Where: global (dev tool; annotations are placed on the live camera view)
- Expected: (a) a dev API on the running `npm run dev` server that the agent can call for position, distance, screenshot and tool actions; documented. (b) an F8 annotator in the game: user marks the frame (pin/arrow/box/pen), writes what is wrong, and it lands in `.temp/annotations/<id>/` with world positions.
- Status: LANDED-UNVERIFIED (be71e13, 246881c, 53505ec, 4a2d125, 2b0bcde)
- Evidence: Commits add the annotator and bridge (`be71e13`, `246881c`, `53505ec`, `4a2d125`, `2b0bcde`). Docs: `docs/features/42-dev-agent-bridge-and-annotator.md` exists per AGENTS.md §1d. Annotation folders exist in `.temp/annotations/` (e.g. `20261130-180258-xkh`), which shows the flow ran end-to-end at least once. Cross-ref: i1 worker task.
- Gaps: No recorded headless test of the F8 flow on main in the reports reviewed. Verify: press F8 in `npm run dev`, mark, submit, confirm `note.md` + `annotated.png` + `note.json` written.

### I-C04 Annotation hook: delivered straight to the agent when submitted
- Source: chat (2026-11-30 16:13, queued)
- User said: "when the anotaton is reised or it cna be event a hook that I press and it is directy passed to you, can we do this I press a button write shit and what is wrong then you process the information"
- Where: global
- Expected: submitting an annotation wakes the agent (or is injected into the next prompt) without the user copying anything.
- Status: LANDED-UNVERIFIED (2b0bcde)
- Evidence: `2b0bcde` adds the UserPromptSubmit hook (`scripts/dev/annot_hook.mjs`, `.claude/settings.json`) and `scripts/dev/annot_wait.mjs` (exits when an annotation is submitted). AGENTS.md §1d documents both.
- Gaps: Not verified that `annot_wait.mjs` wakes the agent on a real submission in the current session. Needs one live F8 round-trip.

### I-C05 Annotation/bridge must know which browser tab is active
- Source: chat (2026-11-30 16:14, queued)
- User said: "yes but that one is not very good as it does not know wich tab is aktive and I lost a lot of time yesterdy trying to fidle with it."
- Where: global
- Expected: bridge calls go to the tab the user is looking at (visible + most recently focused), and `list_tabs`-style check shows which one answers.
- Status: LANDED-UNVERIFIED (53505ec)
- Evidence: `53505ec` adds per-tab routing; `node scripts/dev/falcon.mjs tabs` shows `*` for the active tab (AGENTS.md §1d). The `list_tabs` MCP tool returns the active tab.
- Gaps: Routing to a hidden/background tab with two tabs open is not verified in any report. Verify with two tabs open and focus switched.

### I-C06 Real mountain shadows (if feasible, without breaking the app)
- Source: chat (2026-11-30 16:59)
- User said: "e add real mountain shadows if it is posible and wont brake the app."
- Where: global (Vipava valley terrain)
- Expected: terrain shadows cast by mountains onto the ground, sun-angle aware, with a frame-time budget that does not break the app.
- Status: LANDED-UNVERIFIED (c3445df, 26623c2)
- Evidence: `c3445df` "Terrain: real mountain shadows via CPU horizon sweep" adds `src/world/terrain/terrain_shadow.js` (293 lines), `tests/terrain_shadow_test.mjs` (219 lines), and wires it into `terrainview.js`, `detail_material.js`, `fragment_pars.glsl.js`, `sheen.glsl.js`. `26623c2` sets the CPU budget to 1.5 ms/frame. Spec `.temp/tasks/fix_e_mountain_shadows.md` asked for a 768 grid, 64 m texel, 2.5 ms budget; the tune commit changed the budget.
- Gaps: No browser screenshot showing shadows on a mountain, and no frame-time measurement recorded. Verify with `scripts/shot.mjs` at a low-sun hour over the Vipava valley, plus a frame-time comparison (`fps` in telemetry).

### I-C07 Max 2 visible messages/toasts on screen
- Source: chat (2026-11-30 17:36)
- User said: "the messahes are stacked and overload the ui it woul be betetr of the messages are max 2x visible"
- Where: global (HUD toast area)
- Expected: at most 2 toasts visible at once; older ones drop out.
- Status: LANDED-UNVERIFIED (2fcbe28)
- Evidence: `2fcbe28` "UI: cap on-screen toasts at 2" adds `src/ui/toasts.js` (166 lines), `tests/toasts_test.mjs`, and changes `src/ui/menu.js` and `style.css`. Spec: `.temp/tasks/u2_message_cap.md`.
- Gaps: The annotator's own toast (`#falcon-annotator-toast`, single slot) is not routed through the cap, so it can still stack with the game toasts. No screenshot shows the cap in use.

### I-C08 Free Cam: how do I control time? Precise time setting (slider above the bar, 24-hour)
- Source: chat (2026-11-30 17:37; 17:43; 17:52 queued; 18:32 and 18:32:40 queued — "still I can't set the pricese time… a slider would be greeat voer the bar", "24hrs..")
- User said: "how canI control time inthe free cam" / "did you crete a worker to add presice time setting to free cam" / "i stull can-t set pprecise time in free camera view" / "still I can't set the pricese time I see the time and data in free camera but I do not have a contrrol for it a slider would be greeat voer the bar," / "24hrs.."
- Where: global (Free Cam bar)
- Expected: a visible control above the Free Cam bar: time-of-day slider 00:00–23:59 (24-hour readout HH:MM), live update while dragging, editable HH:MM field, date control, pause/play and "Now". Mouse-first and discoverable.
- Status: IN-PROGRESS (t2 — worktree `.temp/wt/t2`, no report or commit yet)
- Evidence: `d50cff2` "Free Cam: T opens exact time/date entry" adds a keyboard-only overlay (`src/ui/clock_entry.js`, `src/sim/clock_entry.js`, `tests/clock_entry_test.mjs`). `index.html` freecam bar has only a `#freecam-clock` readout, with no slider. `#opt-time-slider` exists only in the menu (0–24 range). `src/app/input.js:65–68` binds plain T to `openClockEntry()`. `src/app/input.js:261–264` still makes T cycle the time scale in flight mode (conflicting, undiscoverable). The user reported the problem at 17:37, 17:43, 17:52 and 18:32, so d50cff2 did not solve it. The 17:43 question ("did you create a worker") is answered by the t2 spec, which exists in `.temp/tasks/t2_time_slider.md`, but the work did not land.
- Gaps: Entire slider panel, date ±1 day buttons, pause/play, Now button, pointer-lock isolation, and 24-hour HH:MM text field are not on main. Time-rate selector optional. Verification in headless Chrome not done. Reopened from d50cff2.

### I-C09 Rivers: bake all rivers in the theater; Soča near Tolmin is bad
- Source: chat (2026-11-30 18:29); annotation xkh (2026-11-30 18:02:58, id `20261130-180258-xkh`); annotation c2s (mark 3)
- User said: "did you bke the rivers? the oly baked rivers are so ča and not vent the shole one and vipava hubel .. if I am lookng a soča near tolmin is bad and I posted tih alredy I think things got ovveriddn or forgoten what I reported"
- Where: xkh — near Orsaria/Natisone, Italy (see `.temp/annotations/20261130-180258-xkh/note.md`); Soča near Tolmin approx lat 46.18 lon 13.73; c2s — Vipava valley (mark 3 "black patches")
- Expected: every river/canal/named or wide stream in the theater bbox is baked with real width; the whole Soča is present; rivers not too wide; no black patches.
- Status: OPEN (r1 blocked; r2 re-bake listed as IN-PROGRESS in ledger but no worker report or commit)
- Evidence: `.temp/tasks/r1.report.md`: r1 blocked. The OSM PBF was unreadable from the worktree, so no re-bake and no shots. Bake edit exists only in a worktree. Main commit `92cf41c` is a photo-tinted river colour only, not a bake change. Bake data on main (`public/media/vipava_water.json`) only covers Soča (partial), Vipava and Hubelj.
- Gaps: Full re-bake and waterway-type coverage (stream class, width priority) not on main. Soča partial cause not established on main (bbox clip vs name filter vs relation). Xkh too-wide and c2s black patches not re-shot. Ledger lists "r2 IN-PROGRESS" but no such worker report exists; treat as not running.

### I-C10 Dropped reports: keep a validated list and close items only when merged
- Source: chat (2026-11-30 18:31)
- User said: "what else was droped, whay I am reporting things if you then drop them, you need to make a list of trhings that are and needs to be implemenetd with may inforamtion and validate and close them afterwrd when the fix is merged in main"
- Where: global
- Expected: a tracked list of every report, with evidence, and closure only after the fix is on main and verified.
- Status: IN-PROGRESS (this audit `issues_chat.md`, `.temp/tasks/ledger.md`)
- Evidence: this file and `ledger.md` (12 lines). Ledger still marks some items "LANDED" without verification.
- Gaps: The ledger is not yet a closed-loop process. Every entry here needs a verifier to re-check on main. No item is CLOSED yet.

### I-C11 "What are the open tasks?" (question, not a change request)
- Source: chat (2026-11-30 17:49)
- User said: "what are the open tasks"
- Where: global
- Expected: an accurate list of open work answered in chat.
- Status: WONTFIX (question answered in chat; no code change requested). Superseded by this audit.
- Evidence: Answered in-session; the list is what I-C01…I-C20 now capture.
- Gaps: None for this item.

### I-C12 Night landscape and distant lights too bright / too wide (small night lights)
- Source: annotation ef3 and t3b (earlier session, cross-ref ledger); docs SESSION_HANDOFF problem 4 (weak night landscape)
- User said: "ef3/t3b small lights too wide/bright" (ledger paraphrase; no verbatim quote in chat transcripts)
- Where: global (Trieste and villages at night)
- Expected: small town lights read as small points, not wide glow; ground at night readable.
- Status: OPEN (l1 in worktree `.temp/wt/l1`, no report)
- Evidence: Landed partially: `02c1598` (night sodium fallback), `a8a0118` (far footprint lit by sky/night uniforms), `e42ce92` (bridges). None shrinks light size; l1 is the task that does.
- Gaps: small-light width/brightness change not on main; no night shot comparison.

### I-C13 Trieste lights/shape change with distance (wwy/ujv)
- Source: annotation wwy/ujv (ledger)
- User said: (annotation note; no chat quote in transcript)
- Where: Trieste
- Expected: Trieste looks the same at any distance (no switching look as camera moves).
- Status: OPEN (w5 running, no report)
- Evidence: `i9a` Trieste holes fixed in `02c1598`; distance mismatch not addressed on main.
- Gaps: whole item.

### I-C14 Detail tile size (a1c)
- Source: ledger item "detail tiles size → a1c"
- User said: (ledger paraphrase; no verbatim chat quote)
- Where: global
- Expected: detail ground tiles at the correct scale.
- Status: OPEN (a1c, worktree `.temp/wt/a1` shares a1; no report)
- Evidence: none on main.
- Gaps: whole item.

### I-C15 Trieste holes (i9a)
- Source: ledger (annotation i9a)
- User said: (annotation note)
- Where: Trieste
- Expected: no holes in the Trieste night lights.
- Status: LANDED-UNVERIFIED (02c1598)
- Evidence: `02c1598` "Night: low sodium fallback on land-use built-up areas with no baked glow (Trieste holes)". Diff touches the night fallback path.
- Gaps: No before/after shot recorded.

### I-C16 Bright 3D buildings at night (u0d)
- Source: ledger (annotation u0d)
- User said: (annotation note)
- Where: global
- Expected: buildings at night not glowing too brightly.
- Status: LANDED-UNVERIFIED (a8a0118)
- Evidence: `a8a0118` drives the far footprint material with sky/night uniforms.
- Gaps: No shot recorded.

### I-C17 Floating bridge (737)
- Source: ledger (annotation 737)
- User said: (annotation note)
- Where: global
- Expected: low-clearance bridges sit on the ground, no floating decks.
- Status: LANDED-UNVERIFIED (e42ce92)
- Evidence: `e42ce92` "Roads: lay low-clearance (<3 m, dry) bridge spans flush without piers; 40 m approach stubs in bridges-only mode".
- Gaps: No shot recorded.

### I-C18 Docs: pink tiled-roof grid over towns, flat grey boxes, near-black roads
- Source: docs `docs/SESSION_HANDOFF.md` "Problems reported" item 1 (user screenshots)
- User said: "Towns: a pink tiled-roof grid is stamped over the whole urban mask; buildings are flat grey boxes; roads are near-black ribbons." (paraphrased in handoff doc)
- Where: global (towns)
- Expected: rooftops not a pink grid; buildings with real facade read; roads readable.
- Status: OPEN
- Evidence: No main commit targets the pink roof pass in `terrainview.js` (~L1664 land-use classes). `e42ce92`/`a8a0118` address night and bridges only. T5a in TODO (building realism) is unchecked.
- Gaps: Entire item.

### I-C19 Docs: farmland blurry ortho and diagonal stripe lattice
- Source: docs `docs/SESSION_HANDOFF.md` "Problems reported" item 2
- User said: (handoff paraphrase) blurry farmland ortho with a regular diagonal stripe lattice over fields, forest and villages.
- Where: global (farmland)
- Expected: no stripe lattice; ortho sharp.
- Status: OPEN
- Evidence: `a5ad9f7` streams HD ortho tiles (Grado–Ljubljana–Alps–Rijeka); `ortho colour-match` commit `0483bb1` addresses colour only. The stripe pass (field parcels ~L951 / open-land splat ~L1507 in `terrainview.js`) is not changed on main. Handoff notes the headless village shot shows no stripes, so the user's preset must be checked.
- Gaps: Need user's quality preset (TODO Phase 0). Not reproduced.

### I-C20 Docs: distant trees appear as black dots
- Source: docs `docs/SESSION_HANDOFF.md` "Problems reported" item 3
- User said: (handoff paraphrase) trees OK, distant trees read as black dots.
- Where: global
- Expected: distant trees blend to a tree-canopy colour, not black.
- Status: OPEN
- Evidence: none on main addresses distant tree colour.
- Gaps: whole item.

### I-C21 Docs: weak night landscape
- Source: docs `docs/SESSION_HANDOFF.md` "Problems reported" item 4
- User said: (handoff paraphrase) night landscape weak; very dark ground, bluish urban wash.
- Where: global
- Expected: readable night ground with bounded urban wash.
- Status: OPEN
- Evidence: partial on main via `02c1598`, `a8a0118` (urban lights/far buildings). Ground darkness not changed.
- Gaps: ground albedo at night not addressed; no before/after shot.

### I-C22 Docs: volumetric clouds design is bad
- Source: docs `docs/SESSION_HANDOFF.md` "Problems reported" item 5; `docs/TODO.md` item 8
- User said: "the design is bad" (TODO quote)
- Where: global (sky)
- Expected: a redesigned volumetric cloud system.
- Status: OPEN
- Evidence: `src/sim/clouds.js` not changed on main in the reviewed commits.
- Gaps: whole item.

### I-C23 Docs: HD landscape goal (ortho streamed Grado–Ljubljana–Alps–Rijeka)
- Source: `a5ad9f7` commit (2026-11-30 00:06 on 11-30); docs `docs/SESSION_HANDOFF.md` ortho notes
- User said: (goal stated in docs; no separate chat quote)
- Where: global
- Expected: HD ortho for the whole regional tier, colour-matched.
- Status: LANDED-UNVERIFIED (a5ad9f7, 0483bb1)
- Evidence: `a5ad9f7` streams HD tiles; `0483bb1` colour-matches HD tiles to the regional tier (±70 km defaults).
- Gaps: no shot comparing tiers recorded.

---

## Summary

| id | title | status |
|---|---|---|
| I-C01 | Hard paths after Desktop → Documents move | OPEN |
| I-C02 | Remove git worktrees | OPEN |
| I-C03 | F8 annotator + dev bridge API | LANDED-UNVERIFIED (be71e13, 246881c, 53505ec, 4a2d125, 2b0bcde) |
| I-C04 | Annotation hook delivered to agent | LANDED-UNVERIFIED (2b0bcde) |
| I-C05 | Bridge routes to the active tab | LANDED-UNVERIFIED (53505ec) |
| I-C06 | Real mountain shadows | LANDED-UNVERIFIED (c3445df, 26623c2) |
| I-C07 | Max 2 visible toasts | LANDED-UNVERIFIED (2fcbe28) |
| I-C08 | Free Cam precise time slider (24-hour) | LANDED-UNVERIFIED (ebfb599) |
| I-C09 | Rivers all baked; Soča near Tolmin | OPEN |
| I-C10 | Dropped-reports list, validate and close | IN-PROGRESS |
| I-C11 | "What are the open tasks" | WONTFIX (answered in chat) |
| I-C12 | Small night lights too wide/bright (ef3/t3b) | OPEN (l1) |
| I-C13 | Trieste look changes with distance (wwy/ujv) | OPEN (w5) |
| I-C14 | Detail tile size (a1c) | OPEN (a1c) |
| I-C15 | Trieste holes (i9a) | LANDED-UNVERIFIED (02c1598) |
| I-C16 | Bright 3D buildings at night (u0d) | LANDED-UNVERIFIED (a8a0118) |
| I-C17 | Floating bridge (737) | LANDED-UNVERIFIED (e42ce92) |
| I-C18 | Towns: pink roof grid, grey boxes, black roads | OPEN |
| I-C19 | Farmland stripe lattice, blurry ortho | OPEN |
| I-C20 | Distant trees as black dots | OPEN |
| I-C21 | Weak night landscape | OPEN |
| I-C22 | Volumetric clouds design | OPEN |
| I-C23 | HD ortho landscape goal | LANDED-UNVERIFIED (a5ad9f7, 0483bb1) |
| I-C32 | Live tuning panel (tunables) | IN PROGRESS (tune1) |
| I-C33 | Review page for worker results | IN PROGRESS (rev1) |
| I-C34 | Live tuning sessions (click → knob → tune) | OPEN |
| I-C35 | Exposure darkens the whole picture; want a knob that darkens only the lights, linked to the item being tuned | CLOSED (b1e15ae, user verified after reload) |
| I-C36 | Review page: annotation tool to mark problems directly on the images | LANDED-UNVERIFIED (76b73f7) |
| I-C39 | Main menu redesign: mission dropdown, controls only on request, Vipava-only theater + new description | LANDED-UNVERIFIED (363a1aa), user validating |
| I-C40 | Remove procedural theaters; rename the game/theater to Alpe-Adria + "Flight" (repo + GitHub Pages too) for a Slovenia + neighbours (1000 km) scope | PARTIAL: rename landed (733274f + follow-up); procedural removal OPEN |
| I-C41 | Vite file watcher ENOSPC from .temp/ worktrees | LANDED-UNVERIFIED (see commit) |
| I-C42 | Menu armament/loadout selection, incl. flying without external tanks | LANDED-UNVERIFIED (b94ead0 lo1, 34f9b82 mm2), user to check the menu |
| I-C44 | Plane selector with hangar preview (one aircraft now, ready for more) | LANDED-UNVERIFIED (b5c912f hg1, 34f9b82 mm2); hangar look never seen by anyone yet |
| I-C45 | Annotation reader as a tool, not ad-hoc scripts | LANDED-UNVERIFIED (annot_show.mjs + note.md UI element lines) |
| I-C46 | Workers in tmux: watchable, messageable, easier to manage | LANDED-UNVERIFIED (worker.sh + worker_hook.mjs; smoke-tested start/tell/wait/ls) |
| I-C47 | Menu can be condensed | OPEN (no go yet) |
| I-C48 | Plane work in the hangar: rotate freely + F8 annotate the model | LANDED-UNVERIFIED (9ee706f hx1: F8 + part names in hangar.html), user to try |
| I-C49 | Canopy: extend over the head (cut off now), less tint, scratched plastic | LANDED-UNVERIFIED (703601e, cb1c811) |
| I-C50 | Hangar F-16: see-through gaps at the canopy/fuselage/wing-root join (1-3) + defect at the left wing leading-edge root (4) | LANDED-UNVERIFIED (12ba17e + 9fed959 + pf5_canopy aftTurtleDeck; ray-cast verified both sides), user to check in hangar |
| I-C51 | Hangar F-16: open/see-through lower aft fuselage (gap above the left ventral fin, transparent shell by the main gear bay) | LANDED-UNVERIFIED (12ba17e pf2_air, Fable), user to check in hangar |
| I-C52 | Hangar F-16: MK-82s on the right TER see-through (open cylinder ends/missing faces) | LANDED-UNVERIFIED (f80a32f pf_stores), user to check in hangar |
| I-C53 | Hangar F-16: odd black plate on the dorsal spine (the UHF blade antenna; reads as a loose box) | LANDED-UNVERIFIED (19c40a3 swept blades), user to check in hangar |
| I-C54 | Hangar F-16: cockpit tub/glareshield too wide, pokes through the forward fuselage skin | LANDED-UNVERIFIED (19c40a3 cockpit + hood narrowed), user to check in hangar |
| I-C55 | Hangar F-16: clipping at the nose/intake junction (flat splitter plate sticks out under the radome) | LANDED-UNVERIFIED (12ba17e pf2_air, Fable), user to check in hangar |
| I-C56 | Hangar F-16: engine nozzle / nozzle collar too big for the aft fuselage | LANDED-UNVERIFIED (12ba17e pf2_air, Fable), user to check in hangar |
| I-C57 | Hangar F-16: wingtip launcher attachment lacks detail; proposal: rebuild the whole airframe as one solid textured mesh, gen-AI weathering/aluminium | PARTIAL: wingtip rail landed (2d576be), panel texturing landed (1c497cb); solid-mesh rebuild not started |
| I-C58 | Hangar F-16: rudder is just a thin flap on the fin; needs to be a separate hinged part | LANDED-UNVERIFIED (2d576be + 12ba17e carved into the fin aerofoil), user to check in hangar |
| I-C59 | Hangar F-16: BFFG stores hang under the belly; mount them under the wings when loaded | LANDED-UNVERIFIED (a6b18fb) |
| I-C60 | Hangar F-16: panel textures look bad (fin, wings, stabs); generate panel textures with gen AI | LANDED-UNVERIFIED (1c497cb) |
| I-C61 | Hangar F-16: AIM-9 tail fins transparent / see-through | LANDED-UNVERIFIED (fefae09 fins + adebb21 closed tail), user to check in hangar |
| I-C62 | Hangar F-16: long dark solid block along the top of the chin intake (boundary-layer diverter box) | LANDED-UNVERIFIED (12ba17e pf2_air, Fable), user to check in hangar |
| I-C63 | Hangar F-16: flaperons (roll) are thin flaps stuck on the wing; carve them into the wing TE as separate hinged parts | LANDED-UNVERIFIED (12ba17e pf2_air, Fable), user to check in hangar |
| I-C64 | F-16 spec review leftovers: wing ~0.3-0.5 m too far forward (+5% area), stabilator root LE/tip chord off; radome, canopy, LERX, intake not yet measured | LANDED-UNVERIFIED (a6b18fb) |
| I-C65 | Hangar debug aids: checker/high-contrast ground to spot see-through holes; toggle (hide) individual plane parts | LANDED-UNVERIFIED (54ef4d7: GROUND default/checker/magenta + PARTS hide incl. glass, URL ground=/hide=), user to try |
| I-C66 | Worker dev servers never see their own edits (vite watch ignores **/.temp/**, and worktrees live in .temp/wt/) | CLOSED (54ef4d7; verified: worktree server showed a red radome edit without restart, then reverted; hangar_shot --serve works) |
| I-C67 | Dry (non-AB) exhaust glow ends in a hard cut-off | LANDED-UNVERIFIED (d685880) |
| I-C68 | Gun firing shakes the camera far too hard | LANDED-UNVERIFIED (98f77bc + gun-impact fix) |
| I-C69 | Cockpit interior too spacious; pilot too far from the dash | LANDED-UNVERIFIED (85f3f7d, 79eeb3f) |
| I-C70 | Afterburner camera shake too strong, no tunable | LANDED-UNVERIFIED (32fd1b5) |
| I-C71 | Overspeed/transonic air turbulence (vapor) passes through the canopy and the airframe, needs better detail + design | LANDED-UNVERIFIED (767688e, 31db866; look needs tuning) |
| I-C72 | Game does not load at all on iPhone 13 Pro; optimise for mobile while keeping as much visual fidelity as possible | IN-PROGRESS (mob1, Sonnet; user validates on the phone before landing) |
| I-C73 | Sun flare defect in the cockpit view (starburst drawn over the cockpit structure) | OPEN (catalog; Sonnet named; no go yet) |
| I-C74 | Desktop: mouse as an additional flight control (virtual joystick, right button = pan) | LANDED-UNVERIFIED (107aa8b, local, not pushed) |
| I-C75 | Mobile touch controls feel weird; tune them live from the desktop panel | OPEN (catalog; no go yet) |
| I-C43 | F8 annotator does not work on the main menu | CLOSED (61b6e06; verified by the user annotation ih9 on the menu, domCapture ok) |

### I-C24 Free Cam: 24 h time slider over the bar; clock must run
- Source: chat 2026-11-30 | "still I can't set the pricese time ... a slider would be greeat voer the bar" / "24hrs.." / "in the free camera the time is frozzen, lets make ti run like in real simulation"
- Where: Free Cam bar (src/ui freecam panel)
- Expected: 24 h slider above the Free Cam bar for scrubbing shadows/lighting; time advances in Free Cam at sim rate (with rate control), not frozen.
- Status: LANDED-UNVERIFIED — ebfb599 (t2c): one time row (slider, HH:MM clock, date, ◀ ▶, play, rate ×1…×3600, NOW). Worker measured ×1 = 58 sim-s/real-s, drag holds the clock, WASD works after slider. User check pending.
- Evidence: d50cff2 T overlay confirmed working by user, but slider requested.
- Gaps: —

### I-C25 Chase view (V) toggle to hide the plane and/or its effects
- Source: chat 2026-11-30 | "a switch to togle the camera from the V behid the plane withowt the plane or withowt the effect is the only way so I can asses the progress"
- Where: chase camera (V)
- Expected: key cycles NORMAL → hide FX → hide plane+FX, with on-screen indicator; listed in help.
- Status: LANDED-UNVERIFIED — 76b1ea2: key I cycles NORMAL → FX hidden → plane+FX hidden (B is brakes); headless shots by worker show jet gone in chase/orbit; user check pending
- Evidence: —
- Gaps: —

### I-C26 Condense the Free Cam bar and show FPS
- Source: chat 2026-11-30 | "thsi can be condensed and fps shown"
- Where: Free Cam bar
- Expected: compact bar, FPS readout visible.
- Status: LANDED-UNVERIFIED — ebfb599 condensed row with FPS (updates every 500 ms). Gap: FREE CAM bar still shows a duplicate FPS (freecam.js ~282) → being removed by fl1.
- Evidence: —
- Gaps: —

### I-C27 Detail-tile download size
- Source: chat (detail-tile size request)
- Where: public/media/detail_tiles, scripts/bake_detail_tiles.py
- Expected: detail tiles within the size budget without visible loss.
- Status: OPEN — decision needed: after a1c (landuse+citynight at 16 m, faint cut 2/255) total is 75.6 MB, 15.6 MB over the budget. Options: roads or rivers to 16 m, lossy citynight, higher faint threshold, or accept 75.6 MB.
- Evidence: .temp/tasks/a1c.report.md (worktree a1, not landed)
- Gaps: user decision

### I-C28 City lights should look like real light from every distance, within budget
- Source: chat 2026-11-30 | "regarding city light I am shure that we can sumulate them to look like real light form all distances, as far list are not so detaied as close one.. ask fable how to solve this so we are in bdget and still have a amazing view"
- Where: night lighting everywhere (citynight detail tiles, sodium fallback, windows, cloud glow)
- Expected: discrete lamps close up, integrating smoothly into glow at distance, same brightness at every distance; detail-tile budget met (ties to I-C27, I-A18, I-A25, I-A28, I-A29, I-C21).
- Status: IN-PROGRESS — design consult with Claude Fable 5.2 (worker f1) → .temp/tasks/f1_citylights_design.md, then phased Haiku implementation
- Evidence: —
- Gaps: —

### I-C29 Free Cam layer list (toggle clouds, bloom, shadows, …) for diagnosis and comparable screenshots
- Source: chat 2026-11-30 | "inthe free camera we can have a layer list that we can enable disable" / "like couds bloom ashadows and so on .." / "this will help diagnose and make screens that can be compered."
- Where: Free Cam UI; dev bridge; scripts/shot.mjs
- Expected: compact LAYERS panel with a checkbox per render layer (clouds, bloom/post, shadows, fog, water, buildings, trees, roads, ortho blend, night lights, HUD/jet) + "freeze time/animation" so identical frames diff at the noise floor; same toggles via bridge tools and a per-view "layers" field in shot.mjs.
- Status: CLOSED — worker fl1 (Haiku, worktree fl1, port 5249); also removes the duplicate FPS (I-C26) | fl1 LANDED e125a67 (panel, freeze, bridge, shot.mjs layers) but frozen shots still differ 0.44 → fl2 (Opus) wrote fixed-time pins (freezeAt in layers.js, clouds/storm/postfx/stars/weather pinTime, ORTHO PHOTO layer) but ran out of turns unverified → fl3 Opus continuation running (wire callers, determinism table). | fl3 LANDED 39d4e6d. VERIFIED: worker table, 2× all 11 baseline views frozen = 0.000 mean each (was 0.44 on clouds_scattered); primary re-check on main: clouds_scattered frozen A vs B = 0.000 (`.temp/shots/fl3_main_{A,B}`); LAYERS panel moved clear of time bar (`.temp/shots/fl3/fl3_panel2/layers_panel.png`). Shader-hash baseline refreshed from main 39d4e6d (old one was stale; saved as `.temp/shader_hashes_baseline.pre_39d4e6d.txt`).
- Evidence: cs1 measured 0.83 mean diff between identical runs (animated clouds); r4/tm1 regressions show clouds_scattered 1.4–4.7.
- Gaps: Free Cam cannot move while frozen (freeze pauses the sim update, by fl1 design); unfreeze to move.

### I-C35 Exposure should darken only the lights, not the whole picture
- Source: chat 2026-11-30, after the second night-light session (the user saved `render.exposure` 0.77).
- Quote: "aha can exposure be used to just darken the loghts overlal insted ofthe whole picture and the exposure should be linked to the current wrkingitem, the quere now look god tweaked."
- Where: `render.exposure` (src/sim/sky.js) is global tone-mapping exposure, so it also darkens day, sky and terrain.
- Expected: a master "All night lights" knob in the night group that scales only light emission. Exposure goes back to 1.18. Lights keep their current look: master starts at 0.77/1.18 ≈ 0.65.
- Status: CLOSED. 7fdd432 (nm1) adds `night.lights.master` (Night · brightness → "All night lights (master)") and multiplies it into the terrain nightEmis, the 3D bulbs/pools/far points, building windows, town glow and footprint-city windows; c36e296 relabels the global exposure. Live in the user's tab: exposure 1.18, master 0.65 (shot `.temp/agent/shots/20261130-231449-245.png`: lights same warm level, scene back to normal exposure). User then said "the lights are tuned" and saved: master 1.08, windows 2.2, bake glow 1.2/2.4. But the tab had lost the session exposure 1.18 before the save, so `render.exposure` is still 0.77 and the whole picture stays darkened.
- Verified: after a page reload the tab loads the saved values (master 1.08, windows 2.2, bake glow 1.2, exposure 0.77) and the user said "lighs look ok just refreshed the page". The user kept exposure 0.77. Swapping to exposure 1.18 with master ≈ 0.70 is still possible if daytime looks too dark.
- Clarified by the user: "no when I adjisted the exposure I thought tat I am setng exposeure for light in global setting not for the whole scrreen". The plain "Exposure" label misled them, so the global knob is now labelled "Exposure (WHOLE picture, day + night)". A lights-only master is the whole ask.

### I-C36 Review page: mark problems directly on the review images
- Source: chat 2026-11-30, while looking at the review page.
- Quote: "i am looking at the review a anotation tool is missing so I cna directly mark where the problems are onthe map"
- Where: `/__review/<batch>` (mcp/review/review.js, plugin.mjs, mcp/annotations.mjs).
- Expected: F8-style marks (pin, arrow, box, pen, each with a numbered text label) drawn on the current item's image. They are kept with the verdict and sent with the review. The inbox annotation includes each marked item's annotated PNG and the mark coordinates and text, so the agent sees exactly where.
- Status: LANDED-UNVERIFIED (76b73f7). Gate passes on main and the dev server serves the new page code. Keys: D toggles draw mode, 1-4 choose pin/arrow/box/pen, Ctrl+Z or Backspace undoes, plus a "Clear marks" button. Needs the user to try it in the browser.
- Gaps: marks are in image coordinates only. World positions would need the camera pose of each capture.

### I-A53 Texture on the Nanos side
- Source: chat 2026-11-30 | "can we try to fix ie the texture ont the anos side, I go there with free camera."
- Where: Nanos (above Vipava / Podnanos / Razdrto). Related: I-A12 (roads, "bad texture" 1n2) and I-A37 (rock/stony relief on Nanos).
- Annotation 20261130-232642-vec (2026-11-30 22:26): "Does nto look like a rok formation, this is now a task for generative image gen and we can test the usage of it"
  - Mark 1 (pen, outline) around the bare-rock patch on the south-west Nanos flank: world (10299, 743, 11220), 1.05 km from camera 9470,1069,11783 hdg 60 pitch -20; 45.78684, 14.01970, 3.10 km at 303° from the Nanos summit/tower.
- Expected: the bare patches read as a karst limestone rock formation (outcrops, ledges, scree) rather than blurry beige blobs with blocky, staircase edges.
- Evidence: in annotated.png the rock patches are pale beige squares with aliased edges (a low-res mask, apparently) and a smeared ortho texture with no rock structure.
- Plan (user direction): test generative imagery. tg1b adds img2img from the real ortho crop plus a free-prompt mode to the SDXL texgen tool and produces Nanos karst-rock candidates as a review batch. nr1 diagnoses where the blocky rock mask and texture come from and where a generated rock tile would plug in (knobs as tunables).
- Review 20261130-233744-o9w on the tg1b batch (2 txt2img candidates: cobble slabs, cracked mud): "it need to look like a stiked mountain gravel small detil this is rocks from close". Both candidates are close-up rock at the wrong scale. Wanted: streaked mountain gravel/scree with fine detail, as seen from a distance.
- Review 20261130-233813-sqd: on nanos_rock_s11, "thi sis more a drayed out cleay" (it reads as dried-out clay).
- Diagnosis (nr1, `.temp/tasks/nr1.report.md`): pass 3j karst_city.glsl.js paints a flat limeTone beige. The squares come from the binary rockBare land-use channel (19.5 x 14.7 m texels, about 20 px at 1 km). The rk1 stony pass is altitude-gated off at 743 m.
- Landed: 55da686 texgen img2img/free-prompt modes and the ortho crop helper (tg1b). The native ortho is 8.33 m/px, too coarse for img2img to add real structure.
- Landed: 9260908 aerial-scale scree presets (scree_gravel_streaks, karst_scree_fan) from tg1b2 (Opus).
- Review luv: the user kept p22_2x2, p22_tile, p55_2x2 and p55_tile (scree_gravel_streaks, seeds 22/55). Copies are in `.temp/texgen/out/tg1b2/`. gi1 (in-game generated-tile layer + soft rock mask, worktree `.temp/wt/gi1`, p22 as rock.jpg) is built but unlanded, with no shots yet.
- Chat 2026-12-01: "so no ai gen." The user parked AI generation; gi1 is on hold.
- Status: PARKED (user called off AI gen; gi1 unlanded in its worktree).
- Gaps: integration of the chosen tile into the terrain shader (after the user picks candidates).

### I-A54 Round grey discs around isolated buildings
- Source: annotation 20261201-001902-s11 (2026-12-01 00:19): "another worker can look at this problem round circles around buildings."
- Where: farmland south of Ajdovščina. Camera 1146,697,1826, hdg 6, pitch -71. Mark 2 circles a single house at (1154, 88, 1597); mark 1 points at the disc edge (1248, 89, 1589). A similar disc with no house sits by the road junction at the top of the frame, and there is a halo around the farm cluster.
- Expected: isolated buildings sit on the satellite imagery with at most a tight yard, and no round 60-80 m grey-green discs.
- Annotation 20261201-002233-znt (2026-12-01 00:22): "this cords". Pin at (-33915, 45, -6575) near Cormons (IT), camera -33200,4850,-5950, hdg 269, pitch -77. Read as: the same round grey discs over the Friuli farmland (several are visible around the pin). Interpretation not confirmed with the user.
- Root cause (bc1): the city bake stamps a 120 m radial G halo around EVERY footprint (`scripts/bake_roads/city.py:102`, `URBAN_HALO_M` in common.py). base.glsl.js `smoothstep(0.10, 0.60, cityUrban)` turns it into urban weight, which drives the grey karst-city grade.
- bc1 fix rejected by the primary: an 8-tap ring per terrain fragment is too heavy for the GPU, and it had no tunables. bc1b: at most 1 coarse-mip fetch, plus tunables, plus a description of the bake-side fix.
- Chat 2026-12-01: "is this a bake problem". Answer: yes at the root. The cleanest fix is in the bake (halo only where buildings cluster, zero GPU cost), pending whether the city bake runs offline from the OSM cache.
- Chat 2026-12-01 (user decision): "ok so we need to do a new bake and remove the circles it is better to rebake then modifiying it with sharers as that cost time and gpu, we nca use shaders but in the end we need to rebake". bc1b (shader version) was stopped and its changes discarded. bc2 (Haiku, worktree bc1) scales the urban G halo in `city.py` by settlement density (lone houses get no halo, towns are unchanged), then re-bakes `--city-only`. No shader change.
- Chat 2026-12-01: "wait with this we need to discus tis further. as thse circles and blis areas are not what I want.." bc2 was stopped mid-run. Its partial edits (city.py, common.py, bake_road_sdf.py; no bake output) stay unlanded in `.temp/wt/bc1`.
- Annotation 20261201-002815-sh7 (2026-12-01 00:28): "Same problem here see the greenish cast". Camera -33194,1662,-6215, hdg 46, pitch -76, over the industrial zone south of Cormons. Marks 1-2 are arrows at (-32967, 43, -6369) and (-33075, 43, -6279); mark 3 is a pen outline around the whole zone (-33012, 43, -6408). A dark grey-green blotchy cast covers the ground between and around the buildings, with blob/disc shapes along the zone edge and around single buildings. This is the same city-map halo (urban grade) as the discs.
- Options put to the user: (1) no halo, ground = satellite photo and the urban mask = footprints only (recommended); (2) grade from real OSM town outlines; (3) halo only for towns.
- Chat 2026-12-01 (user decision): "if this rebake won afect nigh lights then we need to remove this yes". A rebake WOULD change night lights, because sheen.glsl.js uses the same G halo for the night ground spill. So the fix is a daytime-only footprint ramp in the shader (option 1), with no rebake and zero extra texture fetches. bc2 was dropped; its patch is kept in `.temp/tasks/bc2.partial.patch`.
- Chat 2026-12-01: "as this will take time for the rabake can we do this and the farm land in one pas ... after is finished commit push and shutdown the pc".
- Fix (bc3, 50ba712): `urbW` = `uCityDay.w * max(uCityDay.z * landuse urban, smoothstep(uCityDay.x, uCityDay.y, cityUrban))`. Tunables: `city.day.urbanLo` 0.95, `city.day.urbanHi` 1.0, `city.day.landuseUrban` 0, `city.day.strength` 1 (panel group "Day · urban grade"). The primary agent reverted bc3's landuse.glsl change, because that term only excludes field shading from OSM urban areas and paints no tint.
- Evidence: `.temp/shots/bc3_before` → `bc3_after`, diff in `.temp/shots/bc3_diff` (`*_sbs.png`). In the s11/sh7/znt/ajd_town day views the discs and the grey-green cast are gone. Night views are unchanged: ajd_night mean 0.039 and sh7_night 0.012, both at the noise floor. Review batch: `/__review/20261201-003625-i-a54-no-more-discs-grey-green-cast-arou`.
- Gaps: with `landuseUrban` = 0, town ground between buildings is now plain satellite imagery. Raise the knob if the user wants some of the town grade back.
- Status: CLOSED (on main and verified by shots).

### I-C37 Texture generator as a persistent service shared by all workers
- Source: chat 2026-11-30 | "model should be downlowded only one and reused for allworkers, if we need more gen it can stay loaded in memory (docker) adn we just call it over http"
- Where: tools/texgen, scripts/texgen.sh, scripts/agents/haiku_task.sh.
- Expected: the SDXL weights are downloaded once and shared. A long-running Docker service keeps the model in GPU memory, and workers request textures over HTTP (127.0.0.1:7861) instead of each run reloading the model.
- Status: PARTIAL. The download is already shared: worktrees symlink the main checkout's `.temp/texgen` (e4ab9f6). The HTTP service is spec'd as tg1c and starts after tg1b lands, because both edit generate.py and the compose file.
- Gaps: VRAM is shared with the game, so the server unloads the model after it sits idle (default 15 min).

### I-C38 Sharper near ortho: use the native z15 imagery already cached
- Source: chat 2026-11-30 | "this one is a quick wn if we have 2x res laying inthe bin!" (re: the cached Esri z15 is about 3.3 m/px, but the streamed near-ortho tiles are 8.33 m/px)
- Where: scripts/bake_ortho_tiles.py, public/media/ortho_tiles/, src/world/terrain/ortho_tiles.js.
- Expected: nearby terrain uses the ortho at near-native z15 resolution (about 2.5x sharper), with no seams or colour shift and acceptable VRAM.
- Chat 2026-12-01 (user direction): "so no ai gen. lets discus how we can use the biger 2.5x resolution for near vew, and lower res fro far vew." / "withowt overloading the gpu" / "can we use the 2.x only for areas with farm land an no for the tree line as those gets the detaul from bump map."
  - AI generation is parked: fm1 was stopped (pid-killed with its container); gi1, tg1c and tg3 are on hold, unlanded.
  - ot1 stopped before baking: its python bake runs hit the approval prompt. Before shots are in its worktree (`.temp/shots/before_brief`). It parameterised the bake script (tile size, window size from meta); unlanded. Its full-theatre rebake (options A/B/C) is superseded by a sparse near tier limited to farmland (design under discussion with the user).
- Design (agreed 2026-12-01): a sparse near tier at native 3.33 m/px (3.2 km / 1024 px tiles), baked only where land use is open (farmland/meadow/vineyard/orchard). Forest, towns and rock keep the 8.33 m imagery plus bump detail. 9 extra layers go into the existing uOrthoTiles array (no new sampler, about +48 MB VRAM). Blend weight = pixel-footprint gate × open-land mask; all knobs are tunables. The colour is low-pass-matched to the far tier.
- Chat 2026-12-01: "as the sim is uploaded to git ages we decide later what is etter strategy for now do the ajdovscina regon I cna mark stuff for you if you want". Asset storage strategy is deferred; scope is the Ajdovščina region (x -9600..9600, z -6400..12800).
- Annotation 20261201-001034-3to (2026-12-01 00:10): "this area". Camera 956,3640,2635, hdg 26, pitch -73. Two pen outlines mark the farmland strip between the motorway and the Vipava, south of Ajdovščina: (1679, 84, 1736) near Dolenje and (1098, 91, 1470) near Ustje. This is the acceptance area for the near tier.
- Before shots `.temp/shots/nt1_before` (live, views `.temp/nt1_views.json`: 3to, 3to_mid 1200 m, 3to_low 350 m, 3to_high 9 km (must not change), ngm, 40i; hour 13, frozen).
- Chat 2026-12-01: "but you see the pattern in farm land stripes of mono colors. that we can use for detectiom I guess a algorithem can be written for this." fp3 (Haiku) prototypes `scripts/bake_field_mask.py`: a 3.33 m field mask from imagery texture (low local variance + shape), not OSM. Windows: 3to, podraga, a forest edge. If it is good, nt1's bake bakes it into the near tiles (mask*near + (1-mask)*far), so the runtime needs no extra texture.
- Chat 2026-12-01 (ground truth for the dark-green strips in 3to): "the ansaware this kind of fields are weed corn or similar fam land." They are crop fields (wheat/corn), so they MUST count as field in the fp3 mask. Acceptance check when reviewing fp3.
- fp3 result (worktree `.temp/wt/fp3`, unlanded; overlays in its `.temp/tasks/fp3/`): a speckle detector (|L − median3|, threshold 6) plus the OSM urban/rock veto, at about 0.06 s/km². Forest, villages, the quarry, the motorway and tree lines are non-field; smooth strips are field. Wrong: vineyards and orchards (row speckle) are non-field, small canopy blobs in forest are field, and some 3to dark crop strips are split. The worker's gate was refused by the harness; the primary runs it.
- fp3b (same worktree): reformulate as 1 − tree cover (speckle AND dark), so vineyards count as field and the 3to crop strips are field; adds a vineyard window.
- Landed: 50ad300 `scripts/bake_field_mask.py` (fp3+fp3b): field = 1 − tree cover. Final overlays: 3to 88.5% field, and its dark crop strips are field; vineyard rows are field; forest and tree lines are not. Villages and roads also count as field (sharp imagery there is fine).
- Review jro (2026-12-01 00:22) on the field-detector batch: keep 4/4 (3to, forest_edge, podraga, vineyard). Field mask accepted.
- nt1 done (runtime + 35 tiles, 10.4 MB; colour match within 0.1). nt1b: bake the field mask into the tiles (mask*near + (1-mask)*far) and make the runtime land-use mask optional (`ortho.near.landuseMask`, default 0).
- nt1b: the field mask (bake_field_mask.py) is baked into the near tiles: `out = m*near + (1-m)*far_up`. The keep rule is field fraction ≥ 0.25, giving 48 tiles and 11.4 MB in `public/media/ortho_near/`. The runtime land-use mask is optional (`ortho.near.landuseMask`, default 0).
- Chat 2026-12-01: "the detecton from befre looked quite well lets run it on the known area" → landed 58be52e.
- Evidence: `.temp/shots/nt1_before` → `nt1_after` (`.temp/shots/nt1_diff/3to_mid_sbs.png`). Fields are visibly sharper with the same colours. 3to_high is unchanged (mean 0.18), so the near tier stays off at altitude. Review batch: `/__review/20261201-003625-i-c38-sharp-near-ortho-tier-over-ajdovsc`.
- Gaps: Ajdovščina region only. The asset storage strategy (tiles currently in git) is deferred by the user.
- Status: CLOSED for the Ajdovščina region (58be52e, verified by shots).
- Gaps: the tiles are tracked in git (63 MB today); a 4x tile count is a repo-size decision for the user.

### I-C39 Main menu redesign: mission dropdown, controls only on request
- Source: chat 2026-12-01 | "fist of all lets redesing the main menu, controls are visible only on request" / "mission is a drop down"
- Where: index.html (#menu, #pause, #help), src/ui/menu.js, src/ui/style.css.
- Expected: a redesigned main menu. MISSION is a dropdown instead of 7 pills. The control map is no longer always shown beside the menu; it opens only when asked for (a CONTROLS button or a key). The pause screen follows the same rule.
- Chat 2026-12-01: "theatre is only vipa valey and we remove the other 2x , then ew change the description". The menu offers only the Vipava theater (the engine keeps the temperate/desert code), and the menu description and title are rewritten for Vipava (draft copy; the user will refine it).
- Chat 2026-12-01: "win is a drop down and quality is a drop down, time is a drop down with a time and data selector as a advanced settings." Wind, quality and time (presets) become dropdowns. The time slider and date picker move into a collapsed ADVANCED section. Weather stays as pills.
- Chat 2026-12-01: "as on the main menu we will add plane selecotre left right with plane overview in a hangar.. scene." / "WW and BS can be removed as they do not make sense here, b3 yes prepere for new planes but not now." Wild Weasel and Baghdad Strike leave the mission dropdown. The plane selector (a hangar scene with left/right arrows, prepared for multiple aircraft) is a separate later task; only the F-16 exists today.
- Landed 363a1aa (mm1). Mission/wind/quality/time are dropdowns; ADVANCED (slider + date) is collapsed; weather stays as pills. Theater is a fixed VIPAVA VALLEY line. CONTROLS button / H / ? opens the key list on the menu and pause; ESC closes only the overlay. WW/BS are gone from the list. The primary added a persistence.js fix: saved temperate/desert settings and last views are dropped at boot. Worker shots: `.temp/wt/mm1/.temp/tasks/mm1/{desk,mobile}/` (the worktree is removed after landing, so these may be gone). Menu title rebranded to ALPE-ADRIA / FLIGHT in a follow-up commit.
- Known nit: the H key chip on the CONTROLS button is cramped at 390 px width.
- Status: LANDED-UNVERIFIED. "laod I validate": the user is validating in the browser.
- Gaps: none yet. The shot tool captures only WebGL, so the DOM menu has to be checked in the user's browser or with a headless page screenshot.

### I-C40 Remove procedural landscape; rename the theater for Slovenia + neighbours
- Source: chat 2026-12-01 | "the procedral lanscape can be remoed if it does not interfer with vipava valey but we will rename this scenarion to something different like medeterian or something.. the focus is on slovenija and naigboring countries 1000km, range.."
- Where: the temperate/desert procedural theaters (engine code, not just the menu), the theater name in the menu and code.
- Expected: the procedural landscape code is removed if Vipava does not depend on it. The theater gets a broader name (e.g. "Mediterranean"). The long-term scope is Slovenia and neighbouring countries, about 1000 km.
- Chat 2026-12-01: asked for area name suggestions (Alpe-Adria, Ljubljana Gap, Isonzo/Soča Front, Northern Adriatic, …). User: "AA + flight or something would do, the name of the repo needs to be changed to and the public github pages." The direction is an Alpe-Adria (AA) + "Flight" product name. This also means renaming the GitHub repo and the public GitHub Pages URL (outward-facing; confirm the exact name before renaming).
- Chat 2026-12-01: "aa-flight as the short url is ok the full name alep adria.. good this cancge can be done while the worker works I guess." GitHub repo renamed eriksimonic/falcon-infinite → eriksimonic/aa-flight, and the local origin was updated. Pages: https://eriksimonic.github.io/aa-flight/ returns 200, and the old /falcon-infinite/ path returns 404 (expected). In-code rebrand to "ALPE-ADRIA FLIGHT" is worker rn1 (worktree rn1; index.html is excluded until mm1 lands). The local checkout directory keeps its name (memory/worktree paths).
- Landed 733274f (rn1): manifest, page titles, README, docs, snapshot names and package name moved to aa-flight. A follow-up commit rebrands the index.html boot/menu titles and the bridge SERVER_TITLE. Kept on purpose: the MCP server id 'falcon-infinite', window.__falcon, storage keys, and the bake user-agents. Pages deploys only after main is pushed.
- Status: PARTIAL. Rename landed, not pushed. Removing the procedural theaters is still notes only (no go).
- Gaps: which scenario gets the new name is unclear (the Vipava theater, or the procedural one before it is removed). The shared dependencies between the procedural code and Vipava are not mapped yet.

### I-C41 Vite file watcher ENOSPC from .temp/ worktrees
- Source: chat 2026-12-01 | "this needs to be excluded fro the vite file watcher error: ENOSPC: System limit for number of file watchers reached, watch '/home/erik/Documents/falcon-infinite/.temp/wt/mm1/.temp/tasks/mm1/probe/pause.png'"
- Where: vite.config.js `server.watch`.
- Fix: `server.watch.ignored = ['**/.temp/**', '**/__pycache__/**']`. No dev plugin relies on Vite's watcher for .temp/ (the annotation waiter uses its own fs.watch).
- Status: LANDED-UNVERIFIED. Needs the user to confirm the ENOSPC errors stopped (Vite restarts itself on a config change).

### I-C42 Menu armament / loadout selection
- Source: chat 2026-12-01 | "in the next wave add in the menu armamaent selection so we can select what we carry and we can even fly withowt external tanks."
- Where: main menu (src/ui/menu.js, index.html), loadout/weapons and the F-16 model stores (src/aircraft/f16*, combat).
- Expected: the menu lets the pilot choose the stores carried (weapons per station, external tanks on/off). Flying clean, without tanks, is possible. Weight and drag presumably follow the choice (to confirm).
- Status: OPEN. Next wave, no go given. Related: the plane selector / hangar (I-C39 pending note, prepared for more aircraft).

### I-C43 F8 annotator does not work on the main menu
- Source: chat 2026-12-01 | "the anotation f8 does not work on the menu I would tell you what to do."
- Where: src/ui/annotator.js (`_onHotkey`, `open()`, frame capture), the menu screen.
- Expected: F8 opens the annotator on the main menu (and pause and other DOM screens). The frozen frame must show the menu itself, so marks land on menu elements. The user wants to direct menu changes through annotations.
- Notes: the hotkey handler itself does not check the mode. Possible causes are a mode gate in `open()`, focus inside a `<select>` swallowing keys, or the capture being WebGL + HUD only (the bridge `capture_screenshot` has the same limit), so the DOM menu would be missing from the frame. Not diagnosed yet.
- Chat 2026-12-01: "please fix the f8". Worker f8m (Haiku, worktree f8m): diagnose, open on DOM screens, composite the DOM into the frame, record which UI element each mark is on.
- Chat 2026-12-01 (on main, before f8m landed): "f8 still closes the menu". Symptom: F8 on the menu hides or closes the menu instead of opening the annotator over it. Acceptance check for f8m: after F8 the menu stays visible under the annotator and is still there after send or cancel.
- Root cause (f8m): `_captureFrame()` froze only the WebGL + HUD layers and drew that frame over the whole page, so on the menu F8 looked like it closed the menu.
- Landed 61b6e06. New `src/ui/dom_capture.js` rasterises the visible `.screen` elements via SVG foreignObject over the frame (fail-soft to WebGL-only, with a status note). Keys are swallowed while the overlay builds. Marks record `element` {id, tag, text}; the snapshot records mode, paused, screens and domCapture. Test `tests/annotator_dom_capture_test.mjs` (17) is in npm test.
- Verified headless on the menu: `.temp/tasks/f8m/menu_page_after_f8.png` (the worktree is now removed) shows the menu under the annotator toolbar, and Enter does not start the flight. NOT verified: pause, help and crash screens; in-flight F8 regression; note.md does not print the element yet (mcp/annotations.mjs renderNoteMarkdown untouched; note.json has it).
- Verified 2026-12-01 17:52: the user submitted annotation 20261201-175236-ih9 from the menu. The frame contains the menu, mode=menu, screens=[menu], domCapture=ok, and every mark carries its UI element. Pause, help and crash are still not exercised.
- Status: CLOSED.

### Annotation 20261201-175236-ih9 (menu, 2026-12-01 17:52): layout for plane + armament
- Source: F8 on the main menu. Note verbatim: "1. remove / 2. move to the left to make palce for plane selction / 3. add plane selction currenty only one / 4. add armament selection make the default is unloaded, withowt externl tanks, the f16 model needs a update so it shows or hides the extenal tanks --- do the impelentaion on your own"
- Marks: 1 = arrow on the menu lede paragraph → remove it. 2 = pen around the whole menu column → move it left. 3 = yellow box over the centre/right → plane selector (hangar preview). 4 = cyan box at the far right → armament panel.
- Split: contract on main (`src/aircraft/loadout.js`, `src/aircraft/registry.js`, `onLoadout`/`onPlane` UI callbacks in main.js). lo1 = loadout core (ammo, mass, drag, tanks on the model, persistence). hg1 = hangar 3D preview behind the menu. mm2 = menu DOM (layout, lede removed, plane selector arrows, armament panel).
- Tracked under I-C39 (layout), I-C42 (armament) and I-C44 (plane selector).

### I-C44 Plane selector with hangar preview
- Source: chat 2026-12-01 "as on the main menu we will add plane selecotre left right with plane overview in a hangar.. scene." / "b3 yes prepere for new planes but not now" + annotation ih9 mark 3.
- Expected: ◀ ▶ selector on the menu, with the selected plane shown in a hangar scene. Only the F-16C exists now (`src/aircraft/registry.js`). The preview shows the chosen loadout (tanks/stores).
- Status: IN PROGRESS (hg1 3D, mm2 DOM).

### I-C45 Annotation reader as a tool
- Source: chat 2026-12-01 | "the tools to read the anotatnon I see that you witte the script ove and over again can't this be a tool so you just runn it."
- Fix: `node scripts/dev/annot_show.mjs [id|prefix|--list N]` re-renders any annotation from note.json. `renderNoteMarkdown` (mcp/annotations.mjs) now prints the visible screen/mode/DOM capture and, per mark, the UI element (`-> UI #menu <p> "…"`) with the world point behind it, so annot_wait and the prompt hook carry it too. Documented in the aa-session skill.
- Status: LANDED-UNVERIFIED (annotation tests pass).

### I-C46 Workers in tmux: watchable, messageable, easier to manage
- Source: chat 2026-12-01 | "you need to tel to the workers to hurry!" / "what are we missing so you can message agents?" / "whay do you run the as claude -p ?" / "lets change this how we do it so ti is better and more easy managable."
- Plan (proposed, awaiting go): run each worker as an interactive `claude` in a named tmux session (`tmux attach -t <name>` to watch or type), so the primary can message it with `tmux send-keys`. Same Haiku model, worktree and `wt_finish.sh` landing. Completion is signalled by the worker writing `.temp/tasks/<name>.out`. Fallback: an inbox file + PostToolUse hook. Do it after lo1/mm2/hg1 land, so they are not interrupted.
- Done 2026-12-01: `scripts/agents/worker.sh` (start|tell|ls|wait|report|attach|stop) + `worker_hook.mjs` (Stop/UserPromptSubmit hooks write .state and .out). Smoke-tested with a throwaway worker: start, tool allowlist in dontAsk mode, report capture, tell mid-session, wait, ls. wt_finish.sh kills the tmux session. AGENTS.md §1b, the aa-session skill and session_status.mjs updated. haiku_task.sh kept for headless jobs.
- Status: LANDED-UNVERIFIED (first real use: the next wave of workers).

### Wave ih9 landed 2026-12-01 (lo1 b94ead0, mm2 34f9b82, hg1 b5c912f); gate green on main
- Menu: lede gone, column on the left (440 px), plane selector ◀ F-16C ▶ bottom-centre (arrows dimmed, one plane), ARMAMENT panel on the right (presets CLEAN/FERRY/AIR-TO-AIR/STRIKE/FULL LOAD + per-store selects, CUSTOM tag). Keys [ ] and ←/→ step the plane.
- Loadout: default CLEAN (no stores, no tanks). Tanks: +150 kg each, Cd 0.0055 each, +2,500 lb fuel each (capacity 12,000 vs 7,000 lb). Racks hide when empty; with 2 × AIM-9 the wingtips show. The AIM-9 release order was fixed to match the model. Loadout and plane are saved in the sticky settings. Changes made in flight apply at the next start.
- Hangar: `#hangar-canvas` (z 12) behind the menu, own renderer, hangar shell + F-16 on a 6°/s turntable centred at 58% width; tunable `hangar.lamps`; included in F8 captures.
- Follow-ups (not done):
  1. hangar visuals were never seen: hg1 could not start a dev server, so framing and lighting are guesses;
  2. the main world still renders under the hangar: make flight_loop skip it while `app._hangarCoversScreen`;
  3. `src/core/mcp_bridge.js` FUEL_CAPACITY_LB = 7160 ignores tank capacity;
  4. missions do not warn when the stores they need are missing (SEAD/strike need A/G, CAP needs AIM-9);
  5. menu not checked at 1000–1100 px; pills and keys not clicked in a browser.

### I-C47 Menu can be condensed
- Source: chat 2026-12-01 | "menu can be condensed."
- Status: OPEN (no go yet; details to come, ideally as an F8 annotation on the menu).

### I-C48 Plane work in the hangar: rotate freely + annotate
- Source: chat 2026-12-01 | "next thign I want to work on the plane, we have a hangard setup so I can comment and anotate and rotate the plane as I wish"
- Expected: a hangar mode (menu hangar preview, or hangar.html) where the user can orbit/zoom the F-16 freely and press F8 to annotate the model, with marks that resolve to plane parts. Note: drag-orbit was skipped in hg1. hangar.html has OrbitControls but no F8 annotator/bridge.
- User 2026-12-01: "no there is another view in game for debuggin __hangar or something we can use that one." That view is the standalone showroom `hangar.html` (`src/hangar/hangar.js`): OrbitControls, apron, stores/engine/time controls, `window.__hangar = { jet, flight, camera, setCam, applyTimeOfDay, setStores }`. Plan: use it for I-C48 (add F8 annotator + bridge there) rather than the menu preview.
- Status: OPEN (next focus, no go yet).

### I-C49 Canopy from the cockpit: coverage, tint, scratches
- Source: annotation 20261201-182817-pts (cockpit, night, fov 140). Note verbatim: "for later or a subworker, the canape needs to extend over the head not cut off like this, the canape tint needs to be a little les and scratches needs to be present, for that you can use the gen ai to generate a plastic scratch marks like used surface, but this is not necesary and required."
- Marks: 1 = circle in the upper right sky and 3 = a stroke along the canopy edge at the upper middle (the tinted canopy ends in a visible arc above the HUD, with untinted sky beyond: it does not reach over the pilot's head). 2 = circle on the tinted area to the right of the HUD (tint too strong).
- Expected: the canopy covers the whole view overhead; lighter tint; subtle used-plastic scratches. Texgen (parked SDXL, see the aa-session skill §3b) is optional for a scratch texture; a procedural one is fine.
- Side note: the HUD stores line shows AIM-9 0 / MK-82 0 / BFFG 0, so the CLEAN default works in flight.
- Status: OPEN (for later; no go yet).
- 2026-12-01 hx1 landed (9ee706f): F8 in `hangar.html` (dev builds or `?annotate=1`). Orbit and turntable freeze while annotating. Marks ray-cast the jet and report the part plus jet-local metres (`-> PART tank_L (local x … )`). The note carries the orbit pose, stores and time of day. Named parts: tank_L/R, pylon_tank/ter/aim9_L/R, ter_rack_L/R, aim9_wingtip/outboard_L/R, bffg_L/R, sniper_pod_R, hts_pod_L, ventral_fin_L/R, nozzle, tailFin, wingL/R, stabL/R. Canopy, intake, gear, rudder and fuselage still report `airframe` (name them when we work on those parts). No MCP bridge in hangar.html. Gate green; the live browser check was not done by the worker.

### I-C50 Hangar F-16: non-closed geometry at the canopy sill / wing root
- Source: annotation 20261201-183230-x6h (hangar.html, camera 3,6,-3 hdg 232 pitch -51 fov 38, looking down on the right side of the cockpit and the right wing root).
- User said: "4 defect , 1.2.3 non closed geometry see trought needs to be fixed"
- Marks:
  1. canopy sill / forward canopy frame, right side, where the frame meets the fuselage: gap you can see through. Resolves to PART cockpitAnodised (local x 0.58 y 0.77 z -1.08).
  2. right fuselage side below the canopy rail: open seam/sliver, see-through. PART fuselage (local x 0.58 y 0.41 z -1.15).
  3. just ahead of mark 1 on the fuselage side (strake/LERX blend toward the canopy): open triangular sliver. PART fuselage (local x 0.56 y 0.43 z -0.73).
  4. right wing leading-edge root where it meets the fuselage/LERX: a loose triangular flap with a dark/red sliver (wrong or missing faces). PART wingR (local x 0.93 y 0.04 z -1.07).
- Expected: closed, watertight joins between canopy frame, fuselage side, LERX and wing root; no see-through slivers from any angle.
- Status: OPEN (catalog batch 20261201; no go yet).

### I-C51 Hangar F-16: open lower aft fuselage (ventral fin gap, see-through belly shell)
- Source: annotation 20261201-183310-cs3 (hangar.html, camera -2,1,8 hdg 10 pitch -1 fov 38: low, behind and left of the jet, looking forward under the left wing/stabilator).
- User said: "1. gap\n2. transaprency need closing"
- Marks:
  1. underside of the left aft fuselage where the left ventral fin hangs: a gap between the belly skin and the top of the fin (fin not attached / belly not closed). PART fuselage (local x -0.33 y -0.25 z 5.06).
  2. lower left fuselage further forward, above the main gear / centreline stores: a curved open shell edge, see-through (single-sided or missing belly faces). PART fuselage (local x -0.36 y -0.26 z 3.36).
- Expected: closed belly between the main gear bay and the nozzle; ventral fins seated flush on the skin; no back-face/see-through from below.
- Related: I-C50 (same class of defect: non-watertight fuselage mesh), fix in the same pass.
- Status: OPEN (catalog batch 20261201; no go yet).

### I-C52 Hangar F-16: see-through MK-82 / TER stores
- Source: annotation 20261201-183338-1iq (hangar.html, camera 3,2,7 hdg 340 pitch -3 fov 38: low behind the right wing, looking forward).
- User said: "transaprency and see trought"
- Marks:
  1. circle around the green MK-82 cluster on the right wing's TER (ter_rack_R / pylon_ter_R): looking from behind, the bomb bodies show round holes and open shells (backgrounds visible through them); fins look like loose slivers. The mark ray missed the mesh (reported "sky"), which itself suggests open/back-face-culled faces at that spot.
- Expected: MK-82 bodies closed (capped tail/nose, double-sided or correctly wound faces), fins attached to the body; same for the left TER (green bombs visible in cs3 too).
- Related: I-C50, I-C51 (same see-through class, plane/stores meshes).
- Status: OPEN (catalog batch 20261201; no go yet).

### I-C53 Hangar F-16: unrecognisable black plate on the dorsal spine
- Source: annotation 20261201-183350-cp1 (hangar.html, camera 5,5,6 hdg 325 pitch -23 fov 38: above and behind the right wing, looking forward along the spine).
- User said: "what is this??"
- Marks:
  1. pin on a flat black rectangle standing on the dorsal spine behind the canopy. PART airframe (local x 0.01 y 0.94 z 1.65).
- What it is: the UHF blade antenna, `src/aircraft/f16/forebody.js:303` — a plain `BoxGeometry(0.024, 0.24, 0.30)` in `darkTrimMat` at (0, 0.905, 1.55), tilted -0.42 rad. From above it reads as a squarish black slab that does not look attached or shaped like a blade (no sweep/taper, no root fairing). The IFF blade at z 3.05 is built the same way.
- Expected: a recognisable swept, tapered blade antenna seated on the spine (root fairing, skin-grey or dark-grey, smaller footprint), or removed if it can't read correctly; same treatment for the IFF blade.
- Status: OPEN (catalog batch 20261201; no go yet).

### I-C54 Hangar F-16: cockpit interior too wide, clips through the airframe
- Source: annotation 20261201-183419-om9 (hangar.html, camera 6,4,-7 hdg 224 pitch -17 fov 38: front-right, slightly above).
- User said: "the cockpit is to wide and is cliping the airfarame"
- Marks:
  1. right canopy rail at the front of the cockpit: the glareshield edge sits outside the rail/skin line. PART glareShield (local x 0.57 y 0.86 z -3.42).
  2. right forward fuselage side below the rail: a dark wedge of the cockpit tub shows through the grey skin. PART cockpitDark (local x 0.54 y 0.43 z -3.60).
- Expected: the cockpit interior (tub, glareshield, side consoles) fits inside the forebody cross-section at every station (|x| below the skin half-width with a small margin), so nothing pierces the skin from outside; the in-cockpit view must still look right (check the cockpit camera after narrowing).
- Related: I-C50 (canopy sill gaps on the same side; likely the same forebody/cockpit fit problem), I-C49 (canopy coverage from inside).
- Status: OPEN (catalog batch 20261201; no go yet).

### I-C55 Hangar F-16: clipping at the nose / intake junction
- Source: annotation 20261201-183442-ejz (hangar.html, camera -2,1,-10 hdg 170 pitch -1 fov 38: low, in front and slightly left of the nose).
- User said: "more clipping"
- Marks:
  1. pin under the left side of the radome, at the top of the chin intake: a flat dark plate (intake upper lip / splitter) sticks out sideways past the nose and the radome underside, with the radome base intersecting it. The mark ray reported "sky" (it slipped between the parts), so there is an open gap there too.
- Also visible in the shot (not marked, note for the pass): the radome's rear edge steps against the forebody skin instead of blending; the intake mouth reads as a flat black oval.
- Expected: the radome, forebody and chin intake lip meet cleanly; the splitter/upper lip stays within the intake width and tucks under the forebody; no gaps between them.
- Related: I-C50/I-C54 (forebody fit), I-C51.
- Status: OPEN (catalog batch 20261201; no go yet).

### I-C56 Hangar F-16: nozzle too big
- Source: annotation 20261201-183504-51y (hangar.html, camera -5,2,13 hdg 20 pitch -4 fov 38: behind-left, low, looking forward at the tail).
- User said: "to big and " (note ends mid-sentence; ask the user for the rest before fixing)
- Marks:
  1. pin on the rim of the exhaust nozzle. PART nozzleCollar (local x -0.47 y 0.28 z 6.79).
- Seen in the shot: the nozzle collar + petals are wider than the aft fuselage around them and stick out as an oversized ring; inside, a flat bright orange disc with a few dark spokes (afterburner/flame-holder look even with the engine at idle in the hangar).
- Expected: nozzle diameter matched to the aft-fuselage taper (collar flush with the skin, petals slightly smaller); the rest of the note may add more.
- Status: OPEN (catalog batch 20261201; no go yet; note truncated).

### I-C57 Wing attachment detail + whole-airframe solid mesh with textures
- Source: annotation 20261201-183631-vak (hangar.html, camera 8,7,9 hdg 321 pitch -24 fov 38: above and behind the right wing).
- User said: "it needs detail fo the wing attachamnt it can be, cant we make all this a solid mash and apply texture on ti, this would be a good job for the gen ai to add the weathering and aluminium parts to the desing? what do you think,, this not is for the whole airframe not only for this part here."
- Marks:
  1. pin on the right wingtip launcher rail (the AIM-9 rail): a plain dark box bolted onto the wingtip with no fairing or detail where it joins the wing. PART airframe (local x 4.92 y 0.08 z 2.83).
- Proposal (user, applies to the whole airframe): replace the many overlapping primitives with one watertight skin mesh, UV-mapped and textured; use gen-AI for weathering and the bare-aluminium/panel parts.
- Agent view (answered in chat): agree. Most of I-C50..I-C56 come from separate primitives that overlap or leave slivers; one lofted skin (cross-sections → a single welded mesh, with wings/fins/LERX blended in) fixes that whole class of defect. Texturing: proper UVs + a panel-line/rivet atlas made in code, and gen-AI (parked SDXL texgen) for tileable weathering/grime/aluminium detail mixed in with masks. Gen-AI should not paint the whole UV layout in one go, because it can't keep panel lines aligned across seams. Big job: needs its own spec + plan, probably after the quick gap fixes or instead of them (decide at go).
- Status: OPEN (catalog batch 20261201; design decision pending at go).

### I-C58 Hangar F-16: rudder as a proper separate part
- Source: annotation 20261201-183724-jbd (hangar.html, camera -18,7,10 hdg 60 pitch -16 fov 38: left side, slightly behind and above).
- User said: "yaw does is just a flap it needs to be separete part so it looks nice"
- Marks:
  1. stroke along the trailing edge of the vertical fin: the rudder reads as a thin plate/flap stuck on the fin's side (a sliver with its own edge visible), not as the rear section of the fin. The mark ray reported "sky" (thin part). Hangar part names: rudder still reports `airframe` (I-C48 note).
- Expected: the rudder is the aft part of the fin's own aerofoil (same thickness, flush), split along a visible hinge line, with its own pivot so yaw input rotates it; named `rudder` for the annotator. Same idea likely applies to flaperons/stabs (check during the pass).
- Related: I-C57 (solid-mesh rebuild would define control surfaces as separate pieces anyway).
- Status: OPEN (catalog batch 20261201; no go yet).

### I-C59 BFFG stores belong under the wings, not under the belly
- Source: annotation 20261201-183838-8i0 (hangar.html, camera -11,2,-13 hdg 137 pitch -1 fov 38: front-left side view at ground level).
- User said: "1,2 if the BFG is attached add them under the wings somwhere here 3"
- Marks:
  1. pin on the right BFFG (cyan-ringed store) under the belly, almost touching the apron. PART bffg_R (local x 0.20 y -1.14 z -2.09).
  2. pin on the left BFFG, same place. PART bffg_L (local x -0.40 y -1.01 z 0.74).
  3. arrow from the ground up to the underside of the left wing, inboard/mid-span, just behind the main gear (arrow tip resolved on the fuselage side at local x -0.53 y -0.09 z 2.68; the intent is the wing station under it).
- Expected: when the BFFG loadout is selected, the two BFFGs hang from under-wing pylons (one per wing, around the inboard/mid stations indicated by mark 3) with proper pylons, instead of side by side under the fuselage; ground clearance and no clash with the gear, TER/MK-82s or tanks in any loadout combination. Check the menu loadout presets and `setStores` in hangar.js.
- Status: OPEN (catalog batch 20261201; no go yet).

### Batch 20261201 plane fixes: landing note
- Landed: f80a32f (pf_stores), caaf74a (pf_engine), 2d576be (pf_aft), 19c40a3 (pf_fore). Gate green on main after all four; hangar_shot replays of every annotation view in `.temp/shots/pf_final/` (contact.png) reviewed by the primary.
- Remaining checks: I-C50 left-side sill, I-C51 mark 2 actual location (worker capped the intake loft end at z 1.30, the mark said z 3.36), the UHF/IFF blades close-up, I-C56 hangar default throttle 65% still shows a bright interior (open question: hangar opens at idle?).

### Follow-up annotation 20261201-185716-j71 (verification of batch 20261201)
- Source: annotation 20261201-185716-j71 (hangar.html, camera -8,3,-7 hdg 127 pitch -7 fov 38: left side, front ¾, low).
- User said: "1. move forward 20%\n2. still see trought missing triangles"
- Mark 1 → **I-C59**: on the left BFFG (bffg_L local x -1.85 y -0.48 z 0.70), now under the wing in front of the main gear. Move the BFFGs (and their pylons) forward by 20% (read as: ~20% of the store/pylon length, about 0.5-0.6 m forward; confirm at go if unclear). Keep them clear of the main gear and TER/tank.
- Marks 2 + 3 → **I-C50 (left side)**: just behind the aft end of the canopy on the LEFT side, where the canopy rail/sill meets the spine and fuselage side (fuselage local x -0.43 y 0.60 z -0.80; mark 2 ray went to sky, so there is a real hole). Small missing triangles, see-through. The right-side fix (19c40a3) was not mirrored or does not cover this station.
- Status: OPEN (catalog, no go yet).

### I-C60 Panel textures: replace with gen-AI panel textures
- Source: annotation 20261201-185811-wbp (hangar.html, camera -3,6,11 hdg 15 pitch -19 fov 38: above and behind the left wing, looking forward over the tail).
- User said: "bad texture use gen ai to generate textures for pannels.\n6 7 transparent"
- Marks (texture): 1 = vertical fin, both sides (mark ray hit sky past the fin edge); 2 = left wing upper surface (wingL x -2.49 y 0.08 z 0.92); 3 = left stabilator (stabL x -1.21 y -0.03 z 5.46); 4 = right stabilator; 5 = right wing outboard (wingR x 3.94 y 0.05 z 2.29).
- What's wrong (seen): the current procedural panel atlas (`src/aircraft/f16/textures.js`) reads as a flat grey sheet with a regular grid of thin rectangles and dark crosses. It looks like graph paper, not panels: no plate tonal variation, no fasteners in rows, no wear/streaks, and the same pattern repeats on fin, wings and stabs.
- Expected: believable panel surfaces using gen-AI (parked SDXL texgen, `scripts/texgen.sh`): tileable panel/plate detail, rivet rows, subtle tonal variation per panel, weathering/grime streaks and some bare-aluminium wear, blended over correct per-part UVs so panel lines line up with each part's shape. Same plan as the texturing half of I-C57 (code draws the panel-line layout; gen AI supplies tileable detail/weathering mixed in with masks).
- Related: I-C57 (solid-mesh rebuild + texturing proposal); decide at go whether I-C60 runs on the current meshes first.
- Status: OPEN (catalog batch 20261201b; no go yet).

### I-C61 AIM-9 tail fins see-through
- Source: annotation 20261201-185811-wbp, marks 6 and 7.
- Marks: 6 = tail fins of the left outboard AIM-9 (aim9_outboard_L); 7 = tail fins of the left wingtip AIM-9 (aim9_wingtip_L). Both mark rays went to the sky, so the fins are single-sided/transparent from this view.
- Expected: AIM-9 fins solid from every angle (thickness or double-sided, correct winding); check canards and the right-side missiles too. Code: `stores.js` buildAim9x / finGeo / finCross.
- Status: OPEN (catalog batch 20261201b; no go yet).

### Follow-up annotation 20261201-185826-t6u → I-C56 (nozzle, after caaf74a)
- Source: annotation 20261201-185826-t6u (hangar.html, camera 1,2,12 hdg 354 pitch -1 fov 38: straight behind the jet, low).
- User said: "see trought"
- Marks:
  1. lower right edge of the nozzle, between the outer petals and the aft fuselage skin (fuselage x 0.16 y -0.27 z 6.55): a see-through sliver.
  2. upper right edge, between the petals and the collar (flameHolder x 0.31 y 0.37 z 6.59): the same see-through gap.
- Seen in the shot (not marked): a thin ring floats just outside the nozzle, offset from it (a leftover outer ring/lip that wasn't resized with the collar); at the hangar default 65% throttle the interior is still a flat bright orange web (open question to the user: should the hangar open at idle?).
- Expected: shrinking the collar in caaf74a opened gaps. Close the annulus between the boat-tail skin, the collar and the petals (overlap them or add a closing ring/end cap), and remove or resize the floating ring. Solid from every rear angle.
- Status: OPEN (catalog batch 20261201b; no go yet).

### Follow-up annotation 20261201-185854-266 → I-C51 (ventral fins, after 2d576be)
- Source: annotation 20261201-185854-266 (hangar.html, camera -4,2,11 hdg 17 pitch -1 fov 38: low, behind-left).
- User said: "not long enought the lenght was correct before but the gap was the problem"
- Marks: 1 = left ventral fin (ventral_fin_L x -0.59 y -0.40 z 5.24); 2 = right ventral fin (ventral_fin_R x 0.60 y -0.52 z 5.47).
- Cause: pf_aft moved the whole ventral pivot up 0.16 m (y -0.34 → -0.14) to bury the root, which also raised the tips, so the fins now reach less far down.
- Expected: restore the original fin depth/tip position (pre-2d576be) and close the gap by extending the ROOT upward into the belly/boom instead of moving the whole fin.
- Also seen (not marked): from this angle the vertical fin reads as two parallel slabs. The new rudder (I-C58, 2d576be) looks like a second fin beside the first, not a flush aft section. Check the rudder thickness/offset in the same pass.
- Status: OPEN (catalog batch 20261201b; no go yet).

### Follow-up annotation 20261201-185930-b2r → I-C50 (aft canopy / spine junction, top view)
- Source: annotation 20261201-185930-b2r (hangar.html, camera -2,14,-1 hdg 102 pitch -81 fov 38: almost straight down on the cockpit).
- User said: "still see trought"
- Mark 1: circle on the aft end of the canopy where it meets the dorsal spine. PART airframe (local x -0.05 y 0.94 z -0.83), probably the spine's forward bulkhead (forebody.js ~282, "Forward bulkhead closing the spine arch") and the aft canopy/sill ends.
- Seen: under the canopy, the aft end shows a row of jagged sawtooth triangles (spikes) with the apron visible between them, on both sides of the centreline; the same sawtooth spikes stick out along both sills just ahead of the wing root (also visible in j71 and in the x6h replay).
- Expected: a closed, smooth bulkhead/fairing between the canopy's aft end and the spine; no spikes, no see-through from above or the sides. Same station as the j71 left-side report, so fix together.
- Status: OPEN (catalog batch 20261201b; no go yet).

### I-C62 Solid dark block along the intake roof
- Source: annotation 20261201-185957-wa7 (hangar.html, camera 5,3,-11 hdg 207 pitch -11 fov 38: front-right, slightly above).
- User said: "what is this solid block of" (note ends mid-sentence)
- Mark 1: pin on the upper right edge of the chin intake, where a long flat dark bar runs from the intake mouth back toward the main gear. PART airframe (local x 0.42 y -0.28 z -3.56).
- What it is: the boundary-layer diverter fairing, `src/aircraft/f16/forebody.js` (~line 395), a plain `BoxGeometry(0.96, 0.07, 3.80)` in `darkTrimMat`. It is a 3.8 m long, 0.96 m wide black slab between the belly and the intake roof, and it sticks out past the intake sides as a hard black edge.
- Expected: the diverter reads as part of the airframe: a narrow, recessed slot/channel (dark only inside the gap), with the intake roof blending into the belly in skin grey; nothing poking out sideways past the intake. Fix together with I-C55 (splitter) in forebody.js.
- Status: OPEN (catalog batch 20261201b; no go yet).

### I-C63 Flaperons carved into the wing (like the rudder)
- Source: annotation 20261201-190042-7n0 (hangar.html, camera -1,12,5 hdg 8 pitch -61 fov 38: above and behind, looking down on the wings).
- User said: "Rol has the same problem as yaw need to be carved in the wing. liek 2"
- Marks: 1 = pin on the right flaperon (wingR x 2.94 y 0.02 z 3.01); 2 = yellow outline of the flaperon area on the right wing's trailing edge, inboard to mid-span (wingR x 2.84 y 0.04 z 2.65), showing where the surface should be.
- Expected: same treatment as the rudder (I-C58): each flaperon is the aft section of the wing's own aerofoil, flush with the same thickness, with a visible hinge line/gap at the outline in mark 2, on its own pivot so roll/flap input rotates it; named `flaperonL/R` for the annotator. Both wings. Check that the f16.js control-surface update still drives it. Consider the stabilators/LEF too for consistency.
- Related: I-C58 (rudder; user's 266 shot suggests the rudder still reads as a second slab, so don't copy that look), I-C57.
- Status: OPEN (catalog batch 20261201b; no go yet).

### Follow-up annotation 20261201-190121-ytt → I-C55 (radome / intake join, close-up)
- Source: annotation 20261201-190121-ytt (hangar.html, camera 1,1,-7 hdg 185 pitch -1 fov 38: about 1 m in front of and under the nose, looking aft).
- User said: "translucnence"
- Mark 1: circle under the right side of the radome base, where the radome, the grey forebody skin and the flat splitter plate above the intake meet. PART radome (local x 0.24 y -0.15 z -5.70).
- Seen: the grey forebody skin curls down past the radome as a thin, single-sided sheet: it is translucent/see-through from this angle, with the splitter plate and the radome base showing through it, and its edge hangs free below the radome. The flat splitter plate still reads as a slab under the nose, and the intake mouth is a flat black disc.
- Expected: the radome base and the forebody skin form one closed surface (no single-sided flaps, no free edges); the skin ends on or under the radome, not past it; the splitter tucks into the skin. Fix together with I-C62 (diverter) in forebody.js.
- Status: OPEN (catalog batch 20261201b; no go yet).

### Batch 20261201b go (2026-12-01)
- User: "use a fable worker for this fixes as haiku is not up to speed for the airframe, it should review it and make it up to f16 specs". Airframe → pf2_air (Fable, `WORKER_MODEL=claude-fable-5-2`): open defects I-C50/51/55/56/58/62/63 plus a spec review against the user's reference images (`.temp/refs/f16/`, 15 images, not committed: third-party/watermarked). Stores → pf2_stores (Haiku): I-C59 forward 20%, I-C61 AIM-9 fins.
- Not in this pass: I-C60 gen-AI panel textures, I-C57 textured solid-mesh rebuild (pf2_air may re-loft sections geometrically).

### Batch 20261201b landing note
- Landed: fefae09 (pf2_stores: I-C59 BFFG +0.55 m forward, I-C61 DoubleSide AIM-9 fins), 12ba17e (pf2_air, Fable: canopy/spine join rebuilt on ring lines with an aft bulkhead and sill fairings to z 1.9 on both sides; ventral pivot back to y -0.34 with the root extended up; rudder, flaperons (flaperonL/R) and LEFs carved from their own aerofoils with hinge gaps; radome base shares the first fuselage ring, splitter box removed; diverter = dark wedge in the slot + grey roof-to-belly fairing; nozzle collar as a closed shell, petals hinge at a fixed root and morph; fin planform to spec (chord 2.75 m, LE 47.5°, tip TE z 7.00); windscreen starts at z -4.78; 4 IFF blades ahead of the windscreen). Gate green on main; replays of every batch-b annotation view in `.temp/shots/pf2_final/contact.png` reviewed by the primary.
- References: `.temp/refs/f16/` (16 images + README; not committed).

### I-C64 F-16 spec review leftovers (from pf2_air)
- Wing sits about 0.3-0.5 m too far forward against both top-view drawings (TE z 3.10 vs ~3.4 / ~3.65); wing area 29.3 m² vs 27.9 m² (+5%). Moving the wing also moves every pylon, store, station constant and the main gear: needs one coordinated task (wings.js + stores.js + stations.js + gear.js).
- Stabilator: root LE z 4.40 vs ~4.85 in ref 03, tip chord 0.60 m vs ~1.0 m (read off a small drawing, ±0.2 m).
- Not measured yet: radome length/shape, canopy bubble height + cross-section (ref 15), LERX planform, chin intake size, speedbrakes, gear stance.
- Deflected control surfaces and the AB nozzle only checked numerically (hangar has no deflection URL params).
- Status: OPEN (decision needed).

### Follow-up annotation 20261201-192714-b5o → I-C50 (after 12ba17e)
- Source: annotation 20261201-192714-b5o (hangar.html, dusk, camera -5,6,-1 hdg 98 pitch -45 fov 38: above-left, looking at the aft half of the canopy).
- User said: "this areas still show throught fuselage"
- Marks: 1 = rectangle inside the canopy behind the ejection seat, just ahead of the canopy's aft end (canopy x -0.38 y 1.08 z -1.48); 2 = small area just behind the seat headrest (canopy x -0.41 y 1.10 z -1.69).
- Seen: looking down through the canopy glass behind the seat there is no floor/deck/bulkhead. You see straight through the fuselage to the wing and apron below. The new cockpit cutout (12ba17e, cut on ring lines out to z -1.00) and the aft bulkhead leave the bay between the seat back and the canopy's aft end open from above.
- Expected: a closed aft cockpit deck/turtle-deck under the canopy behind the seat (avionics bay shelf, dark), meeting the aft bulkhead and both sills, so nothing below is visible through the glass from any angle (ref 13, 14).
- Status: OPEN (catalog batch 20261201c; no go yet).

### Follow-up annotation 20261201-192832-d3d → I-C59 (after fefae09)
- Source: annotation 20261201-192832-d3d (hangar.html, dusk, camera 19,7,-19 hdg 226 pitch -13 fov 38: front-right, far).
- User said: "the bff needs to be moed 20% forward as alredy seed"
- Mark 1: pin on the tail end of bffg_R (cyan rings), just ahead of the right main wheel (local x 1.86 y -0.50 z 0.20).
- fefae09 moved it 0.55 m (20% of the 3.3 m store). The user still wants it further forward. Batch c go (user: "do the work with sonet as this fixes should be easy"): move another ~20% of the store length (+0.66 m, total 1.21 m), keeping the pylon under the wing and clear of the intake/tank/gear.
- Status: IN-PROGRESS (pf3, Sonnet).

### Follow-up annotation 20261201-194211-q1j → I-C50 (after 9fed959)
- Source: annotation 20261201-194211-q1j (hangar.html, camera 5,6,-2 hdg 260 pitch -38 fov 38: above-right, looking at the canopy's aft end).
- User said: "on both sides I can see trought"
- Mark 1: circle at the very aft end of the canopy, right side, where the glass tapers into the spine (canopy x 0.22 y 1.08 z -1.26). The user says the same happens on the left.
- Seen: the new aft deck (9fed959) closes the middle, but in the last ~0.3 m of the canopy the outer corners between the deck edge, the sill and the tapering glass are still open, and the apron shows through the glass there.
- Expected: the deck (or the sill fairing) follows the canopy's tapering plan all the way to the aft bulkhead, so no corner gaps remain on either side; check from above-left, above-right and directly above.
- Status: OPEN (catalog batch 20261201d; no go yet).

### Follow-up annotation 20261201-194312-zl9 → I-C61 (after fefae09)
- Source: annotation 20261201-194312-zl9 (hangar.html, camera -5,2,6 hdg 37 pitch -2 fov 38: low, behind-left, close to the left outboard AIM-9).
- User said: "the sidewinders from the back are see trought"
- Mark 1: pin on the tail end of the left outboard AIM-9 (aim9_outboard_L). The ray went through the missile and hit the airframe behind it (x -3.27 y -0.62 z 2.48).
- Seen: the fins are solid now (DoubleSide), but the missile body's aft end is an open tube: from behind you look into or through the body. The motor nozzle end has no cap or nozzle.
- Expected: close the aft end of every AIM-9 body (dark motor nozzle recess + end cap), with correct winding; check the nose/seeker end and the wingtip and right-side rounds too; buildAim9x / latheZ in stores.js (capped profile like the MK-82 fix in f80a32f).
- Status: OPEN (catalog batch 20261201d; no go yet).

### Follow-up annotation 20261201-194628-8qj → I-C59 (after 9fed959)
- Source: annotation 20261201-194628-8qj (hangar.html, camera -4,5,-8 hdg 153 pitch -26 fov 38: front-left, above).
- User said: "how sily i told you to move the bffg forward you moved the attachamnt. and the bffg"
- Mark 1: pin on the left BFFG pylon (pylon_bffg_L x -1.75 y -0.25 z -0.67).
- What went wrong: fefae09 and 9fed959 shifted the BFFG AND its pylon together (BFFG_SHIFT moves both), so relative to the pylon nothing changed and the pylon now sits far forward under the wing.
- Expected: the pylon stays at its original wing station (pre-fefae09, BFFG_Z base 0.30); only the store slides forward on the pylon by 20% of its length (0.66 m), so it visibly hangs forward of its attachment. Keep it clear of the main gear and the intake.
- Status: OPEN (catalog batch 20261201d; no go yet).

### I-C65 Hangar debug aids: contrast ground + hide parts
- Source: chat 2026-12-01 | "it would be beneficial if the hangar ground would have a checker or very contrasty collor and I can ir remove some parts of the plane."
- Expected: in `hangar.html` (`src/hangar/`), (1) a ground toggle: checker or a loud solid colour (e.g. magenta/green checker), so any see-through gap in the airframe stands out at once in the view and in F8 shots; (2) part visibility toggles: a list of the named parts (canopy, glass, fuselage, wings, stores, …) with show/hide, so inner geometry can be inspected (e.g. hide the canopy glass to see the aft deck). Ideally URL params for both (e.g. `?ground=checker&hide=canopy,tank_L`) so `scripts/dev/hangar_shot.mjs` can use them and workers can check holes without hacking materials (the failed pf4 attempt needed exactly this).
- Status: OPEN (catalog; no go yet).
- I-C50 q1j: hole found by pixel ray-cast (pf5_canopy, Fable). Rays entered the right glass and left through the left sill fairing, which is single-sided and culled from inside, between z -1.10 and -0.99. The white BFFG pylon/LEF/apron showed through. Fix: a closed dark `aftTurtleDeck` from z -1.52 to -0.99 under the glass. Apron pixels in the q1j window went from 208 to 81/82 (the rest is ordinary transparency over the crown). Worker note: the worktree Vite server does not pick up edits; shots are only valid after a restart (this is why pf4 saw no change).

### I-C66 Worktree dev servers serve stale code
- Source: agent finding 2026-12-01 (pf_engine, pf_aft, pf4, pf5_canopy all hit "shots identical after edit until the server was restarted"; pf4 failed its task because of it).
- Cause: `vite.config` `server.watch.ignored: ['**/.temp/**', …]` (added for I-C41 ENOSPC). A worker's server runs from `.temp/wt/<name>/`, so every source file it edits matches `**/.temp/**` and HMR/reload never fires.
- Expected: make the ignore relative to the project root (e.g. only `<root>/.temp/**`), or have worker servers run with an env override that drops the ignore. Also make `hangar_shot.mjs` warn when the served module is older than the file on disk.
- Status: OPEN (catalog; no go yet).

### Render reliability go (2026-12-01)
- User: "ok then lets make the render reliable for further modification as I think we lost so much time becouse of that". rr1 (Sonnet): I-C66 root-relative watch ignore + `hangar_shot.mjs --serve` (fresh server per run, several annotations per run) + I-C65 ground modes (checker/magenta, loud sky) and per-part hide toggles (incl. "glass"), with URL params and hangar_shot pass-through. After landing, the airframe-holes skill gets rewritten render-first (ray-cast as fallback).

### Follow-up annotation 20261201-200326-7ur → I-C49 (canopy from the cockpit)
- Source: annotation 20261201-200326-7ur (in flight, night, cockpit view, fov 140).
- User said: "so the canapy problem again I don't know if you started work for this, but the camera can't clip trought it we have 2x options 1 incress the canapy for the cockptin view or crate a hshader so it looks like we look trought glass/plastic"
- Marks: 1 = sky top-left outside the tinted area; 3 = arrow to the edge of the tinted dome; 2 = inside the tinted dome above the HUD. The tinted canopy is a dome that ends in a visible arc above and to the sides of the HUD; beyond it the sky is untinted (the camera sees past the canopy edge).
- Status of I-C49: not started (it was parked "for later").
- Options (user): (1) enlarge/correct the canopy so it encloses the pilot's eye for the cockpit view; (2) a shader so the view reads as through glass/plastic.
- Agent view: do both, in this order. The real canopy reaches down to the sills on both sides and behind the head, so from the eye point everything above the sill line is glass. Fix the geometry first (canopy/eye position so the canopy always encloses the eye at the cockpit FOV, incl. 140°). Then give the glass a proper material: fresnel tint (stronger at grazing angles), faint reflections of the cockpit/sky, subtle scratches/haze (I-C49), lighter tint than now. A screen-space overlay alone would fake the edge but break as soon as you look around.
- Status: OPEN (catalog; no go yet).

### Airframe batch 20261201f go
- User: "do all of airframe in one go." Three parallel Fable workers (specs .temp/tasks/af_*.md): af_geo (I-C64 wing to spec + re-stationed pylons/stores/gear, stabs, radome/LERX/intake measurements; I-C59 BFFG slides 0.66 m forward on a fixed pylon), af_canopy (I-C49: canopy encloses the cockpit eye at fov ≤140°, lighter fresnel glass with reflections + scratches), af_tex (I-C60 + texturing half of I-C57: code-drawn per-part panel layout + gen-AI tileable plate/grime/aluminium detail). Not in scope: a one-piece mesh rebuild (I-C57 geometry), since the airframe is now closed part by part.


### I-C67 Dry exhaust glow hard cut-off
- Annotation 20261201-201116-mu3 (game, chase cam, night, 68% throttle, no AB): "the exost at non afterburner throtle is hard cut off use sonet for the fix."
- Mark 1 circles the orange dry-exhaust shell behind the nozzle; it ends in a straight-edged block instead of fading out.
- Likely cause: `src/aircraft/f16/engine.js` DRY_FRAG fades as `exp(-v*uFade)` (≈0.09 left at v=1 at MIL) on an open cone (`plumeShell(0.33,0.62,4.2,24,1)`), so the tail rim is visible. Worker ex1 (Sonnet, spec .temp/tasks/ex1.md).
- Landed d685880: DRY_FRAG `along *= 1 - smoothstep(0.45, 1, v)` so the glow reaches zero before the open cone rim; hangar now sets `jet.userData.night` from tod (it was always 0, so the dry glow showed at day level only). Hangar side view at night, thr 0.89, brightened 5x: before = box with hard end ~4 m aft, after = smooth fade (.temp/tasks/ex1_shots/{before2,after2}). Awaiting the user's in-game check.

### I-C49 landed 703601e (af_canopy)
- Inner canopy shell writes its depth clamped to the near plane, so it covers the whole frame at FOV 100/140 in every look direction (node check 100%; before: 31% ahead, 0% up). Glass: 1.8% base dimming, fresnel sky sheen, procedural scratches + sun haze, near zero at night; outside glass 0.62x face-on to 1.75x grazing. Strengths are untuned guesses (uniforms uBase, uFresnel, uScratchAmt, uHaze). Not checked in flight at night.
- Regression report (user, after 703601e): "with the canopy fix we lost the effect of the glass that we had before now it looks like we do not have a canopy at ll." Cause candidate: inner glass base dimming cut from a 3.5% olive haze to 1.8% with only grazing fresnel/scratches, so the face-on view reads as no glass. Go given ("yes tunable parameters"); worker af_canopy2 (Sonnet, spec .temp/tasks/af_canopy2.md): keep the full-frame coverage, restore the earlier tint/haze as the baseline, and expose uBase/uTint/uFresnel/uScratchAmt/uHaze as live tunables for the user to set.
- I-C49 follow-up landed cb1c811 (af_canopy2 + primary tuning): inner glass adds tint (uTint x tint x base) again; defaults base 0.10, tint 2, fresnel 0.6, scratches 0.12, haze 0.06 picked from a headless COCKPIT day/dusk/night sweep vs 703601e^ (.temp/tasks/af_canopy2_shots/{old,main,new,A,B}); live tunables group "canopy" (base, tint, fresnel, scratches, haze, outFace) for the user to set.

### I-C68 Gun firing camera shake far too strong
- User (typed, 2026-12-01): "another defect shting the gun the plane shakes like a mad dog I don't know if this is ral if i would be the plane would fall apart."
- Cause candidate: `src/app/flight_loop.js:226` adds `juice.addImpulse(0.16, 0.14)` for every fired gun step; `src/sim/juice.js` sums up to 24 overlapping impulses, so a held burst stacks to several times one punch, and the camera moves `shake * 1.6` m at ~50 Hz plus roll.
- Plan (no go yet): while the trigger is held the gun drives one capped sustained vibration (small, fast buzz, mostly in the cockpit view, almost no roll) instead of stacking impulses, with a short punch only at burst start; strength exposed as a live tunable (juice.gunShake) for the user to set.

### I-C64 / I-C59 landed a6b18fb (af_geo)
- Wing TE z 3.10->3.40, area 29.3->27.87 m2, semi-span 4.725->4.572, span over rails 9.61 m; stab tip chord 0.60->0.95, tip TE z 7.12; radome 2.21->1.81 m (joint z -5.55); LERX widened (+chineDrop ring option); main gear z 1.15->1.75, nose gear -3.10->-2.25 (wheelbase 4.00). Intake lip and speedbrakes left (within ~0.3 m, not clearly wrong).
- I-C59: BFFG_SHIFT removed; pylon at its original station, store slides 0.66 m forward, bffgRelease = store position (test).
- 16 checker replays: no holes. COCKPIT unchanged.
- Follow-ups (not done): wingtip vapour origin `src/sim/vfx/vapor_mach.js:30` WINGTIP_LOCAL (±4.96,0.04,2.95) vs new rail tail (±4.68,0.02,3.70); flight-model wheel contact points if they are separate from the visual gear (visual mains now 0.6 m aft, nose 0.85 m aft).
- I-C60: af_tex finished (per-part jet-space panel sheets + gen-AI detail map); sent back to rebase onto a6b18fb/cb1c811, re-align the panel layout to the new planform, and expose F16_SKIN amount/tile as live tunables before landing.
- Go 2026-12-01: "start the gun shake find the data online with sonet". Worker gs1 (Sonnet, spec .temp/tasks/gs1.md): research real M61A1/F-16 firing vibration, replace per-round stacking with one capped sustained buzz + burst-start kick, tunables juice.gunShake/gunShakeHz/gunKick.
- Landed 98f77bc: gun drives one sustained buzz (33 Hz, 1.2 mm cockpit, chase 0.3x) + 4 mm burst-start kick; 2 s burst peak 0.69 m -> 3.8 mm (tests/gun_shake_test.mjs). Tunables juice.gunShake / gunShakeHz / gunKick. NOT sourced online: the worker had no web search tool, numbers from recall (M61A1 ~6000 rpm, ~20 kN recoil). No nose/yaw kick.

### I-C69 Cockpit interior too spacious
- User (typed 2026-12-01): "dispach another feable worker to design the interior to the desing and images I provded before now the interior is not ok, the pilot must be closer to the dashbord if you look the sample images the cockpit is tight sace not so spacius as is rendered here"
- Worker ci1 (Fable, spec .temp/tasks/ci1.md): measure vs refs 12/13/16 + real numbers, pilot closer to the dash, tighter tub/consoles/sills, FOV/fisheye framing proposal as tunables.
- User after 98f77bc: "the cockpit still flays around when i finish the rafal." (rafal = burst). Live tab check: new code loaded, user has juice.gunShake overridden to 0, so the post-burst motion is NOT the new gun buzz. Not the old per-round impulse either (removed). Candidates to measure: helmet-cam head inertia (aircraft.js ~373, driven by gLoad and roll rate), any flight-state change from firing (weapons.fire), camera.rotation.z shake accumulation, chase-cam catch-up. Needs a live repro with telemetry (rates/g before, during, after a burst) and a camera-offset log. No go yet.
- User: "from the outside the plane is fixed insde the cockpit jums upp don let right quite a lot after the shot whille shoting the levers that you set are working well."
- Cause found: `src/app/flight_loop.js:266` adds a blast shake `addImpulse(clamp(1 - dist/900) * 0.9, 0.38)` for EVERY weapon impact, including each GUN round (explosion scale 0.65). ~100 rounds/s land ~1-2 s after firing within 900 m, up to 24 impulses stack -> the cockpit shakes hard after the burst ends (chase barely shows it: 1.6 m on a far camera). Also `postfx.pulseBloom(0.45)` per round. Fix plan (no go yet): GUN impacts give no blast shake (or one tiny capped non-stacking rumble) and no per-round bloom pulse; MK82/AIM9/BFFG blasts unchanged.
- User: "no it is fine as it was only onthe ground. but yes rounds do not produce such a shokwave." Fix: GUN impacts no longer add the blast shake impulse or bloom pulse (flight_loop.js); MK82/AIM9/BFFG unchanged.

### I-C60 landed 1c497cb (af_tex)
- Per-part code-drawn skin sheets (upper plan, underside plan, flank elevation) in jet metres, projected by baked rest position so paint stays on moving surfaces; gen-AI tile (public/media/f16_skin_detail.jpg: R plate tone, G grime streaks, B chip mask; presets af_skin_plates / af_skin_streaks; af_alu_wear failed, chips from inverted speckle). Planform constants (WING, STAB, FIN, RADOME_JOINT_Z, ...) now exported from constants.js and shared with the geometry, so panels follow the a6b18fb wing. Tunables group "skin" (tone, streaks, chips, speckle, toneTile, streakWidth, streakLength, chipTile). Hangar only; not checked in flight/wingman/deflected surfaces. Open: tools/texgen/generate.py always appends the ground style suffix (blocks bare-metal presets); belly gear-bay door not verified against gear.
- Landed 85f3f7d (ci1, first pass): eye-to-HUD 0.70->0.57 m, eye-to-panel 0.77->0.64 m, shroud 1.04->0.77 m, sill shelves/consoles/controls 5 cm inboard, black sill coaming beside the shroud; lens 122 deg (was 140) fisheye 0.7, look pitch -0.17; tunables group "cockpit view" (cockpit.eyeY, eyeZ, lookPitch, lensFov, fisheye). Not done (pinned by tests, needs a decision): panel width 0.70 -> ~0.56 m with MFDs at +-0.14, tub walls +-0.475 -> ~0.43, seat/legs forward (eye is now ~0.5 m ahead of the headrest), fisheye pinned at 0.7 by optics_perf_test. Ref 16 framing: try lookPitch -0.25..-0.30, lensFov 112-116. Hangar only, not flown.

### I-C70 Afterburner camera shake too strong
- User (typed 2026-12-01): "does the plane shake like a shriveling weeg on a afterburner? as this one does"
- Cause candidate: `src/sim/juice.js` continuous rumble `0.012 + min(0.02, speed/40000)` while afterburner, times 1.6 m in flight_loop.js: about 2-3 cm at ~50 Hz, ~20-30x the tuned gun buzz (1.2 mm). Buffet (0.045*buffet) and Mach pulse add on top; none have tunables.
- Plan (no go yet): afterburner/buffet/Mach rumble to a fine few-mm buzz by default, tunables juice.abShake / juice.buffetShake / juice.machShake, same pattern as juice.gun*.
- Go: "yes do the cockpit work, the tests will need to be redone as the cockpt is totaly different layotu from what we have". ci2 (Fable, .temp/tasks/ci2.md): measured layout pass vs refs 12/16 (panel 0.56 m, MFD +-0.14, walls +-0.43, sill 0.40, seat/headrest, look pitch/lens), tests rewritten to the new layout, composites vs the photos.
- Go: "yes fix the afterburner shake". ab1 (Sonnet, .temp/tasks/ab1.md).
- Landed 32fd1b5: 5 s camera offset max/rms (m): afterburner 0.0405/0.0212 -> 0.0034/0.0024, buffet 0.0998/0.0524 -> 0.0056/0.0040, ground roll 0.0481/0.0252 -> 0.0025/0.0018. Rumble is its own rumbleX/rumbleY at ~37 Hz; tunables juice.abShake 2.5 mm, groundShake 2 mm, buffetShake 4 mm, machShake 3 mm, rumbleHz 37. Not felt in flight yet.

### I-C71 Overspeed vapor/turbulence goes through the canopy and the plane
- Annotation 20261201-205017-rlo (game, cockpit view, 585 kts, fov 122, dusk): "the air tubolence when we are ovespeeding it goes trought the canopy and the plane this nees a bettr detail and desing use sonet if it fals esaclate to fable"
- Mark 1 (pin) at screen (0.557, 0.783), lower centre of the cockpit view over the panel/MFD area (ground behind is 12.9 km away, so it marks the in-cockpit effect, not terrain). Screenshot also shows the cockpit view with the canopy glass; no visible turbulence ribbon in the still, so the effect is probably dynamic (needs a live repro at ~585 kts / Mach pulse).
- Candidates: `src/sim/vfx/vapor_mach.js` (wingtip/LERX vapor ribbons, transonic Mach cone/shock), drawn without depth against the cockpit/airframe; ribbon emitters at WINGTIP_LOCAL (+-4.96, 0.04, 2.95) are also 0.75 m off the new rail tail (af_geo note). Possibly also postfx Mach streaks/speed lines in the cockpit view.
- Worker direction from the user: Sonnet first, escalate to Fable if it fails. Plan (no go yet): live repro at transonic speed, depth-test/occlude vapor against the airframe and canopy (or fade it in the cockpit view), better ribbon shape/detail, emitters re-aligned to the new wingtip rails.
- User: "the effect can be added to the hangar view." Plan: hangar.html gets an effect preview (URL param + panel toggle, e.g. vapor=1 / mach=1) that runs the vapor ribbons and Mach cone on the hangar jet with a simulated speed/AoA/G, so the worker can repro and shoot it without flying and the user can review it there.
- Go: "go". vp1 (Sonnet, .temp/tasks/vp1.md): hangar effect preview first, repro, then occlusion + detail/design.

### I-C72 Run on iPhone 13 Pro (does not load), keep fidelity
- User (typed 2026-12-01): "another task if I would like to run this game on my pone how we go about optimizing it now it does not load at all? iphone 13 pro" then "with retaining as much as posible the visual fedelity".
- Facts: public/ is 191 MB (public/media), dist 193 MB; postfx renders into a 4x multisampled HDR target (src/sim/postfx.js); main.js already has an isTouch path (antialias on touch, _pixelRatio()) and src/ui/touch_controls.js.
- Candidate causes: iOS Safari memory kill (decoded textures, big HDR/MSAA targets), HDR/float render-target support, startup shader compile storm, 191 MB download on mobile data. Unknown until the real error is seen.
- Plan (no go yet): (1) get the real failure (Safari remote debug console / memory log from the phone; user to say what the screen shows); (2) a "mobile" tier chosen automatically that SCALES rather than removes (texture resolution tier, render scale, MSAA/HDR format fallback, cheaper post chain, draw distance, deferred shader compile), each knob a tunable so fidelity can be traded back up; (3) staged asset loading so a first screen appears fast; (4) measure memory + fps on the device after each step.
- vp1 (Sonnet) landed 767688e: hangar AIR EFFECTS preview, vapor fade inside airframe/canopy envelope, thinner ribbons, wingtip emitters at rail tails, tunables vapor.*. It could NOT reproduce the pass-through (static hangar jet), cause unconfirmed (candidates: LERX ribbon born at the strake shoulder beside the canopy; Mach cone shell around the jet, only Mach 0.95-1.06) and added no new transonic effect. Escalated to Fable: vp2 (.temp/tasks/vp2.md).
- I-C72 add-on (user): "can the settings be tuned from the desktop server and applied to the mobile browser?" Answer: saved values (tunables.json) reach a phone that loads from the desktop dev server after a reload; live push does not exist. Plan: a dev-server relay that broadcasts tunable changes to all connected tabs (desktop drags a slider, phone updates live), part of the mobile work.
- ci2 landed 79eeb3f: panel 0.65 m on a knee pedestal (ADI/HSI/ASI), MFD +-0.18, ICP 8.5 cm proud, DED top right, eyebrows +-0.187, shroud deck +-0.215, tub walls +-0.43, sill 0.43 below the eye (eye y 1.26), consoles +-0.27, stick/throttle beside the knees, seat (0.41,-2.81) headrest 0.28 m behind the eye, legs + abdomen + arms, look pitch -0.33, lens 104 deg / fisheye 0.5 (~89 deg equiv.). Tests rewritten: cockpit_test (MFD x 0.18, plate width, DED, ICP proud, seat pin, gear/CMDS panel x), optics_perf_test (fisheye follows cockpit.fisheye, bounded 0.3-0.8). Measured from refs: panel ~0.65 / MFD ~+-0.18 (not the 0.56/0.14 first assumed). Still off: ICP face dark and partly under the HUD body, RWR/annunciator sides swapped vs the real jet, left console switch rows under the throttle/gear handle, stray oversized "T LIGHT" stick-pad label, wide flat coaming shelves from the steeper view. Not flown (hangar only). Ref 12 framing: cockpit.lensFov ~90.

### I-C73 Sun flare defect (cockpit view)
- Annotation 20261201-210130-9uv (game, cockpit, 121 kts, fov 104, pitch +9, sun low ahead): "a defekt fix with sonet a sun flare"
- Mark 1 (box) around the glare-shield/HUD-body area, centre (0.476, 0.491): the full 8-point starburst, a veil and an orange bokeh ghost are drawn right on the dark shroud and HUD body, i.e. over cockpit structure that sits between the eye and the sun disc.
- Cause candidate: `src/app/flight_loop.js:~725` gates the flare only by facing, elevation, overcast, distance from centre and cloud transmittance. There is no occlusion test against the cockpit/airframe/canopy frame, so a sun hidden behind the shroud still flares at full strength; the postfx flare (postfx.js ~460-530) is added in screen space on top of the opaque cockpit. Probably also the starburst/ghost are too strong for a cockpit view.
- Plan (no go yet, user: use Sonnet): occlusion factor for the sun disc against the cockpit/airframe (depth or a ray/screen mask sampled at the sun position) so the starburst fades when the disc is behind cockpit structure while the veil/glow stays soft; check ghost strength; tunables for flare strength.
- vp2 (Fable) landed 31db866. Cause: the transonic Mach cone, not the ribbons. HUD kts is indicated airspeed: 585 kts at 6174 ft is ~Mach 0.99, so the cone (a shell centred on the jet, nose to tail, 0.85 m around the pilot) wrapped the cockpit camera and cut through fuselage/wings. vp1 had misread it as TAS (Mach 0.88) and its near-fade varying was never written, so the cone was merely invisible in the hangar. Fix: flight.mach drives the effect; new cone starts 0.35 m aft of the jet origin (behind the canopy) and flares to ~4 m radius at the wing TE, two noisy sheets + aft streaks + faint ring; humidity gate (full from scattered cloud up, ~12% in clear air); vapor.cockpitFade now wired. Tunables vapor.cone, vapor.dryAir (+ vapor.size, intensity, cockpitFade). Hangar preview: speed (indicated kts) + alt, mach=M, humid, look=YAW,PITCH. Repro + fix verified in hangar (.temp/tasks/vp2). Open: cone looks like two shells with faceted noise from outside; too white at dusk (no sky tint); no over-wing condensation sheet; ribbons unchanged; not shot in game; debug leftovers (window.__pre, ?debug title) in hangar.js; cockpit-view Mach pulse/other effects only checked from code.
- User after 31db866: "good push the changes it still looks cut off so it needs a tratiment where it fades out to ad te cone is longer then the exture" -> the Mach cone ends in a hard edge and its geometry is longer than its texture/alpha ramp. Plan (no go yet): fade alpha to zero along the cone length (aft edge, noise-eroded dissolve, no visible end ring), make the alpha ramp cover the full cone length (v 0..1) incl. when vapor.size scales length; check rear/side/chase, day + dusk, via the hangar preview (mach=1).
- Go: "this i what I ment go". vp3 (Sonnet, .temp/tasks/vp3.md): cone alpha fades to zero over the whole length + eroded dissolve end, dusk tint.
- vp3 (Sonnet) landed: cone body stayed dense to vT=1 and only a thin streak term faded; now noise-eroded aft fade reaching zero by vT=1, streak term removed, aft ring 0.55->0.22 and eroded. Before/after viewed by the primary (side day, rear 3/4 dusk, front 3/4 day, mach=1 alt=6000 humid=0.6): hard rim gone, soft wisps. NOT done: dusk sky tint (cone is still white at dusk), cockpit view not re-shot after vp3 (camera fade untouched). Shots .temp/tasks/vp3_shots.
- Go: "prepare another sonnet worker for the mobile optmization step do the needed changes in a worktree, when validated we will test this on a phone". mob1 (Sonnet, .temp/tasks/mob1.md, worktree .temp/wt/mob1, NOT to be landed before the user validates on the phone): diagnostics overlay + GPU memory estimate, mobile tier (scales, tunables), cloud mode volumetric/layered (+ PC smear investigation), staged loading, optional live tunable relay. User on clouds: "even on the pc sometimes the clouds do not look totaly great as there are smears".
- I-C72 clouds decision (user): cloud mode is a settings/quality option, volumetric = desktop default, new "fake" renderer = mobile default, A/B comparable on desktop; mobile fly-through is faked with haze only (no ray-march). The fake renderer must be driven by the existing weather data (coverage, wind preset, burja cap cloud / zastava over Trnovski gozd + Nanos, thunderstorm cells + lightning, sun/moon/night lights/dusk). Sent to mob1 as an amendment.
- I-C72 debug path (user): "give me a network address so we can debug add a client catch that send back to the server so we can get client errors". mob1 asked (priority) for a dev-only client error relay: mcp/clientlog_plugin.mjs (POST/GET /__dev/clientlog -> .temp/clientlog/*.jsonl) + diag.js heartbeat/error/context-loss/console wrapper (stops silently if the endpoint is missing). Phone URL: http://192.168.1.94:<port>/?diag=1 (LAN IP of the dev machine).
- I-C72 first phone log (iPhone iOS 18.7, Apple GPU, 390x844 dpr3; mob1 worktree on LAN :5300, .temp/wt/mob1/.temp/clientlog/20261201.jsonl): WebGL2 ok (maxTex 16384, max3D 2048, MSAA 4, half-float ok, float-linear NOT). ?quality=mobile reaches 100% READY (texMB 198) but only 5-11 fps (dpr 3 ~3 Mpx). Plain URL (auto touch path) stops at "96% STREAMING VIPAVA VALLEY" after 20 s with no error: probable iOS memory kill. "Script error. @:0" x2 unexplained. Fed back to mob1: always apply the mobile tier on iOS, find/cap what the 96% stage allocates, cap dpr/render scale, find the script error.
- I-C72 phone test 2 (plain URL, mobile tier auto, worktree server): READY, ~15-17 fps, tex mem 198 MB, textures stream very slowly (almost none at 4000 ft). GitHub Pages (main, no mobile tier) still fails. Plan: first drop of mob1 (diag + relay + mobile tier) lands on main so Pages redeploys; then step 6 mobile texture set (half-res / compressed, tier-aware loader, nearest-first streaming) queued in .temp/tasks/mob1.md.
- mob1 first drop landed 59ba24a + pushed (Pages redeploys): diag overlay, dev-only relay (HEAD probe with 5 s abort; stops on 404), mobile tier auto on iOS/touch or ?quality=mobile (maps <= 1024 px, DEM 2048). Next drops: step 6 mobile texture set, dpr cap + cheaper post/clouds, cloud mode (volumetric/fake). Risk to check: Pages answering the relay HEAD probe with 200.

### I-C74 Mouse as a virtual joystick on desktop
- User (typed 2026-12-01): "can you dispatch another worker but for desktop to use the mouse as an additional control device: right click is pan around, regular movement is plane control forward back left right, a simulated joystick?" Dispatched at once.
- Worker ms1 (Sonnet, .temp/tasks/ms1.md): mouse-flight mode (pointer lock, integrating virtual stick with centring/deadzone/expo/invert), right button held = pan (head look / orbit, stick frozen), left = fire, wheel = throttle, stick indicator on the HUD, tunables group "mouse", reset on blur/pointer-lock loss, tests/mouse_stick_test.mjs. Shares flight_loop.js lightly with mob2 (diagnostics).

### I-C75 Tune the phone touch controls live from the desktop
- User (typed 2026-12-01): "the same tuning can be used to tune the mobile controls as they are wierd to use."
- Facts: src/ui/touch_controls.js (638 lines): floating/fixed stick with STICK_DEADZONE 0.07, an expo curve (0.35|v|+0.65v^2), GYRO_AUTHORITY 0.5, zones left/right, buttons; no tunables today.
- Plan (no go yet): (1) the live tunable relay from mob2's step 5 (a dev-server channel that pushes every desktop panel change to the connected phone tab, and back) so the user drags a slider on the desktop and feels it on the phone; (2) touch tunables, group "touch": stick sensitivity / radius / deadzone / expo, pitch vs roll gain, invert, floating vs fixed, return speed, gyro authority + deadzone + on/off, throttle slider response, button size/position/opacity, haptics; (3) a first-run "what feels weird?" note from the user, collected via the phone's F8 annotation / diag overlay, to set sane defaults. Depends on the relay landing from mob2.
- I-C72 user decision (mobile geometry): "on the mobile we coud remove trees and road use only what is baked, the building can be reduced by 1/3". Sent to mob2: no 3D trees/OSM road ribbons on the mobile tier (rely on baked ortho + road SDF), buildings x0.67 (tunable mobile.buildings.fraction), tunables mobile.trees.enabled / mobile.roads3d.enabled.
- I-C72/I-C75 user: "the mobile screen is too small for controlling it it would be better if I can make the tweaks from the desktop and see the result on the phone." Sent to mob2 as priority: live remote tuning relay over the Vite HMR websocket (all tabs broadcast tunable changes, snapshot on connect, phone role hides its panel, desktop panel shows each client's live fps/tier/calls, Save persists, selectors for time/weather/tier/cloud mode follow), tests/remote_tune_test.mjs. Prerequisite for I-C75 touch-control tuning.
- ms1 landed 107aa8b (local main, NOT pushed: the push was denied by the permission classifier and the user had not asked for it). Backslash toggles mouse flight (default OFF), mouse movement integrates into a virtual stick (tunables group "mouse": sensitivity 1.6, centring 0.6/s, deadzone 0.04, expo 0.35, invert, throttleWheelStep 0.05, panSensitivity, panReturn (defined but not wired), showStick), right button held = pan with the stick frozen, left = fire, wheel = throttle (Shift+wheel = chase zoom), 64 px indicator; keyboard/touch/mouse axes add and clamp; resets on blur/pointer-lock loss/mode changes. Unit-tested (mouse_stick_test); pointer lock + indicator not verified in a real browser. One line in src/aircraft/flight.js (cmd.throttleStep).
- I-C72/I-C75 user (2026-12-01): "on the mobile we need to tweak everything the setting that I set are for mobile only not for desktop on port 5300 as I do not want to fuck up my desktop settings, one more thing it would be very good is sync view so I can free look in desktop and then hit free sync to get the same view in mobile. when this is done then we start tuning, as night sky and so on needs device tuning." Sent to mob2: (A) device profiles: tunables.json (base) < tunables.mobile.json (mobile tier only) < live; panel switch EDITING DESKTOP/MOBILE, mobile edits go only to phone clients and Save writes only tunables.mobile.json (guarded, tested); (B) sync view: desktop free cam -> 'SYNC VIEW TO PHONE' + LIVE follow, pose + time/weather/wind, phone viewer state, reverse GRAB PHONE VIEW. Tuning (night sky etc.) starts after this.
- I-C74 user feedback after trying it: "ok it works but it needs fine tune, it needs to work as a virtual controller so we have a starting point and max left right top bottom, this needs to be recentered after using right click view as the mouse will change position but it would make sense to recalculate the position of the mouse as it was after and before." Plan (no go yet): the mouse stick becomes a bounded virtual controller: a defined rest point + hard limits (the stick position is an absolute point in a square of +-R px, clamped at the edges, no integration past the limit); indicator shows the box, limits and the live point (bigger, tunable); right-button pan freezes the virtual point and, on release, resumes from exactly the pre-pan point (the real mouse movement during the pan is discarded); an explicit recentre (middle click / key) plus optional spring; tunables: range px, centring mode (off/spring/auto-return-after-pan), indicator size. Follow-up worker ms2 (Sonnet) on src/core/mouse_stick.js + indicator + test.
- I-C74/I-C75 user: "leave it at the position, and mouse control now has the same weird behavior as the finger control on the mobile." Decision: the stick stays where it is left (no spring by default; spring stays a tunable). New hint: mouse and touch feel weird in the same way, so the cause is probably the SHARED part (how stick axes become pitch/roll commands in the flight model: stick -> rate vs attitude command, response curve/gain, axis merge/clamp, FBW damping/limits, input smoothing, frame-rate dependence at low fps on the phone), not only the input devices. ms2 must measure the stick->aircraft response (step input -> pitch/roll rate vs time, per axis) and compare with keyboard; findings go to the report before tuning.
- I-C72 user while tuning (2026-12-01): "i tried to tune but most controls do nothing on mobile so it would make sense which are mobile and which are not.. as I am dragging controls around and nothing happens somehow I tuned the night but not near finished and still max 15fps.." Sent to mob2 (priority): per-tunable ACTIVE/INACTIVE badges from the phone's own usage report (getTunable/onTunable/bindUniform instrumentation, reasons for features off on mobile), grey-out + 'only ACTIVE' filter, 'no effect on phone' flash, static devices metadata, LAYER KILL SWITCHES (mobile.layers.*: terrain detail, ortho near, buildings, house/city lights, trees, water, clouds, sky, particles, postfx, traffic, airports, HUD canvases) so the user finds the 15 fps cost live from the desktop, a big live phone fps/ms/calls/tris readout, then the night-overhead cut.
