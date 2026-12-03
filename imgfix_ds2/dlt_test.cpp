#include <cstdio>
#include <cmath>
#include <algorithm>
struct P { double x, y; };
bool DLT(const P src[4], const P dst[4], double M[3][3]) {
    double A[8][9] = { 0 };
    for (int i = 0; i < 4; i++) {
        int row = 2 * i;
        double x = src[i].x, y = src[i].y, u = dst[i].x, v = dst[i].y;
        A[row][0] = x; A[row][1] = y; A[row][2] = 1; A[row][6] = -u*x; A[row][7] = -u*y; A[row][8] = u;
        A[row+1][3] = x; A[row+1][4] = y; A[row+1][5] = 1; A[row+1][6] = -v*x; A[row+1][7] = -v*y; A[row+1][8] = v;
    }
    for (int i = 0; i < 8; i++) {
        double maxVal = fabs(A[i][i]); int maxRow = i;
        for (int k = i + 1; k < 8; k++) if (fabs(A[k][i]) > maxVal) { maxVal = fabs(A[k][i]); maxRow = k; }
        if (maxVal < 1e-10) return false;
        if (maxRow != i) for (int k = i; k < 9; k++) std::swap(A[i][k], A[maxRow][k]);
        double div = A[i][i];
        for (int k = i; k < 9; k++) A[i][k] /= div;
        for (int k = 0; k < 8; k++) if (k != i && fabs(A[k][i]) > 1e-10) {
            double f = A[k][i]; for (int j = i; j < 9; j++) A[k][j] -= f * A[i][j];
        }
    }
    M[0][0]=A[0][8]; M[0][1]=A[1][8]; M[0][2]=A[2][8];
    M[1][0]=A[3][8]; M[1][1]=A[4][8]; M[1][2]=A[5][8];
    M[2][0]=A[6][8]; M[2][1]=A[7][8]; M[2][2]=1.0;
    return true;
}
int main(){
    P src[4] = {{0,0},{1710,0},{1710,1279},{0,1279}};
    P dst[4] = {{-0.5,-0.5},{1710.5,-0.5},{1710.5,1279.5},{-0.5,1279.5}};
    double M[3][3];
    if(!DLT(src,dst,M)){ printf("fail\n"); return 1; }
    printf("M = [%.4f %.4f %.4f; %.4f %.4f %.4f; %.4f %.4f %.4f]\n", M[0][0],M[0][1],M[0][2],M[1][0],M[1][1],M[1][2],M[2][0],M[2][1],M[2][2]);
    for(int i=0;i<4;i++){
        double d = M[2][0]*src[i].x + M[2][1]*src[i].y + M[2][2];
        printf("(%g,%g) -> (%.2f,%.2f)\n", src[i].x, src[i].y,
            (M[0][0]*src[i].x + M[0][1]*src[i].y + M[0][2])/d,
            (M[1][0]*src[i].x + M[1][1]*src[i].y + M[1][2])/d);
    }
    return 0;
}

