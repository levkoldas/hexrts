/** Hand-authored low-poly style SVG silhouettes, rendered inline for zero requests. */
const ICONS: Record<string, string> = {
  mass: `<path d="M32 8 L46 25 L40 47 L32 56 L24 47 L18 25 Z" fill="currentColor" opacity=".18"/>
    <path d="M32 8 L46 25 L40 47 L32 56 L24 47 L18 25 Z" fill="none" stroke="currentColor" stroke-width="2"/>
    <path d="M32 18 L38 30 L34 42 L32 47" fill="none" stroke="currentColor" stroke-width="1.4" opacity=".7"/>`,
  energy: `<path d="M36 6 L17 34 L30 34 L25 58 L47 28 L34 28 Z" fill="currentColor" opacity=".2"/>
    <path d="M36 6 L17 34 L30 34 L25 58 L47 28 L34 28 Z" fill="none" stroke="currentColor" stroke-width="2"/>`,

  commander: `<path d="M22 20 L42 20 L48 35 L32 52 L16 35 Z" fill="currentColor" opacity=".14"/>
    <path d="M22 20 L42 20 L48 35 L32 52 L16 35 Z" fill="none" stroke="currentColor" stroke-width="2"/>
    <path d="M24 35 L18 46 M40 35 L46 46 M32 14 L32 24 M32 14 L42 19" stroke="currentColor" stroke-width="2"/>
    <circle cx="32" cy="33" r="4" fill="currentColor"/><circle cx="32" cy="12" r="2.5" fill="currentColor"/>`,
  engineer: `<rect x="16" y="29" width="32" height="17" rx="2" fill="currentColor" opacity=".16"/>
    <rect x="16" y="29" width="32" height="17" rx="2" fill="none" stroke="currentColor" stroke-width="2"/>
    <path d="M22 46 V52 M42 46 V52 M22 29 V24 H38 L43 29" stroke="currentColor" stroke-width="2"/>
    <path d="M36 25 L49 16 M44 13 L53 20" stroke="currentColor" stroke-width="2.4"/>
    <circle cx="28" cy="38" r="3" fill="currentColor"/><circle cx="40" cy="38" r="3" fill="currentColor"/>`,
  engineer2: `<rect x="12" y="25" width="40" height="20" rx="2" fill="currentColor" opacity=".14"/>
    <rect x="12" y="25" width="40" height="20" rx="2" fill="none" stroke="currentColor" stroke-width="2"/>
    <path d="M18 45 V51 M30 45 V51 M42 45 V51 M46 25 V17 H37 L29 24" stroke="currentColor" stroke-width="2"/>
    <path d="M44 15 L54 9 M51 6 L57 14" stroke="currentColor" stroke-width="2.2"/>
    <path d="M16 20 L20 14 H26 L30 20" fill="none" stroke="currentColor" stroke-width="1.4"/>
    <circle cx="22" cy="35" r="3" fill="currentColor"/><circle cx="34" cy="35" r="3" fill="currentColor"/>`,
  infantry: `<circle cx="30" cy="16" r="6" fill="none" stroke="currentColor" stroke-width="2"/>
    <path d="M30 22 V39 M30 27 L18 33 M30 27 L43 24 M30 39 L22 54 M30 39 L40 54" stroke="currentColor" stroke-width="2.6"/>
    <path d="M40 20 L56 17" stroke="currentColor" stroke-width="2"/><circle cx="44" cy="26" r="2" fill="currentColor" opacity=".7"/>`,
  scout: `<path d="M16 30 L23 22 H45 L50 30 L46 44 H19 Z" fill="currentColor" opacity=".14"/>
    <path d="M16 30 L23 22 H45 L50 30 L46 44 H19 Z" fill="none" stroke="currentColor" stroke-width="2"/>
    <rect x="14" y="27" width="6" height="9" rx="2" fill="currentColor"/><rect x="44" y="27" width="6" height="9" rx="2" fill="currentColor"/>
    <circle cx="33" cy="33" r="4" fill="none" stroke="currentColor" stroke-width="2"/><path d="M37 33 H52" stroke="currentColor" stroke-width="2"/>`,
  apc: `<path d="M10 26 H54 V46 H10 Z" fill="currentColor" opacity=".14"/><path d="M10 26 H54 V46 H10 Z" fill="none" stroke="currentColor" stroke-width="2"/>
    <path d="M14 22 H45 L51 26" fill="none" stroke="currentColor" stroke-width="2"/>
    <circle cx="18" cy="49" r="4" fill="currentColor"/><circle cx="30" cy="49" r="4" fill="currentColor"/><circle cx="43" cy="49" r="4" fill="currentColor"/>
    <path d="M28 26 L31 19 H39 L42 26" fill="none" stroke="currentColor" stroke-width="2"/><path d="M40 20 H55" stroke="currentColor" stroke-width="2"/>`,
  tank: `<path d="M9 31 H55 L49 45 H15 Z" fill="currentColor" opacity=".14"/><path d="M9 31 H55 L49 45 H15 Z" fill="none" stroke="currentColor" stroke-width="2"/>
    <rect x="7" y="33" width="7" height="12" rx="2" fill="currentColor"/><rect x="50" y="33" width="7" height="12" rx="2" fill="currentColor"/>
    <path d="M22 27 L27 20 H40 L45 27 Z" fill="currentColor" opacity=".22"/><path d="M22 27 L27 20 H40 L45 27 Z" fill="none" stroke="currentColor" stroke-width="2"/>
    <path d="M39 24 H58" stroke="currentColor" stroke-width="3"/><circle cx="33" cy="24" r="2" fill="currentColor"/>`,
  artillery: `<path d="M10 32 H50 L54 43 H14 Z" fill="currentColor" opacity=".14"/><path d="M10 32 H50 L54 43 H14 Z" fill="none" stroke="currentColor" stroke-width="2"/>
    <circle cx="17" cy="47" r="4" fill="currentColor"/><circle cx="30" cy="47" r="4" fill="currentColor"/><circle cx="44" cy="47" r="4" fill="currentColor"/>
    <path d="M12 30 L26 12 M22 16 L34 22" stroke="currentColor" stroke-width="3"/><circle cx="28" cy="30" r="5" fill="none" stroke="currentColor" stroke-width="2"/>`,
  aa: `<path d="M12 32 H52 V44 H12 Z" fill="currentColor" opacity=".14"/><path d="M12 32 H52 V44 H12 Z" fill="none" stroke="currentColor" stroke-width="2"/>
    <circle cx="18" cy="48" r="4" fill="currentColor"/><circle cx="34" cy="48" r="4" fill="currentColor"/><circle cx="48" cy="48" r="4" fill="currentColor"/>
    <path d="M21 28 L28 18 M30 28 L37 18 M39 28 L46 18" stroke="currentColor" stroke-width="2.4"/><path d="M19 28 H47" stroke="currentColor" stroke-width="2"/>`,
  heavy: `<path d="M23 16 H41 V34 H23 Z" fill="currentColor" opacity=".16"/><path d="M23 16 H41 V34 H23 Z" fill="none" stroke="currentColor" stroke-width="2"/>
    <path d="M23 28 L10 38 L16 52 M41 28 L54 38 L48 52 M26 34 L18 54 M38 34 L46 54" stroke="currentColor" stroke-width="2.4"/>
    <path d="M29 20 H55 M29 25 H55" stroke="currentColor" stroke-width="2"/><circle cx="32" cy="25" r="3" fill="currentColor"/>`,
  titan: `<path d="M23 18 H41 V39 H23 Z" fill="currentColor" opacity=".16"/><path d="M23 18 H41 V39 H23 Z" fill="none" stroke="currentColor" stroke-width="2"/>
    <path d="M23 30 L12 39 L16 54 M41 30 L52 39 L48 54 M28 39 L23 57 M36 39 L41 57" stroke="currentColor" stroke-width="2.6"/>
    <path d="M28 13 H44 M28 24 H57" stroke="currentColor" stroke-width="2.4"/><circle cx="34" cy="25" r="4" fill="none" stroke="currentColor" stroke-width="2"/>
    <path d="M18 13 H24 M18 17 H24" stroke="currentColor" stroke-width="2"/>`,
  behemoth: `<path d="M8 27 H56 L52 49 H12 Z" fill="currentColor" opacity=".16"/><path d="M8 27 H56 L52 49 H12 Z" fill="none" stroke="currentColor" stroke-width="2"/>
    <path d="M8 34 H56 M8 43 H54 M17 27 V49 M28 27 V49 M39 27 V49 M48 27 V49" stroke="currentColor" stroke-width="1.3"/>
    <path d="M22 22 L27 13 H38 L43 22 Z" fill="currentColor" opacity=".24"/><path d="M22 22 L27 13 H38 L43 22 Z" fill="none" stroke="currentColor" stroke-width="2"/>
    <path d="M41 17 H59 M52 17 V28" stroke="currentColor" stroke-width="2.8"/><circle cx="32" cy="18" r="2.4" fill="currentColor"/>`,
  drone: `<circle cx="32" cy="32" r="7" fill="currentColor" opacity=".25"/><circle cx="32" cy="32" r="7" fill="none" stroke="currentColor" stroke-width="2"/>
    <path d="M25 25 L13 13 M39 25 L51 13 M25 39 L13 51 M39 39 L51 51" stroke="currentColor" stroke-width="2"/>
    <circle cx="12" cy="12" r="6" fill="none" stroke="currentColor" stroke-width="2"/><circle cx="52" cy="12" r="6" fill="none" stroke="currentColor" stroke-width="2"/>
    <circle cx="12" cy="52" r="6" fill="none" stroke="currentColor" stroke-width="2"/><circle cx="52" cy="52" r="6" fill="none" stroke="currentColor" stroke-width="2"/>`,
  attackdrone: `<path d="M32 13 L38 30 L55 35 L40 39 L32 53 L24 39 L9 35 L26 30 Z" fill="currentColor" opacity=".16"/>
    <path d="M32 13 L38 30 L55 35 L40 39 L32 53 L24 39 L9 35 L26 30 Z" fill="none" stroke="currentColor" stroke-width="2"/>
    <path d="M17 33 L27 36 M47 33 L37 36" stroke="currentColor" stroke-width="3"/><circle cx="32" cy="32" r="3" fill="currentColor"/>`,
  buggy: `<path d="M12 34 H52 L46 46 H18 Z" fill="currentColor" opacity=".14"/>
    <path d="M12 34 H52 L46 46 H18 Z" fill="none" stroke="currentColor" stroke-width="2"/>
    <path d="M17 34 L23 24 H38 L44 34" fill="none" stroke="currentColor" stroke-width="2"/>
    <circle cx="20" cy="48" r="4" fill="currentColor"/><circle cx="44" cy="48" r="4" fill="currentColor"/>
    <path d="M35 24 H56 M46 24 L50 20" stroke="currentColor" stroke-width="2.4"/><circle cx="30" cy="29" r="2" fill="currentColor"/>`,
  mortar: `<path d="M12 36 H50 L46 47 H16 Z" fill="currentColor" opacity=".14"/>
    <path d="M12 36 H50 L46 47 H16 Z" fill="none" stroke="currentColor" stroke-width="2"/>
    <circle cx="20" cy="50" r="4" fill="currentColor"/><circle cx="30" cy="50" r="4" fill="currentColor"/><circle cx="42" cy="50" r="4" fill="currentColor"/>
    <path d="M23 33 L39 12 M34 16 L48 24" stroke="currentColor" stroke-width="3.2"/>
    <path d="M18 29 H29 M15 24 H25" stroke="currentColor" stroke-width="2"/>`,
  strafer: `<path d="M32 10 L37 27 L56 38 L38 39 L32 55 L26 39 L8 38 L27 27 Z" fill="currentColor" opacity=".16"/>
    <path d="M32 10 L37 27 L56 38 L38 39 L32 55 L26 39 L8 38 L27 27 Z" fill="none" stroke="currentColor" stroke-width="2"/>
    <path d="M25 29 L20 38 M39 29 L44 38" stroke="currentColor" stroke-width="2.2"/>
    <path d="M28 24 H36" stroke="currentColor" stroke-width="3"/><circle cx="32" cy="22" r="2.6" fill="currentColor"/>`,
  frigate: `<path d="M5 38 L45 29 L58 37 L47 47 L14 52 Z" fill="currentColor" opacity=".16"/>
    <path d="M5 38 L45 29 L58 37 L47 47 L14 52 Z" fill="none" stroke="currentColor" stroke-width="2"/>
    <path d="M25 34 V17 H37 V35 M35 18 V9 M35 13 H48 M35 20 H49" stroke="currentColor" stroke-width="2"/>
    <circle cx="24" cy="25" r="4" fill="none" stroke="currentColor" stroke-width="2"/><path d="M28 25 H38 M20 43 H40" stroke="currentColor" stroke-width="1.8"/>`,
  fighter: `<path d="M32 7 L38 28 L58 39 L40 40 L34 55 L30 55 L24 40 L6 39 L26 28 Z" fill="currentColor" opacity=".16"/>
    <path d="M32 7 L38 28 L58 39 L40 40 L34 55 L30 55 L24 40 L6 39 L26 28 Z" fill="none" stroke="currentColor" stroke-width="2"/>
    <path d="M28 28 L32 40 L36 28" fill="none" stroke="currentColor" stroke-width="1.5"/><circle cx="32" cy="23" r="3" fill="currentColor"/>`,
  bomber: `<path d="M6 32 L23 23 H41 L58 32 L41 38 H23 Z" fill="currentColor" opacity=".16"/>
    <path d="M6 32 L23 23 H41 L58 32 L41 38 H23 Z" fill="none" stroke="currentColor" stroke-width="2"/>
    <path d="M29 23 L32 10 L35 23 M25 32 H39" fill="none" stroke="currentColor" stroke-width="2"/>
    <circle cx="24" cy="33" r="3" fill="currentColor"/><circle cx="40" cy="33" r="3" fill="currentColor"/>`,
  gunboat: `<path d="M9 37 L48 30 L56 37 L48 45 L16 49 Z" fill="currentColor" opacity=".16"/>
    <path d="M9 37 L48 30 L56 37 L48 45 L16 49 Z" fill="none" stroke="currentColor" stroke-width="2"/>
    <path d="M26 33 V18 H36 V35 M30 18 H52 M30 24 H48" stroke="currentColor" stroke-width="2"/>
    <circle cx="26" cy="28" r="4" fill="none" stroke="currentColor" stroke-width="2"/><path d="M30 28 H41" stroke="currentColor" stroke-width="2"/>`,
  destroyer: `<path d="M6 38 L46 28 L58 37 L47 46 L14 51 Z" fill="currentColor" opacity=".16"/>
    <path d="M6 38 L46 28 L58 37 L47 46 L14 51 Z" fill="none" stroke="currentColor" stroke-width="2"/>
    <path d="M25 34 V20 H36 V35 M34 20 V10 M34 10 H45" stroke="currentColor" stroke-width="2"/>
    <circle cx="25" cy="25" r="4" fill="none" stroke="currentColor" stroke-width="2"/><path d="M29 25 H41 M20 42 H38" stroke="currentColor" stroke-width="1.6"/>`,
  cruiser: `<path d="M3 39 L46 25 L61 37 L48 48 L12 53 Z" fill="currentColor" opacity=".16"/>
    <path d="M3 39 L46 25 L61 37 L48 48 L12 53 Z" fill="none" stroke="currentColor" stroke-width="2"/>
    <path d="M22 32 V15 H38 V33 M30 15 V6 M30 7 H48" stroke="currentColor" stroke-width="2"/>
    <circle cx="24" cy="24" r="4" fill="none" stroke="currentColor" stroke-width="2"/><circle cx="39" cy="31" r="4" fill="none" stroke="currentColor" stroke-width="2"/>
    <path d="M28 24 H36 M43 31 H49" stroke="currentColor" stroke-width="2"/>`,
  transport1: `<path d="M20 34 H44 L50 40 L42 46 H20 L12 40 Z" fill="currentColor" opacity=".16"/>
    <path d="M20 34 H44 L50 40 L42 46 H20 L12 40 Z" fill="none" stroke="currentColor" stroke-width="2"/>
    <path d="M13 35 L2 25 M51 35 L62 25 M22 46 V54 M42 46 V54 M28 54 H36" stroke="currentColor" stroke-width="2.2"/>
    <circle cx="2" cy="25" r="3" fill="none" stroke="currentColor" stroke-width="1.8"/><circle cx="62" cy="25" r="3" fill="none" stroke="currentColor" stroke-width="1.8"/>
    <rect x="27" y="37" width="10" height="6" rx="1" fill="currentColor" opacity=".5"/>`,
  transport2: `<path d="M18 30 H46 L53 38 L46 46 H18 L11 38 Z" fill="currentColor" opacity=".16"/>
    <path d="M18 30 H46 L53 38 L46 46 H18 L11 38 Z" fill="none" stroke="currentColor" stroke-width="2"/>
    <path d="M18 31 L6 20 M46 31 L58 20 M18 45 L6 56 M46 45 L58 56" stroke="currentColor" stroke-width="2"/>
    <circle cx="6" cy="20" r="4" fill="none" stroke="currentColor" stroke-width="1.6"/><circle cx="58" cy="20" r="4" fill="none" stroke="currentColor" stroke-width="1.6"/>
    <circle cx="6" cy="56" r="4" fill="none" stroke="currentColor" stroke-width="1.6"/><circle cx="58" cy="56" r="4" fill="none" stroke="currentColor" stroke-width="1.6"/>
    <rect x="26" y="34" width="12" height="8" rx="1" fill="currentColor" opacity=".55"/>`,
  navalEngineer: `<path d="M8 43 L19 34 H48 L57 43 L49 51 H15 Z" fill="currentColor" opacity=".15"/>
    <path d="M8 43 L19 34 H48 L57 43 L49 51 H15 Z" fill="none" stroke="currentColor" stroke-width="2"/>
    <path d="M20 34 V24 H37 V34 M24 24 L31 12 M31 12 H48 M44 12 V20" fill="none" stroke="currentColor" stroke-width="2.2"/>
    <circle cx="48" cy="22" r="2.5" fill="currentColor"/><path d="M14 43 V48 M48 48 V43" stroke="currentColor" stroke-width="1.6"/>`,
  navalEngineer2: `<path d="M4 44 L18 31 H47 L60 44 L50 53 H14 Z" fill="currentColor" opacity=".16"/>
    <path d="M4 44 L18 31 H47 L60 44 L50 53 H14 Z" fill="none" stroke="currentColor" stroke-width="2"/>
    <path d="M19 31 V21 H40 V33 M21 21 L30 8 M30 8 H51 M47 8 V18 M43 18 V34" fill="none" stroke="currentColor" stroke-width="2"/>
    <circle cx="51" cy="20" r="2.6" fill="currentColor"/><path d="M12 44 V49 M50 49 V44" stroke="currentColor" stroke-width="1.6"/>`,
  tidal: `<path d="M8 44 C18 37 24 50 32 44 C40 38 47 49 56 42" fill="none" stroke="currentColor" stroke-width="2.4"/>
    <path d="M18 45 L24 25 H40 L46 45 Z" fill="currentColor" opacity=".14"/><path d="M18 45 L24 25 H40 L46 45 Z" fill="none" stroke="currentColor" stroke-width="2"/>
    <path d="M32 25 V11 M23 17 L32 11 L41 17" fill="none" stroke="currentColor" stroke-width="2.2"/><circle cx="32" cy="34" r="5" fill="none" stroke="currentColor" stroke-width="2"/>`,
  sonar: `<path d="M8 46 C18 39 27 51 36 44 C45 37 52 48 58 42" fill="none" stroke="currentColor" stroke-width="2.2"/>
    <path d="M32 42 V25 M24 42 H40 L32 51 Z" fill="currentColor" opacity=".15"/><path d="M24 42 H40 L32 51 Z" fill="none" stroke="currentColor" stroke-width="2"/>
    <path d="M18 24 A18 13 0 0 1 46 24 M23 28 A11 8 0 0 1 41 28" fill="none" stroke="currentColor" stroke-width="2"/><circle cx="32" cy="24" r="2.5" fill="currentColor"/>`,
  coastal: `<path d="M10 45 L18 33 H45 L53 45 L45 53 H18 Z" fill="currentColor" opacity=".15"/>
    <path d="M10 45 L18 33 H45 L53 45 L45 53 H18 Z" fill="none" stroke="currentColor" stroke-width="2"/>
    <path d="M22 33 L28 21 H36 L42 33 M32 24 V13 M32 13 H53 M45 45 L58 30" fill="none" stroke="currentColor" stroke-width="2.2"/>
    <path d="M8 55 C18 50 27 58 36 54" fill="none" stroke="currentColor" stroke-width="1.6"/>`,
  repairBuoy: `<path d="M32 8 L46 18 L46 40 L32 52 L18 40 L18 18 Z" fill="currentColor" opacity=".13"/>
    <path d="M32 8 L46 18 L46 40 L32 52 L18 40 L18 18 Z" fill="none" stroke="currentColor" stroke-width="2"/>
    <path d="M24 26 H34 C40 26 40 35 34 35 H27 V20 M27 43 L40 30" fill="none" stroke="currentColor" stroke-width="2.4"/>
    <path d="M8 55 C18 50 27 58 36 54 C45 50 52 56 58 53" fill="none" stroke="currentColor" stroke-width="1.6"/>`,
  load: `<path d="M10 22 H54 M32 10 V36 M24 28 L32 36 L40 28" fill="none" stroke="currentColor" stroke-width="2.4"/>
    <path d="M16 42 V52 H48 V42 M22 48 H42" fill="none" stroke="currentColor" stroke-width="2"/>`,
  unload: `<path d="M10 42 H54 M32 52 V26 M24 34 L32 26 L40 34" fill="none" stroke="currentColor" stroke-width="2.4"/>
    <path d="M16 22 V12 H48 V22 M22 16 H42" fill="none" stroke="currentColor" stroke-width="2"/>`,


  mex: `<path d="M12 49 L22 29 H42 L52 49 L32 58 Z" fill="currentColor" opacity=".14"/>
    <path d="M12 49 L22 29 H42 L52 49 L32 58 Z" fill="none" stroke="currentColor" stroke-width="2"/>
    <path d="M20 44 L32 20 L44 44 M32 20 V9 L43 5" stroke="currentColor" stroke-width="2.4"/>
    <path d="M26 43 L32 30 L38 43" fill="none" stroke="currentColor" stroke-width="2"/><circle cx="45" cy="8" r="3" fill="currentColor" opacity=".7"/>`,
  power: `<path d="M11 51 L20 32 H44 L53 51 L32 59 Z" fill="currentColor" opacity=".14"/>
    <path d="M11 51 L20 32 H44 L53 51 L32 59 Z" fill="none" stroke="currentColor" stroke-width="2"/>
    <path d="M24 32 L19 15 H29 L26 32 M40 32 L37 15 H47 L42 32" fill="none" stroke="currentColor" stroke-width="2.2"/>
    <path d="M27 15 V9 H37 V15" fill="none" stroke="currentColor" stroke-width="1.5"/><circle cx="32" cy="42" r="4" fill="currentColor" opacity=".7"/>`,
  converter: `<path d="M12 47 L21 34 H43 L52 47 L32 57 Z" fill="currentColor" opacity=".14"/>
    <path d="M12 47 L21 34 H43 L52 47 L32 57 Z" fill="none" stroke="currentColor" stroke-width="2"/>
    <path d="M14 26 L24 18 L32 24 L40 16 L50 24" fill="none" stroke="currentColor" stroke-width="2.2"/>
    <path d="M50 24 L42 24 M50 24 L46 17" stroke="currentColor" stroke-width="2"/>
    <path d="M32 27 V45 M24 37 L32 29 L40 37 M27 42 H37" fill="none" stroke="currentColor" stroke-width="2.2"/>
    <circle cx="32" cy="38" r="10" fill="none" stroke="currentColor" stroke-width="1.2" opacity=".6"/>`,
  gantry: `<path d="M8 53 V31 H56 V53" fill="none" stroke="currentColor" stroke-width="2.4"/>
    <path d="M16 53 V25 H48 V53 M12 25 H52 M32 25 V10 M20 10 H44" stroke="currentColor" stroke-width="2"/>
    <path d="M32 16 V22 M28 22 H36 M20 34 H28 M36 34 H44" stroke="currentColor" stroke-width="1.6"/>
    <path d="M18 47 H30 M34 47 H46" stroke="currentColor" stroke-width="3"/><circle cx="32" cy="10" r="2.4" fill="currentColor"/>`,
  storage: `<rect x="13" y="27" width="38" height="25" rx="2" fill="currentColor" opacity=".14"/>
    <rect x="13" y="27" width="38" height="25" rx="2" fill="none" stroke="currentColor" stroke-width="2"/>
    <ellipse cx="23" cy="28" rx="7" ry="4" fill="none" stroke="currentColor" stroke-width="2"/>
    <ellipse cx="41" cy="28" rx="7" ry="4" fill="none" stroke="currentColor" stroke-width="2"/>
    <path d="M10 52 H54 M20 27 V17 M44 27 V17" stroke="currentColor" stroke-width="1.6"/><path d="M24 40 H40" stroke="currentColor" stroke-width="2"/>`,
  factory: `<path d="M8 49 V31 L21 23 V35 L34 25 V38 L47 28 V49 Z" fill="currentColor" opacity=".14"/>
    <path d="M8 49 V31 L21 23 V35 L34 25 V38 L47 28 V49 Z" fill="none" stroke="currentColor" stroke-width="2"/>
    <path d="M10 49 H54 M20 49 V41 H36 V49 M44 49 V20 H52 V49" stroke="currentColor" stroke-width="2"/>
    <path d="M26 41 V35 H32 V41" fill="none" stroke="currentColor" stroke-width="1.4"/>`,
  airpad: `<circle cx="32" cy="36" r="23" fill="currentColor" opacity=".1"/><circle cx="32" cy="36" r="23" fill="none" stroke="currentColor" stroke-width="2"/>
    <path d="M17 36 H47 M24 36 L32 22 L40 36" fill="none" stroke="currentColor" stroke-width="2.4"/>
    <path d="M45 48 V20 H52 V48 M16 51 H50" stroke="currentColor" stroke-width="1.8"/><circle cx="32" cy="36" r="4" fill="none" stroke="currentColor" stroke-width="1.4"/>`,
  navalyard: `<path d="M8 47 H56 V53 H8 Z" fill="currentColor" opacity=".15"/><path d="M8 47 H56 V53 H8 Z" fill="none" stroke="currentColor" stroke-width="2"/>
    <path d="M15 47 V26 H49 V47 M22 26 V17 H42 V26 M25 17 V12 H39 V17" fill="none" stroke="currentColor" stroke-width="2"/>
    <path d="M32 12 V4 M32 5 H48 M48 5 V20" stroke="currentColor" stroke-width="1.8"/><circle cx="48" cy="23" r="3" fill="currentColor"/>`,
  radar: `<path d="M12 51 L21 34 H43 L52 51 L32 58 Z" fill="currentColor" opacity=".14"/>
    <path d="M12 51 L21 34 H43 L52 51 L32 58 Z" fill="none" stroke="currentColor" stroke-width="2"/>
    <path d="M32 34 V14" stroke="currentColor" stroke-width="2.5"/><path d="M18 21 A19 12 0 0 1 48 13" fill="none" stroke="currentColor" stroke-width="2.5"/>
    <path d="M25 22 A10 6 0 0 1 42 19" fill="none" stroke="currentColor" stroke-width="1.5"/><circle cx="32" cy="14" r="3" fill="currentColor"/>`,
  shield: `<path d="M32 8 L51 17 V34 C51 46 40 53 32 57 C24 53 13 46 13 34 V17 Z" fill="currentColor" opacity=".12"/>
    <path d="M32 8 L51 17 V34 C51 46 40 53 32 57 C24 53 13 46 13 34 V17 Z" fill="none" stroke="currentColor" stroke-width="2"/>
    <path d="M32 20 V45 M22 28 C22 38 27 43 32 45 M42 28 C42 38 37 43 32 45" fill="none" stroke="currentColor" stroke-width="1.6"/>`,
  turret: `<path d="M15 51 L22 36 H42 L49 51 L32 58 Z" fill="currentColor" opacity=".14"/>
    <path d="M15 51 L22 36 H42 L49 51 L32 58 Z" fill="none" stroke="currentColor" stroke-width="2"/>
    <circle cx="32" cy="30" r="9" fill="none" stroke="currentColor" stroke-width="2"/>
    <path d="M32 21 V10 M28 12 H36 M23 30 H9 M41 30 H55" stroke="currentColor" stroke-width="2.4"/>`,
  wall: `<path d="M10 26 H54 V50 H10 Z" fill="currentColor" opacity=".15"/><path d="M10 26 H54 V50 H10 Z" fill="none" stroke="currentColor" stroke-width="2"/>
    <path d="M10 34 H54 M10 42 H54 M22 26 V50 M34 26 V50 M46 26 V50" stroke="currentColor" stroke-width="1.4"/>
    <path d="M16 20 H48 M20 16 H44" stroke="currentColor" stroke-width="2"/>`,

  attack: `<circle cx="32" cy="32" r="15" fill="none" stroke="currentColor" stroke-width="2"/><circle cx="32" cy="32" r="5" fill="currentColor"/>
    <path d="M32 3 V17 M32 47 V61 M3 32 H17 M47 32 H61" stroke="currentColor" stroke-width="2.2"/>`,
  stop: `<rect x="17" y="17" width="30" height="30" fill="currentColor" opacity=".18"/><rect x="17" y="17" width="30" height="30" fill="none" stroke="currentColor" stroke-width="2.4"/>`,
  patrol: `<path d="M15 44 A19 19 0 1 1 49 44" fill="none" stroke="currentColor" stroke-width="2.4"/><path d="M15 32 V46 H29 M49 32 V46 H35" fill="none" stroke="currentColor" stroke-width="2.4"/>`,
  repair: `<path d="M38 12 A12 12 0 0 0 24 28 L10 42 L22 54 L36 40 A12 12 0 0 0 52 26 L42 36 L28 32 Z" fill="currentColor" opacity=".16"/>
    <path d="M38 12 A12 12 0 0 0 24 28 L10 42 L22 54 L36 40 A12 12 0 0 0 52 26 L42 36" fill="none" stroke="currentColor" stroke-width="2"/>`,
  assist: `<path d="M12 38 L24 26 L32 34 L44 22 L52 30 M8 48 H24 L32 44 H48 L56 36" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/>`,
  rally: `<path d="M18 56 V9 M18 10 H49 L41 21 L49 32 H18" fill="none" stroke="currentColor" stroke-width="2.4"/><circle cx="18" cy="56" r="3" fill="currentColor"/>`,
  repeat: `<path d="M13 31 A19 19 0 0 1 48 18" fill="none" stroke="currentColor" stroke-width="2.4"/><path d="M48 18 V8 M48 18 H38" fill="none" stroke="currentColor" stroke-width="2.4"/><path d="M51 33 A19 19 0 0 1 16 46" fill="none" stroke="currentColor" stroke-width="2.4"/><path d="M16 46 V56 M16 46 H26" fill="none" stroke="currentColor" stroke-width="2.4"/>`,
  selfDestruct: `<path d="M18 16 H46 L42 54 H22 Z" fill="none" stroke="currentColor" stroke-width="2.2"/><path d="M14 16 H50 M26 10 H38 M32 22 V44" fill="none" stroke="currentColor" stroke-width="2.4"/><circle cx="32" cy="48" r="2" fill="currentColor"/>`,
  pause: `<rect x="17" y="12" width="9" height="40" fill="currentColor"/><rect x="38" y="12" width="9" height="40" fill="currentColor"/>`,
  resume: `<path d="M18 12 L48 32 L18 52 Z" fill="currentColor"/>`,
  network: `<circle cx="32" cy="14" r="6" fill="currentColor" opacity=".2"/><circle cx="32" cy="14" r="6" fill="none" stroke="currentColor" stroke-width="2"/>
    <circle cx="15" cy="45" r="6" fill="currentColor" opacity=".2"/><circle cx="15" cy="45" r="6" fill="none" stroke="currentColor" stroke-width="2"/>
    <circle cx="49" cy="45" r="6" fill="currentColor" opacity=".2"/><circle cx="49" cy="45" r="6" fill="none" stroke="currentColor" stroke-width="2"/>
    <path d="M27 18 L19 39 M37 18 L45 39 M21 45 H43" fill="none" stroke="currentColor" stroke-width="2"/><circle cx="32" cy="45" r="2.4" fill="currentColor"/>`,
  manual: `<path d="M12 10 H27 C30 10 32 12 32 15 V52 C32 48 30 46 27 46 H12 Z" fill="currentColor" opacity=".14"/>
    <path d="M12 10 H27 C30 10 32 12 32 15 V52 C32 48 30 46 27 46 H12 Z" fill="none" stroke="currentColor" stroke-width="2"/>
    <path d="M52 10 H37 C34 10 32 12 32 15 V52 C32 48 34 46 37 46 H52 Z" fill="currentColor" opacity=".08"/>
    <path d="M52 10 H37 C34 10 32 12 32 15 V52 C32 48 34 46 37 46 H52 Z" fill="none" stroke="currentColor" stroke-width="2"/>
    <path d="M18 19 H26 M18 25 H26 M18 31 H26 M38 19 H46 M38 25 H46" fill="none" stroke="currentColor" stroke-width="1.5" opacity=".65"/>`,
  settings: `<circle cx="32" cy="32" r="8" fill="none" stroke="currentColor" stroke-width="2.4"/>
    <path d="M32 7 V13 M32 51 V57 M7 32 H13 M51 32 H57 M14.3 14.3 L18.6 18.6 M45.4 45.4 L49.7 49.7 M49.7 14.3 L45.4 18.6 M18.6 45.4 L14.3 49.7" stroke="currentColor" stroke-width="2.4"/>
    <circle cx="32" cy="32" r="18" fill="none" stroke="currentColor" stroke-width="1" opacity=".35" stroke-dasharray="3 5"/>`,
  generic: `<path d="M32 10 L51 21 V43 L32 54 L13 43 V21 Z" fill="none" stroke="currentColor" stroke-width="2"/><circle cx="32" cy="32" r="6" fill="currentColor" opacity=".5"/>`,
};

const ICON_CACHE = new Map<string, string>();

export function iconSVG(name: string, size = 32): string {
  const key = `${name}|${size}`;
  const cached = ICON_CACHE.get(key);
  if (cached !== undefined) return cached;
  const inner = ICONS[name] ?? ICONS['generic'];
  const markup = `<svg class="ico" width="${size}" height="${size}" viewBox="0 0 64 64" aria-hidden="true">
    <g fill="none" stroke="currentColor" stroke-width="1" opacity=".32">
      <path d="M32 1v7M32 56v7M1 32h7M56 32h7"/>
      <circle cx="32" cy="32" r="29" stroke-dasharray="1 5"/>
    </g>
    <g stroke-linecap="round" stroke-linejoin="round">${inner}</g>
  </svg>`;
  ICON_CACHE.set(key, markup);
  return markup;
}
