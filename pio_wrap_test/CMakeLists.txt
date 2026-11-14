# pio_wrap_test —— 独立子项目（不并入主固件）
#
# 为什么单独建：主固件要跑 DVI/内核，任何实验代码都不该混进去；
# 这个项目只做 PIO wrap 的 D 系列实验，刷坏了也不影响主固件。
cmake_minimum_required(VERSION 3.13)

include(${PICO_SDK_PATH}/external/pico_sdk_import.cmake)

project(pio_wrap_test C CXX ASM)
set(CMAKE_C_STANDARD 11)
set(CMAKE_CXX_STANDARD 17)

pico_sdk_init()

add_executable(pio_wrap_test main.c)
target_link_libraries(pio_wrap_test pico_stdlib hardware_pio hardware_gpio)
# 与主固件一致的 printf 修复：默认 500 ms 超时会让 printf 阻塞（DVI 那次就是它）
target_compile_definitions(pio_wrap_test PRIVATE PICO_STDIO_USB_STDOUT_TIMEOUT_US=2000)
pico_enable_stdio_usb(pio_wrap_test 1)
pico_enable_stdio_uart(pio_wrap_test 0)
pico_add_extra_outputs(pio_wrap_test)
