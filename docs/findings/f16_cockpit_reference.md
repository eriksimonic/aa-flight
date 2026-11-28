# F-16C Block 50 cockpit reference (for rebuilding `src/aircraft/cockpit.js`)

Purpose: a placement-accurate description of the real F-16C Block 50 cockpit, expressed both in
real metric dimensions and in the **current `cockpit.js` group-local frame** so geometry can be
dropped straight into the Three.js rebuild.

**Frame used everywhere below (confirmed from `cockpit.js` lines 812–1580):**
metres, group-local, `+X` = pilot's right, `+Y` = up, `−Z` = forward (nose).
Pilot eye ≈ `(0, 1.02, −2.40)`; MIP group at `(0, 0.72, −3.40)` with `rotation.x = −0.20`;
glare shield top ~`y 1.00` at `z −3.4`; HUD at `(0, 1.13, −3.38)`; canopy sills `x ±0.545, y 0.79`;
side consoles `x ±0.45, y ~0.57`; seat `(0, 0.26, −2.38)`; sidestick `(0.44, 0.56, −2.68)`;
throttle `(−0.44, 0.56, −2.85)`.

**Confidence tags** used in tables: `M` = measured (from real hardware / published measurements),
`D` = documented (textual source describes it), `E` = engineering estimate (derived from geometry,
standard instrument sizes or photo proportions) — verify `E` rows against the reference images.

---

## 1. Sources

Text sources actually read for this document:

| # | Source | Used for |
|---|--------|----------|
| [1] | xflight.de — F-16 "Center Console" index: https://www.xflight.de/pg_org_par_cec.htm | Front-panel inventory + **measured** panel sizes |
| [2] | xflight.de — Left Console index: https://www.xflight.de/pg_org_par_lfc.htm | Left console panel list + measured sizes |
| [3] | xflight.de — Right Console index: https://www.xflight.de/pg_org_par_rgc.htm | Right console panel list + measured sizes |
| [4] | xflight.de — Left Aux Console: https://www.xflight.de/pg_org_par_lxc.htm | Gear panel, ALT GEAR DN, CMDS (chaff/flare), HMD, speed-brake indicator |
| [5] | xflight.de — Right Aux Console: https://www.xflight.de/pg_org_par_rxc.htm | Caution panel, clock, compass, fuel qty, hyd press, LOX, PFD, cabin press |
| [6] | xflight.de — individual panel pages, e.g. `pg_org_par_cec_mfd.htm`, `cec_icp.htm`, `cec_ded.htm`, `cec_hud.htm`, `cec_aoa.htm`, `cec_misc.htm`, `cec_twprime.htm`, `cec_rwr.htm`, `lfc_test.htm`, `lfc_fltctrl.htm`, `lfc_fuel.htm`, `lfc_elec.htm`, `lfc_epu.htm`, `lfc_extlight.htm`, `lfc_mantrim.htm`, `lfc_audio1.htm`, `lfc_audio2.htm`, `lfc_uhf.htm`, `lfc_ecm.htm`, `lfc_avtr.htm`, `lxc_gear.htm`, `lxc_chaffflare.htm`, `rgc_avpower.htm`, `rgc_hud.htm`, `rgc_aircond.htm`, `rgc_oxyreg.htm`, `rgc_lighting.htm`, `rgc_zeroize.htm`, `rgc_ky58.htm`, `rgc_antenna`/`antiice` | Per-panel switch/knob **inventory** (element + type), measured where noted |
| [7] | Wikipedia — General Dynamics F-16 Fighting Falcon, "Cockpit and ergonomics": https://en.wikipedia.org/wiki/General_Dynamics_F-16_Fighting_Falcon | Bubble canopy, no forward bow, FOV numbers, 30° seat, armrest side-stick, canopy jettison order |
| [8] | Chuck's Guide — DCS F-16C Viper (Part 3 "Cockpit & Equipment", Part 4 start-up): https://chucksguides.com/aircraft/dcs/f-16cm/ · PDF: https://assets.chucksguides.com/pdf/DCS%20F-16C%20Viper%20Guide.pdf | Switch functions/modes, ICP key names, caution-panel lamp names, gear-handle detail, CMDS modes |
| [9] | Hoggit DCS World Wiki — F-16C: https://wiki.hoggitworld.com/view/F-16C | Side-stick feel/throw, throttle mounting, HOTAS switch inventory |
| [10] | DCS documentation index: https://www.digitalcombatsimulator.com/en/downloads/documentation/ | Cross-check of module documentation set |
| [11] | Wikimedia Commons cockpit photography (URLs in §1.1) | Visual layout cross-check |
| [12] | DZUS/ARINC-style panel module convention (3/8 in grid) as used by [1]–[6] and aircraft panel kits | Modular panel sizes: every Dzus panel height is an integer multiple of 9.525 mm; standard width 145.5 mm |

### 1.1 Reference images (12 URLs — open these before modelling)

| # | URL | What it shows |
|---|-----|----------------|
| A | https://www.xflight.de/original/parts/center_console/center_console.jpg | **Front panel (MIP) general-arrangement drawing**, labelled, with the measured panel sizes from [1] |
| B | https://www.xflight.de/original/parts/left_console/left_console.jpg | Left console GA drawing — panel order front→aft (this is the authority for §3) |
| C | https://www.xflight.de/original/parts/right_console/right_console.jpg | Right console GA drawing — panel order front→aft (§4) |
| D | https://www.xflight.de/original/parts/left_aux_console/left_aux_console.jpg | Left aux console (gear handle, ALT GEAR DN, CMDS, threat-warning aux) |
| E | https://www.xflight.de/original/parts/right_aux_console/right_aux_console.jpg | Right aux console (caution panel, clock, fuel qty, hyd press, LOX, PFD) |
| F | https://upload.wikimedia.org/wikipedia/commons/e/e6/Fighter_cockpit.jpg | High-res (3872×2592) photo — "instruments panel of F-16" |
| G | https://upload.wikimedia.org/wikipedia/commons/0/0f/General_Dynamics_F-16A_Fighting_Falcon_Cockpit_FrontPanel_Wingman_Cold_War_NMUSAF_26Sep09_%2814599548602%29.jpg | Front panel from roughly pilot eye height (A-model: no MFDs, but same panel architecture, same eyebrow/console geometry) |
| H | https://upload.wikimedia.org/wikipedia/commons/9/90/General_Dynamics_F-16A_Fighting_Falcon_Cockpit_FrontPanel_Wide_Cold_War_NMUSAF_26Sep09_%2814620247703%29.jpg | Wide front-panel + sill + canopy rail context |
| I | https://upload.wikimedia.org/wikipedia/commons/7/7a/F-16_cockpit.JPG | "Cockpit section of a Dutch F-16" — overall, seats/consoles/sill in one frame |
| J | https://upload.wikimedia.org/wikipedia/commons/2/24/F-16_Cockpit_%28J-513%29_%289685714751%29.jpg | 3806×2528 — cockpit overview, good for console width vs tub |
| K | https://upload.wikimedia.org/wikipedia/commons/d/dc/Canopy_of_F-16_Fighting_Falcon.jpg | Canopy exterior: one-piece bubble, gold/amber tint, **no forward bow**, aft arch |
| L | https://upload.wikimedia.org/wikipedia/commons/f/fa/F-16_Throttle.jpg | Throttle grip schematic — switch layout on the grip (HOTAS) |
| M | https://www.xflight.de/original/pictures/cockpit/1271_027.jpg | Real-cockpit photo set (xflight); useful for sidewall/aux-console framing |

Note on images `G`/`H`/`I`: the NMUSAF F-16A and the Dutch F-16AM are pre-MFD or MLU panels.
Use them for **structure, sills, glare shield, consoles, seat, canopy frame**; use `A`/`B`/`C` and
`F`/`J` for the C-model instrument layout.

---

## 2. Real dimensions (metres unless stated)

### 2.1 The panel module system — the single most important dimensional fact

The F-16 cockpit is built from Dzus-mounted sub-panels on a **3/8 in (9.525 mm) module grid**.
Every panel height is an exact multiple of 9.525 mm, and full-width panels are **145.5 mm** wide
(5.73 in) [1][2][3][12]. This is why the cockpit looks like "neat labelled rows" and not a grid of
identical switches: each function owns one or more Dzus modules.

Measured examples (xflight, "exact, measured on original panels" where no `~`):

| Panel | W × H (mm) | Grid | Where |
|---|---|---|---|
| Any full-width Dzus panel | 145.5 × n | width standard | consoles |
| Narrow Dzus panel | 75.6 × n | half width | consoles (paired columns) |
| `SNSR PWR` | 145.5 × 37.3 | 4 U | right console, forward |
| `ENGINE START` | ~75.6 × ~200 | 21 U | left console, under throttle |
| `ZEROIZE / VOICE INHIBIT` | ~75.6 × ~200 | 21 U | right console, aft |
| `TEST` | ~75.6 × 145.5 | 15 U | left console, forward |
| `ELEC` | 75.6 × 93.6 | 10 U | left console |
| `FLCS` | ~145.5 × ~123.8 | 13 U | left console |
| `FUEL` | ~145.5 × ~57.15 | 6 U | left console |
| `MANUAL TRIM` | ~145.5 × ~104.8 | 11 U | left console |
| `EXT LIGHTING` | 145.7 × 85.8 | 9 U | left console |
| `UHF` | 145.5 × 123.8 | 13 U | left console |
| `ECM` | 145.5 × 66.7 | 7 U | left console |
| `AVTR` | ~145.5 × ~57.15 | 6 U | left console |
| `AVIONICS POWER` | ~145.5 × ~95.25 | 10 U | right console |
| `HUD` (remote control) | ~145.5 × ~66.67 | 7 U | right console |
| `AIR COND` | ~145.5 × ~57.15 | 6 U | right console |
| `ANTI-ICE / ANTENNA` | ~145.5 × ~38.1 | 4 U | right console |
| `OXYGEN REG` | ~145.5 × ~76.2 | 8 U | right console |
| `INTERIOR LIGHTING` | ~145.5 × ~114.3 | 12 U | right console |
| `DTU` | ~145.5 × ~114.3 | 12 U | right console |
| `NUCLEAR CONSENT` | ~145.5 × ~38.1 | 4 U | right console |
| `KY-58` | ~145.5 × ~123.8 | 13 U | right console |
| `CHAFF/FLARE (CMDS)` | **141.0 × 95.0** | — | left aux console |
| `MFD` bezel | **141.0 × 141.0** | — | MIP |
| `DED` | **85.72 × 31.75** | 9 U wide | MIP, at the ICP |
| `PFD` (pilot fault display) | 85.72 × 31.75 | 9 U | right aux console |
| `ADI`, `HSI`, `AIRSPEED`, `ALTIMETER` | **83.0 × 83.0** | — | MIP |
| `AOA` (tape indicator) | ~? × ~83.0 | — | MIP, left edge |
| `ADI BACKUP` / `CLOCK` / `COMPASS` / `CABIN PRESS` | **60.5 × 60.5** | — | eyebrow / right aux |
| `HYD PRESS A/B` | **27.2 × 27.2** | — | right aux |
| `SPEED BRAKE` indicator | ~16.2 × ~16.2 | — | left aux |

Everything above is `M` except rows marked `~` in the source (grid-derived) [1]–[6].

### 2.2 Main instrument panel (MIP)

| Item | Real value | Conf |
|---|---|---|
| Panel width (visible Dzus field) | **0.70 m** total: 2 × 141 mm MFD columns + 0.166 m centre column + 2 × ~0.125 m canted outer wings | E, consistent with §2.1 |
| Panel height | **0.50 m** (≈ 52 U) | E |
| Tilt | **~15° back from vertical** (top edge away from pilot); published/photo range 11–17° | D/E |
| Top edge vs eye | top of panel ≈ 0.05 m **below** eye line; glare-shield top just below eye line, giving the F-16 its 15° down-over-nose view (vs 12–13° typical) [7] | D |
| Panel colour | flat black, back-lit translucent legends | D |
| MIP to eye distance | **0.75–0.85 m** to panel centre | D |

Layout logic (this is what makes the panel "read" correctly):

* vertical centre column, top→bottom: **DED** (85.7 × 31.8) above the **ICP** keypad, both on a
  raised plinth that leans back ~30–35°; immediately below, on the flat panel, **ADI** left and
  **HSI** right (2 × 83 mm = 166 mm, which exactly fills the gap between the two 141 mm MFD
  bezels + 9.5 mm margins).
* left and right of that centre column: the two **MFDs** (141 mm bezels, quoted 5 in CRT, ~4 in
  raster) — 20 OSBs each.
* outer canted wings: flight instruments left (AOA tape, airspeed, altimeter, VVI), engine
  instruments right (RPM, FTIT, nozzle, fuel flow, oil press, hyd press) [1][6].
* eyebrow band on the glare shield underside (see §2.3).

### 2.3 Eyebrow panels (on the glare shield, left and right of the HUD)

Left eyebrow annunciator cluster (`D`, xflight eyebrow-light page [6]):
`TF FAIL` · `MASTER CAUTION` (push-to-reset button+light) · `ENG FIRE` · `ENGINE` ·
`HYD/OIL PRESS` · `FLCS` · `DBU ON` · `TO/LDG CONFIG` · `CANOPY` · `OXY LOW`
(plus `F-ACK` fault-acknowledge and `IFF IDENT` push-buttons, and the AOA indexer immediately
left of the HUD with its brightness lever) [6][8].

Right eyebrow:
`ALR-56M TWA/RWR azimuth indicator` (round, ~3 in = 0.076 m display) **right of** the
`THREAT WARNING PRIME` panel (HANDOFF, MISSILE LAUNCH, PRIORITY, OPEN, SYS TEST, TGT SEP
buttons + status lights, ~48 × 89 mm) [6]; `MARKER BCN` switch nearby. The **standby ADI**
(60.5 × 60.5) is in the **upper right of the centre console, above the right MFD** [6].

### 2.4 MFD

* Bezel **141 × 141 mm** exactly (measured) [1].
* 5 in CRT, ~4 in (≈100 mm) usable raster; 20 OSBs: **5 top, 5 bottom, 5 left, 5 right**, each
  ~15 × 15 mm with the legend printed on the screen immediately inside it [1][8].
* OSB centre-to-centre spacing ≈ 25 mm; OSB row sits ~10 mm outside the raster edge (E).
* Bezel is a flat plate with a raised lip; screen recessed ~4 mm behind the lip (D/E).

### 2.5 ICP (Integrated Control Panel / "UFC") and DED

Measured/derived [6][8]:

* Body ≈ **0.146 W × 0.128 H × 0.045 D**, mounted on a plinth rising above the MIP top edge,
  face leaning back **30–35°** from the panel plane so it is nearly normal to the pilot's line of
  sight (E).
* **18 keys**: 4 columns × 4 rows plus a 5th column with only two keys:
  row1 `COM1 COM2 IFF LIST`, row2 `A-A A-G T-ILS/1 ALOW/2`, row3 `3 STPT/4/W CRUS/5 TIME/6/E`,
  row4 `MARK/7 FIX/8 A-CAL/9 M-SEL/0`; 5th column row3 `RCL`, row4 `ENTR` [6][8].
  (Block 40/42/50/52 uses `F-ACK/3`; Block 30 uses plain `3` [6].)
* **4 knurled thumbwheels** along the top edge: `SYM`, `BRT`, `RET DEPR`, `CONT` [6].
* **DCS** 4-way dobber (UP/DOWN = field, LEFT = RTN, RIGHT = SEQ), **2 seesaw** rockers
  (DED inc/dec, FLIR inc/dec), **2 × 3-way** multifunction switches (FLIR gain/level/auto,
  WX/polarity) [6][8].
* **DED**: 85.72 × 31.75 mm, 5 rows × 24 characters, LED; mounted directly **above the ICP** on
  the same plinth (one source describes it as "right of the ICP" [6] — at model scale, place it
  centred, offset ≈ +0.03 m in X, and it reads correctly from both descriptions).

### 2.6 HUD (WAR HUD)

* Combiner: single flat glass, ≈ **0.20 W × 0.16 H**, ~6 mm thick, tilted back ~8–10° from
  vertical; framed by two side struts rising from the glare shield, plus top/bottom rails (E from
  photo proportions; the real glass is roughly 28 % of the MIP width).
* Up-front controls (separate from the ICP, on the glare shield / right of the ICP):
  HUD symbology intensity, raster brightness, raster contrast, reticle depression (backup bombing),
  drift cut-out / warn-reset switch, FLIR polarity, FLIR gain/level switch [8].
* HUD camera + `HUD` remote-control panel is on the **right console**, not the panel face [3][6].

### 2.7 Centre-stack instruments

| Instrument | Size | Note |
|---|---|---|
| ADI | 83 mm (3 in) | centre, immediately below the ICP |
| HSI | 83 mm (3 in) | centre, right of ADI; `HDG` and `CRS` knobs |
| Standby ADI | 60.5 mm (2.4 in) | upper right, above right MFD [6] |
| Airspeed / Mach | 83 mm | left wing, `SET INDEX` bug knob |
| Altimeter | 83 mm | left wing, baro knob + `ELEC/PNEU` switch |
| VVI | 83 mm | left wing, lower |
| AOA indicator | ~83 mm tall vertical tape, ±32° range | left edge of panel [6] |
| INSTR MODE panel | ~83 × 40 mm | left of HSI: `MODE` (ILS TCN / TCN / NAV / ILS NAV) + `HDG` pot [6] |
| Clock | 60.5 mm | right aux console, left of cabin-press indicator |
| Fuel quantity | right aux | driven by `FUEL QTY SEL` rotary (TEST/NORM/RSVR/INT WING/EXT WING/EXT CENTER) + `EXT FUEL TRANS` [6] |
| Oil press, Nozzle pos, RPM, FTIT, Fuel flow | 2 in class (51 mm) | right wing cluster |
| Hyd press A/B | 27.2 mm | right aux |

### 2.8 Landing gear, armament and countermeasures

* **Landing gear panel** sits on the **left aux console** (vertical/angled sidewall forward of the
  left console, beside the left knee) [4]. It carries: `LG` lever, three green gear-down lights,
  `EMER STORES JETTISON` protected button, `HOOK`, `GND JETT`, `BRAKES` channel selector,
  `PARKING BRAKE / ANTI-SKID` 3-way, `STORES CONFIG` (CAT I / CAT III), `HORN SILENCER`,
  `LANDING LIGHTS` 3-way, `DN LOCK REL` button [6][8].
* **Gear handle**: wheel-shaped grip (~70 mm dia), **red warning light in the top of the handle**
  (in transit / unsafe), white `DN LOCK REL` pushbutton on the handle that must be pressed to
  raise the gear out of the locked-up position; lever throws **down** to extend, up to retract [8].
* `ALT GEAR DOWN` control is a separate item on the same left aux console [4].
* `SPEED BRAKE` indicator (~16 mm) is below/left of the gear panel [4].
* **Misc Armament Panel** (lower-left area): `RF` (NORM/QUIET/SILENT), `LASER` (ARM/OFF),
  `MASTER ARM` 3-way (UP=ARM, OFF, DOWN=SIM), `ALT REL` button, `ADV MODE` switch+lights,
  autopilot `ROLL` (HDG SEL / ATT HOLD / STRG SEL) and `PITCH` (ALT HOLD / A/P OFF / ATT HOLD),
  green `ECM` light [6][8]. Position: forward end of the left console, adjacent to the gear/TEST
  group (see §9 open question #2).
* **CMDS / chaff-flare panel** (141 × 95 mm) on the **left aux console** [4]:
  `RWR`, `JMR`, `MWS`, `CH`, `FL` power toggles; `PRGM` 6-position knob; `MODE`
  (OFF/STBY/MAN/SEMI/AUTO/BYP) knob; `JETT` toggle; GO/NO-GO and DISPENSE-READY lamps [6][8].
  The chaff/flare **slap switch** is on the left console's vertical side cover, above the throttle
  guide rail [6].
* **Fuel panel** (left console): `FUEL MASTER` (safety bar), `TANK INERTING`, `ENG FEED`
  4-position rotary (OFF/NORM/AFT/FWD), `AIR REFUEL` [6].

---

## 3. Left console — front → aft

Console top surface: horizontal Dzus field, **0.20 m wide**, running from `z ≈ −3.15` (forward,
where it meets the left aux console) to `z ≈ −1.75` (aft bulkhead). Forward panels are on the
angled section that rises to the canopy sill; the aft panels lie flat beside the hip [2][B].

| # | Panel | W × H (mm) | Contents summary | z (model, m) |
|---|---|---|---|---|
| 1 | `TEST` (+ `ANTI-G` below/forward) | ~75.6 × ~145.5 | FIRE & OVERHEAT DETECT, OXY QTY, MAL & IND LTS, PROBE HEAT, EPU GEN, FLCS PWR 4-lamp, TEST 3-way [6] | −3.10 … −2.96 |
| 2 | (Misc Armament Panel — see §2.8) | ~145.5 × ~95 | RF, LASER, MASTER ARM, ALT REL, A/P ROLL+PITCH [6][8] | −2.96 … −2.86 |
| 3 | `FLCS` | ~145.5 × ~123.8 | DIGITAL, ALT FLAPS, MANUAL TF FLYUP, LE FLAPS (all lever-lock), FLCS/BIT, servo test block [6] | −2.86 … −2.74 |
| 4 | `FUEL` | ~145.5 × ~57.15 | FUEL MASTER (bar), TANK INERTING, ENG FEED rotary, AIR REFUEL [6] | −2.74 … −2.68 |
| 5 | `AUX COMM` | ~145.5 × ~95.25 | IFF MASTER 5-pos, M-4 CODE, CNI (BACKUP/UFC), REPLY, MONITOR [6] | −2.68 … −2.58 |
| 6 | `EXT LIGHTING` | 145.7 × 85.8 | ANTI COLLISION, POSITION (FLASH/STEADY), WING/TRAIL, FUSELAGE, FORM pot, MASTER, AERIAL REFUELING pot [6] | −2.58 … −2.50 |
| 7 | `EPU` | ~75.6 × ~123.8 | EPU 3-way with safety bar (ON/NORMAL/OFF), green lamp, HYDRAZN/AIR amber lamps [6] | −2.50 … −2.42 (inboard column) |
| 8 | `ELEC` | 75.6 × 93.6 | MAIN PWR 3-way, CAUTION RESET, generator/battery lamps [6] | −2.50 … −2.42 (outboard column) |
| — | **Throttle quadrant (TQS)** | — | grip at `(−0.44, 0.545, −2.72)`; slot runs `z −2.86 … −2.61` (0.25 m); idle aft, AB forward; parking brake auto-releases 1 in past IDLE [8][9] | −2.86 … −2.61 |
| 9 | `ENGINE START` | ~75.6 × ~200 | RUN lamp, JFS 3-way (START1/OFF/START2), EEC BUC (safety bar), STARTING FUEL, MAX POWER (safety frame) — **directly under the throttle** [6] | −2.62 … −2.46 (vertical face, under throttle) |
| 10 | `AUDIO 1` | ~145.5 × ~76.2 | COMM1/COMM2 volume + mode push-knobs, MSL, TF, THREAT, SECURE VOICE [6] | −2.42 … −2.34 |
| 11 | `AUDIO 2` | ~145.5 × ~38.1 | INTERCOM, TACAN, ILS pots, HOT MIC 3-way [6] | −2.34 … −2.30 |
| 12 | `MANUAL TRIM` | ~145.5 × ~104.8 | ROLL TRIM, YAW TRIM (safety frame), PITCH TRIM rotaries, TRIM AP/DISC [6] | −2.30 … −2.20 |
| 13 | `UHF` | 145.5 × 123.8 | preset channel, A-3-2-T, manual frequency, function, TONE, VOL, SQUELCH, mode [6] | −2.20 … −2.08 |
| 14 | `ECM` | 145.5 × 66.7 | OPR, XMIT, DIM, RESET, BIT, program buttons 1–5/FRM/SPL with 4-status lights [6] | −2.08 … −2.00 |
| 15 | `AVTR` | ~145.5 × ~57.15 | CTVS/AVTR lamps, TEST, AVTR 3-way, DISPLAY SELECT rotary [6] | −2.00 … −1.94 |

Sidewall items on the left (not Dzus panels): canopy jettison T-handle, manual canopy crank,
defog handle, chaff/flare slap switch above the throttle rail, oxygen hose stowage [6].

---

## 4. Right console — front → aft

Same surface: 0.20 m wide, `z ≈ −3.15 … −1.75`; the right aux console (caution panel etc.) is the
angled wall forward of it [3][5][C][E].

| # | Panel | W × H (mm) | Contents summary | z (model, m) |
|---|---|---|---|---|
| 1 | `SNSR PWR` | 145.5 × 37.3 | sensor power management toggles (RDR/ALT/TGP/HTS class) | −3.10 … −3.06 |
| 2 | `HUD` (remote control) | ~145.5 × ~66.7 | VV/VAH, ATT/FPM, DED DATA, DEPR RET, CAS, ALT RADAR, DAY, TEST STEP — all 3-way [6] | −3.06 … −2.99 |
| 3 | `AVIONICS POWER` | ~145.5 × ~95.25 | FCC, SMS, MFD, UFC, INS (rotary), GPS, DL, MAP, MMC, ST STA — 2-way rockers, MFD row uppermost [6] | −2.99 … −2.89 |
| 4 | `ANTI-ICE / ANTENNA` | ~145.5 × ~38.1 | ENGINE, IFF, UHF 3-way selectors [6] | −2.89 … −2.85 |
| 5 | `AIR COND` (ECS) | ~145.5 × ~57.15 | TEMP pot, AIR SOURCE 4-pos rotary [6] | −2.85 … −2.79 |
| 6 | `OXYGEN REG` | ~145.5 × ~76.2 | supply lever, emergency lever, diluter lever, pressure gauge, flow indicator [6][8] | −2.79 … −2.71 (vertical face by the right shoulder) |
| 7 | `INTERIOR LIGHTING` | ~145.5 × ~114.3 | CONSOLES / INST PNL / DED primary pots, CONSOLES+INST PNL flood pots, MAL & IND LTS 3-way [6] | −2.71 … −2.60 |
| 8 | `DTU` | ~145.5 × ~114.3 | data transfer unit cartridge + status lamps | −2.60 … −2.49 |
| 9 | `NUCLEAR CONSENT` | ~145.5 × ~38.1 | consent 3-way with safety bar (+ suit pressure) [6] | −2.49 … −2.45 |
| 10 | `KY-58` secure voice | ~145.5 × ~123.8 | MODE, VOLUME, FILL connector, 8-pos code switch, ZEROIZE, DELAY, PLAIN [6] | −2.45 … −2.32 |
| 11 | `ZEROIZE / VOICE INHIBIT` | ~75.6 × ~200 | ZEROIZE 3-way (safety bar), VOICE MESSAGE 2-way [6] | −2.32 … −2.12 (vertical, aft-most) |

Right console hardware:

* **Side-stick controller**: mounted on a raised plinth on the **forward** end of the right
  console top, ~`(0.44, 0.545, −2.66)`; grip ~0.11 m tall, small physical play (force-sensing)
  [7][9]. HOTAS: pickle, `DMS`, `TMS`, `CMS`, trigger (first/second detent), trim, `NWS/AR`
  disconnect [8][9].
* **Armrest / wrist rest**: padded rest running aft from the seat along the console top, starting
  just **behind** the stick base and ending beside the pilot's elbow — about 0.09 m wide ×
  0.40 m long at `y ≈ 0.56`. The F-16 pilot flies with the forearm supported on it [7].
* `MAP / DATA STOWAGE` bin and the floodlight are on the right sidewall [3].

---

## 5. Structure / airframe visible from the seat

| Element | Reality | Conf |
|---|---|---|
| Canopy | **One-piece, frameless bubble**, bird-proof polycarbonate, 360° visibility, 40° look-down over the side, 15° over the nose; **no forward windscreen bow** — deliberately omitted because it blocks forward view [7] | D |
| Canopy tint | Faint gold/amber tint (visible as a warm cast in most photos), plus the faint green edge tint of thick polycarbonate; transparency is high, no visible frame except the aft arch [7][K] | D |
| Aft canopy arch | Single arch frame at the **aft** end of the canopy, directly behind the headrest; carries the canopy attachment and jettison hardware. Nothing crosses the pilot's forward view | D |
| Canopy jettison | Whole canopy is jettisoned by rockets before the seat fires — the ACES II has **no canopy breakers** [7] | D |
| Sill rails | Machined rail each side at the canopy lower edge, `x ±0.545`, top `y ≈ 0.79`; ledge ~0.05–0.08 m wide (rail + coaming), with 4 canopy-lock hooks per side; grab handle near the aft end; yellow/black jettison striping on the outer face near the aft end | D/E |
| Seat | **ACES II**, reclined **30°** from vertical (vs 13–15° typical) [7]; pan ≈ 0.48 × 0.11 × 0.56, back 0.46 wide × 0.86 long at 30°, headbox 0.24 × 0.22 with the drogue-chute container on top of it | D |
| Ejection handle | Yellow/black striped loop **between the knees**, on the seat pan front edge, pulled up ~0.10 m | D |
| Seat side rails | Two vertical rails either side of the back (0.06 × 0.46 × 0.15) carrying the seat to the rail stubs; harness risers over the shoulders | D/E |
| Rear bulkhead | Flat bulkhead ~0.35 m behind the seat back, dark grey, with the canopy actuator and oxygen bottle above it | E |
| Side walls | Flat vertical walls from console top up to the sill coaming; **dark gull grey FS 36231**; black lighting-plate sub-panels bolted on | D |
| Knee clearance | Pilot's knee sits ~0.10–0.15 m below and behind the console forward edge; the gear panel/aux console is just forward of the left knee; the stick is beside the right thigh | E |
| Floor | Non-slip tread plate, rudder pedals at `z ≈ −2.95`, pedal adjust handle on the panel | D |

---

## 6. Colour & material table

| Element | Colour | Hex (model) | Material |
|---|---|---|---|
| Instrument panel face | flat black, FS 37038; legends are back-lit translucent white | `#121513` | matte, roughness 0.85, metalness 0.05 — must not specular-highlight |
| Console Dzus panel faces | black FS 37038, same lighting-plate construction | `#141715` | as above |
| Console bodies / coamings / side walls | dark gull grey FS 36231 | `#3b3f3e` … `#4a4e4c` | matte, roughness 0.8 |
| Glare shield | very dark grey/black, **dead matte** (kills HUD reflections) | `#2c2f2c` | roughness 0.95, metalness 0.02 |
| Seat shell | dark olive/grey structure; cushions sage/olive green | shell `#2f3429`, cushion `#4b5140` | cushion roughness 0.95 |
| Harness webbing | dark olive-grey nylon | `#3a3d33` | roughness 0.95 |
| Switch toggles | bright chrome/steel bat handles | `#c9cdc4` | metalness 0.85, roughness 0.3 |
| Knobs / thumbwheels | black anodised with knurl | `#1c1f1d` | metalness 0.6, roughness 0.5 |
| Guarded switches | red or yellow safety guards over chrome toggles | guard `#b3352a`, `#c8a33a` | roughness 0.6 |
| Warning striping | yellow/black diagonal, on: ejection handle, canopy jettison handle, EPU safety pin streamer, emergency jettison button ring | `#d8c24a` / `#151515` | 45° stripe, 15–20 mm pitch |
| MFD/DED screens | near-black when off, faint green-grey when powered | off `#070a08` | emissive map, `toneMapped: false` |
| Canopy | transparent with gold/amber cast; strong Fresnel at grazing angles | tint `#c8a86a` at ~4–8 % opacity | additive/Fresnel, `depthWrite:false` |
| Metal hardware (rails, hooks, pedals) | anodised grey / bare alloy | `#8b8f88` | metalness 0.8, roughness 0.35 |

`AGENTS.md` contract: custom `ShaderMaterial`s under `src/world/` must keep
`#include <fog_fragment>`, `#include <tonemapping_fragment>`, `#include <colorspace_fragment>` —
relevant if the canopy tint becomes a custom shader rather than `MeshStandardMaterial`.

---

## 7. Recommended layout in the current `cockpit.js` frame

Anchor decisions (keep these fixed so everything else follows):

* pilot eye `(0, 1.02, −2.40)` — unchanged.
* MIP **centre** moved from `z −3.40` to **`z −3.22`** so the eye-to-panel distance is **0.87 m**
  (real 0.75–0.85 m; the current 1.00 m reads ~15 % too roomy).
* MIP tilt **−0.262 rad (−15°)**, panel plate **0.70 × 0.50 × 0.06**, centre `(0, 0.735, −3.22)`.
  With that tilt, the panel plane is `y = 0.735 + dy·cos15°`, `z = −3.22 + dy·sin(−15°)`
  (dy = panel-local up): top edge `(0, 0.976, −3.285)`, bottom edge `(0, 0.494, −3.155)`.

### 7.1 Panel-mounted elements (dy = distance up the panel face from panel centre)

| Element | x | y | z | Size W×H×D | Tilt | Conf |
|---|---|---|---|---|---|---|
| MIP plate | 0 | 0.735 | −3.22 | 0.70 × 0.50 × 0.06 | rot.x −0.262 | E |
| Left MFD (bezel) | −0.153 | 0.802 | −3.228 | 0.141 × 0.141 × 0.030 | inherit | M size / E pos |
| Right MFD (bezel) | +0.153 | 0.802 | −3.228 | 0.141 × 0.141 × 0.030 | inherit | M size / E pos |
| MFD raster (screen) | ±0.153 | 0.802 | −3.220 | 0.100 × 0.100 | inherit | M |
| MFD OSBs (20 each) | ±0.153 ± {0,±0.025,±0.050} | 0.802 ± 0.078 | −3.214 | 0.015 × 0.015 × 0.010 | inherit | E |
| ADI | −0.055 | 0.588 | −3.170 | 0.083 × 0.083 × 0.03 | inherit | M size |
| HSI | +0.055 | 0.588 | −3.170 | 0.083 × 0.083 × 0.03 | inherit | M size |
| INSTR MODE panel | −0.160 | 0.544 | −3.161 | 0.083 × 0.040 × 0.02 | inherit | E |
| AOA indicator (tape) | −0.245 | 0.918 | −3.262 | 0.045 × 0.083 × 0.02 | inherit, rot.z 0 | M size |
| Airspeed | −0.290 | 0.812 | −3.233 | 0.083 × 0.083 × 0.03 | inherit | M size |
| Altimeter | −0.290 | 0.687 | −3.199 | 0.083 × 0.083 × 0.03 | inherit | M size |
| VVI | −0.290 | 0.561 | −3.165 | 0.083 × 0.083 × 0.03 | inherit | M size |
| RPM | +0.255 | 0.882 | −3.251 | 0.060 × 0.060 × 0.02 | inherit | E |
| FTIT | +0.315 | 0.882 | −3.251 | 0.060 × 0.060 × 0.02 | inherit | E |
| Nozzle position | +0.255 | 0.756 | −3.217 | 0.060 × 0.060 × 0.02 | inherit | E |
| Fuel flow | +0.315 | 0.756 | −3.217 | 0.060 × 0.060 × 0.02 | inherit | E |
| Oil press | +0.255 | 0.631 | −3.184 | 0.045 × 0.045 × 0.02 | inherit | E |
| Hyd press A/B | +0.315 | 0.631 | −3.184 | 0.045 × 0.045 × 0.02 | inherit | E |

### 7.2 Up-front controls and glare shield

| Element | x | y | z | Size W×H×D | Tilt | Conf |
|---|---|---|---|---|---|---|
| Glare shield top plate | 0 | 0.995 | −3.19 | 1.20 × 0.045 × 0.24 | rot.x 0.10 (front lip down) | D |
| Glare shield aft eyebrow shelves | ±0.30 | 0.988 | −3.13 | 0.42 × 0.040 × 0.16 | rot.x −0.46 | E |
| HUD combiner glass | 0 | 1.080 | −3.150 | 0.200 × 0.160 × 0.006 | rot.x 0.14 | E |
| HUD side struts (2) | ±0.115 | 1.02 | −3.155 | 0.019 × 0.30 × 0.019 | — | E |
| HUD base / collimator | 0 | 0.985 | −3.20 | 0.16 × 0.05 × 0.16 | — | E |
| AOA indexer (left of HUD) | −0.215 | 0.955 | −3.20 | 0.045 × 0.105 × 0.02 | rot.x −0.55 | D |
| AR/NWS indexer (right of HUD) | +0.215 | 0.955 | −3.20 | 0.045 × 0.105 × 0.02 | rot.x −0.55 | D |
| Left eyebrow cluster (10 annunciators) | −0.330 | 0.972 | −3.135 | 0.33 × 0.085 × 0.03 | rot.x −0.46 | D |
| Right eyebrow: TWA/RWR indicator | +0.235 | 0.965 | −3.140 | 0.083 dia × 0.03 | rot.x −0.46 | M size |
| Right eyebrow: Threat Warning Prime | +0.330 | 0.965 | −3.140 | 0.048 × 0.089 × 0.02 | rot.x −0.46 | M size |
| Standby ADI | +0.410 | 0.960 | −3.150 | 0.0605 dia × 0.03 | rot.x −0.46 | D |
| ICP plinth (body) | 0 | 0.885 | −3.100 | 0.146 × 0.128 × 0.045 | rot.x −0.58 | E |
| ICP keys (18) | 0 ± {0.051,0.017,−0.017,−0.051} × … | on plinth face | — | 0.027 × 0.011 × 0.018 | inherit | M count |
| ICP thumbwheels (4: SYM/BRT/RET DEPR/CONT) | 0 ± {0.048,0.016,−0.016,−0.048} | +0.052 on plinth | — | 0.008 r × 0.030 | inherit | D |
| ICP DCS dobber | 0 | −0.004 on plinth | — | 0.028 × 0.028 × 0.020 | inherit | D |
| DED | +0.030 | 0.960 | −3.090 | 0.0857 × 0.0318 × 0.012 | rot.x −0.58 | M size |
| HUD up-front control block | +0.185 | 0.965 | −3.155 | 0.130 × 0.090 × 0.02 | rot.x −0.46 | D |

### 7.3 Consoles, controls, seat, structure

| Element | x | y | z | Size W×H×D | Tilt / note | Conf |
|---|---|---|---|---|---|---|
| Left console body | −0.450 | 0.435 | −2.45 | 0.200 × 0.160 × 1.40 | top surface `y 0.515`; outer edge meets sill at `x −0.545` | E |
| Left console top panel field | −0.450 | 0.515 | −2.45 | 0.190 × 0.008 × 1.36 | rot.z −0.06 (4° outward) | E |
| Right console body | +0.450 | 0.435 | −2.45 | 0.200 × 0.160 × 1.40 | mirror | E |
| Left aux console (angled sidewall, fwd) | −0.500 | 0.620 | −3.02 | 0.055 × 0.30 × 0.32 | rot.z +0.42, rot.x −0.10 | E |
| Right aux console (angled sidewall, fwd) | +0.500 | 0.620 | −3.02 | 0.055 × 0.30 × 0.32 | rot.z −0.42 | E |
| Canopy sill rail L/R | ±0.545 | 0.792 | −2.28 | 0.080 × 0.062 × 2.44 | keep existing | D |
| Sill top cap / coaming | ±0.545 | 0.826 | −2.28 | 0.092 × 0.016 × 2.44 | keep existing | D |
| Canopy lock hooks (4/side) | ±0.515 | 0.762 | −3.16 … −1.30 | 0.028 × 0.050 × 0.045 | keep existing | D |
| Throttle quadrant (pivot) | −0.440 | 0.545 | −2.720 | grip 0.075 × 0.13 × 0.06 | slot `z −2.86 … −2.61`, 0.25 m; idle aft, AB fwd | D |
| Engine-start panel (under throttle) | −0.440 | 0.470 | −2.560 | 0.076 × 0.200 × 0.02 | rot.z +0.3 (faces up/inboard) | E |
| Sidestick plinth + grip | +0.440 | 0.545 | −2.660 | grip 0.07 × 0.20 × 0.07 | grip top `y 0.72` | D |
| Armrest / wrist rest | +0.455 | 0.560 | −2.300 | 0.090 × 0.050 × 0.420 | top `y 0.585` | E |
| Landing gear handle | −0.430 | 0.600 | −2.980 | wheel 0.070 dia × 0.020, stem 0.013 dia × 0.13 | throws **down** = DN; red light in handle top | D |
| Gear panel face | −0.455 | 0.610 | −3.010 | 0.145 × 0.145 × 0.02 | rot.z +0.45, rot.x −0.15 | E |
| CMDS / chaff-flare panel | −0.470 | 0.660 | −2.900 | 0.141 × 0.095 × 0.015 | rot.z +0.45 | M size |
| Emergency jettison button | −0.400 | 0.545 | −2.480 | 0.032 dia | protected, on console top | D |
| Seat pan | 0 | 0.280 | −2.360 | 0.480 × 0.110 × 0.560 | — | E |
| Seat back | 0 | 0.640 | −2.185 | 0.460 × 0.860 × 0.110 | **rot.x +0.524 (30°)** | D |
| Seat headbox | 0 | 0.980 | −2.010 | 0.240 × 0.220 × 0.120 | rot.x +0.524 | E |
| Ejection handle (loop) | 0 | 0.300 | −2.640 | 0.11 wide, torus r 0.055 | between knees, yellow/black | D |
| Rear bulkhead | 0 | 0.600 | −1.550 | 1.020 × 0.720 × 0.070 | — | E |
| Aft canopy arch | 0 | 0.780 | −1.620 | torus r 0.54, tube 0.02 | behind headrest | D |
| Floor / tub | 0 | 0.240 | −2.30 | 0.98 × 0.05 × 2.62 | keep existing | D |
| Rudder pedals | ±0.160 | 0.300 | −2.970 | 0.115 × 0.032 × 0.200 | rot.x −0.50 | D |

### 7.4 Deltas vs. the current model (what the rebuild must change)

1. **MFD size**: current raster plane is 0.245 m wide; the real bezel is **0.141 m** (raster ~0.10).
   Current is 1.7× oversized. Either drop to 0.141/0.100 or accept a deliberate "readability
   cheat" and document it.
2. **MIP width**: current plate is 1.04 m; real is **0.70 m**. At 1.04 m the MFDs sit at
   `x ±0.238` (real `±0.153`) and the panel overhangs the consoles.
3. **MIP distance**: eye→panel is 1.00 m now, 0.87 m recommended.
4. **Panel tilt**: −0.20 rad (11.5°) → **−0.262 rad (15°)**.
5. **ADI/HSI placement**: current model has no ADI/HSI; they belong directly under the ICP, and
   the current "pedestal" group at `(0, 0.545, −3.10)` tilted −1.02 rad is not a real F-16 part —
   in the F-16 the centre-bottom is flat panel with ADI/HSI, not an EHSI pedestal.
6. **Console length**: current consoles run `z −3.40 … −1.70` (1.70 m); real ≈ **1.40 m**.
7. **Seat recline**: current back tilt 0.32 rad (18°) → real **30°** (0.524 rad).
8. **HUD combiner**: 0.30 × 0.25 → **0.20 × 0.16**.
9. **Eyebrows**: current left/right pods are 0.33 × 0.072; real left cluster is ~0.33 × 0.085 with
   10 discrete annunciators in 3 rows, right side is RWR + TW-prime + standby ADI, not "RWR + DED".
10. **DED is not on the right eyebrow** — it belongs at the ICP (current code has the DED plane on
    the right eyebrow group at `(0.082, −0.004, 0.052)`).

---

## 8. Switch logic per sub-panel (real arrangement, not a uniform grid)

The F-16 pulls every switch onto a labelled Dzus sub-panel in **rows aligned to the 9.525 mm grid**,
usually two or three rows per panel, with the label printed above/left of each switch. Nothing is a
uniform matrix, and guarded switches are visibly larger. Counts below are from the measured
element tables [6]; "guard" means safety bar/frame or lever-lock.

### 8.1 Left console

| Panel | Toggles / rotaries | Arrangement |
|---|---|---|
| TEST | 3 × 2-way (OXY QTY, EPU GEN + `TEST` 3-way), 1 × 3-way (PROBE HEAT), 2 push-buttons (FIRE&OHEAT DETECT, MAL&IND LTS) | Two short rows: buttons top, toggles below; `FLCS PWR` 4-lamp block occupies the lower third |
| Misc Armament | 2 × 3-way (RF, MASTER ARM), 1 × 2-way (LASER), 1 push (ALT REL), 2 × 3-way (A/P ROLL, A/P PITCH), 1 lamp (ECM) | Single row of guarded toggles, MASTER ARM centre, A/P pair right, lamp at far right |
| FLCS | 3 × lever-lock 2-way (DIGITAL, ALT FLAPS, MANUAL TF FLYUP), 1 × spring-load 2-way (FLCS) w/ frame, 1 × 2-way (BIT), 2 × 3-way (servo arms), 1 push (CAUTION RESET) | Left half = flight-control switches in one column; right half = BIT + 6 status lamps grid |
| FUEL | 1 × 2-way w/ safety bar (FUEL MASTER), 2 × 2-way (TANK INERTING, AIR REFUEL), 1 × 4-pos rotary (ENG FEED) | Row of 3 toggles + 1 rotary at right |
| AUX COMM | 1 × 5-pos rotary (IFF MASTER), 1 × 3-way (M-4 CODE), 1 × 2-pos rotary (CNI), 1 × 3-way (REPLY), 1 × 2-way (MONITOR) | 2 rows; MASTER rotary top-left, CNI bottom-left |
| EXT LIGHTING | 3 × 2-way, 2 × 3-way, 2 pots (FORM, AERIAL REFUELING) | 2 rows of toggles + pots at right edge |
| EPU | 1 × 3-way w/ safety bar + 3 lamps | Single centred switch, lamps above |
| ELEC | 1 × 3-way (MAIN PWR), 1 push (CAUTION RESET), 4 lamps | Toggle top, lamps in a 2 × 2 block |
| ENGINE START | 1 × 3-way (JFS), 1 × 3-way w/ bar (EEC/ENG CONT), 1 × 3-way (STARTING FUEL/AB RESET), 1 × 2-way w/ frame (MAX POWER) + RUN lamp | Vertical column of 4 switches, lamp at top |
| AUDIO 1 | 4 pots + 2 rotary-push mode knobs | 2 × 3 grid |
| AUDIO 2 | 3 pots + 1 × 3-way + (DATA LINK 2-way, RF 3-way on later blocks) | Single row |
| MANUAL TRIM | 3 rotaries (one with safety frame) + 1 × 2-way | Row of 4 |
| UHF | 3 rotaries + 1 × 4-pos function switch + TONE button + VOL pot + SQUELCH | Frequency stack left, function/VOL right |
| ECM | 2 × 3-way (OPR, XMIT), 1 pot (DIM), 2 buttons (RESET, BIT), 8 × lamp-buttons | Button matrix 4 × 2 with status lights |
| AVTR | 1 × 3-way, 1 × 4-pos rotary, 2 lamps, 1 button | One row |

### 8.2 Right console

| Panel | Toggles / rotaries | Arrangement |
|---|---|---|
| SNSR PWR | 4 × 2-way rockers | Single row |
| HUD | 8 × 3-way | 2 rows × 4 |
| AVIONICS POWER | 9 × 2-way + 1 rotary (INS) | 3 rows: FCC/SMS/MFD · UFC/INS/GPS · DL/MAP/MMC/ST STA |
| ANTI-ICE | 3 × 3-way | Single row |
| AIR COND | 1 pot + 1 × 4-pos rotary | Row of 2 |
| OXYGEN REG | 2 levers + 1 diluter lever | Vertical stack of 3 |
| INTERIOR LIGHTING | 5 pots + 1 × 3-way | Top row 3 primary pots, second row 2 flood pots + MAL&IND |
| NUCLEAR CONSENT | 1 × 3-way w/ bar | Single |
| ZEROIZE | 1 × 3-way w/ bar + 1 × 2-way | Two, vertically |
| KY-58 | 3 rotaries + 2 × 2-way + connector | Stack: MODE, VOL, FILL, code switch |

### 8.3 Centre / MIP

| Panel | Count | Arrangement |
|---|---|---|
| ICP | 18 push-buttons + 4 pots + 1 dobber + 2 seesaws + 2 × 3-way | 4 × 4 keypad + `RCL`/`ENTR` right column; pots along the top edge; dobber below-left of keypad |
| MFD (each) | 20 OSBs | 5 per edge, evenly spaced, legends inside the raster |
| Eyebrow left | 9 lamps + 1 push-button | 3 rows: `TF FAIL · DBU ON · TO/LDG CONFIG` / `ENG FIRE · ENGINE · HYD/OIL PRESS · FLCS` / `MASTER CAUTION · CANOPY · OXY LOW` |
| Eyebrow right | RWR indicator, TW-prime (6 buttons + 8 lamps), standby ADI | TW-prime left of the RWR display; standby ADI outboard |
| Gear / aux console | 4 toggles + 2 buttons + 1 handle + 3 lamps | Handle top-left, `HOOK`/`GND JETT`/`BRAKES` row below, parking-brake + stores config bottom |
| CMDS | 6 × 2/3-way + 2 rotaries + 1 lamp pair | Toggle row left (RWR/JMR/MWS/CH/FL/JETT), `PRGM`+`MODE` knobs right |

---

## 9. Open questions to settle against the photos before modelling

1. **DED vs ICP**: sources disagree ("above" vs "right of" the ICP). Recommended: centred above
   the keypad with a `+0.03` m X offset — reads correctly either way.
2. **Misc Armament Panel** is grouped with the gear panel in the DCS guide's cockpit sweep, which
   suggests the **left console forward** mount used in §3; some cockpit photos show a guarded
   `MASTER ARM` at the lower-left of the MIP. Check images A/G before committing.
3. Exact **left-to-right order inside the left eyebrow cluster** (3 rows) — plausible from the
   xflight element table but not explicitly positional.
4. Whether the engine cluster (RPM/FTIT/NOZ/FF) sits as 2 × 2 + 2 small gauges (used here) or as a
   single vertical column on the right wing.
5. Precise **glare-shield overhang** (how far it shadows the MIP top row): photos F/G show roughly
   0.06–0.09 m of overhang past the panel face.
6. Throttle slot orientation: the real TQS pivots rather than sliding on a rail [9]; the 0.25 m
   "slot" in the model should be a curved guide, not a straight track.

## 10. Implementation checklist for the rebuild

- [ ] Rebuild the MIP plate at 0.70 × 0.50, tilt −0.262, centre `(0, 0.735, −3.22)`.
- [ ] Two MFDs at `x ±0.153`, bezel 0.141, 20 OSBs, raster 0.100.
- [ ] DED + ICP plinth, 18 keys, 4 thumbwheels, DCS, 2 seesaws, 2 multifunction switches.
- [ ] ADI/HSI under the ICP; airspeed/altimeter/VVI/AOA left wing; engine cluster right wing.
- [ ] Eyebrow cluster (9 + 1) left, RWR + TW-prime + standby ADI right.
- [ ] Altitude flags: no forward canopy bow; aft arch behind the headrest only.
- [ ] Seat recline 30°, yellow/black handle between the knees, no canopy breakers.
- [ ] Consoles 1.40 m long, tops at `y 0.515`, aux sidewalls at the forward ends.
- [ ] Every switch on a visible labelled sub-panel with the row counts in §8 — no uniform grid.