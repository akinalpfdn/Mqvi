/* Hand-written bidirectional GRU for GTCRN's intra-DPGRNN blocks.
 * Replaces ~5000 ONNX nodes that a 33-step x 2-direction unroll would
 * generate through onnx2c (the dominant wasm code-size cost).
 *
 * Semantics: ONNX GRU with linear_before_reset=1, zero initial state,
 * gate order z, r, h. Weight layout per direction (as exported by
 * rewrite_gru.py): W [3H*I], R [3H*H], B [6H] = Wb|Rb.
 * x: [T][1][I] flat; y: [T][2][1][H] flat. T=33, I=8, H=4. */
#include <math.h>

#define GRU_T 33
#define GRU_I 8
#define GRU_H 4

static float sigmoidf(float v) { return 1.0f / (1.0f + expf(-v)); }

static void gru_dir(const float *x, const float *W, const float *R,
                    const float *B, int backward, float *y) {
  float h[GRU_H] = {0};
  for (int s = 0; s < GRU_T; s++) {
    int t = backward ? GRU_T - 1 - s : s;
    const float *xt = x + t * GRU_I;
    float xw[3 * GRU_H], hr[3 * GRU_H];
    for (int i = 0; i < 3 * GRU_H; i++) {
      float acc = B[i];
      for (int j = 0; j < GRU_I; j++) acc += W[i * GRU_I + j] * xt[j];
      xw[i] = acc;
    }
    for (int i = 0; i < 3 * GRU_H; i++) {
      float acc = B[3 * GRU_H + i];
      for (int j = 0; j < GRU_H; j++) acc += R[i * GRU_H + j] * h[j];
      hr[i] = acc;
    }
    for (int j = 0; j < GRU_H; j++) {
      float z = sigmoidf(xw[j] + hr[j]);
      float r = sigmoidf(xw[GRU_H + j] + hr[GRU_H + j]);
      float hc = tanhf(xw[2 * GRU_H + j] + r * hr[2 * GRU_H + j]);
      h[j] = (1.0f - z) * hc + z * h[j];
    }
    for (int j = 0; j < GRU_H; j++) y[t * 2 * GRU_H + j] = h[j];
  }
}

void gtcrn_bidir_gru(const float *x,
                     const float *Wf, const float *Rf, const float *Bf,
                     const float *Wb, const float *Rb, const float *Bb,
                     float *y) {
  gru_dir(x, Wf, Rf, Bf, 0, y);
  gru_dir(x, Wb, Rb, Bb, 1, y + GRU_H);
}
