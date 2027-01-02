# 跑动动画改用 CC0 UAL 动作片段离线重定向与距离相位确定性混合

- 状态：已采用（替代 ADR 0002 中的程序化骨骼方向求解跑动部分；**2027-01-02 二次修订：替换慢跑/冲刺动捕源为 CMU 跑步动捕，明确只保留单纯屈膝、彻底排除屈膝缓冲下压**）
- 范围：仅跑动动画、模型内嵌动作资源、许可证说明与相关测试/术语文档；不改动 UI 布局、数据模型或球衣袖长规则。

## 背景

ADR 0002 的纯程序化方向对齐方案虽然在数值断言（拖动一致性、航向平滑、脚距/手距相关性）上通过，但在站内慢速与连续帧观察中肉眼效果不达标：

- 支撑腿落地缓冲不明显，多条相位腿近乎伸直平移；
- 摆动腿主要是向后勾脚跟，前摆像直腿钟摆，缺少向前屈髋抬膝与折叠小腿的连贯配合；
- 手臂肘角变化范围窄、手腕与手掌形态僵硬固定，像端在身前摆动。

因此不能继续靠微调两三个正弦系数或“摆臂相关系数”证明自然，改用有真实生物力学形态的跑步动作片段。

## 素材来源、许可证与体积

- 基础人形仍为 Quaternius Universal Base Characters Male（CC0 1.0，`public/models/players/player-athlete.glb`）。
- 动作片段来自 **Quaternius Universal Animation Library（Standard 免费版）**，作者 Quaternius，官方页面 `https://quaternius.com/packs/universalanimationlibrary.html`，官方分发 `https://quaternius.itch.io/universal-animation-library`，许可证 **CC0 1.0 Universal**（可商用、修改、再分发、无需强制署名）。
- 本次使用的 glTF 参考镜像：`https://github.com/J-Ponzo/gltf-universal-animation-library`（README 声明为 2025-06-10 itch 官方免费 Standard 版的纯 glTF 镜像，仓库含 CC0 1.0 `LICENSE` 原文）。该免费版使用 Rigify `DEF-*` 骨骼命名，骨骼静止姿态为 Y-up、面朝 `+Z` 的 T-pose，与目标骨架同源、比例接近。
- 选取并离线重定向了 4 个片段（时长与源片段一致）：
  - `Idle_Loop`（2.50s）— 自然站立呼吸与轻屈膝；
  - `Walk_Loop`（1.3333s）— 步行（含约 62% 支撑占空比与双支撑重叠）；
  - `Jog_Fwd_Loop`（0.9167s）— 向前跑/慢跑（屈膝峰值约 120°）；
  - `Sprint_Loop`（0.6667s）— 快速跑/冲刺。
- 离线脚本 `scripts/bake-player-locomotion.mjs`（可复现）只向 `player-athlete.glb` **追加动画轨道**（52 根骨骼含手指的局部四元数轨道 + `pelvis` 局部位移轨道，约 30 采样间隔/秒，首尾帧精确闭合实现无缝 `LoopRepeat`），网格、贴图与蒙皮原样保留。
- 体积与请求成本：GLB 从 **581,980 B** 增至 **770,992 B**（增加 **189,012 B**，约 184.6 KiB），仍低于单模型 1,000,000 B 测试预算；运行时仍只请求同一个 GLB 文件，**无新增网络请求、无外部动画 CDN**。
- 完整来源、文件名、许可证文本说明与重定向修改说明已写入 `public/models/players/LICENSE.txt`。下载的临时库文件在烘焙完成后立即删除，仓库不存放第三方原始动画压缩包。

## 离线重定向

源与目标均为 Y-up、面朝 `+Z` 的 T-pose，连 `root` 骨骼的 `-90°X` 局部旋转也一致。对每根映射骨骼取源骨相对其静止世界朝向的世界旋转增量 `ΔQ_world = Q_source_model(t) · Q_source_rest⁻¹`，再作用于目标静止模型四元数得到目标模型四元数，换算为按拓扑顺序的局部四元数后烘焙：

- 映射包含骨盆、三节脊柱、颈、头、左右锁骨、上臂、前臂、手、大腿、小腿、脚、趾以及五指三节指骨（手指也自然弯折，避免跑步时十指僵直张开）。
- 忽略源 `root` 平移轨道，保持原地片段（无前后 root motion 叠加导致双重位移）。
- 骨盆平移只保留适度侧向重心移动和按髋高比（约 1.045）缩放的垂直起伏，前后分量权重压低，避免重心前后窜动。

## 运行时确定性驱动与步态相位

### 1. 纯时间轨道采样，不用有状态 mixer 时钟

为保证暂停、拖动、倒拖、变速与循环回到同一时刻时姿态严格一致，运行时不用 `AnimationMixer.update(dt)` 推进时钟，也不直接混合后写入场景骨骼给 `PropertyMixer` 做缓存跳写判断。而是从共享 `AnimationClip.tracks` 提取 `times/values` 只读引用（跨所有球员共享一次解析结果），按当前时间直接二分关键帧 + 实例 `Quaternion.slerp` 做四元数混合，按固定顺序 `idle → walk → jog → sprint` 依权重连续 slerp，并**每帧无条件覆盖**全部受控骨骼的局部四元数和骨盆位置，然后才做轻量后处理。

取舍与收益：后处理（摆幅缩放、贴地微调、侧倾）不会被叠加到上一帧的修改结果上。实测在同一时间连续 8 次重复更新以及乱序/反向拖动后回到原时间，骨骼四元数与位置**逐分量严格相等（差值为 0）**。

### 2. 距离积分相位 + 触地锚点对齐

- 全局周期进度仍由沿轨迹累计走过的距离积分（`actorStridePhase`），不使用 `time × 当前步频`。单周期地面距离 `strideLengthForSpeed` 与身体尺度速度挂钩（自然步频 `gaitCycleFrequencyForBodySpeed` 随速度平滑上升并封顶，单周期步长随速度增大）。
- 走/慢跑/冲刺片段时长不同且支撑占空比不同，用 `mapGaitPhaseToClip` 以左触地（全局 `g=0`）和右触地（全局 `g=0.5`）为固定锚点做两段线性时间映射。这样不会遇到“步行右离地早于左离地、跑步则相反”的事件顺序折叠问题，同时左右触地跨片段对齐。
- `footStanceWeightsForPhase` 由各片段触地/离地相位区间计算左右支撑权重：纯步行有双支撑重叠、无双脚腾空；慢跑与冲刺左右交替支撑并有腾空相。

### 3. 纯动捕轨道混合与速度匹配（2027-01 修订：取消全部后叠加重心与摆幅层）

早期版本为解决滑步与步幅不匹配，在重定向后的动捕轨道之上叠加了髋部摆幅缩放、骨盆垂直起伏压缩（约 0.45 倍）、支撑脚贴地骨盆升降修正与入弯脊柱侧倾。实测与用户复验均确认：这些后叠加层抵消了动捕原生的深屈膝与抬膝（髋摆被压到约 47%，膝盖视觉上接近直腿），并引入了不自然的弹跳与侧摆。

本轮改为**完全做减法**的纯动捕基线：

- **彻底移除所有后叠加层**：运行时不再对骨盆做上下缩放、不做骨盆升降贴地修正、不强制屈膝缓冲、不做入弯脊柱侧倾、不做髋部摆幅角度缩放；`player-model.ts` 只按 `locomotionWeightsForSpeed` 的权重对 `Idle_Loop / Walk_Loop / Jog_Fwd_Loop / Sprint_Loop` 四条片段的局部四元数轨道做 `blendTrackSamples` 混合，并混合原生 `pelvis.position` 轨道。
- **距离积分相位连续推进**：`actorStridePhase` 按各轨迹段 `Δt × freq(段速度)` 沿轨迹段累加（查询顺序无关的纯函数），步幅周期采用当前定稿步态片段实测的原生步幅模型米常数（见下方第 4 节定稿参数）按平滑速度曲线插值。身体移动速度与原生片段节奏的差异只通过**片段播放速率（时间拉伸）**匹配，不再压缩肢体动作幅度；`strideScaleForBodySpeed` 保留恒返回 `1` 的兼容导出，不再被模型调用。
- **触地锚点与平滑权重**：锚点保持原生左右脚触地相位（左脚约 `u=0`、右脚约 `u=0.5`），`stanceDuration` 满足步行双支撑与跑步交替支撑领域定义；跨速度权重继续用宽窗口平均速度 `actorLocomotionSpeed`（±0.32s 窗口的纯时间函数）平滑过渡，停稳后相位冻结、起步平滑恢复，来回拖动时间轴姿态严格一致。

### 已知取舍（纯动捕路线）

- **动捕原生步频较快与快速抬膝**：当前 UAL `Jog_Fwd_Loop` 本身节奏较快、抬膝高（实测膝屈曲峰值约 `122° / 117°`、肘屈曲约 `86°–101°`），不通过修改关节角度去“压慢动作”；速度感主要通过播放速率映射调节。
- **保留动捕自身的重心与头部起伏**：用户明确要求不人为制造重心变化，因此完全保留片段自身骨盆起伏包络（慢跑头部峰峰值约 0.22m 模型尺度），不做人为压缩也不额外叠加侧倾。
- **滑步指标与鞋底贴地**：不做支撑脚骨盆升降修正后，实测慢跑支撑前中段净滑移约 `2.9cm / 0.61m`（滑移比值约 `0.047`），视觉无明显搓地；纯 UAL 片段鞋底最低点在原点下方约 `-0.01` 至 `-0.05` 模型米之间，外组基准保持 `y=0.015` 贴草，在 1x 与 0.5x 正/侧/背连续帧检查中无明显穿地。未引入全身 IK 足部锁定（控制移动端成本与复杂度）。历史旧方案的对照图保留在 `docs/gait-review/README.md`（仅作历史记录），本轮纯动捕实拍证据见 `docs/rework-review/README.md`。

## 4. 2027-01-02 定稿修订：替换自带“深蹲跳跑”的跑步源片段，根除屈膝缓冲观感

### 为什么删光了运行时叠加层，用户仍看到“屈膝缓冲”？

上一轮按“跑动做减法”删除了所有程序化重心/侧摆层后，运行时 `player-model.ts` 确实只混合 GLB 轨道，但用户复验仍看到明显的“落地屈膝缓冲、重心下压再弹起”。实测骨骼骨盆高度揭示了真相：

- **旧 Quaternius UAL `Jog_Fwd_Loop` 源片段本身就是 Q 版深蹲跳跑**：在相同固定高度相机下逐帧采样其骨盆模型空间局部高度，一个周期内在 **`0.818–1.050m`** 之间大幅起落（峰峰值 **23.2cm**），支撑期最低膝屈曲达 `~80–85°`，蹬离后大腿前甩如跨跳；`Sprint_Loop` 的骨盆高度同样达 **`0.806–1.052m`（峰峰值 24.6cm）**。
- **结论**：深蹲下压不在运行时叠加层里，而在**源动画轨道本身**。只要继续用这条源片段，再怎么删运行时叠加层也改变不了“深蹲弹跳”的观感。因此必须把慢跑与冲刺的动捕源换成真实人体平地跑动的动捕，同时保留“只单纯屈膝、绝不叠加缓冲层”的硬约束。

### 新步态源、许可证与窗口（全部离线烘进同一 GLB）

| 片段 | 来源与作者 | 许可证与可商用性 | 具体源文件与窗口 | 采样 / 时长 |
| --- | --- | --- | --- | --- |
| `Idle_Loop` 与全部动作片段 | Quaternius Universal Animation Library | CC0 1.0 | UAL `Idle_Loop` 等 | 保持原轨道 |
| `Walk_Loop` | 100STYLE 数据集（Ian Mason, Sebastian Starke, Taku Komura；DOI `10.1145/3522618`）；Daniel Holden 重定向 BVH（`https://github.com/orangeduck/100style-retarget`） | **CC BY 4.0**（数据署名要求满足；未使用其非商业 Geno 网格） | `bvh/Neutral_FW.bvh` 帧 `2074–2154` | 40 帧 / `1.3334s` |
| `Jog_Fwd_Loop` | CMU Graphics Lab Motion Capture Database（`mocap.cs.cmu.edu`）；Bruce Hahne BVH 转换；镜像 `https://github.com/una-dinosauria/cmu-mocap` | 官方原文 `"This data is free for use in research and commercial projects worldwide"`；BVH 转换者声明可自由使用 | `data/035/35_17.bvh` 帧 `12–101` | 32 帧 / `0.7417s`（120fps 源） |
| `Sprint_Loop` | 同上 CMU mocap | 同上（含官方致谢原文，已写入 `LICENSE.txt`） | `data/035/35_24.bvh` 帧 `18–106` | 32 帧 / `0.7333s`（120fps 源） |

- **CMU 官方指定致谢语**（已完整写入 `public/models/players/LICENSE.txt` 与 GLB `asset.copyright`）：
  `The data used in this project was obtained from mocap.cs.cmu.edu. The database was created with funding from NSF EIA-0196217.`
- **100STYLE 署名文件**：完整 CC BY 4.0 正文与修改说明见 `public/models/players/LICENSE-100STYLE-CC-BY-4.0.txt`（仅归属 `Walk_Loop`，不再误标 Jog/Sprint）。

### 为什么步行用 100STYLE，而慢跑/冲刺不用 100STYLE 而改用 CMU？

- 实测多个 100STYLE 跑步候选窗口后，发现 100STYLE 片段重定向到本骨架后存在**肩标定外撇缺陷**：上臂明显向身体外侧打开（外展分量 `x≈0.30–0.75`），前臂横抱越过身体中线，支撑脚向后蹬伸速度只有 `1.5–1.8 m/s`（与 3–5.5 m/s 的位移速度不匹配，易产生滑步）或多周期左右步态不对称。它在 `Walk_Loop` 上则表现很好（膝角 `2.8–65.8°`、骨盆起伏仅 `3.3cm`、垂臂微屈肘符合步行生理、左右对称）。
- CMU `35_17`（慢跑）与 `35_24`（冲刺）来自专业运动捕捉实验的标准跑步记录：上臂外展分量仅 `~0.06`（贴身矢状面自然前后摆臂）、手腕横向摆动仅 `0.07–0.10m`、支撑膝 `18–26°`（单纯自然微屈，无深蹲）、摆动折膝 `94–118°`（清晰的后勾腿折叠与抬膝前摆）、片段内原生前跑速度 `3.8–4.4 m/s`。

### 离线重定向技术路线与踩坑修正（`scripts/mocap-retarget-core.mjs` + `scripts/bake-cmu-run.mjs`）

1. **统一参考基准**：目标骨架与 CMU 源骨架统一以**初始 T-pose**（目标 GLB 初始节点姿态与 CMU 第 0 帧 T-pose，两者都手臂平举、面朝 `+Z`）作为方向基映射参考，不混用垂臂 `Idle` 姿态。
2. **拓扑父先子顺序**：必须按场景树深度排序计算局部四元数（父骨骼先更新世界旋转，再算子骨骼局部旋转），不能按 GLB 文件中无序的 `channels` 列表遍历（早期乱序计算曾导致上臂/前臂被旧父旋转带歪 `70–100°`）。
3. **参考侧向轴刚体传递防退化**：CMU 的骨长偏移方向在局部 `+X` 轴（如 `(5.52, 0, 0)`），若把局部 `+X` 同时当作参考侧向提示向量 `n` 做正交投影，会与骨轴 `u` 平行退化并产生 `177–178°` 翻转。改为把源参考系的侧向轴随骨骼世界旋转**刚体传递**到当前帧（`nCurWorld = sideLocalInSrc.applyQuaternion(srcBoneWorldRot)`），永不平行、永不翻转。
4. **锁骨与手腕参考锁定**：锁骨和手腕局部四元数在重定向循环内直接锁定为参考站立局部旋转，避免手指/手腕的微小旋转经末端 IK 放大成轴向 roll 抖动（锁定后上肢相邻帧最大角步长仅 `7.6°`（慢跑）/ `9.2°`（冲刺））。
5. **去除 root motion 与平滑闭合**：去除骨盆水平位移与行进 yaw（原地片段，根位移完全由场景**轨迹**驱动）；采用线性漂移摊回闭合 `q'_k = q_k · slerp(I, q_M⁻¹·q_0, k/M)`，首尾四元数严格相等且接缝速度连续；贴地只用单一常数偏置（不改变逐帧骨盆高度曲线）。修复了早期只写 `pelvis.translation` 漏写 `pelvis.rotation` 导致骨盆被插值为单位四元数而全身躺平的写入遗漏。
6. **定稿轨道参数**（与 `tests/player-motion.test.mjs` 同步校验）：
   - 锚点 `LOCOMOTION_ANCHORS`：walk `{0.05, 0.525, 0.65}`，jog `{leftTouchdown: 0.25, relativeRightTouchdown: 0.5, stanceDuration: 0.42}`，sprint `{leftTouchdown: 0.28, relativeRightTouchdown: 0.5, stanceDuration: 0.38}`；
   - 原生单周期步幅 `LOCOMOTION_NATIVE_STRIDE`：`{ walk: 1.063, jog: 2.06, sprint: 2.28 }`（模型米）；
   - 权重过渡区间（`locomotionWeightsForSpeed`）：`<=0.06` 纯 idle；`0.06–1.05` idle↔walk；`1.05–1.15` 纯 walk；`1.15–3.2` walk↔jog；`3.2–3.45` 纯 jog；`3.45–4.7` jog↔sprint；`>=4.7` 纯 sprint（全部 smoothstep 连续过渡）。

### Walk_Loop 离线可复现策略（定稿轨道快照恢复）

在定稿过程中 `Walk_Loop` 轨道额外经过手腕/前臂相位平滑调整并通过全部过渡测试，若用简化 BVH 重求解脚本直接覆盖会丢失这段微调、造成起步/停步过渡处手腕角度偏差（实测达 `42.5°`）。因此仓库将**定稿的 `Walk_Loop` 完整轨道关键帧快照**存为 `scripts/data/locomotion-walk-100style-track.json`（仅 55KB，附完整 100STYLE 来源窗口与 CC BY 4.0 说明），配套脚本 `scripts/bake-walk-100style.mjs` **只原位恢复这条 `Walk_Loop` 轨道**，绝不触碰 `Jog_Fwd_Loop`、`Sprint_Loop`、Idle 或动作轨道；重跑幂等且全部步态测试通过。旧的三合一脚本 `scripts/bake-locomotion-clean.mjs` 已删除（防止误跑把 CMU 跑步轨道覆盖回旧轨道）。Jog/Sprint 则可由 `scripts/bake-cmu-run.mjs` 直接从离线源 JSON `scripts/data/locomotion-cmu-run-cycles.json` 完全离线重算，字节级幂等。注意：Walk 恢复脚本只做**字节原位覆盖**、绝不重排 `json.bufferViews`（glTF 的 `images[i].bufferView` 不经 accessor 而直接索引 bufferView，若只按 accessors 重建 bufferViews 表会把贴图指针改到动画二进制上导致 `Couldn't load texture blob`；本轮已加入 images 字节头断言拦截此类错误）。

### 体积、移动端性能与实测前后对比

- **体积与运行时成本**：全部步态与动作统一离线烘焙在单个 `public/models/players/player-athlete.glb` 内，定稿体积 **937,992 B**（小于 `1,000,000 B` 预算），运行时**零新增网络请求、零新增蒙皮网格、零额外逐帧骨骼后处理计算**（只按速度权重混合既有轨道）。
- **去深蹲缓冲效果（固定相机高度实机逐帧）**：
  - 慢跑骨盆模型局部高度起伏从修改前 **`0.821–1.039m`（约 21.8–23.2cm 深蹲弹起）** 降至 **`0.867–0.953m`（约 8.6–9.0cm 自然节律起伏）**；冲刺从 **`24.6cm` 降至 `9.7cm`**；
  - 固定相机下正面/侧面/背面连续帧可见小腿后勾折腿、对侧手臂屈肘贴身前后摆、后蹬腿伸展，站立↔慢跑↔冲刺↔急停与 90° 转弯平滑过渡无瞬切，1x 与 0.5x 倍速一致。
- **帧率**：390×844 手机视口 `requestAnimationFrame` 实测播放平均帧率原版 `60.1 FPS`、修改后 **`60.5 FPS`**（满帧，无性能退化），控制台 0 错误。
- **可复核证据图**：`docs/kit-gait-review/compare-jog-side-seq.jpg`、`compare-sprint-side-seq.jpg`、`compare-transition-seq.jpg` 等 8 组同机位前后对比图（采用与测试相同的轨迹场景、暂停时间采样和固定相机高度拍摄）。

## 移动端与性能约束

- 每名人形只保留骨骼节点克隆，不复制网格几何或贴图；服装网格仍共享几何实例；所有球员固定同一球衣版型/袖长，无任何袖长字段或 UI。
- 每帧每人的轨道采样仅对非零权重片段做 O(关键帧数二分) 的四元数 slerp（52 个关节槽），复用模块级临时四元数/向量，不每帧分配大量 `Vector3/Quaternion/Map`（优于旧 `solvePose` 双分支每次全量 Map 分配）。
- 模型资源总量仍 < 1MB，不增加额外动画文件或网络往返。
