import { plush } from './plush.js'

const milk = 0xfff1d9, cocoa = 0x38222a, ink = 0x28171e, gold = 0xffbe37
const sides = [-1, 1]

function face(part, parent, fox, coat) {
  const head = part(parent, 0, 1.74, .035, (oval, arc) => {
    oval(coat, 0, 0, 0, .88, .715, .685, 0, 0, .115)
    for (const s of sides) {
      if (fox) {
        oval(0xe2531b, s*.625, .404, -.07, .281, .52, .19, -s*.54, 0, .47)
        oval(0x8f321b, s*.656, .432, .027, .215, .397, .15, -s*.54, 0, .51)
        oval(0xffc0a2, s*.65, .43, .068, .176, .34, .14, -s*.53, 0, .62)
        arc(coat, [s*.45,-.31,0], [s*.86,-.26,.065], [s*.99,-.075,.03], .174, .21, .8)
        arc(milk, [s*.08,-.41,.19], [s*.6,-.59,.44], [s*.99,-.21,.01], .23, .19, .48)
        oval(milk, s*.39, -.34, .466, .448, .25, .141, s*.305, s*.38, .06)
        arc(0xffc35b, [s*.265,.272,.597], [s*.39,.368,.53], [s*.506,.326,.425], .045,.046)
      } else {
        oval(0x33232a, s*.573, .458, -.034, .296, .303, .223)
        oval(0x885258, s*.592, .476, .075, .212, .217, .146)
        oval(0x523239, s*.592, .473, .139, .172, .168, .114)
        oval(0x3a2c34, s*.387, -.032, .581, .228, .274, .09, s*.69, s*.375)
        arc(cocoa, [s*.2,.29,.593], [s*.3,.422,.538], [s*.46,.375,.457], .034,.036)
      }
      const blush = fox ? -.252 : -.299
      oval(0xffa192, s*.512, blush, .542, .116, .063, .051, s*.13, s*.51)
      for (let k = -1; k <= 1; k++) {
        oval(0xf05e5b, s*(.512 + .043*k), blush, .595-.024*k, .012, .037, .012, -.37)
      }
    }
    // Forelock, cream muzzle, open smile, tongue and nose.
    arc(coat, [-.22,.614,.09], [-.146,.817,.08], [.086,.78,.1], .084, .127, .77)
    arc(coat, [-.104,.638,.056], [.054,.776,.132], [.21,.698,.135], .066, .108, .68)
    oval(milk, 0, -.342, .509, .431, .325, .193)
    oval(0x741e2b, 0, -.337, .694, .195, .174, .043, 0, 0, -.19)
    oval(0xff726d, 0, -.409, .72, .13, .083, .023)
    for (const s of sides) {
      oval(milk, s*.115, -.157, .672, .158, .104, .082, s*.196)
    }
    oval(ink, 0, -.115, .752, .104, .069, .061, 0, 0, -.22)
    oval(0xffefd6, -.033, -.089, .803, .025, .013, .009, .36)
  })
  const eyes = part(head, 0, 0, 0, oval => {
    for (const s of sides) {
      const x = s*.359, z = fox ? .616 : .666
      oval(ink, x, .011, z, .122, .155, .062, s*.07, s*.41)
      oval(0xb76123, x+s*.008, -.041, z+.03, .093, .092, .038, 0, s*.4)
      oval(0x301921, x+s*.007, .028, z+.043, .098, .113, .038, 0, s*.4)
      oval(0xffffff, x-.033, .066, z+.075+s*.013, .045, .049, .016)
      oval(0xffe49e, x+.042, -.052, z+.071-s*.018, .02, .021, .012)
    }
  })
  const smile = part(head, 0, 0, 0, (oval, arc) => {
    for (const s of sides) {
      const z = fox ? .66 : .709
      arc(ink, [s*.193,-.049,z+.043], [s*.344,.19,z+.009], [s*.553,-.066,z-.11], .049,.048)
      if (!fox) arc(milk,[s*.235,-.034,.773], [s*.339,.106,.765],[s*.49,-.027,.682], .018,.014)
    }
  })
  return { head, eyes, smile }
}

// Absolute time, feet at y=0, facing +Z. The effect controls world motion.
export function createMascot(T, hunan) {
  const part = plush(T)
  const root = new T.Group()
  const coat = hunan ? 0xff701b : 0xfff7ec
  const paw = hunan ? 0x753326 : 0x392c33
  const silk = hunan ? 0x973cda : 0xe32726
  const trim = hunan ? 0x592499 : 0xb01222
  const body = part(root, 0, .006, 0, (oval, arc) => {
    oval(coat, 0, .65, 0, .487, .508, .378, 0, 0, .17)
    oval(milk, 0, .587, .221, .37, .388, .191)
    oval(trim, 0, 1.006, 0, .59, .171, .486, .09)
    oval(silk, 0, 1.071, 0, .592, .156, .507, -.079)
    arc(gold, [-.55,.975,.15], [0,.757,.724], [.544,.99,.14], .019, .028)
    oval(gold, 0, .803, .446, .133, .124, .08)
    oval(0xffe993, 0, .815, .479, .103, .097, .057)
    oval(trim, 0, .806, .531, .048, .048, .008)
    oval(silk, -.486, 1, .16, .172, .16, .201)
  })
  const {head, eyes, smile} = face(part, body, hunan, coat)
  const scarf = part(body, -.5, 1, .06, (oval, arc) => {
    arc(trim, [0,0,0], [-.27,-.114,-.19], [-.46,-.581,-.26], .112,.077,.51)
    arc(silk, [.054,0,0], [-.304,-.258,-.04], [-.704,.006,-.078], .146,.082,.38)
    arc(gold, [-.319,-.23,0], [-.439,-.126,.041], [-.383,.014,-.019], .021,.012)
  })
  const tail = hunan && part(body, .29, .336, -.139, (oval, arc) => {
    const fur = (t, a) => t < .666+.037*Math.cos(a*4) ? 0xf85c12 : milk
    arc(fur, [0,0,0], [.886,-.284,-.12], [.789,.897,-.21], .238,.25,-.62)
  })
  const limbs = sides.map(s => {
    const arm = part(body, s*.34, .787, .03, oval => {
      oval(hunan ? coat : paw, s*.251, 0, .026, .351, .161, .171)
      oval(paw, s*.53, 0, .127, .2, .212, .184)
      oval(0xf08d82, s*.5, -.006, .303, .076, .084, .017)
      for (const k of [-1, 0, 1]) {
        oval(0xfca297, s*(.627-.036*k*k), .097*k, .267, .033, .035, .019)
      }
    })
    const foot = part(body, s*.222, .338, .018, oval => {
      oval(hunan ? coat : paw, 0, -.052, .025, .179, .206, .191)
      oval(paw, s*.028, -.174, .123, .187, .169, .239, s*.2)
      oval(0xb35650, s*.021, -.197, .335, .114, .085, .035)
    })
    return {s, arm, foot}
  })
  function pose(t) {
    const bump = (center, radius) => Math.max(0, 1 - ((t-center)/radius)**2)**2
    const squat = bump(.131,.114) + bump(.583,.066)
    const air = bump(.369,.221)
    const rebound = bump(.672,.088)
    const cheer = Math.max(0, Math.min(1,(t-.587)/.136))
    const wave = Math.sin((t-.73)*Math.PI*9)
    const stretch = .13*bump(.205,.06) - .18*squat + .058*rebound
    body.scale.set(1-stretch*.39, 1+stretch, 1-stretch*.39)
    body.rotation.y = -.091*Math.sin(t*11)
    head.rotation.z = -.11*air + cheer*.128*wave
    head.rotation.x = .16*squat - .113*air
    eyes.visible = squat < .75 && air < .63 && (cheer < .9 || wave < -.5)
    smile.visible = !eyes.visible
    scarf.rotation.z = .47*squat - .38*air - .093*wave
    if (tail) tail.rotation.z = -.11*air + .14*Math.sin(t*14)
    for (const {s, arm, foot} of limbs) {
      arm.rotation.z = s*(-.566 - .43*squat + 1.26*air + .81*cheer) + .25*wave*cheer
      arm.rotation.y = -s*(.14 + .29*squat)
      foot.rotation.z = s*(.803*air + .206*squat)
      foot.rotation.x = -.125*squat - (.54+s*.45)*air
    }
  }
  pose(0)
  return {root, pose}
}
