"""Writes the Android copy of the person model behind camera backgrounds.

The web's selfie_segmenter.tflite (MediaPipe, Apache-2.0) ends in Convolution2DTransposeBias, a layer
only MediaPipe's runtime knows. The built-in TRANSPOSE_CONV version 3 computes the same thing, so the
Android app can run the model with plain LiteRT. Checked against MediaPipe 1.5.0: no pixel of the mask
differs by more than 0.00002.

    pip install ai-edge-litert flatbuffers numpy
    python convert-selfie-model.py ../src/camera/selfie_segmenter.tflite ../android/app/src/main/assets/person_mask.tflite
"""

import struct
import sys

import flatbuffers
import numpy as np
from ai_edge_litert import schema_py_generated as schema

PADDING = {1: schema.Padding.SAME, 2: schema.Padding.VALID}


def convert(source: bytes) -> bytes:
    model = schema.ModelT.InitFromObj(schema.Model.GetRootAs(source, 0))
    graph = model.subgraphs[0]
    code_index = next(i for i, code in enumerate(model.operatorCodes) if code.customCode == b"Convolution2DTransposeBias")
    layer = next(op for op in graph.operators if op.opcodeIndex == code_index)
    image, weights, bias = layer.inputs
    padding, stride_w, stride_h = struct.unpack_from("<3i", bytes(layer.customOptions))

    # The built-in layer takes its output size as a first input.
    size = schema.BufferT()
    size.data = np.frombuffer(np.array(graph.tensors[layer.outputs[0]].shape, dtype="<i4").tobytes(), dtype=np.uint8)
    model.buffers.append(size)
    tensor = schema.TensorT()
    tensor.name = b"transpose_output_shape"
    tensor.type = schema.TensorType.INT32
    tensor.shape = np.array([4], dtype=np.int32)
    tensor.buffer = len(model.buffers) - 1
    graph.tensors.append(tensor)

    options = schema.TransposeConvOptionsT()
    options.padding, options.strideW, options.strideH = PADDING[padding], stride_w, stride_h
    layer.inputs = np.array([len(graph.tensors) - 1, weights, image, bias], dtype=np.int32)
    layer.builtinOptionsType = schema.BuiltinOptions.TransposeConvOptions
    layer.builtinOptions = options
    layer.customOptions = None

    code = model.operatorCodes[code_index]
    code.customCode = None
    code.deprecatedBuiltinCode = code.builtinCode = schema.BuiltinOperator.TRANSPOSE_CONV
    code.version = 3

    builder = flatbuffers.Builder(1 << 20)
    builder.Finish(model.Pack(builder), b"TFL3")
    return bytes(builder.Output())


if __name__ == "__main__":
    with open(sys.argv[1], "rb") as original:
        converted = convert(original.read())
    with open(sys.argv[2], "wb") as target:
        target.write(converted)
