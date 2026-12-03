#include <easyx.h>
#include <windows.h>
#include <cstdio>
int wmain(int argc, wchar_t** argv){
    printf("start\n"); fflush(stdout);
    IMAGE img;
    loadimage(&img, argv[1]);
    printf("w=%d h=%d\n", img.getwidth(), img.getheight()); fflush(stdout);
    return 0;
}
