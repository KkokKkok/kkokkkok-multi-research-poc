"""Do two photos show the same spot? The matching half of the cumulative score service's same-spot
check (lib/same-spot.mjs starts this once and keeps it running). No language model.

Each photo's keypoints are the ones the analysis server keeps beside it (the lab's scripts/features.py:
ALIKED aliked-n16, 2048 keypoints, long side 1024). A photo without that file, or with a file of
another version, gets them made here from its stored image by the lab's own function, and kept in
the file the request names. Two photos are matched by LightGlue (the weights its authors trained
for ALIKED, kornia, default settings) and the matches checked by a fundamental matrix (USAC_MAGSAC,
2 px): the score is the number of inliers, as in scripts/street-match.py --matcher aliked, where the
threshold was measured.

One JSON object per line on standard input, one per line on standard output:
    {"n": 1, "a": {"features": path, "image": path}, "b": {...}}   ->  {"n": 1, "score": 37}
                                                                   or  {"n": 1, "error": "FileNotFoundError"}
The first line written is {"ready": true, "version": ...}. Paths only: no photo, text or position
passes through, and nothing is logged.

The weights (aliked-n16.pth 2.7 MB, aliked_lightglue 47.6 MB) are read from the torch cache; they are
not fetched from here unless KKOK_FEATURES_DOWNLOAD=1.
"""
import json, os, sys
from collections import OrderedDict

import numpy as np
import cv2
import torch
import kornia.feature as KF

LAB = os.environ.get("KKOK_LAB_ROOT") or "C:/KKokKKok/KkokKkok-Research-PoC/location-cue-lab"
sys.path.insert(0, os.path.join(LAB, "scripts"))
import features as lab_features   # noqa: E402  the analysis server's extractor: one definition of the keypoints

RANSAC_PX, MIN_MATCHES = 2.0, 8
KEEP = 64   # photos whose keypoints stay in memory

def load_matcher():
    name = "aliked_lightglue_v0-1_arxiv-pth"
    if not os.path.exists(os.path.join(torch.hub.get_dir(), "checkpoints", name)) and os.environ.get("KKOK_FEATURES_DOWNLOAD") != "1":
        raise FileNotFoundError("LightGlue weights are not in the torch cache; set KKOK_FEATURES_DOWNLOAD=1 to fetch them")
    return KF.LightGlue("aliked").eval()

def read_file(path):
    with open(path, "rb") as file:
        raw = file.read()
    end = raw.index(b"\n")
    header, body = json.loads(raw[:end]), raw[end + 1:]
    if header.get("version") != lab_features.VERSION:
        return None
    count, dim = header["count"], header["dim"]
    if len(body) != count * 2 * 4 + count * dim * 4:
        return None
    keypoints = np.frombuffer(body[:count * 8], "<f4").reshape(count, 2)
    descriptors = np.frombuffer(body[count * 8:], "<f4").reshape(count, dim)
    return header["width"], header["height"], keypoints, descriptors

def make(image, path):
    with open(image, "rb") as file:
        found = lab_features.extract(file.read())
    import base64
    keypoints, descriptors = base64.b64decode(found["keypoints"]), base64.b64decode(found["descriptors"])
    if path:
        header = {name: found[name] for name in ("version", "model", "width", "height", "count", "dim")}
        os.makedirs(os.path.dirname(path), exist_ok=True)
        temporary = f"{path}.{os.getpid()}.tmp"
        with open(temporary, "wb") as file:
            file.write(json.dumps(header).encode("utf-8") + b"\n" + keypoints + descriptors)
        os.replace(temporary, path)
    count, dim = found["count"], found["dim"]
    return found["width"], found["height"], np.frombuffer(keypoints, "<f4").reshape(count, 2), np.frombuffer(descriptors, "<f4").reshape(count, dim)

kept = OrderedDict()
def features_of(photo):
    key = photo.get("features") or photo["image"]
    if key in kept:
        kept.move_to_end(key)
        return kept[key]
    path = photo.get("features")
    loaded = read_file(path) if path and os.path.exists(path) else None
    made = loaded is None
    if made:
        loaded = make(photo["image"], path)
    width, height, keypoints, descriptors = loaded
    side = {"keypoints": torch.from_numpy(keypoints.copy())[None], "descriptors": torch.from_numpy(descriptors.copy())[None],
            "image_size": torch.tensor([[width, height]], dtype=torch.float32)}
    kept[key] = (side, made)
    if len(kept) > KEEP:
        kept.popitem(last=False)
    return kept[key]

def score(matcher, a, b):
    if a["keypoints"].shape[1] < 2 or b["keypoints"].shape[1] < 2:
        return 0
    with torch.inference_mode():
        pairs = matcher({"image0": a, "image1": b})["matches"][0]
    qa, qb = a["keypoints"][0][pairs[:, 0]].numpy(), b["keypoints"][0][pairs[:, 1]].numpy()
    if len(qa) < MIN_MATCHES:
        return 0
    qa, qb = np.ascontiguousarray(qa, np.float32), np.ascontiguousarray(qb, np.float32)
    try:
        _, mask = cv2.findFundamentalMat(qa, qb, cv2.USAC_MAGSAC, RANSAC_PX, 0.999, 10000)
    except cv2.error:   # OpenCV's USAC asserts on some degenerate point sets: no model, so no match
        return 0
    return int(mask.ravel().astype(bool).sum()) if mask is not None else 0

def main():
    out = sys.stdout
    def say(value):
        out.write(json.dumps(value, ensure_ascii=True) + "\n")
        out.flush()
    matcher = load_matcher()
    lab_features.extractor()
    say({"ready": True, "version": lab_features.VERSION})
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        n = None
        try:
            request = json.loads(line)
            n = request.get("n")
            (a, made_a), (b, made_b) = features_of(request["a"]), features_of(request["b"])
            say({"n": n, "score": score(matcher, a, b), "made": int(made_a) + int(made_b)})
            # "made" is told once: the keypoints are in memory (and in their file) from now on.
            for photo in (request["a"], request["b"]):
                key = photo.get("features") or photo["image"]
                if key in kept: kept[key] = (kept[key][0], False)
        except Exception as error:
            say({"n": n, "error": type(error).__name__})

if __name__ == "__main__":
    main()
