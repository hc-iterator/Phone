# dsh-printer —— DSH 打印接口插件

给所有会话共享的打印能力：**数页数 → 算手动双面分批 → 只打指定页 → 按纸张缩放**。
Windows + 本机已装 Word（COM），默认打印机 `Canon LBP2900Plus`。

## 四个工具

| 工具 | 作用 | 会出纸吗 |
|---|---|---|
| `printer_list` | 列打印机：名字 / 是否默认 / 在线 / 状态 / 驱动 / 端口 | 不会 |
| `printer_page_count` | 用 Word 只读打开文档，返回页数、纸张尺寸（磅与毫米）、节数 | 不会 |
| `printer_duplex_plan` | 手动双面计划：偶数页倒序串 + 奇数页正序串 + 操作要点 | 不会 |
| `printer_print` | 打印文档：`file` + `pages` + `copies` + `printer` + `fit` | **会** |

## 最小用法

```
printer_page_count  { file: "D:\\xxx\\卷子.docx" }        → 16 页，A4
printer_duplex_plan { file: "D:\\xxx\\卷子.docx" }        → 批次1: 16,14,…,2  批次2: 1,3,…,15
printer_print       { file: "D:\\xxx\\卷子.docx", pages: "16,14,12,10,8,6,4,2" }   ← 先打偶数页
（停下来，让用户把整叠翻面）
printer_print       { file: "D:\\xxx\\卷子.docx", pages: "1,3,5,7,9,11,13,15" }   ← 再打奇数页
```

## 参数

`printer_print`：

- `file`：`.docx` 绝对路径（中文路径没问题，插件内部会先拷成 ASCII 名再给 Word）
- `pages`：`"2,4,6"` 或区间 `"1-3,5"`；**省略 = 全部页**。Word 按这个串的顺序发页
- `copies`：默认 1。手动双面时必须是 1
- `printer`：默认 `Canon LBP2900Plus`
- `fit: true`：把内容缩放到纸张大小（“撑满页面”）

## 技术文档

- [docs/手动双面打印手册.md](docs/手动双面打印手册.md) —— AI 照着手册操作就不会踩坑
- [docs/踩过的坑.md](docs/踩过的坑.md) —— 为什么必须有这个插件

## 环境要求

- Windows，装有 Microsoft Word（COM `Word.Application`）
- `cscript.exe`（系统自带）
- 打印机驱动正常（本机为 Canon LBP3000 / Canon LBP2900Plus）

## 已知边界

- 只支持 Word 文档（`.docx/.doc`）。图片要打成“撑满一页”，需先用 Word 建临时文档插图，再打印。
- 没有做纸盘/双面器控制（这台是单面机，手动翻面）。
- 不检查纸够不够，也不问“确认吗”——**要不要打由调用者判断**（见手册）。
