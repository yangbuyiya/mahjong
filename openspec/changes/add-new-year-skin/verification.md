# Verification Report: add-new-year-skin

在 Windows 和本机 Chrome 上使用隔离浏览器、临时游戏服务和真实 WebSocket 会话验收。手机尺寸使用触屏模拟。

| 维度 | 结果 |
| --- | --- |
| 完整性 | 提案、设计、规格及任务均已写入。四项新增需求、九个场景有对应实现与测试。 |
| 正确性 | 四项新增需求均已进行浏览器验证。默认外观及声音偏好、同桌独立、局中换肤、地区与屏幕切换、加载失败和重试通过。 |
| 一致性 | 地区由原玩法决定，外观由浏览器保存。未改裁判、计分、消息或服务器。经典 28 种牌面在切换后逐一与原版绘制数据核对一致。 |

## 场景与证据

- 设置和重连由 `public/skin.js`、`public/sound-settings.js`、`public/app.js` 管理。[外观面板](../../../docs/screenshots/spring-settings.png)可在大厅与对局中打开。两位好友同桌分别使用 WebGL 和 Canvas，换肤后保留已选手牌与计时器，均可提交换三张。刷新后继续原桌。
- [四川](../../../docs/screenshots/spring-sichuan.png)和[湖南](../../../docs/screenshots/spring-hunan.png)大厅在 1844×853 下逐张对照原图。使用原角色、书法、控件美术和独立场景。长沙与红中使用同一地区美术，玩法名称实时更新。
- [好友房实局](../../../docs/screenshots/spring-table.png)使用真实发牌。另在隔离客户端按 1832×859 和图三的房号、昵称、牌例复现换三张，用于检查牌墙、按钮和手牌的位置。桌布从参考图清除界面后生成，福字牌背与牌面根据游戏数据绘制。1672×941 特写按第四张原图展示。
- Chrome 新会话中，经典大厅、外观面板与经典对局未请求 `/spring/`。切至四川新春约 514 KB，进入牌桌另约 228 KB，含样式与脚本压缩及响应头，实际受缓存影响。湖南在切换地区时取用，特写文件 334340 字节，仅查看时请求。等待响应期间切回经典、地区图损坏与材质模块加载失败后的重试均通过。
- 浏览器回归覆盖 568×320、844×390 横屏和桌面尺寸，另观察 320×568、390×844 竖屏。检查手牌、行动区、互动、房主与已选标签、托管、结算及续局。未验证实体手机，当前环境使用 Chrome 模拟。

## 检查命令

```sh
npm test
node scripts/skin-check.js --screenshots
node scripts/browser-check.js
node scripts/board-loading-check.js
node scripts/loading-check.js
node scripts/audio-settings-check.js
node scripts/music-loading-check.js
node scripts/voice-check.js
node scripts/interaction-check.js
node scripts/bot-check.js
node scripts/round-check.js
openspec validate --all --strict
git diff --check
```

62 项 Node 测试通过，以上浏览器脚本均通过。七项 OpenSpec 变更通过严格校验。Git 仅提示 Windows 行尾转换。

## 差异与限制

无阻断项。画面没有达到逐像素一致。字体、桌布纹理和实时麻将的光影与概念图有差别。实局按规则发牌，牌墙数量、昵称、托管与房主等标记来自游戏状态，右上角增加设置入口。特写可点按关闭，特写中的「發」不会加入牌组。
