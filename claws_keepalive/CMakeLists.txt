cmake_minimum_required(VERSION 3.13)

# ============================================================================================
#  ★ 关键块：pioasm / picotool 的路径由它设置（漏了会去现场编译主机工具然后失败）
# ============================================================================================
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

# 板子：Waveshare RP2350B-Plus-W（RP2350B + RM2/CYW43439）
# ★ 必须在 include(pico_sdk_import) 之前设置，否则 SDK 预检查找不到板级头
set(PICO_BOARD waveshare_rp2350b_plus_w CACHE STRING "Board type")
set(PICO_BOARD_HEADER_DIRS "${CMAKE_CURRENT_LIST_DIR}/boards/include/boards" CACHE STRING "extra board header dirs")
include($ENV{PICO_SDK_PATH}/external/pico_sdk_import.cmake)



project(claws_keepalive C CXX ASM)
set(CMAKE_C_STANDARD 11)
set(CMAKE_CXX_STANDARD 17)

pico_sdk_init()

add_executable(claws_keepalive main.c)
target_include_directories(claws_keepalive PRIVATE ${CMAKE_CURRENT_LIST_DIR})

target_link_libraries(claws_keepalive
    pico_stdlib
    pico_cyw43_arch_lwip_poll
    pico_lwip_mbedtls
    pico_mbedtls
)

pico_enable_stdio_usb(claws_keepalive 1)
pico_enable_stdio_uart(claws_keepalive 0)
pico_add_extra_outputs(claws_keepalive)






# ---- 临时：只扫 WiFi 的固件（用来挑 SSID）----
add_executable(wifi_scan scan.c)
target_include_directories(wifi_scan BEFORE PRIVATE ${CMAKE_CURRENT_LIST_DIR}/scan_opts ${CMAKE_CURRENT_LIST_DIR})
target_link_libraries(wifi_scan
    pico_stdlib
    pico_cyw43_arch_lwip_poll
)
pico_enable_stdio_usb(wifi_scan 1)
pico_enable_stdio_uart(wifi_scan 0)
pico_add_extra_outputs(wifi_scan)


