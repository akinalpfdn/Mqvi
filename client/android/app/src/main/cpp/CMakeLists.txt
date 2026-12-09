# Native audio processing for the Android app's voice: RNNoise and GTCRN from client/native/dsp, the
# same sources the desktop app's noise reduction is built from, behind a small JNI layer.
cmake_minimum_required(VERSION 3.22.1)
project(mqvi_dsp C)

set(DSP_DIR ${CMAKE_CURRENT_SOURCE_DIR}/../../../../../native/dsp)
set(GTCRN_DIR ${DSP_DIR}/gtcrn)

# GTCRN's three generated model parts all define `entry`; each is renamed as the upstream build does.
foreach(PART 0 1 2)
    add_library(gtcrn_part${PART} OBJECT ${GTCRN_DIR}/generated/gtcrn_part${PART}.c)
    target_compile_definitions(gtcrn_part${PART} PRIVATE entry=entry_p${PART})
    target_compile_options(gtcrn_part${PART} PRIVATE -O2)
endforeach()

add_library(mqvi_dsp SHARED
    mqvi_dsp_jni.c
    ${DSP_DIR}/rnnoise/src/denoise.c
    ${DSP_DIR}/rnnoise/src/rnn.c
    ${DSP_DIR}/rnnoise/src/rnn_data.c
    ${DSP_DIR}/rnnoise/src/rnn_reader.c
    ${DSP_DIR}/rnnoise/src/pitch.c
    ${DSP_DIR}/rnnoise/src/kiss_fft.c
    ${DSP_DIR}/rnnoise/src/celt_lpc.c
    ${GTCRN_DIR}/gtcrn_dsp.c
    ${GTCRN_DIR}/gtcrn_gru.c
    ${GTCRN_DIR}/generated/gtcrn_glue.c
    ${GTCRN_DIR}/generated/gtcrn_gru_weights.c
    ${GTCRN_DIR}/pffft/src/pffft.c
    ${GTCRN_DIR}/pffft/src/pffft_common.c
    $<TARGET_OBJECTS:gtcrn_part0>
    $<TARGET_OBJECTS:gtcrn_part1>
    $<TARGET_OBJECTS:gtcrn_part2>
)

target_include_directories(mqvi_dsp PRIVATE
    ${DSP_DIR}/rnnoise/include
    ${DSP_DIR}/rnnoise/src
    ${GTCRN_DIR}/compat
    ${GTCRN_DIR}/pffft/include
    ${GTCRN_DIR}/pffft/src
)
target_compile_options(mqvi_dsp PRIVATE -O3 -Wall)
target_link_libraries(mqvi_dsp m)
