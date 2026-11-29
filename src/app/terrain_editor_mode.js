// Terrain-editor mode methods of App.
// Split from src/main.js (class App); behaviour unchanged.
export class AppTerrainEditorMethods {
  /**
   * A brush stroke touched this world rectangle: drop only the cached tiles that
   * overlap it, then rebuild the nearest few synchronously so the sculpt reads
   * live under the cursor at 60 FPS (no blink, no hole).
   */
  _onTerrainEditsHeightChanged(bounds) {
    if (!bounds || !this.world?.terrain) return;
    const t = this.world.terrain;
    if (typeof t.invalidateBounds !== 'function') return;
    t.invalidateBounds(bounds.xMin, bounds.xMax, bounds.zMin, bounds.zMax);
    if (typeof t._buildPending === 'function') t._buildPending(6, 8);
    // Live object re-grounding: houses, quays, roads, bridges and trees follow
    // the sculpt. Throttled so a fast drag still paints at 60 FPS.
    const now = performance.now();
    if (now - this._lastRegroundAt >= 160) {
      this._lastRegroundAt = now;
      this._regroundTerrainFeatures(false);
    }
  }

  /**
   * Re-ground every world object that samples terrainHeight(): buildings,
   * roads + bridge piers and 3D trees on every call; landmarks, highway traffic
   * and inland water only on a full pass (stroke end / undo / reset / import).
   */
  _regroundTerrainFeatures(full = false) {
    if (!this.world || !this.camera) return;
    // Re-ground buildings (houses, roofs, harbor quays, street lamps)
    this.world.buildings?.invalidateGroundCache?.();
    this.world.buildings?.rebuild?.(this.camera);
    // Re-drape roads and bridge piers
    this.world.roads?.invalidate?.();
    this.world.roads?.update?.(this.camera);
    // Re-ground 3D trees
    this.world.vegetation?.clearCaches?.();
    this.world.vegetation?.clearCellCache?.();
    this.world.vegetation?.rebuild?.(this.camera);
    if (full) {
      // Re-ground landmarks, highway traffic, and inland water after stroke end / undo / reset / import
      if (this._vipavaLandmarks) this.world.landmarks?.setLandmarks?.(this._vipavaLandmarks);
      if (this._vipavaRoads?.length) {
        this.world.roadTraffic?.setCustomRoads?.(this._vipavaRoads, (x, z) => this.world.heightAt(x, z));
      }
      if (this._vipavaWater) this.world?.setWaterData?.(this._vipavaWater);
    }
  }

  /**
   * A height stroke committed (stroke end / undo / reset / import): rebuild the
   * touched tiles properly, then do a full re-ground of every dependent object.
   */
  _onTerrainEditsStrokeEnd(ev) {
    if (ev && ev.bounds && this.world?.terrain) {
      const t = this.world.terrain;
      if (typeof t.invalidateBounds === 'function') {
        t.invalidateBounds(ev.bounds.xMin, ev.bounds.xMax, ev.bounds.zMin, ev.bounds.zMax);
      }
      if (typeof t._buildPending === 'function') t._buildPending(12, 16);
    }
    this._regroundTerrainFeatures(true);
    this._lastRegroundAt = performance.now();
  }

  /**
   * Persist the edit grid: localStorage always, plus the dev-only
   * `POST /__dev/save-edits` route (vite.config.js) that writes
   * `public/media/vipava_edits.json` during `npm run dev`.
   */
  async _saveTerrainEditsToProject(jsonObj) {
    this.terrainEdits.saveToLocalStorage();
    try {
      const res = await fetch('/__dev/save-edits', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(jsonObj),
      });
      if (res && res.ok) {
        return { ok: true, message: 'SAVED TO public/media/vipava_edits.json' };
      }
    } catch (err) {
      // Static build / preview server: the dev route does not exist.
    }
    return { ok: false, message: 'SAVED TO BROWSER (DEV SERVER REQUIRED FOR PROJECT FILE)' };
  }

  /** Quick-jump button in the F9 panel: park the free camera over a landmark. */
  _teleportTerrainEditor(spot) {
    if (!spot) return;
    const ground = Math.max(0, this.world.heightAt(spot.x, spot.z));
    this.freeCam.teleport(
      spot.x,
      ground + (spot.agl ?? 320),
      spot.z,
      spot.yaw ?? 0,
      spot.pitch ?? -0.42,
    );
    this.ui.toast('EDITOR · ' + (spot.name || 'JUMP'));
  }

  /**
   * F9: open/close the Terrain & Color Paint Editor. The painter rides on Free
   * Cam (top-down streaming camera) but with the pointer UNLOCKED, so the brush
   * follows the real OS cursor instead of a hidden, warped one.
   */
  toggleTerrainEditor() {
    if (!this.ready) return;
    this.autopilotPrompt?.hide(false);
    this.autopilotPrompt?.updatePlanStrip(null);
    if (this.terrainEditor.active) {
      this.exitTerrainEditor();
      return;
    }
    // Remember whether WE opened Free Cam, so exiting only closes what we opened.
    this._editorOpenedFreeCam = !this.freeCam.active;
    if (!this.freeCam.active) this.toggleFreeCam();
    // Unlock immediately after Free Cam grabs it: the brush needs the OS cursor.
    this.input.releasePointerLock();
    if (this.inspectorMap.visible) this.inspectorMap.hide();
    this.terrainEditor.show();
    this.ui.toast(
      'TERRAIN & COLOR PAINTER (F9) · L-DRAG PAINT · R-DRAG LOOK · [ ] SIZE · CTRL+Z UNDO',
    );
  }

  exitTerrainEditor() {
    if (!this.terrainEditor.active) return;
    this.terrainEditor.hide();
    if (this._editorOpenedFreeCam) {
      this._editorOpenedFreeCam = false;
      this.exitFreeCam();
    } else {
      this.ui.toast('TERRAIN PAINTER · OFF');
    }
  }
}
