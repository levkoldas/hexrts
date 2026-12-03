import { BUILD_RANGE } from '../sim/types';

/** Shared field-manual body. Loaded on demand from both the menu and HUD. */
export const MANUAL_HTML = `
        <section><h3>CAMERA & SELECTION</h3>
          <div class="key-row"><span class="keycaps"><kbd>WASD</kbd></span><span class="key-desc">Pan camera</span></div>
          <div class="key-row"><span class="keycaps"><kbd>Q</kbd><kbd>E</kbd></span><span class="key-desc">Rotate view</span></div>
          <div class="key-row"><span class="keycaps"><kbd>WHEEL</kbd></span><span class="key-desc">Zoom</span></div>
          <div class="key-row"><span class="keycaps"><kbd>MMB DRAG</kbd></span><span class="key-desc">Grab pan</span></div>
          <div class="key-row"><span class="keycaps"><kbd>HOME</kbd></span><span class="key-desc">Focus home base</span></div>
          <div class="key-row"><span class="keycaps"><kbd>LMB</kbd></span><span class="key-desc">Select / box select</span></div>
          <div class="key-row"><span class="keycaps"><kbd>SHIFT</kbd></span><span class="key-desc">Add to selection / queue orders</span></div>
          <div class="key-row"><span class="keycaps"><kbd>CTRL+A</kbd></span><span class="key-desc">Select all units</span></div>
          <div class="key-row"><span class="keycaps"><kbd>CTRL+SHIFT+A</kbd></span><span class="key-desc">Select military only</span></div>
          <div class="key-row"><span class="keycaps"><kbd>CTRL+SHIFT+B</kbd></span><span class="key-desc">Select on-screen builders</span></div>
          <div class="key-row"><span class="keycaps"><kbd>CTRL+SHIFT+1–9</kbd></span><span class="key-desc">Add selection to control group</span></div>
          <div class="key-row"><span class="keycaps"><kbd>CTRL 1-9</kbd></span><span class="key-desc">Assign control group</span></div>
          <div class="key-row"><span class="keycaps"><kbd>1-9</kbd></span><span class="key-desc">Recall control group</span></div>
          <div class="key-row"><span class="keycaps"><kbd>SHIFT+1–9</kbd></span><span class="key-desc">Recall group additively</span></div>
          <div class="key-row"><span class="keycaps"><kbd>SPACE</kbd></span><span class="key-desc">Focus command mech or base</span></div>
          <div class="key-row"><span class="keycaps"><kbd>F</kbd></span><span class="key-desc">Focus selection</span></div>
        </section>
        <section><h3>ORDERS</h3>
          <div class="key-row"><span class="keycaps"><kbd>RMB</kbd></span><span class="key-desc">Context order / rally</span></div>
          <div class="key-row"><span class="keycaps"><kbd>T</kbd></span><span class="key-desc">Attack-move</span></div>
          <div class="key-row"><span class="keycaps"><kbd>P</kbd></span><span class="key-desc">Patrol</span></div>
          <div class="key-row"><span class="keycaps"><kbd>X</kbd></span><span class="key-desc">Stop</span></div>
          <div class="key-row"><span class="keycaps"><kbd>B</kbd></span><span class="key-desc">Construction menu</span></div>
          <div class="key-row"><span class="keycaps"><kbd>TAB</kbd><kbd>SHIFT+TAB</kbd></span><span class="key-desc">Cycle build categories</span></div>
          <div class="key-row"><span class="keycaps"><kbd>R</kbd></span><span class="key-desc">Repair mode</span></div>
          <div class="key-row"><span class="keycaps"><kbd>G</kbd></span><span class="key-desc">Assist mode</span></div>
          <div class="key-row"><span class="keycaps"><kbd>Y</kbd></span><span class="key-desc">Rally mode</span></div>
          <div class="key-row"><span class="keycaps"><kbd>L</kbd></span><span class="key-desc">Load units into selected air transport</span></div>
          <div class="key-row"><span class="keycaps"><kbd>U</kbd></span><span class="key-desc">Choose a landing hex and unload cargo</span></div>
          <div class="key-row"><span class="keycaps"><kbd>H</kbd></span><span class="key-desc">Pause/resume construction or production</span></div>
          <div class="key-row"><span class="keycaps"><kbd>ENTER</kbd></span><span class="key-desc">Focus relay chat (online matches)</span></div>
          <div class="key-row"><span class="keycaps"><kbd>.</kbd></span><span class="key-desc">Select all idle constructors</span></div>
          <div class="key-row"><span class="keycaps"><kbd>/</kbd></span><span class="key-desc">Cycle idle factories</span></div>
          <div class="key-row"><span class="keycaps"><kbd>Shift+RMB drag</kbd></span><span class="key-desc">Fill an area with queued structures</span></div>
          <div class="key-row"><span class="keycaps"><kbd>DEL</kbd></span><span class="key-desc">Self-destruct selected structures (confirmation required)</span></div>
          <div class="key-row"><span class="keycaps"><kbd>Z</kbd></span><span class="key-desc">Toggle repeat production</span></div>
          <div class="key-row"><span class="keycaps"><kbd>ALT+KEY</kbd></span><span class="key-desc">Build / queue card action</span></div>
          <div class="key-row"><span class="keycaps"><kbd>F1</kbd><kbd>?</kbd></span><span class="key-desc">Open or close the field manual</span></div>
          <div class="key-row"><span class="keycaps"><kbd>F3</kbd></span><span class="key-desc">Renderer / simulation debug readout</span></div>
        </section>
        <section><h3>ECONOMY</h3>
          <p>Mass comes from extractors placed on crystal fields. Energy comes from fusion generators. Fabricators convert only net surplus grid power into mass; they have no idle draw and never spend stored energy. They shut off completely at 10% or less stored power, so conversion never drains the reserve. Construction and production consume both continuously; if either resource hits zero, every active job keeps its queue and stalls together.</p>
          <p>The Command Mech generates 2 mass/s and 20 energy/s. T1 extractors produce a flat 2 mass/s and T2 extractors 8 mass/s on every deposit; deposit richness does not multiply income. Generators produce 20 energy/s at T1 and 750 energy/s at T2; fabricators convert 1 mass per 70 energy/s at T1 and 10 mass per 600 energy/s at T2. T1 economy structures occupy one hex. T1 factory energy costs are 2,000 E for Land and 2,150 E for Air/Naval. Fabricators are fallbacks, not a substitute for extractor control.</p><p>Storage is a T1 structure and raises both ceilings. T2 extractors can be built directly on deposits or replace completed T1 extractors. Replacement is queued safely: the T1 stays active while the T2 plan is queued or in range, and is removed only once a constructor actually begins construction. Being in range, paused, or stalled without resources does not remove it, so you can queue replacements around the map without losing income immediately. Right-click a crystal with constructors selected to queue the tier-appropriate extractor automatically. T1 land engineers can build the Advanced Land and Air Factories; the Advanced Naval Yard needs a naval constructor. All three appear in the Tier 1 build palette when a compatible constructor is selected. T1 factories train only T1 units. The Advanced Land Factory trains Field Engineers and the Advanced Naval Yard trains Fleet Engineers; these T2 engineers unlock the rest of T2 and the T3 gantry. Port Tenders build T1 water structures and the Advanced Naval Yard; Fleet Engineers add the remaining T2 water structures. Both can build standard structures within their own construction tier. Multiple builders assisting a structure or factory accelerate it. Factory queues hold up to 256 orders; consecutive copies of the same unit collapse into one counted row such as 3× RIFLE SQUAD, and every grouped row can be cancelled across the full queue. The Command Mech and every engineer share ${BUILD_RANGE} hexes of support range, intentionally shorter than their line of sight. Placement and queuing are allowed outside vision; own-team build plans remain visible in fog. Selected constructors and factories show their build power and resource draw; press H or use the selection panel to pause/resume work. Cancelling a production item refunds its completed fraction.</p>
        </section>
        <section><h3>WARFARE</h3>
          <p>Combat ranges by role: rifle squads are the cheap 35 M massed line and fight at 17 m, tanks at 34 m, mobile artillery at 78 m, and heavy static artillery at 94 m. Line-of-sight ranges are balanced by role — recon sees far beyond its guns, while artillery and mortars need spotters. Projectile speeds are tuned for readable RTS time-of-flight rather than real muzzle velocities. Armed units and static defences use effective build-power costs; cheap and expensive options remain in every tier. Ground forces cannot cross water and must use the bridges. Friendly ground and water units can pass a moving ally one at a time, including head-on swaps in narrow lanes. Rifle squads have longer range than scout autocannons and may path through friendly vehicle hexes, but cannot end a move on a vehicle. High ground only slows uphill movement; it does not change range or vision. Air ignores terrain but occupies a hex; aircraft path around each other instead of stacking. Naval yards need water. Anti-air cannot hit surface targets; bombers cannot hit aircraft. Attack-move pauses while engaging a target in range. Radar detects blips at 135/169 m and naval sonar at 118/169 m, but neither grants targeting vision. Dedicated anti-air line of sight is deliberately shorter than both radar coverage and its maximum missile range, so long-range AA needs a spotter or must close in. Shield projectors display their range as a wireframe dome and ground ring.</p><p>Kestrel transports carry one ground unit; Atlas transports carry four cargo slots. Select a transport and press L, then click a friendly ground unit; press U and click a land hex to unload. Right-clicking a friendly ground unit with a transport selected also loads it. Carried units are hidden from the battlefield and are destroyed if the transport dies.</p>
          <p>You are eliminated only when every unit and structure you own is destroyed. The command mech has 3,150 HP and is a powerful builder and fighter — losing it hurts, but it is not instant defeat.</p>
        </section>
        <section><h3>NETWORK</h3>
          <p>Multiplayer is deterministic lockstep. Every player runs the same simulation and exchanges commands only over a WebSocket relay.</p>
        </section>
        <section><h3>UI PERFORMANCE</h3>
          <p>Panels are direct DOM updates; health bars, marquee and minimap are hardware-scaled canvases. The world uses WebGPU instancing with a WebGL2 fallback.</p>
        </section>`;
