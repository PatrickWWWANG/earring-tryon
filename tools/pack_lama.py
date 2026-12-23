"""Build the local LaMa runtime from the pinned 256px export. See README.md."""

import argparse
import hashlib
import json
from pathlib import Path

import numpy as np
import onnx
from onnx import TensorProto, helper as h, numpy_helper as nh

SOURCE = "4b008724d230d71236e3f1e67cfcc4a2c3af6eae60cdaaa0f8c5f291f1bfcd99"


def tensor(name, shape):
    return h.make_tensor_value_info(name, TensorProto.FLOAT, [1, *shape])


def fourier(n):
    # Q transforms rows to a half spectrum. H consumes interleaved complex
    # rows and emits adjacent real/imaginary planes (LaMa's channel order).
    k = n // 2 + 1
    f = np.fft.fft(np.eye(n), norm="ortho")
    q = np.concatenate([f.real[:, :k], f.imag[:, :k]], axis=1)
    mat = np.stack([np.concatenate([f.real, f.imag]),
                    np.concatenate([-f.imag, f.real])], axis=-1).reshape(2*n, 2*n)
    inv = q.T.copy().reshape(2, k, n)
    inv[:, 1:-1] *= 2  # Include the conjugate bins except DC and Nyquist.
    return {"q": q, "h": mat, "qi": inv.reshape(2*k, n), "hi": mat.T,
            "rows": [1, 192, 2*n, k], "freq": [1, 384, n, k],
            "cols": [1, 192, n, 2*k]}


def graph(source, weights, stage, stride, side):
    n = side // 8
    # Encode/decode only narrow overlapping strips. Fourier blocks must
    # always see the complete field, including context beyond the mask.
    height = 96 if side == 256 else 80
    rows = n if stage == "block" else height // 8
    rgb = [3, height, side]
    planes = [[128, rows, n], [384, rows, n]]
    stages = {
        "encode": (range(8, 25), ["image", "mask"], [rgb, [1, height, side]], [22, 24], planes),
        "block": (range(25, 191), [22, 24], planes, [189, 190], planes),
        "decode": (range(3013, 3023), [3011, 3012], planes, [3022], [rgb])
    }
    indices, starts, inputs, ends, outputs = stages[stage]
    nodes, params, constants = [], [], {}
    def key(i):
        return source[i].output[0] if isinstance(i, int) else i
    names = {key(i): "x" + str(j) for j, i in enumerate(starts)}
    feeds = [tensor(names[key(i)], shape) for i, shape in zip(starts, inputs)]
    if stage == "encode":
        constants["one"] = np.array(1, dtype=np.float32)
        names[key(4)] = "one"
    if stage == "block":
        constants.update(fourier(n))

    def add(op, args, name, **attrs):
        nodes.append(h.make_node(op, args, [name], name=name, **attrs))
        return name

    for i in indices:
        j = i - 82 if stage == "block" and i >= 107 else i
        if stage == "block" and (33 <= j <= 57 or 60 <= j <= 99):
            # Replace the exported positional FFT expansion by four dense
            # transforms. This also works for non-power-of-two mobile crops.
            if j in (57, 99):
                start = i - (25 if j == 57 else 40)
                x = names[key(start)]
                transforms = [("MatMul", "q"), ("Reshape", "rows"), ("MatMul", "h"), ("Reshape", "freq")] if j == 57 else [
                    ("Reshape", "rows"), ("MatMul", "hi"), ("Reshape", "cols"), ("MatMul", "qi")]
                for op, arg in transforms:
                    args = [arg, x] if arg in ("h", "hi") else [x, arg]
                    x = add(op, args, f"v{i}_{arg}")
                names[key(i)] = x
            continue
        node = source[i]
        other = source[i + stride]
        assert node.op_type == other.op_type
        args = []
        for idx, s in enumerate(node.input):
            if s in weights:
                a = weights[other.input[idx]]
                assert a.shape == weights[s].shape
                if a.dtype == np.float32:
                    name = f"w{len(params)}"
                    params.append(a)
                    feeds.append(h.make_tensor_value_info(name, TensorProto.FLOAT, a.shape))
                else:
                    name = f"c{i}_{idx}"
                    assert np.array_equal(a, weights[s])
                    constants[name] = a
                args.append(name)
            else:
                args.append(names[s])
        names[key(i)] = add(node.op_type, args, f"v{i}", **{
            a.name: h.get_attribute_value(a) for a in node.attribute})
    out = [tensor(names[key(i)], shape) for i, shape in zip(ends, outputs)]
    init = [nh.from_array(np.asarray(a, dtype=np.float32 if isinstance(a, np.ndarray)
                                    and a.dtype.kind == "f" else np.int64), name)
            for name, a in constants.items()]
    net = h.make_model(h.make_graph(nodes, stage, feeds, out, init),
                       ir_version=8, opset_imports=[h.make_opsetid("", 17)])
    onnx.checker.check_model(net, full_check=True)
    return net.SerializeToString(), params


def pack(params):
    # All high volume tensors have a multiple of 64 coefficients.
    # Keep normalization, biases and the first and last convolutions in FP32.
    result = bytearray()
    for a in params:
        if a.size < 16384:
            result.extend(a.astype("<f4").tobytes())
            continue
        rows = a.reshape(-1, 64)
        peak = 127
        scale = np.abs(rows).max(axis=1, keepdims=True) / peak
        scale[scale == 0] = 1
        q = (np.rint(rows / scale) + peak).astype(np.uint8)
        result.extend(scale.astype("<f4").tobytes())
        result.extend(q.tobytes())
    return result


def build(path, folder):
    raw = path.read_bytes()
    if hashlib.sha256(raw).hexdigest() != SOURCE:
        raise ValueError("Unknown source checkpoint")
    model = onnx.load_from_string(raw)
    source = model.graph.node
    weights = {w.name: nh.to_array(w) for w in model.graph.initializer}
    folder.mkdir(parents=True, exist_ok=True)
    manifest = {"bits": 8, "files": {}}

    def emit(filename, data):
        (folder / filename).write_bytes(data)
        manifest["files"][filename] = [len(data), hashlib.sha256(data).hexdigest()]

    for stage in ("encode", "block", "decode"):
        for side in (160, 256):
            graph_data, params = graph(source, weights, stage, 0, side)
            emit(f"{stage}-{side}.onnx", graph_data)
        if stage != "block":
            emit(f"{stage}.bin", pack(params))
        else:
            for group in range(6):
                chunk = bytearray()
                for block in range(group*3, group*3 + 3):
                    other, params = graph(source, weights, stage, block * 166, 256)
                    assert other == graph_data
                    chunk.extend(pack(params))
                emit(f"block-{group}.bin", chunk)
    (folder / "manifest.json").write_bytes((json.dumps(manifest, indent=2) + "\n").encode())
    print("Model package bytes", sum(v[0] for v in manifest["files"].values()))


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("checkpoint", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    build(args.checkpoint, args.output)
