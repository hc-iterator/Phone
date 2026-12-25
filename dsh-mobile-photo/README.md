# 手机发送图片（@local/dsh-mobile-photo）

DSH Web Client 插件。电脑端完全隐藏；手机端在输入框工具行的 `conversation.input.left` 位置显示「发送图片」按钮，点击后调用系统相册/照片选择器，把选中的图片加入当前输入框草稿。

## 行为

- 识别：`useMobile()`（DSH 的 UA 判定，含 iPad 桌面模式）或 `(max-width: 1024px) and (pointer: coarse) and (hover: none)`。电脑及窄窗口桌面不显示按钮，也不渲染文件输入或监听器。
- 选图：插件自己的 `<input type="file" accept="image/*" multiple>`，不指定 `capture`，由手机系统弹出相册/照片选择器。
- 附件：选完直接调用现有 `ctx.conversation.createDrafts(sessionId, files, ordinary)`，再用 `ctx.conversation.input.for(binding.ctx).addAttachments(ids)` 把草稿加入当前会话输入框。后续由 DSH 现有 `ConversationController.beginFileUpload` → `ctx.fileUpload.uploadImage(...)` 上传，附件栏、缩略图、进度、重试、移除和发送都走宿主原有实现。插件不上传、不发消息、不改 Host。
- 格式：DSH 接受 PNG、JPEG、WebP、GIF。若手机相册给出浏览器能解码的其他图片（例如 HEIC/HEIF），先在本地转成 JPEG；不能解码时提示，不把非图片悄悄当普通文件附上。
- 准入：上传权限、会话移除/不可继续的子代理、输入提交中、DSH 的 `imageLimits` 都按现有规则控制。创建草稿后如果入草稿失败，会释放草稿并取消上传。

## 安装

把本目录作为本地插件包交给 DSH 的插件安装入口（Plugins → Add plugin，或 `plugin_manager` 的 `install_bundle`）。Host 入口为空，不需要额外依赖或构建；只安装到 Web profile。

## 兼容性

针对 DSH `0.3.0-rc.2` 的公开 Client 服务和 `ConversationController.createDrafts` / `SessionInput.addAttachments`。缺失这些能力时插件不注册控件（fail closed）。
