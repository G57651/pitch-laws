# 本轮跑动去缓冲、球衣宽松版型与移除对象列表验收记录

- 基线提交：`1a1d7ac`（修改前对照）
- 约束：本轮未 commit、未 push、未部署；所有球员与守门员共用固定球衣版型与固定短袖袖长（无任何袖长字段/开关/UI），守门员固定紫色上衣 `#6D3DF5`、深紫短裤 `#241B46`、紫球袜 `#5A30D8`、荧光手套 `#E4F75A`。
- 拍摄方式：headless Edge 打开本站真实 `/tactics?no_intro=1`，**before 临时使用 `git show 1a1d7ac` 原版 GLB，after 使用当前定稿 GLB**（拍摄前后用 `sha256` 校验确保 GLB 恢复为定稿版）；同一脚本、同一时间轴采样时刻、**固定相机高度（镜头不跟随骨盆上下移动）**，暂停态逐帧取样，隐藏非画布编辑覆盖层或用 `renderNow()` 同步 `canvas.toDataURL()` 直取 WebGL 渲染像素。

## 一、核心对比证据（上下对齐：`compare-*.jpg`）

| 文件 | 验收项与肉眼结论 |
| --- | --- |
| `compare-stand-kit-triview.jpg` | 场上球员 + 门将站立正/侧/背三视图：上衣自然斜肩、围臂短袖、胸腰布面平直垂坠、衣摆垂下盖裤腰；短裤宽松加长至大腿中上段；门将纯紫无紫粉叠色；无尖刺。 |
| `compare-kit-fabric-closeup.jpg` | 1.85m 布料近景（正/侧/3/4 侧前）：修改前袖口筒径偏大（半径 0.095m / 直径 19cm）像硬壳套层、短裤偏短；修改后袖口收至直径约 14cm 围臂下垂、斜肩柔和、裤裆提升到生理会阴高度（裆桥实测 Y≈0.843m），正面不再有深 U 分叉透视草坪白线。 |
| `compare-jog-side-seq.jpg` | 慢跑侧面 10 帧（1 个完整步态周期，固定相机高度）：修改前躯干大幅折叠、骨盆深蹲下压弹起（局部骨盆 Y 起伏约 21.8–23.2cm）；修改后抬膝折小腿、对侧屈肘贴身摆臂、后蹬伸展，骨盆起伏仅约 8.6–9.0cm（单纯屈膝，无深蹲缓冲）。 |
| `compare-jog-front-seq.jpg` | 慢跑正面 10 帧：左右交替清楚、手臂在身体两侧自然矢状摆动、不耸肩不乱扭。 |
| `compare-sprint-side-seq.jpg` | 冲刺侧面 8 帧：修改前骨盆下潜弹跳约 24.6cm；修改后前摆折膝（峰值约 110–118°）与后蹬腿伸展清晰、骨盆起伏约 9.7cm。 |
| `compare-transition-seq.jpg` | 站立（1.2s）→ 缓步起步（2.1–2.5s）→ 慢跑（3.0–4.2s）→ 冲刺（5.5–6.3s）→ 减速（7.0–7.5s）→ 停稳（8.2s）10 帧：位移 x 从 -25.0 连续推进到 -6.6，姿态平滑过渡无瞬切、无原地踏步或突变。 |
| `compare-action-kit-closeups.jpg` | 铲球、争顶头球、低扑、高扑的接触时刻正/侧近景：裤腿随大腿包覆不露内裤区、上衣随躯干不穿插；铲球脚尖对球、头球前额触球、扑救荧光手套迎球/托球位置准确。 |
| `compare-mobile390-motion-kit.jpg` | 手机 390px 视口慢跑与冲刺近景；实测手机视口实时播放 `requestAnimationFrame` 平均帧率原版 60.1 FPS、修改后 60.5 FPS，无性能退化。 |

## 二、辅助连续帧与 UI 验证图

- `after-walk-side-side-seq.jpg`：1.35 m/s 步行 10 帧（100STYLE `Neutral_FW.bvh` 源），垂臂微屈、脚跟着地到蹬离自然。
- `after-jog-slowmo-side-seq.jpg`：0.5x 倍速慢放相位的慢跑侧面 10 帧。
- `after-jog-back-seq.jpg`、`after-sprint-front-seq.jpg`、`after-sprint-back-seq.jpg`：背面与冲刺正面连续帧。
- `after-turn-run-seq.jpg`：90° 转弯前后 8 帧（2.2–3.88s，转角在 3.0s），航向平滑过渡、无夸张入弯侧倾或骨骼瞬扭。
- `after-ui-desktop-fullpage.jpg`、`after-ui-pitch-click-selected-desktop.jpg`：右侧“对象与轨迹”区只剩 `N 个对象` 计数与当前选中对象编辑卡，无“场上对象”列表模块；CDP 真实鼠标点击球场像素选中 9 号球员，再点击另一位置切换选中为足球。
- `after-ui-mobile390-top.jpg`、`after-ui-mobile390-canvas.jpg`：390px 手机宽度无横向溢出（`scrollWidth = innerWidth = 390`）、无对象列表按钮、无“从下面的对象列表中选择”旧提示。
- 登录门槛回归：未登录点「保存到云端」立即打开 `role="dialog" aria-modal="true"` 弹窗（仅右上角 X，无“取消”按钮），按 Esc 关闭后焦点归还「保存到云端」按钮；干净单次加载播放全程控制台 **0 错误**（含 WebP 贴图正常解码）。

## 三、关键数据与蒙皮 bug 修复摘要

- 慢跑骨盆局部高度峰峰值：before `0.821–1.039m`（约 21.8cm）→ after `0.867–0.953m`（约 8.6cm）；冲刺 before `0.806–1.052m`（24.6cm）→ after `0.916–1.013m`（9.7cm）。
- 根因复盘：Quaternius 原 `Jog_Fwd_Loop` 轨道本身带深蹲跳跑特征，删运行时叠加层无法根治，故换用 CMU 跑步动捕（许可见 `public/models/players/LICENSE.txt`）。
- 蒙皮爆炸修复：`bake-player-kits.mjs` 的 `readAccessor` 曾把归一化 Uint16 权重的小数写入 `Uint16Array` 截断为 0，使混合权重归零后落入第 4 槽兜底绑定 `root` 原点（980 个手部/前臂顶点炸尖刺）。已改为 `Float32Array` 容器并新增 `SkinnedMesh.getVertexPosition` 多动作求值测试与 `root` 权重为 0 测试。
- 贴图索引保护：离线脚本不得重排 `json.bufferViews`（`images[i].bufferView` 不经过 accessor），已加入 WebP 文件头校验测试。

## 四、最终验证命令结果（未部署）

- `node --test tests/*.test.mjs`：**132 pass / 0 fail**
- `npm run check`：**0 errors / 0 warnings**
- `npm run build`：**50 pages built** 成功
