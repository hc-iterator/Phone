# P0X · <一句话标题>

## 1. 上游基线
- 仓库：`https://github.com/bambulab/BambuStudio`
- 基线 commit / tag：`<sha 或 tag>`
- 对应安装版版本号：`<如 02.08.02.61>`

## 2. 动机（现象 → 目标）
- 现象：
- 目标：

## 3. 改动位置
| 文件 | 函数 / 位置 | 说明 |
|---|---|---|
| `src/libslic3r/xxx.cpp` | `Foo::bar()` | |

## 4. 改动内容
> 大改动：diff 文件在 `diffs/P0X-xxx.patch`，这里只写摘要。

```diff
- 旧代码
+ 新代码
```

## 5. 验证方法
```powershell
# 可复制的命令
```
- 预期结果：
- 失败表现：

## 6. 上游冲突点（升级时关注）
- 若上游改了这个函数：冲突处理方式 =

## 7. 回滚方法
```powershell
git revert <sha>
# 或
git checkout <基线sha> -- <路径>
```

## 8. 状态
- [ ] 代码已改
- [ ] 编译通过
- [ ] 验证通过
- [ ] diff 已导出到 `diffs/`
- [ ] INDEX.md 已登记

## 9. 备注
