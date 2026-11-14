# Picocmd —— 现有后门调试器的最终升级（骨架版）
#
# 设计：docs/项目-Picocmd设计.md
# 产物：默认编 RP2350 版 ⇒ build/picocmd_2350.uf2
#       加 -DPICOCMD_2040=ON 编 RP2040 版 ⇒ build/picocmd_2040.uf2（多一条 sys xreset / X）
#
# 工具链与仓库其它子工程保持一致（改版本请改这里的 sdkVersion / toolchainVersion）
# 刻意不写进 tools/build_sub.ps1：那是 PicoPhone 负责的文件，本工程自带独立入口。

cmake_minimum_required(VERSION 3.13)

if(WIN32)
    set(USERHOME $ENV{USERPROFILE})
else()
    set(USERHOME $ENV{HOME})
endif()
set(sdkVersion 2.3.0)
set(toolchainVersion 15_2_Rel1)
set(picotoolVersion 2.3.0)
set(picoVscode ${USERHOME}/.pico-sdk/cmake/pico-vscode.cmake)
if(EXISTS ${picoVscode})
    include(${picoVscode})
endif()

# ── SDK 定位：cmake 变量 > 环境变量 > 本项目约定路径 ──────────────────
if(NOT DEFINED PICO_SDK_PATH OR PICO_SDK_PATH STREQUAL "")
    if(DEFINED ENV{PICO_SDK_PATH})
        set(PICO_SDK_PATH "$ENV{PICO_SDK_PATH}")
    else()
        set(PICO_SDK_PATH "${USERHOME}/.pico-sdk/sdk/2.3.0")
    endif()
endif()

# ── 板级选择：一次配置对应一块板（PICO_BOARD 必须在 project() 之前定）──
option(PICOCMD_2040 "编 RP2040 版（多一条 sys xreset / X）" OFF)
if(PICOCMD_2040)
    set(PICOCMD_BOARD  pico)
    set(PICOCMD_TARGET picocmd_2040)
    set(PICOCMD_BOARD_SRC ${CMAKE_CURRENT_LIST_DIR}/board/board_2040.c)
else()
    set(PICOCMD_BOARD  waveshare_rp2350_pizero)
    set(PICOCMD_TARGET picocmd_2350)
    set(PICOCMD_BOARD_SRC ${CMAKE_CURRENT_LIST_DIR}/board/board_2350.c)
endif()
set(PICO_BOARD ${PICOCMD_BOARD} CACHE STRING "Board type")

# 复核：PICO_SDK_PATH 指向 SDK 根（含 pico_sdk_init.cmake）
if(NOT EXISTS "${PICO_SDK_PATH}/pico_sdk_init.cmake")
    message(FATAL_ERROR "找不到 Pico SDK：PICO_SDK_PATH=${PICO_SDK_PATH}")
endif()

include(${CMAKE_CURRENT_LIST_DIR}/../pico_sdk_import.cmake)

project(picocmd C CXX ASM)
set(CMAKE_C_STANDARD 11)
set(CMAKE_CXX_STANDARD 17)

pico_sdk_init()

add_executable(${PICOCMD_TARGET}
    main.c
    core/cmd_registry.c
    core/cmd_parse.c
    core/cmd_util.c
    core/cmd_help.c
    core/usb_console.c
    cmds/cmd_sys.c
    cmds/cmd_gpio.c
    cmds/cmd_mem.c
    cmds/cmd_bp.c
    cmds/cmd_wdt.c
    cmds/cmd_i2c.c
    cmds/cmd_adc.c
    core/cmd_pat.c
    cmds/cmd_psram.c
    ${PICOCMD_BOARD_SRC}
)

target_include_directories(${PICOCMD_TARGET} PRIVATE
    ${CMAKE_CURRENT_LIST_DIR}/core
    ${CMAKE_CURRENT_LIST_DIR}/cmds
    ${CMAKE_CURRENT_LIST_DIR}/board
)

# 串口没人读的时候不要卡死 core0（与根工程 PicoPhone 同一处理）
target_compile_definitions(${PICOCMD_TARGET} PRIVATE
    PICO_STDIO_USB_STDOUT_TIMEOUT_US=2000
)

target_link_libraries(${PICOCMD_TARGET}
    pico_stdlib
    hardware_gpio
    hardware_pwm
    hardware_clocks
    hardware_watchdog
    hardware_i2c
    hardware_adc
    hardware_psram
)

pico_enable_stdio_usb(${PICOCMD_TARGET} 1)
pico_enable_stdio_uart(${PICOCMD_TARGET} 0)   # 只用 USB CDC，UART 留给别人
pico_add_extra_outputs(${PICOCMD_TARGET})

message(STATUS "picocmd: 目标=${PICOCMD_TARGET} 板=${PICO_BOARD} SDK=${PICO_SDK_PATH}")
