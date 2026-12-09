// JNI side of net.mqvi.app.voice.dsp.RnnoiseDenoiser: one RNNoise state per handle, 480-sample
// frames at 48 kHz in 16-bit sample range, denoised in place.
#include <jni.h>
#include <stdint.h>
#include "rnnoise.h"

JNIEXPORT jlong JNICALL
Java_net_mqvi_app_voice_dsp_RnnoiseDenoiser_nativeCreate(JNIEnv *env, jclass clazz) {
    return (jlong)(intptr_t)rnnoise_create(NULL);
}

JNIEXPORT jint JNICALL
Java_net_mqvi_app_voice_dsp_RnnoiseDenoiser_nativeFrameSize(JNIEnv *env, jclass clazz) {
    return rnnoise_get_frame_size();
}

JNIEXPORT void JNICALL
Java_net_mqvi_app_voice_dsp_RnnoiseDenoiser_nativeProcess(JNIEnv *env, jclass clazz, jlong handle, jfloatArray frame) {
    DenoiseState *st = (DenoiseState *)(intptr_t)handle;
    if (st == NULL) return;
    if ((*env)->GetArrayLength(env, frame) < rnnoise_get_frame_size()) return;
    jfloat *samples = (*env)->GetPrimitiveArrayCritical(env, frame, NULL);
    if (samples == NULL) return;
    rnnoise_process_frame(st, samples, samples);
    (*env)->ReleasePrimitiveArrayCritical(env, frame, samples, 0);
}

JNIEXPORT void JNICALL
Java_net_mqvi_app_voice_dsp_RnnoiseDenoiser_nativeDestroy(JNIEnv *env, jclass clazz, jlong handle) {
    DenoiseState *st = (DenoiseState *)(intptr_t)handle;
    if (st != NULL) rnnoise_destroy(st);
}

// JNI side of net.mqvi.app.voice.dsp.GtcrnDenoiser: one GTCRN state per handle, 768-sample hops at
// 48 kHz in -1..1 (the model runs at 16 kHz; gtcrn_dsp.c resamples), denoised into `output`.
typedef struct GtcrnState GtcrnState;
GtcrnState *gtcrn_create(void);
void gtcrn_destroy(GtcrnState *st);
void gtcrn_process_48k(GtcrnState *st, const float *input, float *output);

#define GTCRN_HOP_48K 768

JNIEXPORT jlong JNICALL
Java_net_mqvi_app_voice_dsp_GtcrnDenoiser_nativeCreate(JNIEnv *env, jclass clazz) {
    return (jlong)(intptr_t)gtcrn_create();
}

JNIEXPORT jint JNICALL
Java_net_mqvi_app_voice_dsp_GtcrnDenoiser_nativeHopSize(JNIEnv *env, jclass clazz) {
    return GTCRN_HOP_48K;
}

JNIEXPORT void JNICALL
Java_net_mqvi_app_voice_dsp_GtcrnDenoiser_nativeProcess(JNIEnv *env, jclass clazz, jlong handle,
                                                        jfloatArray input, jfloatArray output) {
    GtcrnState *st = (GtcrnState *)(intptr_t)handle;
    if (st == NULL) return;
    if ((*env)->GetArrayLength(env, input) < GTCRN_HOP_48K || (*env)->GetArrayLength(env, output) < GTCRN_HOP_48K) return;
    jfloat *in = (*env)->GetPrimitiveArrayCritical(env, input, NULL);
    if (in == NULL) return;
    jfloat *out = (*env)->GetPrimitiveArrayCritical(env, output, NULL);
    if (out == NULL) {
        (*env)->ReleasePrimitiveArrayCritical(env, input, in, JNI_ABORT);
        return;
    }
    gtcrn_process_48k(st, in, out);
    (*env)->ReleasePrimitiveArrayCritical(env, output, out, 0);
    (*env)->ReleasePrimitiveArrayCritical(env, input, in, JNI_ABORT);
}

JNIEXPORT void JNICALL
Java_net_mqvi_app_voice_dsp_GtcrnDenoiser_nativeDestroy(JNIEnv *env, jclass clazz, jlong handle) {
    GtcrnState *st = (GtcrnState *)(intptr_t)handle;
    if (st != NULL) gtcrn_destroy(st);
}
