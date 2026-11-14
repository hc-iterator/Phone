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

include($ENV{PICO_SDK_PATH}/external/pico_sdk_import.cmake)

set(PICO_BOARD pico CACHE STRING "Board type")

project(claws_backdoor2040 C CXX ASM)
set(CMAKE_C_STANDARD 11)
set(CMAKE_CXX_STANDARD 17)

pico_sdk_init()

add_executable(backdoor2040 main.c)
target_link_libraries(backdoor2040
    pico_stdlib
    hardware_watchdog
    hardware_gpio
)
pico_enable_stdio_usb(backdoor2040 1)
pico_enable_stdio_uart(backdoor2040 0)
pico_add_extra_outputs(backdoor2040)
