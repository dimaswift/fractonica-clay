# Fractonica Clay

Build simple CAD shapes, let a field shape them, export an STL. The kinetic field is one of eight. Runs in the browser on WebGPU: <https://dimaswift.github.io/fractonica-clay/>

    npm install
    npm run dev        # http://localhost:5173
    npm test           # all groups in parallel, on a headless GPU
    npm run build      # static site in dist/

Needs a current Chrome, Edge or Safari. Lengths are millimetres, Z is up.

## How it works

| Part | File |
|---|---|
| Document format and defaults (the kernel's are ORIGINAL's) | `src/core/doc.ts` |
| Every field but the kinetic one: numbers, controls, shader, randomiser | `src/core/fields.ts` |
| Document → WGSL + uniforms. Structure is compiled in; numbers are uniforms, so sliders never recompile | `src/core/scene.ts` |
| Double-precision version of every field, and the spec's test values | `src/core/cpu.ts` |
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

The kinetic field's y axis points along the object's Z; the other fields have Z up. "Original block" reproduces the solid of `kinetic-field.md` at 10 mm per field unit.

## Fields

| Field | What it is |
|---|---|
| Kinetic | The kernel of `kinetic-field.md` |
| Standing wave | Interference of emitters in step with each other, at the corners of a Platonic (or 4D) solid, ring, line, sphere or grid, and at regular intervals along its edges |
| Quasicrystal | Plane waves along the axes of a solid, or any number around the vertical |
| Coral | Plane waves of one length from all directions with random phases: a spinodal pattern |
| Minimal surface | Gyroid, Schwarz P and D, I-WP, Neovius, Fischer-Koch S, Lidinoid, and blends of two |
| Harmonics | Two spherical harmonics on a wave from the centre, standing or spiralling |
| Chladni | Standing waves in a box, summed over the ways its three wave counts can take the axes |
| Julia | Orbit of z² + c over the quaternions: `log(1 + \|z\|²) / 2^k` added over the steps |

- Everything else works the same on all of them: Carve, Sheet, Relief, symmetry, materials, "New field" and "Vary". Each field keeps its own numbers, so switching back and forth loses nothing.
- A standing wave is `Σ a · (L / r)^falloff · cos(2π · frequency · r + phase)`, with `r` the softened distance to an emitter and `L` that of a typical emitter from the middle. "Wave height" is that sum; "Intensity over time" and "Amplitude over time" are what is left when the wave is averaged over a cycle, which is the interference pattern itself. "Phase step" and "Swirl" delay the emitters against each other.
- At most 160 emitters are used. Beyond that the number along each edge is lowered first, then the number of shells.
- The new fields are smooth everywhere and scaled to the same spread, so the level, the fillet and the materials behave alike on each.
- "Warp", under Symmetry, bends any field in slow waves.
- To add a field, add an entry to `fields.ts` and its double-precision version to `cpu.ts`. The picker, controls, files and tests pick it up.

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
- The measures come from five samples of the field around each surface point ("Sample width" apart): its value, how steep the gradient is, ridges against hollows (the Laplacian), how far the surface faces along the gradient, and whether the gradient points up or down. Steepness is relative to the field's frequency, so a material looks similar on different fields.
- "Field grain" brushes the surface along the gradient.
- Reflections come from one of five surroundings and from the piece itself. The main light is taken out of the cubemap and lit separately, so it casts shadows.
- "Mesh" shows the first layer and the glaze only, because the exported file holds no field.

## Not from the spec

`kinetic-field.md` leaves these undocumented or out, so they are this tool's own versions: lattices other than the tetrahedron, wave profiles other than cosine, "Repeat around", "Twist", "Warp", every field but the kinetic one, and "Smooth base" / "Smooth rim". More than 4 dimensions is not supported.
