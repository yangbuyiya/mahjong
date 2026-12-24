# background-music Specification

## Purpose

定义麻将游戏背景音乐的行为契约：浏览器内实时合成的中式轻盈 BGM，按玩法（川/湘）呈现两条不同曲目，支持开关持久化与页面可见性暂停，且完全自足（零音频资源、零网络请求）。

## Requirements

### Requirement: 玩法曲目切换
背景音乐 SHALL 提供两条曲目：四川玩法（血战到底）播放川味曲目，湖南玩法（长沙麻将、红中麻将）播放湘味曲目。切换玩法时若音乐已开启，系统 SHALL 停止当前曲目并从头播放新曲目；若音乐未开启，切换 SHALL 不触发播放。

#### Scenario: 开启状态下切换玩法
- **WHEN** 音乐开启，用户从四川玩法切换到任一湖南玩法
- **THEN** 当前川味曲目停止，湘味曲目从小节开头开始播放

#### Scenario: 关闭状态下切换玩法
- **WHEN** 音乐关闭，用户切换玩法
- **THEN** 不产生任何声音，开启音乐后播放的是新玩法的曲目

### Requirement: 音色与听感
背景音乐 SHALL 以拨弦类音色（古筝/琵琶感）呈现五声音阶旋律：每个音符的包络为快速起音后指数衰减，不存在类似电子琴的稳态持续长音。系统 SHALL 为输出施加混响以产生空气感，并 SHALL 使音乐总音量明显低于对局音效（calls.mp3），不干扰出牌与听牌提示。

#### Scenario: 拨弦音色可观察特征
- **WHEN** 音乐播放中
- **THEN** 旋律音符均为「快速起音—指数衰减」的拨弦型包络，无稳态持续音；输出链路含混响处理

#### Scenario: 音量不喧宾夺主
- **WHEN** 音乐与出牌音效同时发声
- **THEN** 背景音乐响度显著低于音效，音效清晰可辨

### Requirement: 曲目内容
两条曲目 SHALL 各自为完整循环的原创五声音阶旋律：乐句 SHALL 具有前后呼应的结构并含装饰性短音，伴奏 SHALL 为随和声进行的分解和弦（琶音）织体而非静态低音重复。曲目循环播放时 SHALL 无明显接缝或中断。

#### Scenario: 循环无缝
- **WHEN** 任一曲目连续循环播放超过一个完整乐段
- **THEN** 循环点处无不自然的断裂感，播放持续不断

### Requirement: 开关与持久化
用户 SHALL 能通过既有音乐按钮开启或关闭背景音乐。开关状态 SHALL 持久化存储（localStorage 键 `music`），刷新页面后保持。关闭时系统 SHALL 立即静音并停止调度新音符；开启时 SHALL 从头开始播放当前玩法曲目。

#### Scenario: 刷新后保持状态
- **WHEN** 用户开启音乐后刷新页面，再点击音乐开关外的任意交互
- **THEN** 音乐保持开启并播放；关闭后刷新则保持静音

#### Scenario: 关闭立即静音
- **WHEN** 音乐播放中用户点击关闭
- **THEN** 声音立即淡出停止，不再有新音符被调度

### Requirement: 页面可见性暂停
标签页转入隐藏时系统 SHALL 暂停背景音乐；回到可见时，若音乐处于开启状态 SHALL 自动恢复播放。

#### Scenario: 切走再切回
- **WHEN** 音乐开启，用户切走标签页后切回
- **THEN** 隐藏期间无声，切回后音乐自动恢复

### Requirement: 浏览器内自足合成
背景音乐 SHALL 完全由浏览器内 Web Audio 实时合成：不加载任何音频文件、不发起网络请求、不引入第三方音频库。在不支持 Web Audio 的环境（无 AudioContext）下，系统 SHALL 静默降级为无声且不抛出错误。

#### Scenario: 零资源加载
- **WHEN** 音乐播放中检查网络请求与资源加载
- **THEN** 背景音乐未产生任何音频文件下载

#### Scenario: 无 AudioContext 降级
- **WHEN** 浏览器不支持 Web Audio
- **THEN** 开关按钮仍可操作，无报错，无声音

### Requirement: 对外接口契约
音乐模块 SHALL 保持既有导出接口不变：`resumeMusic()`（用户首次交互后恢复播放）、`toggleMusic()`（切换开关）、`changeMusic(hunan)`（按布尔值选择湘味或川味曲目）。调用方 `app.js` 与 `themes.js` SHALL 无需任何改动。

#### Scenario: 调用方零改动
- **WHEN** 本变更合入后运行调用方代码
- **THEN** `app.js` 的 `toggleMusic`/`resumeMusic` 调用与 `themes.js` 的 `changeMusic(hunan)` 调用行为与变更前一致
