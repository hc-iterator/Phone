# REA 工具清单与任务型分组（实测 207 个）

> 2026-11-08 实测。连接：`node <npx缓存>\rea-agents@6.7.0\scripts\rea.mjs mcp`（stdio，约 5 秒出 207 个）。客户端：`@modelcontextprotocol/client@2.2.0`（只 import 不改）。

**分组原则：按任务（读+写同组，加载一组就能干到底）；单组上限 20 个工具（≈24k tokens）；跨组工具在每组都列，用 ★ 标记。**

## 一、分组表（21 组，覆盖 207/207）

| # | 组（中文） | key | 典型任务 | 工具数 | ★ | 预估 tokens |
|---|---|---|---|---|---|---|
| 1 | 函数分析 | `fn-analysis` | 读懂函数并顺手改：反编译、重命名、注释、批量整理 | 23 | 10 | ≈27.6k |
| 2 | 交叉引用与调用图 | `xrefs` | 追调用关系：谁调我、我调谁、调用图与路径 | 11 | 8 | ≈13.2k |
| 3 | 类型与结构体 | `types` | 还原数据结构：结构体/枚举/字段布局 | 15 | 6 | ≈18k |
| 4 | 字符串与符号 | `strings` | 找字符串与符号：提示语、密钥、还原符号名 | 3 | 2 | ≈3.6k |
| 5 | 地址与字节 | `hex` | 按地址读写字节：查看、搜索、改写、打补丁 | 13 | 9 | ≈15.6k |
| 6 | 调试与断点 | `debug` | 把程序断下来：断点、单步、寄存器与栈 | 21 | 3 | ≈25.2k |
| 7 | 运行时：进程与内存 | `runtime-obs` | 运行时观测：抓场景、截图、追踪信号与行为变化 | 18 | 3 | ≈21.6k |
| 8 | 安卓/iOS：解包·签名与清单 | `mobile-unpack` | 拆 apk/ipa：清单、签名、资源、assets | 6 | 2 | ≈7.2k |
| 9 | 安卓/iOS：静态分析 | `mobile-static` | dex/smali/JEB、Dart/Flutter 静态分析 | 15 | 1 | ≈18k |
| 10 | 安卓/iOS：动态调试 | `mobile-dbg` | adb/frida 动态调试与抓取 | 20 | 1 | ≈24k |
| 11 | 安卓/iOS：注入与钩子 | `mobile-inject` | 注入与钩子（改运行中的应用） | 1 | 0 | ≈1.2k |
| 12 | 网页：JS/资源与打包 | `web-js` | JS/WASM 打包产物分析、还原与对比 | 21 | 0 | ≈25.2k |
| 13 | 网页：网络与证书 | `web-pack` | 网页网络与证书：抓包、证书链、协议 | 12 | 0 | ≈14.4k |
| 14 | 固件与镜像 | `firmware` | 拆固件/镜像/压缩包并取文件 | 11 | 6 | ≈13.2k |
| 15 | .NET / Java 托管代码 | `managed` | .NET 与 Java：IL/字节码反编译 | 8 | 3 | ≈9.6k |
| 16 | 数据文件与抓包 | `data-files` | SQLite/抓包/资源/PE-Mach-O 等文件结构 | 15 | 2 | ≈18k |
| 17 | Ghidra 工程与导入导出 | `projects` | Ghidra 工程：导入、导出、保存、分析视图 | 6 | 0 | ≈7.2k |
| 18 | 脚本自动化 | `scripting` | 用脚本批量自动化 | 2 | 0 | ≈2.4k |
| 19 | 批量对比 | `compare` | 两个版本/两份产物对比差异 | 2 | 0 | ≈2.4k |
| 20 | 证据与报告 | `evidence` | 记录证据、出报告、重构台账 | 4 | 0 | ≈4.8k |
| 21 | 会话与导航 | `session` | 会话、导航、书签与通用操作 | 13 | 0 | ≈15.6k |

- 跨组工具 **23** 个（★）；单组 **1–23** 个工具（≈1.2k–27.6k tokens）。

## 二、各组工具清单（★ = 跨组）

### 函数分析（`fn-analysis`，23 个）

- `address_name` — address name ★
- `address_to_file_offset` — address to file offset ★
- `analyze_function` — analyze function ★
- `annotate_native_function` — annotate native function
- `batch_decompile` — batch decompile ★
- `comment` — comment
- `current_procedure` — current procedure
- `find_xrefs_to_name` — find xrefs to name ★
- `get_call_graph` — get call graph ★
- `goto_address` — goto address ★
- `inline_comment` — inline comment
- `inspect_native_dispatch_metadata` — inspect native dispatch metadata ★
- `list_procedures` — list procedures
- `procedure_address` — procedure address
- `procedure_callees` — procedure callees
- `procedure_callers` — procedure callers
- `procedure_info` — procedure info
- `procedure_pseudo_code` — procedure pseudo code
- `read_bytes` — read bytes ★
- `resolve_containing_procedure` — resolve containing procedure
- `search_procedures` — search procedures
- `set_inline_comment` — set inline comment
- `xrefs` — xrefs ★

### 交叉引用与调用图（`xrefs`，11 个）

- `analyze_function` — analyze function ★
- `batch_decompile` — batch decompile ★
- `build_call_path` — build call path
- `decompile_jeb_item` — decompile jeb item ★
- `find_xrefs_to_name` — find xrefs to name ★
- `get_call_graph` — get call graph ★
- `get_navigation_context` — get navigation context
- `procedure_references` — procedure references
- `trace_android_references` — trace android references ★
- `trace_call_path` — trace call path ★
- `xrefs` — xrefs ★

### 类型与结构体（`types`，15 个）

- `analyze_swift_types` — analyze swift types
- `batch_decompile` — batch decompile ★
- `build_reconstruction_obligation_ledger` — build reconstruction obligation ledger
- `compare_managed_members` — compare managed members ★
- `decompile_jeb_item` — decompile jeb item ★
- `evaluate_reconstruction_coverage` — evaluate reconstruction coverage
- `get_objc_classes` — get objc classes
- `import_managed_reconstruction` — import managed reconstruction ★
- `inspect_binary_layout` — inspect binary layout
- `inspect_managed_members` — inspect managed members ★
- `inspect_native_data_type` — inspect native data type
- `inspect_native_instruction` — inspect native instruction
- `inspect_packet_fields` — inspect packet fields ★
- `read_function_instructions` — read function instructions
- `verify_reconstruction` — verify reconstruction

### 字符串与符号（`strings`，3 个）

- `demangle_swift` — demangle swift
- `list_strings` — list strings ★
- `search_strings` — search strings ★

### 地址与字节（`hex`，13 个）

- `address_name` — address name ★
- `address_to_file_offset` — address to file offset ★
- `batch_decompile` — batch decompile ★
- `decompile_jeb_item` — decompile jeb item ★
- `goto_address` — goto address ★
- `inspect_address_context` — inspect address context
- `inspect_native_dispatch_metadata` — inspect native dispatch metadata ★
- `list_strings` — list strings ★
- `next_address` — next address
- `prev_address` — prev address
- `read_bytes` — read bytes ★
- `search_bytes` — search bytes
- `search_strings` — search strings ★

### 调试与断点（`debug`，21 个）

- `address_name` — address name ★
- `address_to_file_offset` — address to file offset ★
- `close_frida_session` — close frida session
- `close_gdb_session` — close gdb session
- `close_rizin_debug_session` — close rizin debug session
- `frida_session_status` — frida session status
- `gdb_console` — gdb console
- `gdb_session_status` — gdb session status
- `inspect_recorded_crash` — inspect recorded crash
- `instrument_with_frida` — instrument with frida
- `list_frida_devices` — list frida devices
- `list_frida_processes` — list frida processes
- `load_frida_script` — load frida script
- `read_bytes` — read bytes ★
- `resume_frida_session` — resume frida session
- `rizin_debug_command` — rizin debug command
- `rizin_debug_session_status` — rizin debug session status
- `start_frida_session` — start frida session
- `start_gdb_session` — start gdb session
- `start_rizin_debug_session` — start rizin debug session
- `unload_frida_script` — unload frida script

### 运行时：进程与内存（`runtime-obs`，18 个）

- `capture_native_ui_scenario` — capture native ui scenario
- `capture_process_scenario` — capture process scenario
- `compare_process_captures` — compare process captures
- `correlate_static_and_runtime` — correlate static and runtime
- `decode_signal_recording` — decode signal recording ★
- `find_changed_behavior` — find changed behavior
- `inspect_native_api` — inspect native api
- `inspect_native_load_image` — inspect native load image
- `inspect_signal_decoders` — inspect signal decoders ★
- `observe_native_calls` — observe native calls
- `observe_native_ui` — observe native ui
- `resolve_native_call_targets` — resolve native call targets
- `trace_application_feature` — trace application feature
- `trace_call_path` — trace call path ★
- `trace_dylib_resolution` — trace dylib resolution
- `trace_feature` — trace feature
- `trace_native_ui_action` — trace native ui action
- `trace_native_values` — trace native values

### 安卓/iOS：解包·签名与清单（`mobile-unpack`，6 个）

- `decode_android_resources` — decode android resources ★
- `decode_interface_builder` — decode interface builder ★
- `inspect_apktool_client` — inspect apktool client
- `inspect_asset_catalog` — inspect asset catalog
- `inspect_keyed_archive` — inspect keyed archive
- `inspect_plist` — inspect plist

### 安卓/iOS：静态分析（`mobile-static`，15 个）

- `decompile_jeb_item` — decompile jeb item ★
- `identify_flutter_build` — identify flutter build
- `inspect_adb_client` — inspect adb client
- `inspect_adb_device` — inspect adb device
- `inspect_adb_display` — inspect adb display
- `inspect_adb_package` — inspect adb package
- `inspect_adb_window` — inspect adb window
- `inspect_android_class` — inspect android class
- `inspect_android_method` — inspect android method
- `inspect_android_package` — inspect android package
- `inspect_dart_aot` — inspect dart aot
- `inspect_jeb_client` — inspect jeb client
- `list_jeb_units` — list jeb units
- `open_jeb_project` — open jeb project
- `search_android_classes` — search android classes

### 安卓/iOS：动态调试（`mobile-dbg`，20 个）

- `capture_adb_screen` — capture adb screen
- `collect_adb_bugreport` — collect adb bugreport
- `install_adb_package` — install adb package
- `list_adb_devices` — list adb devices
- `list_adb_directory` — list adb directory
- `list_adb_features` — list adb features
- `list_adb_packages` — list adb packages
- `list_adb_processes` — list adb processes
- `list_adb_services` — list adb services
- `pull_adb_file` — pull adb file
- `pull_adb_package` — pull adb package
- `push_adb_file` — push adb file
- `read_adb_logcat` — read adb logcat
- `read_adb_setting` — read adb setting
- `resolve_adb_packages` — resolve adb packages
- `start_adb_activity` — start adb activity
- `start_adb_app` — start adb app
- `stop_adb_app` — stop adb app
- `trace_android_references` — trace android references ★
- `uninstall_adb_package` — uninstall adb package

### 安卓/iOS：注入与钩子（`mobile-inject`，1 个）

- `project_android_application_graph` — project android application graph

### 网页：JS/资源与打包（`web-js`，21 个）

- `analyze_javascript_application` — analyze javascript application
- `analyze_web_bundle` — analyze web bundle
- `compare_bundles` — compare bundles
- `compare_javascript_export_shapes` — compare javascript export shapes
- `compare_source_to_bundle` — compare source to bundle
- `compare_wasm_interfaces` — compare wasm interfaces
- `compare_web_captures` — compare web captures
- `compare_web_screenshots` — compare web screenshots
- `discover_webmcp_tools` — discover webmcp tools
- `export_web_scripts` — export web scripts
- `inspect_electron_fuses` — inspect electron fuses
- `inspect_electron_page` — inspect electron page
- `inspect_wasm_artifact` — inspect wasm artifact
- `inspect_web_event_listeners` — inspect web event listeners
- `inspect_web_network_capture` — inspect web network capture
- `inspect_web_page` — inspect web page
- `list_javascript_runtime_targets` — list javascript runtime targets
- `observe_javascript_runtime` — observe javascript runtime
- `reconcile_javascript_runtime` — reconcile javascript runtime
- `recover_javascript_sources` — recover javascript sources
- `trace_javascript_semantics` — trace javascript semantics

### 网页：网络与证书（`web-pack`，12 个）

- `capture_browser_scenario` — capture browser scenario
- `capture_electron_scenario` — capture electron scenario
- `capture_web_screenshot` — capture web screenshot
- `export_evidence_bundle` — export evidence bundle
- `get_evidence_bundle` — get evidence bundle
- `import_evidence_bundle` — import evidence bundle
- `list_browser_targets` — list browser targets
- `list_electron_targets` — list electron targets
- `observe_web_execution` — observe web execution
- `observe_web_session` — observe web session
- `trace_web_module_imports` — trace web module imports
- `trace_web_source_location` — trace web source location

### 固件与镜像（`firmware`，11 个）

- `compare_artifacts` — compare artifacts
- `decode_android_resources` — decode android resources ★
- `decode_interface_builder` — decode interface builder ★
- `decode_signal_recording` — decode signal recording ★
- `extract_artifact` — extract artifact
- `extract_firmware` — extract firmware
- `inspect_artifact` — inspect artifact
- `inspect_firmware_regions` — inspect firmware regions
- `inspect_native_dispatch_metadata` — inspect native dispatch metadata ★
- `inspect_signal_decoders` — inspect signal decoders ★
- `read_bytes` — read bytes ★

### .NET / Java 托管代码（`managed`，8 个）

- `compare_managed_members` — compare managed members ★
- `import_managed_reconstruction` — import managed reconstruction ★
- `inspect_managed_artifact` — inspect managed artifact
- `inspect_managed_members` — inspect managed members ★
- `inspect_managed_native_boundaries` — inspect managed native boundaries
- `procedure_assembly` — procedure assembly
- `project_managed_application_graph` — project managed application graph
- `verify_managed_native_boundaries` — verify managed native boundaries

### 数据文件与抓包（`data-files`，15 个）

- `binary_overview` — binary overview
- `decode_android_resources` — decode android resources ★
- `inspect_evm_interface` — inspect evm interface
- `inspect_go_binary` — inspect go binary
- `inspect_macho` — inspect macho
- `inspect_packet_capture` — inspect packet capture
- `inspect_packet_fields` — inspect packet fields ★
- `inspect_pcap_capture` — inspect pcap capture
- `inspect_pcap_client` — inspect pcap client
- `inspect_pe_resources` — inspect pe resources
- `inspect_rust_binary` — inspect rust binary
- `inspect_signature` — inspect signature
- `inspect_sqlite_database` — inspect sqlite database
- `inspect_with_objdump` — inspect with objdump
- `list_segments` — list segments

### Ghidra 工程与导入导出（`projects`，6 个）

- `binary_session` — binary session
- `close_binary` — close binary
- `inspect_analysis_view` — inspect analysis view
- `open_binary` — open binary
- `project_apple_application_graph` — project apple application graph
- `project_harmony_application_graph` — project harmony application graph

### 脚本自动化（`scripting`，2 个）

- `cutter_command` — cutter command
- `execute_rizin_command` — execute rizin command

### 批量对比（`compare`，2 个）

- `compare_application_versions` — compare application versions
- `compare_functions` — compare functions

### 证据与报告（`evidence`，4 个）

- `list_unknowns` — list unknowns
- `record_unknown` — record unknown
- `update_unknown` — update unknown
- `verify_unknown_resolution` — verify unknown resolution

### 会话与导航（`session`，13 个）

- `current_address` — current address
- `current_document` — current document
- `get_objc_protocols` — get objc protocols
- `list_architectures` — list architectures
- `list_bookmarks` — list bookmarks
- `list_cutter_sessions` — list cutter sessions
- `list_documents` — list documents
- `list_names` — list names
- `set_address_name` — set address name
- `set_addresses_names` — set addresses names
- `set_bookmark` — set bookmark
- `set_comment` — set comment
- `unset_bookmark` — unset bookmark

## 三、全部 207 个工具（含所属组）

- `address_name` — address name（组：hex / fn-analysis / debug）
- `address_to_file_offset` — address to file offset（组：hex / fn-analysis / debug）
- `analyze_function` — analyze function（组：fn-analysis / xrefs）
- `analyze_javascript_application` — analyze javascript application（组：web-js）
- `analyze_swift_types` — analyze swift types（组：types）
- `analyze_web_bundle` — analyze web bundle（组：web-js）
- `annotate_native_function` — annotate native function（组：fn-analysis）
- `batch_decompile` — batch decompile（组：fn-analysis / xrefs / types / hex）
- `binary_overview` — binary overview（组：data-files）
- `binary_session` — binary session（组：projects）
- `build_call_path` — build call path（组：xrefs）
- `build_reconstruction_obligation_ledger` — build reconstruction obligation ledger（组：types）
- `capture_adb_screen` — capture adb screen（组：mobile-dbg）
- `capture_browser_scenario` — capture browser scenario（组：web-pack）
- `capture_electron_scenario` — capture electron scenario（组：web-pack）
- `capture_native_ui_scenario` — capture native ui scenario（组：runtime-obs）
- `capture_process_scenario` — capture process scenario（组：runtime-obs）
- `capture_web_screenshot` — capture web screenshot（组：web-pack）
- `close_binary` — close binary（组：projects）
- `close_frida_session` — close frida session（组：debug）
- `close_gdb_session` — close gdb session（组：debug）
- `close_rizin_debug_session` — close rizin debug session（组：debug）
- `collect_adb_bugreport` — collect adb bugreport（组：mobile-dbg）
- `comment` — comment（组：fn-analysis）
- `compare_application_versions` — compare application versions（组：compare）
- `compare_artifacts` — compare artifacts（组：firmware）
- `compare_bundles` — compare bundles（组：web-js）
- `compare_functions` — compare functions（组：compare）
- `compare_javascript_export_shapes` — compare javascript export shapes（组：web-js）
- `compare_managed_members` — compare managed members（组：managed / types）
- `compare_process_captures` — compare process captures（组：runtime-obs）
- `compare_source_to_bundle` — compare source to bundle（组：web-js）
- `compare_wasm_interfaces` — compare wasm interfaces（组：web-js）
- `compare_web_captures` — compare web captures（组：web-js）
- `compare_web_screenshots` — compare web screenshots（组：web-js）
- `correlate_static_and_runtime` — correlate static and runtime（组：runtime-obs）
- `current_address` — current address（组：session）
- `current_document` — current document（组：session）
- `current_procedure` — current procedure（组：fn-analysis）
- `cutter_command` — cutter command（组：scripting）
- `decode_android_resources` — decode android resources（组：mobile-unpack / firmware / data-files）
- `decode_interface_builder` — decode interface builder（组：mobile-unpack / firmware）
- `decode_signal_recording` — decode signal recording（组：runtime-obs / firmware）
- `decompile_jeb_item` — decompile jeb item（组：mobile-static / xrefs / types / hex）
- `demangle_swift` — demangle swift（组：strings）
- `discover_webmcp_tools` — discover webmcp tools（组：web-js）
- `evaluate_reconstruction_coverage` — evaluate reconstruction coverage（组：types）
- `execute_rizin_command` — execute rizin command（组：scripting）
- `export_evidence_bundle` — export evidence bundle（组：web-pack）
- `export_web_scripts` — export web scripts（组：web-js）
- `extract_artifact` — extract artifact（组：firmware）
- `extract_firmware` — extract firmware（组：firmware）
- `find_changed_behavior` — find changed behavior（组：runtime-obs）
- `find_xrefs_to_name` — find xrefs to name（组：xrefs / fn-analysis）
- `frida_session_status` — frida session status（组：debug）
- `gdb_console` — gdb console（组：debug）
- `gdb_session_status` — gdb session status（组：debug）
- `get_call_graph` — get call graph（组：xrefs / fn-analysis）
- `get_evidence_bundle` — get evidence bundle（组：web-pack）
- `get_navigation_context` — get navigation context（组：xrefs）
- `get_objc_classes` — get objc classes（组：types）
- `get_objc_protocols` — get objc protocols（组：session）
- `goto_address` — goto address（组：hex / fn-analysis）
- `identify_flutter_build` — identify flutter build（组：mobile-static）
- `import_evidence_bundle` — import evidence bundle（组：web-pack）
- `import_managed_reconstruction` — import managed reconstruction（组：managed / types）
- `inline_comment` — inline comment（组：fn-analysis）
- `inspect_adb_client` — inspect adb client（组：mobile-static）
- `inspect_adb_device` — inspect adb device（组：mobile-static）
- `inspect_adb_display` — inspect adb display（组：mobile-static）
- `inspect_adb_package` — inspect adb package（组：mobile-static）
- `inspect_adb_window` — inspect adb window（组：mobile-static）
- `inspect_address_context` — inspect address context（组：hex）
- `inspect_analysis_view` — inspect analysis view（组：projects）
- `inspect_android_class` — inspect android class（组：mobile-static）
- `inspect_android_method` — inspect android method（组：mobile-static）
- `inspect_android_package` — inspect android package（组：mobile-static）
- `inspect_apktool_client` — inspect apktool client（组：mobile-unpack）
- `inspect_artifact` — inspect artifact（组：firmware）
- `inspect_asset_catalog` — inspect asset catalog（组：mobile-unpack）
- `inspect_binary_layout` — inspect binary layout（组：types）
- `inspect_dart_aot` — inspect dart aot（组：mobile-static）
- `inspect_electron_fuses` — inspect electron fuses（组：web-js）
- `inspect_electron_page` — inspect electron page（组：web-js）
- `inspect_evm_interface` — inspect evm interface（组：data-files）
- `inspect_firmware_regions` — inspect firmware regions（组：firmware）
- `inspect_go_binary` — inspect go binary（组：data-files）
- `inspect_jeb_client` — inspect jeb client（组：mobile-static）
- `inspect_keyed_archive` — inspect keyed archive（组：mobile-unpack）
- `inspect_macho` — inspect macho（组：data-files）
- `inspect_managed_artifact` — inspect managed artifact（组：managed）
- `inspect_managed_members` — inspect managed members（组：managed / types）
- `inspect_managed_native_boundaries` — inspect managed native boundaries（组：managed）
- `inspect_native_api` — inspect native api（组：runtime-obs）
- `inspect_native_data_type` — inspect native data type（组：types）
- `inspect_native_dispatch_metadata` — inspect native dispatch metadata（组：hex / fn-analysis / firmware）
- `inspect_native_instruction` — inspect native instruction（组：types）
- `inspect_native_load_image` — inspect native load image（组：runtime-obs）
- `inspect_packet_capture` — inspect packet capture（组：data-files）
- `inspect_packet_fields` — inspect packet fields（组：data-files / types）
- `inspect_pcap_capture` — inspect pcap capture（组：data-files）
- `inspect_pcap_client` — inspect pcap client（组：data-files）
- `inspect_pe_resources` — inspect pe resources（组：data-files）
- `inspect_plist` — inspect plist（组：mobile-unpack）
- `inspect_recorded_crash` — inspect recorded crash（组：debug）
- `inspect_rust_binary` — inspect rust binary（组：data-files）
- `inspect_signal_decoders` — inspect signal decoders（组：runtime-obs / firmware）
- `inspect_signature` — inspect signature（组：data-files）
- `inspect_sqlite_database` — inspect sqlite database（组：data-files）
- `inspect_wasm_artifact` — inspect wasm artifact（组：web-js）
- `inspect_web_event_listeners` — inspect web event listeners（组：web-js）
- `inspect_web_network_capture` — inspect web network capture（组：web-js）
- `inspect_web_page` — inspect web page（组：web-js）
- `inspect_with_objdump` — inspect with objdump（组：data-files）
- `install_adb_package` — install adb package（组：mobile-dbg）
- `instrument_with_frida` — instrument with frida（组：debug）
- `list_adb_devices` — list adb devices（组：mobile-dbg）
- `list_adb_directory` — list adb directory（组：mobile-dbg）
- `list_adb_features` — list adb features（组：mobile-dbg）
- `list_adb_packages` — list adb packages（组：mobile-dbg）
- `list_adb_processes` — list adb processes（组：mobile-dbg）
- `list_adb_services` — list adb services（组：mobile-dbg）
- `list_architectures` — list architectures（组：session）
- `list_bookmarks` — list bookmarks（组：session）
- `list_browser_targets` — list browser targets（组：web-pack）
- `list_cutter_sessions` — list cutter sessions（组：session）
- `list_documents` — list documents（组：session）
- `list_electron_targets` — list electron targets（组：web-pack）
- `list_frida_devices` — list frida devices（组：debug）
- `list_frida_processes` — list frida processes（组：debug）
- `list_javascript_runtime_targets` — list javascript runtime targets（组：web-js）
- `list_jeb_units` — list jeb units（组：mobile-static）
- `list_names` — list names（组：session）
- `list_procedures` — list procedures（组：fn-analysis）
- `list_segments` — list segments（组：data-files）
- `list_strings` — list strings（组：strings / hex）
- `list_unknowns` — list unknowns（组：evidence）
- `load_frida_script` — load frida script（组：debug）
- `next_address` — next address（组：hex）
- `observe_javascript_runtime` — observe javascript runtime（组：web-js）
- `observe_native_calls` — observe native calls（组：runtime-obs）
- `observe_native_ui` — observe native ui（组：runtime-obs）
- `observe_web_execution` — observe web execution（组：web-pack）
- `observe_web_session` — observe web session（组：web-pack）
- `open_binary` — open binary（组：projects）
- `open_jeb_project` — open jeb project（组：mobile-static）
- `prev_address` — prev address（组：hex）
- `procedure_address` — procedure address（组：fn-analysis）
- `procedure_assembly` — procedure assembly（组：managed）
- `procedure_callees` — procedure callees（组：fn-analysis）
- `procedure_callers` — procedure callers（组：fn-analysis）
- `procedure_info` — procedure info（组：fn-analysis）
- `procedure_pseudo_code` — procedure pseudo code（组：fn-analysis）
- `procedure_references` — procedure references（组：xrefs）
- `project_android_application_graph` — project android application graph（组：mobile-inject）
- `project_apple_application_graph` — project apple application graph（组：projects）
- `project_harmony_application_graph` — project harmony application graph（组：projects）
- `project_managed_application_graph` — project managed application graph（组：managed）
- `pull_adb_file` — pull adb file（组：mobile-dbg）
- `pull_adb_package` — pull adb package（组：mobile-dbg）
- `push_adb_file` — push adb file（组：mobile-dbg）
- `read_adb_logcat` — read adb logcat（组：mobile-dbg）
- `read_adb_setting` — read adb setting（组：mobile-dbg）
- `read_bytes` — read bytes（组：hex / fn-analysis / firmware / debug）
- `read_function_instructions` — read function instructions（组：types）
- `reconcile_javascript_runtime` — reconcile javascript runtime（组：web-js）
- `record_unknown` — record unknown（组：evidence）
- `recover_javascript_sources` — recover javascript sources（组：web-js）
- `resolve_adb_packages` — resolve adb packages（组：mobile-dbg）
- `resolve_containing_procedure` — resolve containing procedure（组：fn-analysis）
- `resolve_native_call_targets` — resolve native call targets（组：runtime-obs）
- `resume_frida_session` — resume frida session（组：debug）
- `rizin_debug_command` — rizin debug command（组：debug）
- `rizin_debug_session_status` — rizin debug session status（组：debug）
- `search_android_classes` — search android classes（组：mobile-static）
- `search_bytes` — search bytes（组：hex）
- `search_procedures` — search procedures（组：fn-analysis）
- `search_strings` — search strings（组：strings / hex）
- `set_address_name` — set address name（组：session）
- `set_addresses_names` — set addresses names（组：session）
- `set_bookmark` — set bookmark（组：session）
- `set_comment` — set comment（组：session）
- `set_inline_comment` — set inline comment（组：fn-analysis）
- `start_adb_activity` — start adb activity（组：mobile-dbg）
- `start_adb_app` — start adb app（组：mobile-dbg）
- `start_frida_session` — start frida session（组：debug）
- `start_gdb_session` — start gdb session（组：debug）
- `start_rizin_debug_session` — start rizin debug session（组：debug）
- `stop_adb_app` — stop adb app（组：mobile-dbg）
- `trace_android_references` — trace android references（组：mobile-dbg / xrefs）
- `trace_application_feature` — trace application feature（组：runtime-obs）
- `trace_call_path` — trace call path（组：runtime-obs / xrefs）
- `trace_dylib_resolution` — trace dylib resolution（组：runtime-obs）
- `trace_feature` — trace feature（组：runtime-obs）
- `trace_javascript_semantics` — trace javascript semantics（组：web-js）
- `trace_native_ui_action` — trace native ui action（组：runtime-obs）
- `trace_native_values` — trace native values（组：runtime-obs）
- `trace_web_module_imports` — trace web module imports（组：web-pack）
- `trace_web_source_location` — trace web source location（组：web-pack）
- `uninstall_adb_package` — uninstall adb package（组：mobile-dbg）
- `unload_frida_script` — unload frida script（组：debug）
- `unset_bookmark` — unset bookmark（组：session）
- `update_unknown` — update unknown（组：evidence）
- `verify_managed_native_boundaries` — verify managed native boundaries（组：managed）
- `verify_reconstruction` — verify reconstruction（组：types）
- `verify_unknown_resolution` — verify unknown resolution（组：evidence）
- `xrefs` — xrefs（组：xrefs / fn-analysis）
