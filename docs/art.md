# 大厅插画、书法、音乐与互动

内置 imagegen 生成了以下四张原创 PNG，保留 PNG 原稿，浏览器按当前地区加载同尺寸 WebP，两个标题保留透明背景。右上角音符开关控制背景音乐，默认关闭，开启后会记住用户选择。声效另有开关。

- [四川山水熊猫](../public/art/mountain.png) 与[四川标题](../public/art/title.png)
- [湖南水镇赤狐](../public/art/hunan.png) 与[湖南标题](../public/art/hunan-title.png)
- [两套五声音阶曲谱与 Web Audio 合成器](../public/music.js) 使用原创旋律和伴奏。「跟随地区」在四川播放《蜀山听雨》，在长沙和红中播放《湘江春晓》。固定选曲时不随玩法改变。
- 其余六首循环曲随游戏分发，按需从本站加载。ChessCard 提供《棋牌大厅》《经典牌局》《欢乐纸牌》，PeriTune 提供《民乐欢歌》《桃花》《唐人街》。详见[音频来源及许可](../public/audio/credits.html)。
- [牌面图案](../public/tiles.js) 用画布绘制。Three.js 为[立体牌桌](../public/board.js)生成圆角双层牌、纹样、光照和弃牌落桌动作。
- 内置普通话女声与男声，各 49 段原声和 7 段补音，按报牌、经典、原声和额外试听分包。另有 QIPAI 趣味语录 42 句，每六句一包，保留原声。详见[牌桌语音和互动](table-interactions.md)。
- [道具绘制与动画](../public/props.js) 使用原创 SVG 与浏览器动画接口，三种道具共用投掷逻辑，各自有单独的命中图案、碎片与音效。

## 胡牌演出

[演出入口](../public/win/effects/index.js)把提示旁的空位映射到牌桌的 Three.js 相机。牌墙保持原位，演出组复用相机、灯光和画布，转屏时跟随信息面板调整位置。模型、材质和电弧均由代码生成，无需下载角色模型或视频。简洁模式仅使用[信息面板](../public/win/panel.js)和座位高亮。

| 演出 | 设计与实现 |
| --- | --- |
| [自摸](../public/win/effects/self.js) | [原创角色](../public/win/effects/mascot.js)沿用大厅的四川熊猫和湖南赤狐。熊猫用奶白、墨色与红围巾，赤狐用橘红、暖白与紫围巾。起跳时双臂展开，脚下阴影缩小，落地压膝后回弹并扩散双环。 |
| [点炮](../public/win/effects/bomb.js) | [黑钢球壳](../public/win/effects/shell.js)用程序生成的法线反射贴图、黄铜扣环和铆钉表现曲面。三股编织引线随火星缩短，落桌两次回弹后[火球与烟团](../public/win/effects/blast.js)依次展开，露出[原创立体书法「胡」](../public/win/effects/calligraphy.js)。笔画由曲线挤出，金面、朱红侧边与镂空随角度变化。 |
| [抢杠胡](../public/win/effects/rob.js) | 使用实际被抢牌的当前皮肤纹样。[青色电弧与金色拖尾](../public/win/effects/arcs.js)向内收拢，立体牌受阻回弹并朝胡家倾斜。 |
| [一炮多响](../public/win/effects/multi.js) | 在点炮或抢杠上叠加按观看座位旋转的金色光线。所有指向同时出现，箭头停在文字区域之外。 |

经典四川沿用青绿、经典湖南沿用绛紫，新春使用朱红与金色。面板始终显示本批明细。页面隐藏、离桌或到期时清除专属网格、实例缓冲和纹理，保留牌桌共用资源。[验收与截图](verification.md#胡牌提示与特效)

## 鸿运新春

在[主题外观](screenshots/spring-settings.png)中选择。经典外观沿用原有图案，打开外观设置也不会下载新春文件。偏好与玩法、语音和音乐分别保存。

| 画面 | 取用时机与实现 |
| --- | --- |
| [锦里雪夜](screenshots/spring-sichuan.png)与[湘江灯火](screenshots/spring-hunan.png) | 首次选中时只取当前地区。两张确认图分别作为图集，按原画坐标取书法、按钮、头像和角色。使用 ImageGen 移除原画界面得到干净的场景底图，便于重排横竖屏。玩法、昵称、网络状态和可操作按钮跟随游戏更新。长沙和红中共用湖南美术。 |
| [红绒牌桌](screenshots/spring-table.png) | 进入对局才载入新春牌桌样式、去掉棋子和控件的绒布底图、当地头像和[材质模块](../public/spring/tiles.js)。真实牌墙、弃牌、座位、倒计时和手牌分别绘制。WebGL 与 Canvas 共用福字纹理和牌面。 |
| [红漆白玉特写](../public/spring/detail.webp) | 选择鸿运新春后点「查看红漆白玉牌面」才取原图的 WebP 版本，点图关闭。特写中的「發」展示材质，三种玩法沿用原牌组。 |

浏览器端通过[外观加载逻辑](../public/skin.js)处理更新。图片、样式或材质模块加载失败时恢复经典，可在当前页面重试，迟到的资源不会覆盖新选择。静态文件随现有 Docker 镜像分发。

## 项目标志

[透明原图](brand/logo.png)里的熊猫和赤狐分别来自四川、湖南大厅，两只吉祥物一起捧着红中。[项目首页](../README.md)使用[小尺寸版本](brand/logo-small.png)。

大厅昵称旁、好友房和匹配队列中的本人座位、结算页及音频署名页共用 [192 像素的 WebP 图标](../public/art/logo.webp)。浏览器标签页使用[多尺寸图标](../public/favicon.ico)，包含 16、32 和 48 像素三个版本。游戏无需下载文档中的 PNG 原图。

### PWA 桌面图标

由 [generate-icons 脚本](../scripts/generate-icons.js)从[透明原图](brand/logo.png)一次性生成，纯 Node 解码缩放，无新增依赖。重新生成：`node scripts/generate-icons.js`。

| 文件 | 尺寸 | 用途 |
| --- | --- | --- |
| [icon-192.png](../public/art/icon-192.png) | 192×192 透明 | 应用清单普通图标（any） |
| [icon-512.png](../public/art/icon-512.png) | 512×512 透明 | 应用清单普通图标（any） |
| [icon-maskable-192.png](../public/art/icon-maskable-192.png) | 192×192 | 应用清单可蒙版图标（Android 圆形裁切） |
| [icon-maskable-512.png](../public/art/icon-maskable-512.png) | 512×512 | 应用清单可蒙版图标（Android 圆形裁切） |
| [apple-touch-icon.png](../public/art/apple-touch-icon.png) | 180×180 | iOS 主屏幕图标（系统自动圆角） |

可蒙版与苹果图标配墨绿渐变底和鎏金细环，主体收入 safe zone，圆形、圆角与方形裁切下熊猫、赤狐与红中均完整可辨，核对预览见 [pwa-icon-preview.png](screenshots/pwa-icon-preview.png)。清单中的应用名为「川湘麻将」，图标内不叠加文字。favicon 沿用现有 [favicon.ico](../public/favicon.ico)。

## 图片生成提示词

### 川湘麻将 Logo

使用内置 ImageGen 生成透明 PNG。

Use case: logo-brand. Create one original iconic mascot mark, transparent PNG, square composition, for 川湘麻将, a Chinese casual four-player mahjong browser game whose two mascots are a panda and a fox. No wordmark. Two adorable, expressive, emblematic heads leaning cheek-to-cheek, a round black and white giant panda cub with a vermilion red scarf on the left and a bright tangerine red fox cub with white cheeks and purple kerchief on the right. Smiling eyes and joyful open-mouthed smiles, friendly and mischievous. They hug ONE big upright, thick, creamy ivory mahjong tile together in front at the lower center; a little dark paw on the left side of the tile and a little orange paw on the right. The front of the tile shows ONLY one perfectly legible, bold, vermilion red Chinese character “中” in a confident traditional brush style, correctly drawn, centered and large. Dark emerald jade tile base, polished golden keyline, rounded corners. Keep the whole silhouette compact, clean and punchy. premium crafted enamel pin meets charming painted Chinese casual game icon, bold confident thick deep green-ink contours and a fine warm pale outer keyline, graphic simplified color shapes with subtle dimensional highlights. Emphasize clear silhouette and large faces, high legibility even at 100px. No fine fur, no busy patterns, no scenery, no text besides the single 中, no other tiles, no extra decorative background or backplate, no enclosing circle, no square app frame, no watermark, no mockup. Clean alpha everywhere outside the shape. Fill the square tightly with a small even clear safety margin on all sides, both animals' ears entirely in frame.

### 四川大厅

Use case: stylized-concept. Asset type: original full-bleed 16:9 landscape background painting for a high-end Sichuan mahjong game's home screen. Art ONLY. Bright, airy warm and playful. Beautiful hand-painted gouache and Chinese ink brushwork with dimensional, luminous animated feature key art lighting, luxurious detailed game splash illustration. Composition is essential: reserve the ENTIRE LEFT 45 percent of the painting as very pale warm cream sunlit negative space, mostly blank atmospheric ivory mist with the faintest receding pale celadon mountains and a few tiny birds. The title and buttons will be added by a designer later, do NOT draw text or buttons. The RIGHT 55% has the bold colorful close-up focal character. A large ridiculously charming original fluffy giant panda cub wearing a flowing vermilion red scarf, rounded black ears, soft creamy white fur, sparkling dark eyes, warm happy open smiling mouth, sitting on a mossy cliff amongst a few large ivory mahjong tiles with deep jade-green backs, enthusiastically showing us ONE chunky mahjong tile with a correctly drawn bold black Chinese 一 over a red 萬 engraved on its ivory front, held up by a paw. A few more beautifully rendered flying and scattered mahjong tiles (one five circles, one bamboo, jade green backs) in playful perspective near and below him. Panda's head centered around x=73%,y=40%, body and feet in lower right foreground. Behind the panda, exquisite bamboo leaves overhead framing top right, slender waterfall, tiny traditional Sichuan temple with red columns perched on a steep karst mountain, layers of turquoise-jade peaks and Chinese pines emerging through glowing clouds. Painterly atmospheric depth. Fluid edges of mist move seamlessly across the whole painting. A few small floating green leaves. Rich jewel greens and deep teal shadows on right, golden sunlight sparkling on the soft fur. Bottom edge framed with a little out-of-focus bamboo. Stunning polished cohesive, beautifully textured. No border, no interface, no letters, no text anywhere except the mahjong tile face, no watermarks.

### 四川标题

Use case: logo-brand. Transparent PNG title lettering asset for an original Chinese mahjong game. Just FOUR exact Chinese characters "四川麻将" in one horizontal line, in stunning hand-brushed, bold, dynamic Chinese black-ink calligraphy, thick vigorous semi-cursive running brush style (行书), confident beautiful painterly dry-brush flying-white streaks at the ends, a few tiny ink flecks. All four characters in extremely dark forest jade ink almost black (#07372e). Energetic rhythmic weight, majestic but playful, expert professional signwriter, chunky very legible, each character of similar height. Wide 3:1 to 4:1 horizontal lettering centered across the entire width. Transparent background, flat ink only, no other words, no signature, no emblems, NO red seal, NO backdrop, no shadow or outlining or glow, NO subheading. Just 四川麻将. Avoid clipping.

### 湖南大厅

Use case: stylized-concept. Brand new widescreen 16:9 horizontal full bleed Chinese mahjong game key art. Art only. HUNAN at glowing peach sunset. A breathtakingly beautiful hand-painted animation feature still, with gouache textures and delicate brushwork and sparkling high-end dimensional painterly rendering. Reserve the entire LEFT 45% as very pale blush vanilla negative space for a designer to add buttons later: just pale peach cream mist with a few distant birds and ethereally faint lavender mountains, very simple left. No text or interface. The large focal character lives on the RIGHT: original ridiculously cute fluffy red fox cub, burnt orange fur, huge expressive amber eyes, happy smile, creamy white chest and cheeks and big elegant ears. Wearing indigo blue embroidered traditional Hunan brocade neckerchief with tiny silver charms. This adorable fox is sitting on a wooden balcony amidst orange maple leaves enthusiastically showing us a chunky ivory Mahjong tile engraved with a single vermilion red Chinese character "中" in its paw. The tile has a deep violet back. A few flying mahjong tiles — the five dots with a purple edge and 2 bamboo — around this character. Fox's face centered at 74% of canvas width and 42% of canvas height, whole body on the right half, the tile it holds is to the left of its face around 60%. Fluffy tail curls up from right. Behind, an enchanting misty Hunan Fenghuang river town with dark wooden stilt houses, arched stone bridge, lit red lanterns and small traditional boat reflected in the violet river, and layers of the spectacular slender Zhangjiajie mountain pillars fading away into pink glowing mist towards the left. Red maple autumn leaves frame upper right, and a few delicate drifting scarlet leaves. Clear exquisite light, radiant coral and warm gold highlights and rich aubergine amethyst cool purple shadows. Majestic, evocative and lush. No people, no typography, no borders, no logo, NO buttons, NO watermarks. Only character allowed is the 中 engraved on the mahjong tile.

### 湖南标题

Use case: logo-brand. Transparent PNG title lettering asset for an original Chinese mahjong game. Just FOUR exact Chinese characters "湖南麻将" in one horizontal line, in stunning hand-brushed, bold, dynamic Chinese black-ink calligraphy, thick vigorous semi-cursive running brush style (行书), confident beautiful painterly dry-brush flying-white streaks at the ends, a few tiny ink flecks. All four characters in extremely dark aubergine purple ink almost black (#361933). Energetic rhythmic weight, majestic but playful, expert professional signwriter, chunky very legible, each character of similar height. Wide 3:1 to 4:1 horizontal lettering centered across the entire width. Transparent background, flat ink only, no other words, no signature, no emblems, NO red seal, NO backdrop, no shadow or outlining or glow, NO subheading. Just 湖南麻将. Avoid clipping.
