// Copies a method-holder class's prototype methods onto a target class (non-enumerable,
// like ordinary class methods). Used to split large classes (TerrainView, BuildingSystem, …) across files.
export function applyMixin(target, source) {
  for (const name of Object.getOwnPropertyNames(source.prototype)) {
    if (name === 'constructor') continue;
    Object.defineProperty(target.prototype, name, Object.getOwnPropertyDescriptor(source.prototype, name));
  }
}
