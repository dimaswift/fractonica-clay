# Fractonica Clay

Build simple CAD shapes, let the kinetic field shape them, export an STL. Runs in the browser on WebGPU: <https://dimaswift.github.io/fractonica-clay/>

    npm install
    npm run dev        # http://localhost:5173
    npm test           # all groups in parallel, on a headless GPU
    npm run build      # static site in dist/

Needs a current Chrome, Edge or Safari. Lengths are millimetres, Z is up.

## How it works

| Part | File |
|---|---|
| Document format and defaults (the kernel's are ORIGINAL's) | `src/core/doc.ts` |
| Document → WGSL + uniforms. Structure is compiled in; numbers are uniforms, so sliders never recompile | `src/core/scene.ts` |
| Double-precision reference kernel, and the spec's test values | `src/core/cpu.ts` |
| Live preview: sampled volume, then each pixel lands on the exact surface | `src/gpu/` |
| Materials, lights and how they are packed for the shader | `src/core/look.ts` |
| Surroundings, drawn into a cubemap and blurred for rough surfaces | `src/gpu/env.ts` |
| Measuring body, and where it goes | `src/core/measure.ts` |
| Move and turn handles, picking | `src/ui/gizmo.ts` |
| Saved projects (IndexedDB) and the backup file | `src/core/store.ts`, `src/ui/library.ts` |
| Export: manifold dual contouring, every vertex solved on the exact surface | `src/mesh/` |

Combining shape and field, in `solid(p)`:

- Parts are combined top to bottom. Those with "Field shapes this part" on go into `A`; the rest, and every solid base, rim and liner, into `S`; clean cuts and smooth cavities into `C`.
- `Carve` is the spec's `smin(field - level, shape, blend)`. `Sheet` is a wall of even thickness around the level surface. `Relief` offsets the surface by the field.
- The result is `max(min(field applied to A, not C), S)`.
- "Smooth base" and "Smooth rim" limit how far the field may move the surface: 0 at the solid band, growing as `u²/(1-u)` over the chosen distance, so it leaves the plain surface tangentially. `K` in `cad(p)` carries that limit. At 0 the band ends in a step.

The field's y axis points along the object's Z. "Original block" reproduces the solid of `kinetic-field.md` at 10 mm per field unit.

## Handles, mirrors, projects

- Click a shape to get its handles; click again to reach the one behind it. Arrows and squares move, rings turn about the shape's middle. Shift snaps to 5 mm and 15°. Esc hides them, Delete removes the shape.
- "Twin" keeps a mirror image of a shape that follows its changes; "Flip" sends the shape itself across. Both use the middle of the largest other shape as the mirror plane, and "Mirror at" moves it. The field itself is not mirrored; that is under Symmetry.
- Save (⌘S) keeps the piece in this browser. "Export all" in Projects writes one JSON with every project, picture and kept version. Importing never replaces what is already saved.

## Scale and measuring

- "Scale" under Export makes the file larger or smaller and touches nothing else: not the shape, the field or the mesh, so a built mesh stays valid. Type a "Final size" to scale the piece to it. The size at the bottom of the view and the floor grid (10 and 50 mm squares) are those of the exported file.
- "Measure" (M) holds a cylinder or box of real size against the piece. Its sizes are millimetres in the exported file, so changing the scale changes how it fits. Its position is in the same units as the shapes'.
- The fit check samples the exact solid around the body and steps onto the surface, so distances are good to about 0.1 mm; the overlap volume is an estimate. It judges the place where the body stands, not whether it can get there past a narrow neck.
- Both are saved with the project. The body is left out of project pictures and of the file.

## Materials and light

These change the picture only, never the shape or the exported file. They are saved with the project.

- A material is two layers, a glaze and a thin film. Layer 2 covers layer 1 where a measure of the field is above "Starts at"; the glaze and film take their thickness from a measure too.
- The measures come from five samples of the field around each surface point ("Sample width" apart): its value, how steep the gradient is, ridges against hollows (the Laplacian), how far the surface faces along the gradient, and whether the gradient points up or down. Steepness is relative to the wave rate, so a material looks similar on different fields.
- "Field grain" brushes the surface along the gradient.
- Reflections come from one of five surroundings and from the piece itself. The main light is taken out of the cubemap and lit separately, so it casts shadows.
- "Mesh" shows the first layer and the glaze only, because the exported file holds no field.

## Not from the spec

`kinetic-field.md` leaves these undocumented or out, so they are this tool's own versions: lattices other than the tetrahedron, wave profiles other than cosine, "Repeat around", "Twist", and "Smooth base" / "Smooth rim". More than 4 dimensions is not supported.
