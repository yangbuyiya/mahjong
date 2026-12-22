// Hand-drawn outlines. The counters in 口 and 石 are part of the same contour.
const strokes = {
  chi: `
    M14 88 Q22 85 33 90 C50 85 60 81 68 75 Q74 71 86 83
    Q90 87 86 95 C79 111 79 127 75 142 Q89 152 76 155
    Q64 156 47 163 Q46 184 36 178 Q29 172 28 159 C26 128 25 104 14 88 Z
    M42 104 Q54 99 66 96 L59 139 L45 145 Z
    M122 17 C138 18 159 31 152 40 L142 54 Q171 47 194 36
    Q209 30 222 44 C227 51 221 54 213 55 Q176 61 152 70
    Q141 74 131 67 Q110 92 92 101 Q132 43 122 17 Z
    M101 112 C119 112 164 95 177 86 Q186 80 201 95 Q211 105 200 111
    C173 126 113 173 117 192 C120 208 187 193 204 180
    Q213 172 220 136 Q221 169 234 181 Q244 192 231 203
    C205 225 103 242 91 209 C79 181 120 142 158 109
    Q136 118 119 127 Q109 131 101 112 Z`,
  peng: `
    M17 64 Q43 62 77 45 Q89 40 100 52 Q106 60 95 62 L68 70
    Q77 76 69 87 L53 114 L70 107 Q78 101 91 115 Q95 120 89 126
    L80 157 Q88 165 77 169 L50 178 Q49 198 40 190
    C32 182 35 155 32 142 L14 157 Q41 113 48 77 Q30 87 17 64 Z
    M47 132 L70 124 L62 154 L49 160 Z
    M108 32 C124 35 144 42 137 61 Q130 73 120 62 Q118 51 108 32 Z
    M183 14 Q201 14 212 28 Q214 33 203 38 Q185 52 158 62 Q181 30 183 14 Z
    M95 84 C126 83 184 66 202 60 Q216 56 227 71
    Q230 77 220 78 L191 80 Q198 86 195 96 L181 171
    Q199 168 215 164 Q228 163 239 180 Q243 190 231 188
    C199 181 128 198 102 213 Q91 220 76 197 L128 183
    Q131 135 123 100 Q109 105 95 84 Z
    M142 96 Q150 100 149 113 L148 178 L162 175 Q172 108 169 87 Z
    M99 120 C115 127 126 149 114 159 Q102 169 101 148 Q102 134 99 120 Z
    M213 97 Q233 103 233 117 C229 124 210 138 191 146 Q211 113 213 97 Z`,
  gang: `
    M62 18 C77 18 106 29 99 44 Q92 63 91 75 Q101 68 106 69
    Q127 76 113 85 L88 97 L85 126 C123 126 128 154 117 158
    Q109 162 104 153 L84 136 C80 175 77 215 66 227
    Q60 233 55 213 C51 200 60 192 65 139 Q44 170 13 184
    Q44 147 62 106 L39 116 Q28 121 14 100 Q37 97 69 84
    C71 58 74 34 62 18 Z
    M126 79 C157 76 180 61 199 53 Q212 48 227 61
    Q236 70 222 72 L182 82 Q198 88 194 101 L174 174
    Q199 169 212 165 Q226 161 239 181 Q245 190 232 190
    C197 184 140 195 116 209 Q103 215 90 192 Q106 193 150 180
    C158 138 166 103 159 89 Q139 99 126 79 Z`,
}

// Shared coordinates keep the reflections continuous across separate brush strokes.
const face = [[0,'#fff5a0'],[12,'#fffde5'],[19,'#ffcd39'],[30,'#b8510a'],
  [43,'#ffcf49'],[50,'#fffde8'],[55,'#fff7ae'],[63,'#ffba24'],[74,'#c86210'],
  [78,'#ffdb8d'],[82,'#cd6410'],[94,'#ffcd43'],[100,'#fff6a5']]
const edge = [[0,'#fffab4'],[26,'#fffce1'],[33,'#d7790a'],[55,'#fffad2'],
  [76,'#e8770e'],[90,'#fff6bb'],[100,'#fff4a0']]
const lacquer = [[0,'#64080f'],[21,'#dc3819'],[40,'#8e0d0b'],[58,'#f25413'],
  [75,'#960e0a'],[85,'#d73513'],[100,'#680614']]
let serial = 0

export function lettering(kind) {
  if (!Object.hasOwn(strokes,kind)) return ''
  const id = 'meld-' + ++serial
  const gradient = (name, stops, x) => `<linearGradient id="${id}-${name}" gradientUnits="userSpaceOnUse"
    x1="128" y1="14" x2="${x}" y2="230">${stops.map(([at,color]) =>
      `<stop offset="${at}%" stop-color="${color}"/>`).join('')}</linearGradient>`
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256" aria-hidden="true"
    style="display:block;width:100%;height:100%" stroke-linejoin="round">
    <defs>
      <path id="${id}" fill-rule="evenodd" d="${strokes[kind]}"/>
      ${gradient('lacquer',lacquer,45)}
      ${gradient('edge',edge,195)}
      ${gradient('face',face,166)}
    </defs>
    <use href="#${id}" x="2" y="10" fill="#390a0b" stroke="#390a0b" stroke-width="10"/>
    <use href="#${id}" x="2" y="7" fill="url(#${id}-lacquer)" stroke="url(#${id}-lacquer)" stroke-width="9"/>
    <use href="#${id}" y="3" fill="#9a3809" stroke="#9a3809" stroke-width="6"/>
    <use href="#${id}" fill="url(#${id}-edge)" stroke="url(#${id}-edge)" stroke-width="5"/>
    <use href="#${id}" y="1" fill="url(#${id}-face)" stroke="#c06b08" stroke-width=".7"/>
  </svg>`
}
