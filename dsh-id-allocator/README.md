# @local/dsh-id-allocator

**ID 分配器**（手稿 P25「ID分配」+ P26「盐的定义」，2026-12-14）。

## 设计（依据手稿）

| 项 | 取值 | 出处 |
|---|---|---|
| 结构 | 计数器(8) ‖ 密文(16) ‖ 盐(8) = 32 位 | P25「计数器 + 栈编号模式，但栈编号改为密文 + 盐」 |
| 盐 | 由「计数器高 8 位 + 低 8 位」经伪随机映射得出；固定高 8 位时是 0..255 的**双射**，高 8 位变则整张表跳变 | P26 |
| 密码 | FIFO 长度 16，每 16 个编号换一次（16×16=256＝计数器回绕周期） | P25「FIFO 长度取 16，阈值为 16」 |
| 加密 | 16 入 16 出置换（4 轮 Feistel，密钥 = 密码+盐） | P25「16 入 16 出」 |
| 分配 | 常数级：一次盐表查 + 一次 16 位置换 | P25「低分配复杂度」 |
| 反推 | 无 seed 无法从 ID 恢复 slot；连续 ID 的盐/密文看不出递增 | P25「防反推」 |

## 最小接口

```js
import { createAllocator, encodeId, decodeId, saltOf, passwordFor } from './lib/allocator.js';
const a = createAllocator({ seed: 0x1234abcd });
const { id, hex } = a.next();        // 分配
a.decode(id);                         // 解码 → { counter, slot, salt }
```

## 待确认（两处手稿歧义）

1. **计数器位宽**：P25 推荐「8 位计、16 位密、8 位盐」，但 P26 说盐的输入是「计数器**高** 8 位与**低** 8 位」——若计数器只有 8 位就没有高/低之分。本实现取 P25 的 8 位计数器，并把 P26 的两个输入读作「counter(8) + slot(8)」。
2. **密码 FIFO 的取法**：P25 说「根据计数器即可得知用哪个解密」但没写公式；本实现取 `floor(counter/16) % 16`（每 16 个号一段，与"16×16"吻合）。

## 自测

```
node _agents/mem-primer/dsh-id-allocator/test/allocator.test.mjs
→ RESULT: 22/22 passed
```
