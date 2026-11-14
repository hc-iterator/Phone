# PVZ 资源清单（只读盘点）

- 盘点对象：`C:\Program Files (x86)\PopCap Games\Plants vs. Zombies\`
- 盘点方式：PowerShell 只读 API（读目录、读文件头、内存解压），**未修改/删除/移动任何文件**；唯一写入是本文件。
- 盘点日期：2026-11-08
- 总计：**2420 个文件，53,048,361 字节（≈50.6 MB）**，其中 7 个资源目录 2416 个文件 / 23.76 MB，根目录 4 个文件 / 26.83 MB。

---

## 0 先纠正三个前提（重要）

任务描述里给的三条假设，和实际安装并不一致，先说明，后面各节都按实际情况写：

| 原假设 | 实际情况 |
|---|---|
| `reanim/` 里有 `Zombie_trafficcone.reanim`、`Peashooter.reanim`、`Sun.reanim` | **一个 `.reanim` 文件都没有**。`reanim/` 里全是**散装贴图**（1578 个 PNG + 19 个 JPG）。动画定义在 `compiled/reanim/*.reanim.compiled`（143 个，二进制） |
| reanim 文件是 XML 或二进制，含 `<track>/<t>/<f>` | 实际是**二进制**，**没有**任何 XML 标签。原版那套 XML 标签在本安装和 `main.pak` 里都不存在 |
| `data/` 里是游戏数值表（冷却、血量） | `data/` 是**字体**（BitFont 描述 + 字形图）。**整个安装包里没有任何数值表文件**，血量/冷却硬编码在 `PlantsVsZombies.exe` |

对应的实际文件名：
- `Peashooter.reanim` → `compiled\reanim\PeaShooter.reanim.compiled`（注意大写 S）
- `Sun.reanim` → `compiled\reanim\Sun.reanim.compiled`
- `Zombie_trafficcone.reanim` → **不存在**。锥桶僵尸的美术是 `reanim\Zombie_cone1/2/3.png`，动画并入 `compiled\reanim\Zombie.reanim.compiled`（解压后能读到 `IMAGE_REANIM_ZOMBIE_CONE1` 字符串，见第 2 节）

---

## 1 目录总表

| 目录 | 文件数 | 子目录 | 总大小 | 扩展名分布（个数 / 占用） |
|---|---:|---:|---:|---|
| `compiled/` | 250 | 2 | 1.26 MB | `.compiled` ×250（1,323,543 B） |
| `data/` | 42 | 0 | 0.75 MB | `.png` ×19（616,501 B）、`.txt` ×20（142,048 B）、`.gif` ×3（12,736 B） |
| `images/` | 271 | 0 | 5.15 MB | `.jpg` ×47（2,970,237 B）、`.png` ×219（2,421,397 B）、`.gif` ×5（9,674 B） |
| `particles/` | 79 | 0 | 0.61 MB | `.png` ×79（634,527 B） |
| `properties/` | 5 | 0 | 0.13 MB | `.txt` ×1（82,216 B）、`.xml` ×2（41,196 B）、`.jpg` ×1（5,499 B）、`.sig` ×1（24 B） |
| `reanim/` | 1599 | 0 | 8.28 MB | `.png` ×1578（8,198,875 B）、`.jpg` ×19（473,292 B）、`.js` ×1（8,321 B）、`.swf` ×1（32 B） |
| `sounds/` | 170 | 0 | 7.61 MB | `.ogg` ×166（5,689,393 B）、`.mo3` ×2（2,280,627 B）、`.au` ×2（7,035 B） |
| **小计** | **2416** | 2 | **23.76 MB** | — |

根目录单独 4 个文件：

| 文件 | 大小 | 说明 |
|---|---:|---|
| `main.pak` | 25,020,446 B（23.86 MB） | PopCap PAK，全文件 XOR `0xF7`；内含 `compiled\`、`images\`、`reanim\`、`sounds\`、`properties\resources.xml` 的打包副本（与散装目录重复） |
| `PlantsVsZombies.exe` | 3,007,800 B（2.87 MB） | 主程序，**数值（血量/冷却）在这里** |
| `bass.dll` | 92,216 B | BASS 音频库（负责 `.mo3`、`.ogg`） |
| `crash.txt` | 726 B | 崩溃日志残留 |

`compiled/` 的两个子目录：`compiled\reanim\`（143 个）、`compiled\particles\`（107 个），合计 250。

---

## 2 `reanim/` 的格式

### 2.1 目录里是什么
`reanim/` 是**逐部件的散图目录**，不是动画定义：1578 个 PNG + 19 个 JPG（19 个 JPG 都是整张大背景/立绘，如 `SelectorScreen_BG.jpg`、`tree8.jpg`、`ZombiesWon.jpg`、`Zombie_boss_upperbody.jpg`）。
另有 2 个无用的 Web 残留：`AC_RunActiveContent.js`（8,321 B）和 `SunFlower.swf`（32 B，空壳）。
文件头校验：`reanim\Sun1.png` = `89 50 4E 47 0D 0A 1A 0A`（标准 PNG），别的目录同样正常（`images\Almanac_PlantBack.jpg` = `FF D8 FF E0 ... JFIF`，`data\_ContinuumBold14.gif` = `GIF89a`）。

### 2.2 动画定义：两层封装的二进制

`.reanim.compiled` = **外层容器 + zlib 压缩 + 内层二进制对象图**：

```
[0..3]   D4 FE AD DE           外层魔数（固定，250 个 .compiled 全部一致）
[4..7]   uint32 LE             解压后字节数（可用来校验）
[8.. ]   zlib 流（78 9C 开头）  → 解压得到内层载荷
```

内层载荷：

```
[0..3]   C0 B4 93 B3           内层魔数
[4..7]   uint32                量级 0x01F5xxxx（远超文件长度，疑似原进程指针/池结束地址）
[8..11]  int32                 轨道数（track count）
[12..15] float32               12.0（帧率，三个文件都一样）
[16..19] int32                 0（含义未定）
[20..23] int32                 12（含义未定）
[24.. ]  每轨道 12 字节目录项：uint32 + uint32 + uint32
         第三个 uint32：Sun=13、PeaShooter=104、Zombie=504（疑似该轨道帧数/关键帧数）
         之后是变长轨道数据块，明文只有 ASCII 图片 ID 与 float32 数值
```

三个样本的头部实测值：

| 文件 | 压缩后 | 解压后 | 轨道数(@8) | 帧率(@12) | @16 | @20 | 目录项计数(@32) |
|---|---:|---:|---:|---:|---:|---:|---:|
| `Sun.reanim.compiled` | 643 B | 2,331 B | 3 | 12.0 | 0 | 12 | 13 |
| `PeaShooter.reanim.compiled` | 9,595 B | 141,468 B | 24 | 12.0 | 0 | 12 | 104 |
| `Zombie.reanim.compiled` | 92,602 B | 1,190,139 B | 42 | 12.0 | 0 | 12 | 504 |

### 2.3 前 20 行摘要（Sun，8 字节/行，共前 160 字节）

因为不是文本，**没有"行"可贴**，用等价十六进制视图代替（`|...|` 是 ASCII 列，非可打印字节显示为 `.`）：

```
   0: C0 B4 93 B3 58 0B F5 01  |????X.?.|
   8: 03 00 00 00 00 00 40 41  |......@A|   ← 3 个轨道；float 12.0 (@12)
  16: 00 00 00 00 0C 00 00 00  |........|   ← 0；12
  24: 30 D7 0B 01 08 60 04 02  |0?...`..|   ← 轨道 1 目录项
  32: 0D 00 00 00 70 DF 0B 01  |....p?..|
  40: 08 C0 07 02 0D 00 00 00  |.?......|   ← 轨道 2 目录项
  48: A0 E3 0B 01 58 C4 07 02  |??..X?..|
  56: 0D 00 00 00 04 00 00 00  |........|   ← 轨道 3 目录项结束；字符串长度 4
  64: 53 75 6E 33 2C 00 00 00  |Sun3,...|   ← 明文图片 ID "Sun3"
  72: 00 00 80 41 33 33 8D C2  |..?A33??|   ← float 16.0、-70.6
  80: 00 00 68 42 00 00 68 42  |..hB..hB|   ← float 58.0、58.0
  88: AE 47 61 3F AE 47 61 3F  |?Ga??Ga?|   ← float 0.879、0.879
  96: 00 40 1C C6 00 00 40 3F  |.@.?..@?|   ← float -2500.0、0.75
 104: 48 31 09 02 00 00 00 00  |H1......|
 112: D6 A7 65 00 00 00 9C 41  |??e...?A|
 120: 9A 99 8A C2 00 00 74 42  |????..tB|
 128: 00 00 74 42 00 00 60 3F  |..tB..`?|
 136: 00 00 60 3F 00 40 1C C6  |..`?.@.?|
 144: 00 40 1C C6 00 00 00 00  |.@.?....|
 152: 00 00 00 00 D6 A7 65 00  |....??e.|
```

另两个样本的前 6 行（对比头部一致性）：

```
PeaShooter.reanim.compiled        Zombie.reanim.compiled
   0: C0 B4 93 B3 E8 5C E2 01    0: C0 B4 93 B3 C8 DD 00 02
   8: 18 00 00 00 00 00 40 41    8: 2A 00 00 00 00 00 40 41    ← 0x18=24 / 0x2A=42 个轨道
  16: 00 00 00 00 0C 00 00 00   16: 00 00 00 00 0C 00 00 00
  24: E0 FF D0 01 48 FB E1 01   24: A0 AA EF 01 68 7F F7 01
  32: 68 00 00 00 50 A3 C8 01   32: F8 01 00 00 F8 F9 EE 01   ← 0x68=104 / 0x1F8=504 帧
  40: 60 11 E2 01 68 00 00 00   40: 80 D7 F7 01 F8 01 00 00
```

### 2.4 有无 `<track>` / `<t>` / `<f>`

- **无**。对 `main.pak` 整体解码后检索 `<reanim`、`<track`、`<f ` 全部为 −1，`compiled\reanim` 解压后也只有二进制。
- 只有 `<t` 两字节在 pak 里偶然命中一次（数据字节巧合），不是标签。
- 关键帧**语义**仍在（就是那串 float32：16.0、−70.6、58.0、58.0、0.879、−2500.0、0.75 这种 x/y/scale/alpha 量级的数），但**名称与标签全丢了**：轨道名（原版 XML 里的 `anim_*`）不是明文，全文件搜不到 `anim_` 字符串；只有图片 ID 是明文。
- 结论：**要拿到人类可读的 `<track>/<t>/<f>` XML，本安装给不了**，得靠原版解包软件（原版 `reanim/*.reanim`）或社区整理的 PVZ1 reanim 包。

补充：`compiled/particles/*.xml.compiled`（107 个）是同一套封装（`D4 FE AD DE` + uint32 + zlib），解压后同样是二进制对象图，`BlastMark.xml.compiled`（127 B → 639 B）里能看到 `0x0B4Dxxxx` 量级的指针样数值，说明它也是内存对象图直出，不是文本。

---

## 3 `properties/` 与 `data/` 的格式

### 3.1 `properties/` — 纯文本 XML，可读

| 文件 | 大小 | 内容 |
|---|---:|---|
| `resources.xml` | 40,964 B | 资源清单 XML，**纯文本**。统计：`<Image` ×439、`<Sound` ×167、`<Font` ×20、`<SetDefaults` ×38；**没有** `<Reanim`/`<Particle` 条目（reanim 是按名字在代码里加载的） |
| `LawnStrings.txt` | 82,216 B | 本地化文本，`[KEY]` 换行加文本，共 3072 行 / 878 段 |
| `partner.xml` | 232 B | 发行商配置，纯文本 XML |
| `partner_logo.jpg` | 5,499 B | 发行商 logo |
| `partner.xml.sig` | 24 B | partner.xml 的签名（24 字节） |

`resources.xml` 原文样例（可读，能直接看出图片路径映射规则）：

```xml
<Resources id="LoaderBar">
  <SetDefaults path="images" idprefix="IMAGE_" />
  <Image id="TITLESCREEN" path="titlescreen" a8r8g8b8="" />
  <SetDefaults path="reanim" idprefix="IMAGE_REANIM_" />
  <Image id="SODROLLCAP" path="SodRollCap" />
  <SetDefaults path="data" idprefix="FONT_" />
  <Font id="BRIANNETOD16" path="BrianneTod16.txt" />
```

`LawnStrings.txt` 原文样例：

```
[PEASHOOTER]
Peashooter

[PEASHOOTER_TOOLTIP]
Shoots peas at the enemy
```

### 3.2 `data/` — 不是数值表，是字体

20 个 `.txt` 全是 **BitFont 字形描述脚本**（纯文本，含数字但都是排版度量），19 个 PNG 是对应字模图，3 个 GIF 是旧字体残留。

`data\Pico129.txt` 里的一条数值长这样（这就是 `data\` 里"数值"的全部形态）：

```
LayerSetAscent            Main 10;
LayerSetCharWidths        Main (' ') (3);
LayerSetPointSize         Main 9;
SetDefaultPointSize  9;
```

### 3.3 植物冷却 / 僵尸血量在哪？

**不在资源文件里。** 实测：
- `data/` 无 `.xml`、无数值表，只有字体；
- `properties/` 只有资源清单和文案；
- `compiled/` 只有 reanim 与 particles；
- `main.pak` 解码后也只有上面这些。

PVZ1 的平衡数值（僵尸 `mBodyHealth`、植物冷却 `mRefreshTime` 等）是**编译进 `PlantsVsZombies.exe` 的常量**。所以第 6 条结论里"数值表是否可读"的答案是：**不可读**，要拿数值只能对 exe 做逆向/常量提取（工作量比解析 reanim 更大）。

---

## 4 `images/`

- 共 **271 个**：PNG **219** 个（2.42 MB）、JPG **47** 个（2.97 MB）、GIF **5** 个（9.7 KB）。
- 内容定位：**UI / 图鉴 / 背景**，如 `Almanac_PlantCard.png`、`Almanac_ZombieCard.png`、`Almanac_IndexBack.jpg`、`titlescreen`、`PvZ_Logo`、`LoadBar_*`。文件头校验为标准 PNG/JPG。
- **reanim 用的图集不在 `images/`**，分两处：
  1. `reanim/` —— 逐部件散图（`Sun1.png`、`PeaShooter_head.png`、`Zombie_cone1.png` 这种），1578 PNG + 19 JPG；
  2. `particles/` —— 79 个粒子贴图 PNG。
- **没有打包图集（atlas / sprite sheet）**：一个部件一个文件，靠 `resources.xml` 的 `SetDefaults path="reanim" idprefix="IMAGE_REANIM_"` 把 `IMAGE_REANIM_XXX` 这个 ID 映射到 `reanim\XXX.png`（实测 `IMAGE_REANIM_SUN3` ↔ `reanim\Sun1..3.png` 命名一致）。
- 平均体积：`reanim/` 每张 PNG ≈ 5.2 KB，典型小贴图，直接加载无压力。

---

## 5 `sounds/`

| 格式 | 数量 | 大小 | 说明 |
|---|---:|---:|---|
| `.ogg` | 166 | 5.43 MB | Ogg Vorbis（头 `4F 67 67 53` = "OggS"，版本 0），音效主体 |
| `.mo3` | 2 | 2.17 MB | `mainmusic.mo3`（2,233,605 B）与 `mainmusic_hihats.mo3`（47,022 B），MO3 = 压缩的模块音乐，**要靠 BASS 解码**（根目录 `bass.dll` 就是干这个的） |
| `.au` | 2 | 6.9 KB | `diamond.au`、`tapglass.au`，老式 u-law 短音效 |
| `.wav` | **0** | — | 没有 WAV |

合计 170 个 / 7.61 MB。

---

## 6 复刻结论

**一句话**：除了"动画（reanim）"和"数值平衡"两块，这套资源在现代 C++（SDL2 + 自定义渲染）下基本可以照搬——贴图和音效是标准格式，`resources.xml` 与 `LawnStrings.txt` 是纯文本；代价是必须自己写一个 `.reanim.compiled` 解析器（zlib + 二进制关键帧），而数值得另从 exe 里挖。

| 资源 | 能否直接用 | 要做的事 |
|---|---|---|
| `images/` 271 张、`reanim/` 1597 张、`particles/` 79 张、`data/` 字模 | ✅ 直接可用 | SDL2_image / FreeImage 直读 PNG/JPG/GIF；图集没有，按文件名逐张加载即可 |
| `sounds/` 166 个 OGG | ✅ 直接用 | SDL2_mixer / stb_vorbis |
| `sounds/` 2 个 `.au` | ✅ 基本可用 | SDL2_mixer 支持 AU，或自己写 u-law 解码（很短） |
| `sounds/` 2 个 `.mo3` | ⚠️ 需解码器 | 用 BASS（可沿用 `bass.dll`）或改 MP3 容器，否则没 BGM |
| `properties/resources.xml`、`LawnStrings.txt` | ✅ 文本可读 | 写 30 行 XML/键值解析，或直接编译进代码 |
| `data/*.txt` 字体描述 | ✅ 文本可读 | 但要按 BitFont 语法解析字形矩形，或干脆换 TTF 字体 |
| `compiled/reanim/*.compiled`（143 个） | ❌ 需解析器 | 外层 `DEADFED4`+uint32+zlib 好办（`.NET`/zlib 两行）；内层 `C0B493B3` 对象图**无公开规范**，指针量级数值、轨道名非明文，需实测拟合字段顺序（位置/缩放/透明度/帧号） |
| `compiled/particles/*.compiled`（107 个） | ❌ 需解析器 | 同一套封装；粒子少、参数少，比 reanim 好啃 |
| `main.pak` | ⚠️ 不必解析 | 内容是散装目录的打包副本；真要读就 XOR `0xF7` + 条目表，几十行代码 |
| 血量 / 冷却 等数值 | ❌ 不在资源里 | 只能从 `PlantsVsZombies.exe` 提取常量，或照抄社区数值表后自己调 |

可复用比例（按文件数）：**2159 / 2420 ≈ 89%** 无需额外解析即可使用；需写解析器的只有 250 个 `.compiled`（≈10%）加上 `main.pak`/`exe` 两个大文件。

---

## 7 五行摘要

1. **资源总量**：2420 个文件 / 约 50.6 MB；7 个目录 2416 个 / 23.76 MB，另有 `main.pak` 23.86 MB（打包副本）与 2.87 MB 主程序。
2. **reanim 格式判定**：`reanim/` 只有散图（1578 PNG + 19 JPG），动画全在 `compiled/reanim/*.reanim.compiled`——`DEADFED4`+uint32+zlib 包一层 `C0B493B3` 的**二进制对象图**，**无任何 XML 标签**，`<track>/<t>/<f>` 在本安装与 `main.pak` 中均不存在。
3. **数值表是否可读**：不可读——`data/` 只是字体、`properties/` 只是资源与文案，植物冷却/僵尸血量硬编码在 `PlantsVsZombies.exe`。
4. **可直接复用比例**：约 **89%**（2159/2420）文件开箱可用（PNG/JPG/GIF、OGG/AU、两份文本配置），需解析器的是 143 个 reanim + 107 个粒子 + 2 个 mo3。
5. **最大风险**：reanim 二进制格式无公开规范且**轨道名非明文、只剩图片 ID 与裸 float32**，解析器要靠逆向拟合；其次是数值全在 exe 里，等于复刻时"美术和声音白拿、平衡与动画要自己重建"。
