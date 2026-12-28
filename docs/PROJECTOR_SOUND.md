# UMAP projector: materials, sound and transients (PLUGIN_GOAL 268, 269)

These belong to the UMAP embedding projector's chunk nodes, **not** the activation
atlas (user, 2026-12-12: "these items on materials and sound are for the umap
projector, not the activation atlas, which is its own research and merits").

## State (2026-12-12)

- Each chunk node carries six projector channels `hsv`: hue (degrees 0-360),
  saturation, value, roughness, metalness, iridescence. They draw the node's colour
  and `MeshPhysicalMaterial` finish (`graph.ts streamingSphere`).
- **Sound (268)** `obsidian-plugin/src/projsound.ts`: on chunk hover, hue -> a
  pentatonic pitch over two octaves from 220 Hz; the other five channels ->
  harmonic amplitudes (PeriodicWave).
- **Transients (269)**: attack/decay/sustain/release and a tremolo loop from the
  three material channels, so sight and sound agree (rough = slow attack, metal =
  long ring, iridescent = shimmer).
- Tests: `obsidian-plugin/tests/projsound.test.mjs` (2 pass). Live: 74 of 91 nodes
  carry six channels. Not yet heard or hovered in the app.

## State (2026-12-28, PLUGIN_GOAL 325)

- The ego's notes carry the same channels from their own fit (`sidecar.ego_projection`) and are drawn by the same shaders
  (`scenebatch.orb`).
- Roughness and metalness drew NOTHING without a search's lights: the world's orbs are the batch's glass shader, not
  `MeshPhysicalMaterial`, and it lit them by the results only. A key light and a soft sky held to the viewer show them always.
- The colours were bland because the fit's value (HSV) was written as a lightness (HSL): `fitcolour.ts`.
- Clusters burnt out to white because glows were added up: where glows meet, the strongest shows.

## Open

- **Higher-dimensional spectra (269)**: six channels are all a node has. The
  projector must emit more (e.g. 16 more axes off the embedding) before the spectrum
  and a visual texture can be richer than hsv.
- **Visual textures (269)**: the same spectrum as a procedural texture on the node.
- **Missing material on the fallback** (user's bug report): chunk orbs seen grey
  without material up close; undiagnosed.
- **Chunk cloud ~3,000 units out**: the reframe looks at z ~3075; undiagnosed.
